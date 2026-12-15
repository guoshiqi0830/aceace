import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { defaultConfig, type GameConfig } from "../config"
import { LocalBot } from "../game/bot"
import { GameController, type SeatController } from "../game/controller"
import { readMatch } from "../game/match-reader"
import { defaultMemory } from "../game/memory-settings"
import { HoldemEngine } from "../holdem/engine"
import { Budget, emptyUsage, type Usage } from "./budget"
import { digest, prepare, random, type Experiment } from "./experiment"
import { csv, leaderboard, type Result } from "./summary"

function atomic(path: string, data: string) {
  const tmp = path + "." + crypto.randomUUID()
  const fd = openSync(tmp, "wx", 0o600)
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(tmp, path)
}

type Entries = ReturnType<typeof prepare>["entries"]

async function play(directory: string, index: number, entries: Entries, budget: Budget): Promise<Result | undefined> {
  const { seed, stack, blinds, maxHands } = budget.limits
  const block = Math.floor(index / entries.length)
  const order = entries.map((_, seat) => (seat + index) % entries.length)
  const seats: SeatController[] = order.map((entry, seat) => {
    const { identity, agent, model, profile } = entries[entry]
    return {
      type: "agent", name: identity.alias, seatId: "s" + (seat + 1),
      agent: agent ? budget.wrap(agent, entry) : new LocalBot(random(seed, "bot", block, entry)),
      timeoutMs: model?.timeoutMs ?? 15000, memory: model ? profile.memory ?? defaultMemory : undefined,
    }
  })
  const controller = new GameController({
    createEngine: () => new HoldemEngine({
      players: seats.map(({ seatId }) => ({ seatId, stack })), blinds, maxHands,
      randomForHand: hand => random(seed, "deck", block, hand),
    }),
    seats, recording: { mode: "public", directory }, actionDelayMs: 0, handDelayMs: 0,
  })
  const done = Promise.withResolvers<boolean>()
  const unsubscribe = controller.subscribe(state => {
    if (state.recording?.status === "error" && !budget.stop.signal.aborted) {
      budget.stop.abort("recording-error")
      return
    }
    if (state.batch) controller.completePresentation(state.batch)
    if (state.phase === "match-ended") done.resolve(true)
  })
  const cancel = () => {
    if (controller.getState().phase === "match-ended") return
    controller.interrupt()
    done.resolve(false)
  }
  const signal = budget.stop.signal
  signal.addEventListener("abort", cancel)
  try {
    if (!controller.startMatch()) throw Error("Could not start benchmark")
    if (!await done.promise) return
    await controller.flushRecording()
    const path = controller.getState().recording?.path
    const report = controller.getReport()?.report
    if (!report || !path || (await readMatch(path)).status !== "completed") throw Error("Benchmark recording failed verification")
    return {
      index, matchId: report.matchId, hands: report.count,
      players: report.players.map(({ seatId, netBB, counts, ai }) => ({
        entry: order[seats.findIndex(s => s.seatId === seatId)], seatId, netBB, counts, ai: ai!.counts,
      })),
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    unsubscribe()
    if (controller.getState().phase !== "exited") controller.exit()
    await controller.flushRecording()
  }
}

interface Options {
  config?: GameConfig
  allowHttp?: boolean
  resume?: boolean
  signal?: AbortSignal
  onComplete?: (completed: number) => void
}

export async function runBenchmark(experiment: Experiment, root: string, options: Options = {}) {
  const { entries, fingerprint } = prepare(experiment, options.config ?? defaultConfig, options.allowHttp === true)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const lock = join(root, "run.lock")
  try { writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 }) }
  catch { throw Error("Cannot acquire run.lock. Check for an active benchmark before removing a stale lock.") }
  const stop = new AbortController()
  const cancel = () => stop.abort("interrupted")
  options.signal?.addEventListener("abort", cancel)
  if (options.signal?.aborted) cancel()
  try {
    const statePath = join(root, "state.json")
    const directory = join(root, "matches")
    const results = join(root, "results")
    let usage = entries.map(emptyUsage)
    const save = () => {
      const state = { fingerprint, usage }
      atomic(statePath, JSON.stringify({ ...state, checksum: digest(state) }))
    }
    if (options.resume) {
      const state = JSON.parse(readFileSync(statePath, "utf8"))
      if (state.fingerprint !== fingerprint || state.checksum !== digest({ fingerprint, usage: state.usage }))
        throw Error("Experiment changed or checkpoint damaged")
      usage = state.usage as Usage[]
    } else {
      if (readdirSync(root).some(name => name !== "run.lock")) throw Error("Use --resume or an empty output directory")
      mkdirSync(results, { mode: 0o700 })
      save()
    }
    const file = (i: number) => join(results, i + ".json")
    const matches: Result[] = []
    const ids = new Set<string>()
    const completed = new Set<number>()
    for (const name of readdirSync(results)) {
      if (!name.endsWith(".json")) continue
      const { result, checksum } = JSON.parse(readFileSync(join(results, name), "utf8"))
      if (name !== result.index + ".json" || checksum !== digest([fingerprint, result]) || ids.has(result.matchId))
        throw Error("Invalid match checkpoint")
      const recording = await readMatch(join(directory, result.matchId))
      if (recording.status !== "completed" || recording.metadata.completedHands !== result.hands)
        throw Error("Damaged recording for saved result")
      completed.add(result.index)
      ids.add(result.matchId)
      matches.push(result)
    }
    let next = 0
    const budget = new Budget(experiment, usage, save, stop)
    const worker = async () => {
      while (!stop.signal.aborted && next < experiment.matches) {
        const index = next++
        if (completed.has(index)) continue
        const result = await play(directory, index, entries, budget)
        if (!result) break
        atomic(file(index), JSON.stringify({ result, checksum: digest([fingerprint, result]) }))
        matches.push(result)
        options.onComplete?.(matches.length)
      }
    }
    const workers = Array.from({ length: Math.min(experiment.matches, experiment.concurrency) },
      () => worker().catch(error => { stop.abort("worker-error"); throw error }))
    const outcomes = await Promise.allSettled(workers)
    await Promise.allSettled(budget.pending)
    const failure = outcomes.find(o => o.status === "rejected")
    if (failure) throw failure.reason
    matches.sort((a, b) => a.index - b.index)
    const players = leaderboard(matches, entries.map(e => e.identity), usage)
    const summary = {
      id: experiment.id, status: stop.signal.reason ?? "complete",
      completed: matches.length, planned: experiment.matches, hands: matches.reduce((n, m) => n + m.hands, 0),
      requests: usage.reduce((n, u) => n + u.requests, 0), actions: players.reduce((n, p) => n + p.actions, 0),
      reportedTokens: usage.reduce((n, u) => n + u.tokens, 0),
      reservedTokens: usage.reduce((n, u) => n + u.reservedTokens, 0),
      unconfirmedRequests: usage.reduce((n, u) => n + u.unconfirmed, 0),
      usage: usage.map((u, i) => ({ ...entries[i].identity, ...u })), players,
      matches: matches.map(({ index, matchId, hands }) => ({ index, matchId, hands })),
    }
    atomic(join(root, "summary.json"), JSON.stringify(summary, null, 2))
    atomic(join(root, "leaderboard.csv"), csv(experiment.id, players))
    return summary
  } finally {
    options.signal?.removeEventListener("abort", cancel)
    unlinkSync(lock)
  }
}

import { invalidateLab } from "./lab"
import { outcome } from "./outcome"
import { mkdirSync, readdirSync } from "node:fs"
import { acquireLock, atomic, budgetWriter, manifestHash, readResults, readState, validateSeats, verifyResultUsage, verifyResume } from "./checkpoint"
import { dirname, join } from "node:path"
import { defaultConfig, type GameConfig } from "../config"
import { LocalBot } from "../game/bot"
import { GameController, type SeatController } from "../game/controller"
import { readMatch } from "../game/match-reader"
import { defaultMemory } from "../game/memory-settings"
import { HoldemEngine } from "../holdem/engine"
import { Budget, emptyUsage, type Usage } from "./budget"
import { digest, prepare, random, storedSetup, type Experiment } from "./experiment"
import { csv, leaderboard, type Result } from "./summary"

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
    const recording = path && await readMatch(path)
    if (!report || !recording || recording.status !== "completed" || recording.metadata.matchId !== report.matchId)
      throw Error("Benchmark recording failed verification")
    // Ranking order varies. The projected roster preserves physical seat order even after redaction.
    const roster = recording.metadata.config.seats
    const result = {
      index, matchId: report.matchId, hands: report.count,
      players: report.players.map(({ seatId, netBB, counts, ai }) => ({
        entry: order[roster.findIndex(s => s.seatId === seatId)], seatId, netBB, counts, ai: ai!.counts,
      })),
    }
    validateSeats(result, roster, entries.length)
    return result
  } finally {
    signal.removeEventListener("abort", cancel)
    unsubscribe()
    if (controller.getState().phase !== "exited") controller.exit()
    await controller.flushRecording()
  }
}

export interface Progress {
  completed: number
  requests: number
  tokens: number
  reserved: number
}

interface Options {
  persistSetup?: boolean
  onProgress?: (progress: Progress) => void
  config?: GameConfig
  allowHttp?: boolean
  resume?: boolean
  signal?: AbortSignal
  onComplete?: (completed: number) => void
}

export async function runBenchmark(experiment: Experiment, root: string, options: Options = {}) {
  options.signal?.throwIfAborted()
  if (options.persistSetup) experiment = storedSetup(experiment)
  const { entries, legacy, fingerprint } = prepare(experiment, options.config ?? defaultConfig, options.allowHttp === true)
  const roster = entries.map(e => e.identity)
  const manifest = manifestHash(experiment.id, experiment.matches, roster)
  let resultKey = fingerprint
  if (!options.resume) {
    if (options.persistSetup) {
      mkdirSync(dirname(root), { recursive: true, mode: 0o700 })
      mkdirSync(root, { mode: 0o700 })
    } else mkdirSync(root, { recursive: true, mode: 0o700 })
  }
  const release = acquireLock(root)
  const stop = new AbortController()
  const cancel = () => stop.abort("interrupted")
  options.signal?.addEventListener("abort", cancel)
  try {
    const statePath = join(root, "state.json")
    const directory = join(root, "matches")
    const results = join(root, "results")
    let usage = entries.map(emptyUsage)
    let count = 0
    const progress = () => options.onProgress?.({
      completed: count, requests: usage.reduce((n, u) => n + u.requests, 0),
      tokens: usage.reduce((n, u) => n + u.tokens, 0), reserved: usage.reduce((n, u) => n + u.reservedTokens, 0),
    })
    if (options.resume) {
      const state = readState(statePath)
      if (state.fingerprint !== fingerprint && !legacy.includes(state.fingerprint))
        throw Error("Experiment changed or checkpoint damaged")
      if (state.manifest !== undefined && state.manifest !== manifest) throw Error("Experiment identity changed")
      resultKey = state.resultKey ?? state.fingerprint
      if (state.usage.length !== entries.length) throw Error("Invalid budget checkpoint")
      usage = state.usage as Usage[]
    } else {
      if (readdirSync(root).some(name => name !== "run.lock")) throw Error("Use --resume or an empty output directory")
      mkdirSync(results, { mode: 0o700 })
    }
    const file = (i: number) => join(results, i + ".json")
    const matches: Result[] = options.resume ? await readResults(root, experiment.matches, roster, resultKey, options.signal) : []
    const summarized = options.resume
      ? await verifyResume(root, experiment.id, experiment.matches, matches, roster, usage, options.signal)
      : 0
    options.signal?.throwIfAborted()
    const http = entries.map(entry => !!entry.agent)
    if (options.resume) verifyResultUsage(matches, usage, http)
    count = matches.length
    // A result may have committed before a crash or partial Lab archive.
    // Finish the archive before dispatch, even if no matches remain.
    if (count > summarized) invalidateLab(root)
    if (options.persistSetup) atomic(join(root, "experiment.json"), JSON.stringify(experiment, null, 2))
    const completed = new Set(matches.map(m => m.index))
    const writeBudget = http.some(Boolean) ? budgetWriter(root, resultKey, usage) : undefined
    const save = () => {
      const state = { fingerprint, manifest, planned: experiment.matches, usage, ...(resultKey === fingerprint ? {} : { resultKey }) }
      if (writeBudget) writeBudget(state)
      else atomic(statePath, JSON.stringify({ ...state, checksum: digest(state) }))
      progress()
    }
    // Upgrade a verified legacy run without rewriting its individual result files.
    save()
    let next = 0
    let invalidate = options.resume && count === summarized
    const budget = new Budget(experiment, usage, save, stop)
    const worker = async () => {
      while (!stop.signal.aborted && next < experiment.matches) {
        const index = next++
        if (completed.has(index)) continue
        const result = await play(directory, index, entries, budget)
        if (!result) break
        atomic(file(index), JSON.stringify({ result, checksum: digest([resultKey, result]) }))
        if (invalidate) {
          invalidateLab(root)
          invalidate = false
        }
        matches.push(result)
        count = matches.length
        progress()
        options.onComplete?.(count)
      }
    }
    const workers = Array.from({ length: Math.min(experiment.matches, experiment.concurrency) },
      () => worker().catch(error => { stop.abort("worker-error"); throw error }))
    const outcomes = await Promise.allSettled(workers)
    await Promise.allSettled(budget.pending)
    const failure = outcomes.find(o => o.status === "rejected")
    if (failure) throw failure.reason
    if (budget.checkpointFailed) throw Error("Failed to persist request budget")
    matches.sort((a, b) => a.index - b.index)
    const players = leaderboard(matches, roster, usage)
    const summary = {
      id: experiment.id, status: outcome(matches.length, experiment.matches, stop.signal.reason).status,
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
    release()
  }
}

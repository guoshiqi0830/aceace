import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine, type Action } from "../holdem/engine"
import { GameController } from "./controller"
import { listMatches } from "./match-library"
import { readMatch } from "./match-reader"
import type { MatchRecord } from "./match-history"
import { TablePresentation } from "./presentation"
import { ReplayController } from "./replay"
import type { TableView } from "./views"
import { buildPokerPrompt } from "./model-action"
import type { RecordingMode } from "./recording-types"

async function temporary<T>(run: (directory: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "aceace-replay-test-"))
  try { return await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

async function generate(root: string, mode: RecordingMode = "full", cancel = false) {
  let calls = 0
  const first = Promise.withResolvers<void>()
  const deck: Card[] = ["Kh", "As", "Kd", "Ad", "6c", "2s", "3d", "4h", "8c", "9s", "Tc", "Jd"]
  function seat(seatId: string): ConstructorParameters<typeof GameController>[0]["seats"][number] {
    return { seatId, type: "agent", name: seatId, timeoutMs: 3000, agent: {
      modelInfo: { provider: "openai-compatible" as const, model: "fixture", strategyPrompt: "Original plan" },
      async decide(observation, signal, trace, plan): Promise<Action> {
        calls++
        trace?.sent({ ...buildPokerPrompt(observation, plan?.prompt), provider: "openai-compatible", model: "fixture", parameters: {} })
        if (cancel && calls === 1) {
          first.resolve()
          await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))
        }
        const { handId, legalActions, history } = observation
        const raise = legalActions.find(move => move.type === "raise")
        const result: Action = handId === 2 ? history.length || raise?.type !== "raise" ? { type: "fold" } : { type: "raise", to: raise.minTo }
          : handId === 3 && !history.length && raise?.type === "raise" ? { type: "raise", to: raise.maxTo }
          : legalActions.some(move => move.type === "call") ? { type: "call" } : { type: "check" }
        trace?.received({ parse: "parsed", rationale: "Fixture explanation" })
        return result
      },
    } }
  }
  const controller = new GameController({ actionDelayMs: 0, handDelayMs: 0, maxHands: 3, recording: { mode, directory: root },
    createEngine: () => new HoldemEngine({ players: [{ seatId: "one", stack: 2000 }, { seatId: "two", stack: 2000 }],
      deck: [...deck, ...standardDeck().filter(card => !deck.includes(card))] }),
    seats: [seat("one"), seat("two")],
  })
  const snapshots: TableView[] = []
  const complete = Promise.withResolvers<void>()
  const stop = controller.subscribe(state => {
    if (state.batch) {
      snapshots.push(state.batch.after)
      controller.completePresentation(state.batch)
    }
    if (state.phase === "match-ended") complete.resolve()
  })
  try {
    controller.startMatch()
    if (cancel) {
      await first.promise
      expect(controller.openInspector()).toBe(true)
      expect(controller.updateStrategy("one", "Revised plan")?.version).toBe(2)
      expect(controller.resume()).toBe(true)
    }
    await complete.promise
    await controller.flushRecording()
    const path = controller.getState().recording!.path!
    return { path, snapshots, calls: () => calls }
  } finally { stop(); controller.exit(); await controller.flushRecording() }
}

for (const mode of ["public", "full"] as const) {
  test(`replays every committed action and settlement from a real ${mode} recording without an agent`, async () => {
    await temporary(async root => {
      const { path, snapshots, calls } = await generate(root, mode, mode === "full")
      const called = calls()
      const match = await readMatch(path)
      expect(match.issues).toEqual([])
      const replay = new ReplayController(match, 0)
      const view = () => replay.getState().table
      const seen: TableView[] = []
      let rendered = view()
      const captured = Promise.withResolvers<void>()
      let autoplay = false
      const presentation = new TablePresentation(view => { rendered = view }, identity => {
        seen.push(rendered)
        replay.completePresentation(identity)
      })
      const unsub = replay.subscribe(state => {
        if (state.batch) presentation.play(state.batch, autoplay ? async () => {} : undefined)
        if (autoplay && state.position === snapshots.length && !state.batch) captured.resolve()
      })
      try {
        expect(replay.getState().total).toBe(snapshots.length)
        expect(view().hand).toBeNull()
        Object.assign(replay.getState().table.players[0], { stack: 0 })
        expect(view().players[0].stack).toBe(2000)
        for (const original of snapshots) {
          replay.stepForward()
          expect(view()).toEqual(original)
          expect(rendered).toEqual(original)
        }
        expect(view().players.map(({ stack }) => stack)).toEqual(match.metadata.finalResult!.players.map(({ stack }) => stack))
        replay.previousHand()
        expect(view().hand?.id).toBe(2)
        const handStart = replay.getState().position
        replay.nextHand()
        expect(view().hand?.id).toBe(3)
        expect(view().hand?.board).toEqual([])
        expect(view().players.every(player => player.cards.every(card => card === null))).toBe(true)
        const position = replay.getState().position
        replay.toggleOmniscient()
        expect(replay.getState().omniscient).toBe(mode === "full")
        expect(view().players.every(player => player.cards.every(card => card !== null))).toBe(mode === "full")
        expect(view().hand?.board).toEqual([])
        expect(replay.getState().position).toBe(position)
        replay.stepForward()
        expect(view().hand?.board).toEqual([])
        replay.stepBackward()
        expect(replay.getState().position).toBe(position)
        replay.toggleOmniscient()
        replay.seek(handStart)
        expect(view()).toEqual(snapshots[handStart - 1])
        replay.restart()
        expect(view().players.every(player => !player.cards.length)).toBe(true)
        seen.length = 0
        autoplay = true
        replay.play()
        await Promise.race([captured.promise, Bun.sleep(2000).then(() => { throw new Error("Playback did not finish") })])
        expect(seen).toEqual(snapshots)
        expect(calls()).toBe(called)
        if (mode === "public") expect(replay.inspectionHistory()).toEqual([])
      } finally { unsub(); presentation.cancel(); replay.dispose() }
    })
  })
}

test("the Full inspector bounds attempts and strategy by position, and stale animations cannot overwrite a seek", async () => {
  await temporary(async root => {
    const { path, snapshots } = await generate(root, "full", true)
    const replay = new ReplayController(await readMatch(path))
    const shown: TableView[] = []
    const release = Promise.withResolvers<void>()
    const presenter = new TablePresentation(view => shown.push(view), identity => replay.completePresentation(identity))
    const stop = replay.subscribe(state => {
      if (state.batch) presenter.play(state.batch, () => release.promise)
      else { presenter.cancel(); shown.push(state.table) }
    })
    try {
      replay.stepForward()
      expect(replay.inspectionHistory()).toEqual([])
      expect(replay.inspectStrategies("one").map(entry => entry.version)).toEqual([1])
      expect(replay.inspectDecision(1)).toBeUndefined()
      replay.stepForward()
      expect(replay.getState().decisionId).toBe(2)
      expect(replay.inspectDecision(1)?.finished).toMatchObject({ failure: "cancelled", submitted: null })
      expect(replay.inspectDecision(2)?.sent?.request.promptVersion).toBe(2)
      expect(replay.inspectDecision(3)).toBeUndefined()
      expect(replay.inspectStrategies("one").map(entry => entry.version)).toEqual([1, 2])
      expect(replay.inspectStrategies("two").map(entry => entry.version)).toEqual([1])
      const target = snapshots.length
      replay.seek(target)
      release.resolve()
      await Promise.resolve()
      expect(shown.at(-1)).toEqual(snapshots.at(-1))
      replay.restart()
      expect(shown.at(-1)?.hand).toBeNull()
    } finally { stop(); presenter.cancel(); replay.dispose() }
  })
})

test("the reader rejects malformed fields and inconsistent history at the first offending line", async () => {
  await temporary(async root => {
    const { path } = await generate(root, "full", true)
    const eventsPath = join(path, "events.jsonl")
    const source = await readFile(eventsPath, "utf8")
    const original = source.trimEnd().split("\n").map(line => JSON.parse(line) as MatchRecord)
    async function tamper(type: MatchRecord["type"], mutator: (entry: Record<string, any>) => void) {
      const copy = structuredClone(original)
      const index = copy.findIndex(record => record.type === type)
      mutator(copy[index])
      await writeFile(eventsPath, copy.map(record => JSON.stringify(record)).join("\n") + "\n")
      const open = await readMatch(path)
      expect(open.complete).toBe(false)
      expect(open.records).toEqual(original.slice(0, index))
      expect(open.issues[0]).toContain(`line ${index + 1}`)
    }
    await tamper("blind-posted", row => { row.amount = -1 })
    await tamper("blind-posted", row => { row.seatId = "ghost" })
    await tamper("blind-posted", row => { row.stack += 5 })
    await tamper("hole-cards-dealt", row => { row.hands[0].cards[0] = "15x" })
    await tamper("hole-cards-dealt", row => { row.hands[0].cards[0] = row.hands[1].cards[0] })
    await tamper("hand-started", row => { row.handId = 3 })
    await tamper("board-revealed", row => { row.street = "river"; row.cards = [row.cards[0]] })
    await tamper("decision-sent", row => { row.requestId += 8000 })
    await tamper("decision-sent", row => { row.request.promptVersion = 8000 })
    await tamper("decision-sent", row => { row.request.protocol = "\x1b]52;c;unsafe\x07" })
    await tamper("decision-sent", row => { row.request.input = '{"observation":{"auth":{"Authorization":"unsafe"}}}' })
    await tamper("hand-settled", row => { row.stacks[0].stack++ })
    const legacy = original.map(record => {
      if (record.type !== "decision-requested") return record
      const { street: _street, provider: _provider, promptVersion: _version, ...old } = record
      return old
    })
    await writeFile(eventsPath, legacy.map(record => JSON.stringify(record)).join("\n") + "\n")
    const accepted = await readMatch(path)
    expect(accepted.complete).toBe(true)
    const replay = new ReplayController(accepted)
    replay.seek(2)
    expect(replay.inspectDecision(2)?.started.street).toBe("preflop")
    replay.dispose()
  })
})

test("Public rejects nested private fields, and library listing reads only metadata and tolerates bad neighbors", async () => {
  await temporary(async root => {
    expect(await listMatches(join(root, "missing"))).toEqual([])
    const { path } = await generate(root, "public")
    const events = join(path, "events.jsonl")
    const original = (await readFile(events, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line))
    const firstDeal = original.findIndex(record => record.type === "hole-cards-dealt")
    for (const inject of [(row: any) => { row.hands[0].prompt = "private" }, (row: any) => { row.hands[0].cards[0] = "As" }]) {
      const corrupt = structuredClone(original)
      inject(corrupt[firstDeal])
      await writeFile(events, corrupt.map(record => JSON.stringify(record)).join("\n") + "\n")
      expect((await readMatch(path)).records).toHaveLength(firstDeal)
    }
    const bad = join(root, randomUUID())
    const unsupported = join(root, randomUUID())
    await Promise.all([mkdir(bad), mkdir(unsupported)])
    await Promise.all([
      writeFile(join(bad, "metadata.json"), "{"),
      writeFile(join(unsupported, "metadata.json"), '{"schemaVersion":999}'),
      writeFile(events, "not JSON at all"),
    ])
    const listing = await listMatches(root)
    expect(listing.map(item => item.issue).sort()).toEqual(["invalid", "unsupported", undefined])
    expect(listing.find(item => item.path === path)?.metadata?.completedHands).toBe(3)
  })
})

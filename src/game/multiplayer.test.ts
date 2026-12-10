import { expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig } from "../config"
import { HoldemEngine, type Action, type ActionInput, type MatchOptions, type MatchSnapshot, type Transition } from "../holdem/engine"
import { standardDeck, type Card } from "../holdem/cards"
import type { PlayerAgent } from "./agent"
import { LocalBot } from "./bot"
import { GameController, type GameState, type SeatController } from "./controller"
import { readMatch } from "./match-reader"
import { MatchHistory } from "./match-history"
import { captureMatchSetup, createMatchSeats } from "./match-setup"
import { defaultMemory } from "./memory-settings"
import type { SeatMemory } from "./memory"
import { observePlayer, type PlayerObservation } from "./views"

const ids = ["one", "two", "three", "four", "five", "six"]
const check = { type: "check" } as const
const call = { type: "call" } as const
const fold = { type: "fold" } as const

function engineWith(stacks: readonly number[], options: Omit<MatchOptions, "players"> = {}) {
  return new HoldemEngine({ ...options, players: stacks.map((stack, index) => ({ seatId: ids[index], stack })) })
}

function deckWith(front: readonly Card[]) {
  return [...front, ...standardDeck().filter(card => !front.includes(card))]
}

function accepted(transition: Transition) {
  if (!transition.ok) throw new Error(transition.reason)
  return transition
}

function act(engine: HoldemEngine, action: ActionInput) {
  const { actingSeat, id, actionVersion } = engine.getSnapshot().hand!
  return accepted(engine.submit({ seatId: actingSeat!, handId: id, actionVersion, action }))
}

function seat(agent: PlayerAgent, index: number): SeatController {
  return { seatId: ids[index], type: "agent", name: ids[index], agent, timeoutMs: 1500, memory: defaultMemory }
}

function passive(observation: PlayerObservation): Action {
  return observation.toCall ? call : check
}

function acknowledge(controller: GameController) {
  return controller.subscribe(({ batch }) => {
    if (batch) queueMicrotask(() => controller.completePresentation(batch))
  })
}

async function until(controller: GameController, predicate: (state: GameState) => boolean): Promise<GameState> {
  const deadline = performance.now() + 2500
  let state = controller.getState()
  while (!predicate(state) && performance.now() < deadline) {
    await Bun.sleep(1)
    state = controller.getState()
  }
  if (!predicate(state)) throw new Error(`Wait expired at ${state.phase}, hand ${state.table?.hand?.id}, actor ${state.table?.hand?.actingSeat}`)
  return state
}

for (const count of [2, 3, 4, 5, 6]) {
  test(`${count} independent LocalBots play headless until the engine hand limit`, async () => {
    const engine = engineWith(Array(count).fill(1000), { random: () => 0.41 })
    const seats = ids.slice(0, count).map((_, index) => seat(new LocalBot(() => 0.99), index))
    const controller = new GameController({ seats, createEngine: () => engine, maxHands: 2, actionDelayMs: 0, handDelayMs: 0 })
    const unsubscribe = acknowledge(controller)
    try {
      expect(controller.startMatch()).toBe(true)
      const finished = await until(controller, state => state.phase === "match-ended")
      expect(finished.completedHands).toBe(2)
      expect(finished.result).toEqual(engine.getSnapshot().result)
      expect(finished.result?.rankings).toHaveLength(count)
      const history = controller.getMatchHistory()!
      expect(history.hands.map(hand => hand.participatingSeats)).toEqual([ids.slice(0, count), ids.slice(0, count)])
      expect(history.records.map(row => row.sequence)).toEqual(history.records.map((_, index) => index + 1))
      expect(history.records.at(-1)).toMatchObject({ type: "match-ended", result: { rankings: finished.result?.rankings } })
    } finally {
      unsubscribe()
      controller.exit()
    }
  })
}

test("controller validates the complete seat set and honors an engine-configured cap", async () => {
  const bot = { async decide(observation: PlayerObservation) { return passive(observation) } }
  const seats = ids.map((_, index) => seat({ ...bot }, index))
  expect(() => new GameController({ seats: [seat(bot, 0), seat(bot, 1)], createEngine: () => engineWith([100, 100]) }))
    .toThrow("Create a separate agent for each seat")
  const createEngine = () => engineWith([100, 100, 100], { maxHands: 1 })
  for (const rejected of [[seats[0]], [...seats, seats[0]], [seats[0], seats[0]],
    [{ ...seats[0], type: "human" as const }, { ...seats[1], type: "human" as const }]]) {
    expect(() => new GameController({ seats: rejected, createEngine })).toThrow("two to six distinct seats")
  }
  for (const mismatched of [seats.slice(0, 2), seats.slice(0, 4), [seats[1], seats[2], seats[3]]]) {
    const controller = new GameController({ seats: mismatched, createEngine })
    expect(() => controller.startMatch()).toThrow("Configured seats must match engine seats")
    expect(controller.getState().phase).toBe("ready")
  }
  const controller = new GameController({ seats: [seats[2], seats[0], seats[1]], createEngine, actionDelayMs: 0 })
  const unsubscribe = acknowledge(controller)
  try {
    controller.startMatch()
    expect(await until(controller, state => state.phase === "match-ended")).toMatchObject({ completedHands: 1, maxHands: 1 })
  } finally {
    unsubscribe()
    controller.exit()
  }
})

test("price, effective wager and capped call stay distinct with a short big blind", () => {
  const engine = engineWith([100, 100, 7])
  const first = accepted(engine.startHand()).snapshot
  expect(first.hand).toMatchObject({ streetBet: 10, currentBet: 10, actingBetToMatch: 10, actingCallAmount: 10 })
  expect(observePlayer(first, "one", [])).toMatchObject({
    bigBlindSeat: "three", toCall: 10, pot: 12,
    pots: { current: { unmatched: [{ from: 5, to: 7, amount: 2, eligibleSeats: ["three"] }] } },
  })
  const second = act(engine, fold).snapshot
  expect(second.hand).toMatchObject({ streetBet: 10, currentBet: 7, actingBetToMatch: 7, actingCallAmount: 2 })
  expect(observePlayer(second, "two", [])).toMatchObject({ streetBet: 10, betToMatch: 7, toCall: 2 })
  expect(observePlayer(second, "one", [])).toBeNull()
  expect(observePlayer(second, "three", [])).toBeNull()
  const capped = accepted(engineWith([7, 100, 8]).startHand()).snapshot
  expect(capped.hand).toMatchObject({ streetBet: 10, actingBetToMatch: 10, actingCallAmount: 7 })
})

type Wire = { model: string; messages: { role: string; content: string }[] }
type Prompt = { observation: PlayerObservation; strategyPrompt?: string; memory?: SeatMemory }
type Capture = { body: Wire; input: Prompt; snapshot: MatchSnapshot }

const demoDeck = deckWith([
  "Kd", "Qd", "Jd", "Td", "9d", "As", "Ks", "Qs", "Js", "Ts", "9s", "Ad",
  "6d", "2c", "3c", "4h", "7d", "8c", "8d", "Jc",
])

test("six HTTP profiles get one actual request at a time, with seat-local memory and live pot layers", async () => {
  const cards: Capture[] = []
  let inFlight = 0
  let peak = 0
  const engine = engineWith([15, 34, 80, 210, 210, 210], { deck: demoDeck })
  const mock = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    inFlight++
    peak = Math.max(peak, inFlight)
    try {
      const body = await request.json() as Wire
      const input = JSON.parse(body.messages[1].content) as Prompt
      const { observation } = input
      cards.push({ body, input, snapshot: engine.getSnapshot() })
      await Bun.sleep(1)
      const action = observation.handId !== 1 ? passive(observation)
        : observation.seatId === "four" ? { type: "raise", to: 100 }
        : ["five", "six"].includes(observation.seatId) ? fold : passive(observation)
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: action.type, ...("to" in action ? { to: action.to } : {}) }) } }] })
    } finally { inFlight-- }
  } })
  const directory = await mkdtemp(join(tmpdir(), "aceace-cp2-recording-"))
  try {
    const config = {
      ...defaultConfig,
      models: [{ id: "mock", name: "Mock HTTP", provider: "openai-compatible" as const, baseUrl: mock.url.origin, model: "cp2-mock", timeoutMs: 1500 }],
      players: [{ id: "shared", modelId: "mock", name: "Shared", strategyPrompt: "Use the public action history" }],
    }
    const setup = captureMatchSetup(config, { mode: "spectator", playerIds: Array(6).fill("shared"), maxHands: 3 })
    const seats = createMatchSeats(setup)
    expect(new Set(seats.flatMap(row => row.type === "agent" ? [row.agent] : [])).size).toBe(6)
    const controller = new GameController({ seats, createEngine: () => engine, maxHands: setup.maxHands,
      actionDelayMs: 0, handDelayMs: 0, recording: { mode: "full", directory } })
    const unsubscribe = acknowledge(controller)
    try {
      controller.startMatch()
      const final = await until(controller, state => state.phase === "match-ended")
      expect(peak).toBe(1)
      expect(final).toMatchObject({ completedHands: 3, result: engine.getSnapshot().result,
        recording: { mode: "full" } })
      expect(cards.slice(0, 6).map(row => row.input.observation.seatId)).toEqual(["four", "five", "six", "one", "two", "three"])
      for (const { input, body, snapshot } of cards) {
        const { observation } = input
        const { hand, players } = snapshot
        expect(observation.seatId).toBe(hand?.actingSeat!)
        expect(observation.holeCards).toEqual(players.find(row => row.seatId === observation.seatId)!.holeCards)
        expect(observation.players.every(row => !("holeCards" in row) && !("actedAt" in row))).toBe(true)
        expect(observation.board).toEqual(hand!.board)
        expect(observation.legalActions).toEqual(hand!.legalActions)
        expect(body.messages[0].content).toContain("Pot layers")
        expect(input.strategyPrompt).toBe("Use the public action history")
        expect(body.messages[1].content).not.toMatch(/"deck"|"random"|"requestId"|"decisions"/)
        expect(observation.pots.current.matched.concat(observation.pots.current.unmatched)
          .reduce((sum, layer) => sum + layer.amount, 0)).toBe(observation.pot)
        if (observation.handId === 1) {
          expect(input.memory).toBeUndefined()
          const otherCards = players.filter(row => row.seatId !== observation.seatId).flatMap(row => row.holeCards)
          for (const card of otherCards) expect(body.messages[1].content).not.toContain(JSON.stringify(card))
        } else {
          const memory = input.memory!
          expect(Object.keys(memory.opponentStatsBySeat ?? {})).toHaveLength(5)
          expect(memory.opponentStatsBySeat?.[observation.seatId]).toBeUndefined()
          const firstRequest = cards.find(row => row.input.observation.seatId === observation.seatId)!
          expect(memory.recentHands[0].ownHoleCards).toEqual(firstRequest.input.observation.holeCards)
          expect(memory.recentHands[0].showdown?.some(row => row.seatId === "five" || row.seatId === "six")).toBe(false)
          expect(JSON.stringify(memory).length).toBeLessThanOrEqual(defaultMemory.maxHistoryChars)
        }
      }
      const shortCaller = cards[5].input.observation
      expect(shortCaller).toMatchObject({ seatId: "three", streetBet: 100, betToMatch: 100, toCall: 70, pot: 159,
        pots: {
          current: { unmatched: [{ from: 34, to: 100, amount: 66, eligibleSeats: ["four"] }] },
          ifCall: { matched: [{ from: 0, to: 15 }, { from: 15, to: 34 },
            { from: 34, to: 80, amount: 92, eligibleSeats: ["three", "four"] }],
          unmatched: [{ from: 80, to: 100, amount: 20, eligibleSeats: ["four"] }] },
        },
      })
      const history = controller.getMatchHistory()!
      const first = history.hands[0]
      expect(first).toMatchObject({ smallBlindSeat: "two", bigBlindSeat: "three",
        result: { pot: 209, pots: [{ amount: 60 }, { amount: 57 }, { amount: 92 }] } })
      expect(first.eliminatedSeats.length).toBeGreaterThan(0)
      for (const eliminated of first.eliminatedSeats) {
        expect(cards.some(row => row.input.observation.seatId === eliminated && row.input.observation.handId > 1)).toBe(false)
        expect(controller.inspectionHistory(eliminated).length).toBeGreaterThan(0)
      }
      const action = history.records.find(row => row.type === "action-taken" && row.seatId === "three")
      const attempt = action?.type === "action-taken" && action.requestId !== undefined && controller.inspectDecision(action.requestId)
      expect(attempt && attempt.sent?.request.input).toBe(cards[5].body.messages[1].content)
      await controller.flushRecording()
      const [matchId] = await readdir(directory)
      const saved = await readMatch(join(directory, matchId))
      expect(saved.issues).toEqual([])
      expect(saved.metadata).toMatchObject({ schemaVersion: 2, recordingMode: "full", completedHands: 3 })
      if (process.env.ACEACE_CP2_SAMPLES) {
        const samplePath = process.env.ACEACE_CP2_SAMPLES
        const handTwo = cards.filter(row => row.input.observation.handId === 2)
        const distinct = handTwo.find(row => row.input.observation.seatId !== handTwo[0].input.observation.seatId)!
        await Bun.write(samplePath, JSON.stringify({
          scope: "Mock HTTP application request bodies captured by the headless test",
          sameHandRequests: [cards[0].body, cards[5].body], layeredPotObservation: shortCaller,
          laterHandRequests: [handTwo[0].body, distinct.body],
          opponentStats: handTwo[0].input.memory?.opponentStatsBySeat,
          firstHandSettlement: first, completedHands: final.completedHands,
          finalRanking: final.result?.rankings, peakHTTPRequests: peak,
        }, null, 2))
      }
    } finally {
      unsubscribe()
      controller.exit()
    }
  } finally {
    mock.stop(true)
    await rm(directory, { force: true, recursive: true })
  }
})

for (const keepWatching of [true, false]) {
  test(keepWatching ? "an eliminated human can explicitly watch the surviving seats" : "an eliminated human can end the session after settlement", async () => {
    const deck = deckWith(["As", "Ks", "Qs", "Ad", "Kd", "Qd", "6d", "2c", "3h", "4s", "7d", "8c", "9d", "Jc"])
    const engine = engineWith([7, 150, 150], { deck })
    const computerTurns: PlayerObservation[] = []
    const mock = (index: number) => seat({
      async decide(observation) {
        computerTurns.push(observation)
        return observation.handId === 1 && observation.seatId === "three" && observation.street === "flop" ? fold : passive(observation)
      },
    }, index)
    const seats: SeatController[] = [{ seatId: "one", type: "human", name: "You" }, mock(1), mock(2)]
    const controller = new GameController({ seats, createEngine: () => engine, maxHands: 2, actionDelayMs: 0, handDelayMs: 0 })
    const unsubscribe = acknowledge(controller)
    try {
      controller.startMatch()
      const { matchId, table } = await until(controller, state => state.phase === "player")
      const turn = { seatId: "one", handId: table!.hand!.id, actionVersion: table!.hand!.actionVersion, matchId }
      expect(controller.canInspect()).toBe(false)
      expect(controller.submitPlayer(turn, call)).toBe(true)
      expect(controller.submitPlayer(turn, call)).toBe(false)
      const awaiting = await until(controller, state => state.phase === "human-eliminated")
      const before = controller.getMatchHistory()!
      expect(before.hands[0].eliminatedSeats).toEqual(["one"])
      expect(awaiting).toMatchObject({ completedHands: 1, playback: "manual", result: null, viewpoint: { kind: "player", seatId: "one" } })
      expect(awaiting.table?.players[0]).toMatchObject({ status: "eliminated", stack: 0 })
      expect(controller.openInspector()).toBe(false)
      expect(controller.resume()).toBe(false)
      expect(controller.nextHand()).toBe(false)
      if (!keepWatching) {
        expect(controller.endAfterElimination()).toBe(true)
        expect(controller.getState()).toMatchObject({ phase: "ready", result: null })
        expect(controller.getMatchHistory()?.records.at(-1)).toMatchObject({ type: "match-abandoned", result: { kind: "abandoned" } })
        return
      }
      expect(controller.continueWatching()).toBe(true)
      expect(controller.getState()).toMatchObject({ matchId, playback: "paused", viewpoint: { kind: "spectator" } })
      expect(controller.getMatchHistory()).toEqual(before)
      expect(controller.openInspector()).toBe(true)
      expect(controller.step()).toBe(true)
      const second = await until(controller, state => state.phase === "agent" && state.playback === "paused")
      expect(second.table?.hand).toMatchObject({ id: 2, dealerSeat: "three", actingSeat: "three" })
      expect(engine.getSnapshot().hand).toMatchObject({ participatingSeats: ["two", "three"], bigBlindSeat: "two" })
      expect(controller.resume()).toBe(true)
      expect(await until(controller, state => state.phase === "match-ended")).toMatchObject({ matchId, completedHands: 2 })
      expect(computerTurns.filter(row => row.handId === 2).every(row =>
        row.players[0].status === "eliminated" && !row.contendingSeats.includes("one") &&
        row.memory?.opponentStatsBySeat?.one.handsPlayed === 1 &&
        row.memory.opponentStatsBySeat.one.eliminated === true)).toBe(true)
    } finally {
      unsubscribe()
      controller.exit()
    }
  })
}

test("mixed LocalBot and HTTP seats isolate strategy changes and ignore a cancelled request's late response", async () => {
  const inputs: Prompt[] = []
  let releaseFirst = () => {}
  const holdFirst = new Promise<void>(resolve => { releaseFirst = resolve })
  const mock = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const body = await request.json() as Wire
    const input = JSON.parse(body.messages[1].content) as Prompt
    inputs.push(input)
    const first = inputs.length === 1
    if (first) await holdFirst
    const action = first ? fold : passive(input.observation)
    return Response.json({ choices: [{ message: { content: JSON.stringify({ action: action.type }) } }] })
  } })
  const setup = captureMatchSetup({
    ...defaultConfig,
    models: [{ id: "mock", name: "Mock", provider: "openai-compatible", baseUrl: mock.url.origin, model: "shared", timeoutMs: 1500 }],
    players: [{ id: "shared", name: "Shared", modelId: "mock", strategyPrompt: "Baseline" }],
  }, { mode: "spectator", playerIds: ["shared", "shared", "local-bot"], maxHands: 2 })
  const seats = createMatchSeats(setup)
  seats[2] = seat(new LocalBot(() => 0.99), 2)
  const directory = await mkdtemp(join(tmpdir(), "aceace-cp4-mixed-"))
  const controller = new GameController({ seats, createEngine: () => engineWith([100, 100, 100], { deck: demoDeck }),
    maxHands: setup.maxHands, actionDelayMs: 0, handDelayMs: 0, recording: { mode: "public", directory } })
  const unsubscribe = acknowledge(controller)
  try {
    controller.startMatch()
    await until(controller, () => inputs.length === 1)
    const previous = controller.getDecisionWait()!
    expect(previous.seatId).toBe("one")
    expect(controller.openInspector()).toBe(true)
    expect(controller.inspectDecision(previous.requestId)?.finished).toMatchObject({ failure: "cancelled", submitted: null })
    expect(controller.updateStrategy("one", "Prefer value bets")?.version).toBe(2)
    expect(controller.inspectStrategies("two").map(row => row.prompt)).toEqual(["Baseline"])
    expect(controller.step()).toBe(true)
    expect(controller.step()).toBe(false)
    await until(controller, state => state.playback === "paused" && state.table?.hand?.actingSeat === "two")
    const second = controller.inspectionHistory("one").at(-1)!
    expect(second.requestId).not.toBe(previous.requestId)
    expect(controller.inspectDecision(second.requestId)?.sent?.request.promptVersion).toBe(2)
    expect(inputs.slice(0, 2).map(row => row.strategyPrompt)).toEqual(["Baseline", "Prefer value bets"])
    releaseFirst()
    expect(controller.step()).toBe(true)
    await until(controller, state => inputs.length === 3 && state.playback === "paused")
    expect(inputs[2].observation.seatId).toBe("two")
    expect(inputs[2].strategyPrompt).toBe("Baseline")
    expect(controller.restoreStrategy("one", 1)?.version).toBe(3)
    const history = controller.getMatchHistory()!
    expect(history.records.filter(row => row.type === "action-taken")).toHaveLength(2)
    expect(history.records.some(row => row.type === "action-taken" && row.requestId === previous.requestId)).toBe(false)
    expect(controller.resume()).toBe(true)
    const final = await until(controller, state => state.phase === "match-ended")
    expect(final).toMatchObject({ completedHands: 2, recording: { mode: "public" } })
    expect(inputs.some(row => row.observation.handId === 2 && row.memory?.completedHands === 1)).toBe(true)
    expect(controller.inspectionHistory("three").length).toBeGreaterThan(0)
  } finally {
    releaseFirst()
    unsubscribe()
    controller.exit()
    await controller.flushRecording()
    await rm(directory, { force: true, recursive: true })
    mock.stop(true)
  }
})

function historyFor(engine: HoldemEngine) {
  const initial = engine.getSnapshot()
  return new MatchHistory(initial, initial.players.map(({ seatId: id }) => ({ seatId: id, name: id, type: "agent" })), engine.maxHands)
}

test("raise opportunities survive intervening calls and only tabled players count as showing down", () => {
  const engine = engineWith([100, 100, 8, 100, 100, 100], { deck: demoDeck })
  const history = historyFor(engine)
  history.accept(accepted(engine.startHand()))
  for (const action of [{ type: "raise", to: 30 }, call, call, fold, call] as const) history.accept(act(engine, action))
  while (engine.getSnapshot().hand?.actingSeat) history.accept(act(engine, check))
  const memory = history.memoryFor("four", defaultMemory)!
  expect(memory.opponentStatsBySeat).toMatchObject({
    one: { vpip: { count: 0, opportunities: 1 }, pfr: { count: 0, opportunities: 1 }, foldToRaise: { count: 1, opportunities: 1 }, showdownCount: 0 },
    three: { vpip: { count: 0, opportunities: 1 }, showdownCount: 1, allInCount: 1 },
    five: { vpip: { count: 1, opportunities: 1 }, foldToRaise: { count: 0, opportunities: 1 }, showdownCount: 1 },
    six: { vpip: { count: 1, opportunities: 1 }, foldToRaise: { count: 0, opportunities: 1 }, showdownCount: 1 },
  })
  expect(memory.opponentStatsBySeat?.three.foldToRaise).toBeUndefined()
  expect(memory.recentHands[0].showdown?.map(row => row.seatId)).not.toContain("one")
  expect(historyFor(engineWith(Array(6).fill(100))).memoryFor("four", defaultMemory)).toBeUndefined()
})

test("120 six-seat hands retain one bounded history and cumulative statistics outside that window", () => {
  const engine = engineWith(Array(6).fill(50_000), { deck: demoDeck })
  const history = historyFor(engine)
  for (let hand = 1; hand <= 120; hand++) {
    history.accept(accepted(engine.startHand()))
    history.accept(act(engine, { type: "raise", to: 20 }))
    while (engine.getSnapshot().hand?.actingSeat) history.accept(act(engine, fold))
    const memory = history.memoryFor("six", defaultMemory)!
    expect(JSON.stringify(memory).length).toBeLessThanOrEqual(8000)
    expect(memory.recentHands.length).toBeLessThanOrEqual(5)
    expect(memory.recentHands.at(-1)?.handId).toBe(hand)
  }
  const memory = history.memoryFor("six", defaultMemory)!
  expect(memory).toMatchObject({ completedHands: 120, omittedHands: 115 })
  expect(memory.recentHands.map(row => row.handId)).toEqual([116, 117, 118, 119, 120])
  expect(Object.values(memory.opponentStatsBySeat ?? {})).toHaveLength(5)
  for (const row of Object.values(memory.opponentStatsBySeat ?? {})) {
    expect(row).toMatchObject({ handsPlayed: 120, pfr: { count: 20, opportunities: 120 }, foldToRaise: { count: 100, opportunities: 100 } })
  }
  const limited = history.memoryFor("six", { ...defaultMemory, maxHistoryChars: 128 })!
  expect(limited.omittedOpponentStats).toBe(5)
  expect(JSON.stringify(limited).length).toBeLessThanOrEqual(128)
  expect(history.memoryFor("six", { ...defaultMemory, enabled: false })).toBeUndefined()
})

test("a paused live Inspector keeps eliminated AI attempts and versions readable but blocks new strategies", async () => {
  const engine = engineWith([7, 150, 150], {
    deck: deckWith(["As", "Ks", "Qs", "Ad", "Kd", "Qd", "6d", "2c", "3h", "4s", "7d", "8c", "9d", "Jc"]),
  })
  const seats = ids.slice(0, 3).map((id, index) => seat({
    modelInfo: { provider: "openai-compatible", model: id, strategyPrompt: `Original ${id}` },
    async decide(observation) { return id === "three" && observation.street === "flop" ? fold : passive(observation) },
  }, index))
  const controller = new GameController({ seats, createEngine: () => engine, handDelayMs: 3000, actionDelayMs: 0 })
  const unsubscribe = acknowledge(controller)
  try {
    controller.startMatch()
    await until(controller, state => state.phase === "between-hands")
    expect(controller.openInspector()).toBe(true)
    expect(controller.getState().table?.players[0].status).toBe("eliminated")
    expect(controller.inspectionHistory("one")).toHaveLength(1)
    expect(controller.inspectStrategies("one").map(version => version.prompt)).toEqual(["Original one"])
    expect(controller.updateStrategy("one", "Invalid edit")).toBeUndefined()
    expect(controller.updateStrategy("two", "Valid while paused")?.version).toBe(2)
  } finally {
    unsubscribe()
    controller.exit()
  }
})

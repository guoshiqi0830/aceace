import { expect, test } from "bun:test"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine, type ActionInput } from "../holdem/engine"
import { defaultConfig, type GameConfig } from "../config"
import { GameController } from "./controller"
import { MatchHistory } from "./match-history"
import { captureMatchSetup, createMatchSeats } from "./match-setup"
import { defaultMemory } from "./memory-settings"
import { buildPokerPrompt } from "./model-action"
import { observePlayer, type PlayerObservation } from "./views"

const deckFront: Card[] = ["Kh", "As", "Kd", "Ad", "6c", "2s", "3d", "4h", "8c", "9s", "Tc", "Jd"]
const seats = [
  { seatId: "one", name: "One", type: "agent" },
  { seatId: "two", name: "Two", type: "agent" },
] as const

function engine(stack = 1000) {
  return new HoldemEngine({
    players: [{ seatId: "one", stack }, { seatId: "two", stack }],
    deck: [...deckFront, ...standardDeck().filter(card => !deckFront.includes(card))],
  })
}

function submit(game: HoldemEngine, action: ActionInput) {
  const hand = game.getSnapshot().hand!
  const transition = game.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat!, action })
  if (!transition.ok) throw new Error(transition.reason)
  return transition
}

function historyFixture(stack = 1000) {
  const game = engine(stack)
  const history = new MatchHistory(game.getSnapshot(), seats, null)
  return {
    game, history,
    start() {
      const started = game.startHand()
      if (!started.ok) throw new Error(started.reason)
      history.accept(started, null)
    },
    play(action: ActionInput) { history.accept(submit(game, action), null) },
  }
}

test("120 settled hands keep a bounded recent suffix and aggregate older public actions", () => {
  const { game, history, start, play } = historyFixture(5000)
  expect(history.memoryFor("one", defaultMemory)).toBeUndefined()
  for (let hand = 1; hand <= 120; hand++) {
    start()
    if (hand % 2 === 1) {
      play({ type: "raise", to: 20 })
      play({ type: "raise", to: 30 })
      play({ type: "raise", to: 40 })
      play({ type: "fold" })
    } else {
      play({ type: "call" })
      while (game.getSnapshot().hand?.actingSeat) play({ type: "check" })
    }
    const settings = { ...defaultMemory, maxHistoryChars: 1750 }
    const memory = history.memoryFor("one", settings)!
    expect(memory.completedHands).toBe(hand)
    expect(memory.recentHands.at(-1)?.handId).toBe(hand)
    expect(memory.recentHands.length).toBeLessThanOrEqual(settings.recentHands)
    expect(memory.recentHands.map(row => row.handId)).toEqual(
      Array.from({ length: memory.recentHands.length }, (_, index) => memory.omittedHands + index + 1),
    )
    expect(JSON.stringify(memory).length).toBeLessThanOrEqual(settings.maxHistoryChars)
    expect(JSON.parse(JSON.stringify(memory))).toEqual(memory)
  }

  const memory = history.memoryFor("one", { ...defaultMemory, maxHistoryChars: 1750 })!
  expect(memory.omittedHands).toBeGreaterThan(110)
  expect(memory.opponentStats).toMatchObject({
    seatId: "two", handsPlayed: 120, vpip: { count: 120, opportunities: 120 },
    pfr: { count: 60, opportunities: 120 }, foldToRaise: { count: 60, opportunities: 120 },
    showdownCount: 60, allInCount: 0,
  })
  const statsOnly = history.memoryFor("one", { ...defaultMemory, recentHands: 0 })!
  expect(statsOnly).toMatchObject({ recentHands: [], omittedHands: 120, opponentStats: memory.opponentStats })
  expect(history.memoryFor("one", { ...defaultMemory, enabled: false })).toBeUndefined()
  expect(history.memoryFor("one", { ...defaultMemory, opponentStats: false })).not.toHaveProperty("opponentStats")

  start()
  const snapshot = game.getSnapshot()
  const observation = observePlayer(snapshot, snapshot.hand!.actingSeat!, [])!
  const limited = history.memoryFor("one", { ...defaultMemory, maxHistoryChars: 128 })!
  expect(JSON.stringify(limited).length).toBeLessThanOrEqual(128)
  expect(limited).toMatchObject({ recentHands: [], omittedHands: 120 })
  const framed = JSON.parse(buildPokerPrompt({ ...observation, memory: limited }).input)
  expect(framed.observation.holeCards).toEqual(observation.holeCards)
  expect(framed.observation.legalActions).toEqual(observation.legalActions)
  expect(framed.observation.history).toEqual(observation.history)
})

test("a blind alone is not VPIP and an all-in runout counts only observed samples", () => {
  const { history, start, play } = historyFixture()
  start()
  play({ type: "fold" })
  expect(history.memoryFor("one", defaultMemory)!.opponentStats).toEqual({
    seatId: "two", handsPlayed: 1, vpip: { count: 0, opportunities: 1 }, pfr: { count: 0, opportunities: 1 },
    showdownCount: 0, allInCount: 0,
  })
  start()
  play({ type: "all-in" })
  play({ type: "call" })
  expect(history.memoryFor("one", defaultMemory)?.opponentStats).toMatchObject({
    handsPlayed: 2, showdownCount: 1, allInCount: 1, pfr: { count: 1, opportunities: 2 },
  })
  expect(history.memoryFor("two", defaultMemory)?.opponentStats?.foldToRaise).toEqual({ count: 0, opportunities: 1 })
})

type Sent = { readonly strategyPrompt?: string; readonly memory?: PlayerObservation["memory"]; readonly observation: PlayerObservation }
const watch = { mode: "spectator", firstPlayer: "shared-profile", secondPlayer: "shared-profile", maxHands: 3 } as const

test("the same profile dispatches separate seat histories to the real HTTP adapter and Off preserves the prior payload", async () => {
  const sent: Sent[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, async fetch(request) {
      const body = await request.json() as { messages: { content: string }[] }
      const input = JSON.parse(body.messages[1].content) as Sent
      sent.push(input)
      const { handId, legalActions, history } = input.observation
      const type = handId !== 2 && history.length ? "fold" : legalActions.some(action => action.type === "call") ? "call" : "check"
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: type }), reasoning_content: "PRIVATE_MODEL_REASON" } }] })
    },
  })

  async function run(enabled: boolean) {
    sent.length = 0
    const profile = { id: "shared-profile", name: "Shared", modelId: "shared",
      strategyPrompt: "Pay attention to public behavior.", memory: { ...defaultMemory, enabled } }
    const config: GameConfig = { ...defaultConfig, players: [profile],
      models: [{ id: "shared", name: "Fixture", model: "mock-poker", provider: "openai-compatible", baseUrl: server.url.href, timeoutMs: 3000 }] }
    const setup = captureMatchSetup(config, watch)
    profile.memory.enabled = !enabled
    const controller = new GameController({ seats: createMatchSeats(setup), maxHands: 3, createEngine: engine,
      actionDelayMs: 0, handDelayMs: 0 })
    const completed = Promise.withResolvers<void>()
    const unsubscribe = controller.subscribe(state => {
      if (state.batch) controller.completePresentation(state.batch)
      if (state.phase === "match-ended") completed.resolve()
    })
    const timer = setTimeout(() => completed.reject(new Error("Fixture did not finish")), 4000)
    try {
      controller.startMatch()
      await completed.promise
      expect(JSON.stringify(controller.getMatchHistory())).toContain("PRIVATE_MODEL_REASON")
      expect(JSON.stringify(sent)).not.toContain("PRIVATE_MODEL_REASON")
      return { history: controller.getMatchHistory()!, requests: structuredClone(sent) }
    } finally {
      clearTimeout(timer)
      unsubscribe()
      controller.exit()
    }
  }

  try {
    const on = await run(true)
    const off = await run(false)
    const secondHand = on.requests.filter(request => request.observation.handId === 2 && request.observation.street === "preflop")
    expect(secondHand.map(request => request.observation.seatId)).toEqual(["two", "one"])
    expect(secondHand.map(request => request.memory?.recentHands[0].ownHoleCards)).toEqual([["Kh", "Kd"], ["As", "Ad"]])
    for (const request of secondHand) {
      const seat = request.observation.seatId
      expect(request.memory!.completedHands).toBe(1)
      expect(request.memory!.recentHands[0]).toMatchObject({ handId: 1, result: { reason: "fold" },
        actions: { preflop: [{ action: { type: "call" } }, { action: { type: "fold" } }] } })
      expect(request.memory!.recentHands[0]).not.toHaveProperty("showdown")
      expect(JSON.stringify(request.memory)).not.toMatch(seat === "one" ? /Kh|Kd/ : /As|Ad/)
    }
    const later = on.requests.find(({ observation }) => observation.handId === 3)!
    expect(later.memory?.recentHands.map(hand => hand.handId)).toEqual([1, 2])
    expect(later.memory?.recentHands[1].showdown).toHaveLength(2)
    expect(later.memory?.recentHands[1].board).toHaveLength(5)
    expect(on.requests.filter(request => request.observation.handId === 1).every(request => request.memory === undefined)).toBe(true)
    expect(off.requests.every(request => request.memory === undefined)).toBe(true)
    expect(off.requests.map(item => item.observation)).toEqual(on.requests.map(item => item.observation))
    expect(off.history.matchId).not.toBe(on.history.matchId)
    expect(JSON.stringify(on.requests)).not.toMatch(/PRIVATE_MODEL_REASON|random|deck|Authorization/)
  } finally {
    server.stop(true)
  }
}, 6000)

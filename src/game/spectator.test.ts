import { expect, test } from "bun:test"
import { HoldemEngine, type Action } from "../holdem/engine"
import { standardDeck, type Card } from "../holdem/cards"
import { AgentError, type PlayerAgent } from "./agent"
import { LocalBot } from "./bot"
import { GameController, type GameClock } from "./controller"
import { applyVisibleEvent, latestVisibleDecision, TablePresentation } from "./presentation"
import type { PlayerObservation } from "./views"

class Clock implements GameClock {
  time = 0
  jobs = new Map<object, { at: number; run: () => void }>()
  now() { return this.time }
  after(ms: number, run: () => void) {
    const token = {}
    this.jobs.set(token, { at: this.time + ms, run })
    return () => { this.jobs.delete(token) }
  }
  tick(ms: number) {
    const target = this.time + ms
    for (;;) {
      const next = [...this.jobs].filter(([, { at }]) => at <= target).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      this.time = next[1].at
      this.jobs.delete(next[0])
      next[1].run()
    }
    this.time = target
  }
}

class DeferredAgent implements PlayerAgent {
  calls: { observation: PlayerObservation; signal: AbortSignal; reply: (action: Action) => void }[] = []
  decide(observation: PlayerObservation, signal: AbortSignal): Promise<Action> {
    return new Promise((reply) => this.calls.push({ observation, signal, reply }))
  }
}

function game(first: PlayerAgent, second: PlayerAgent, maxHands: number | null = null) {
  const clock = new Clock()
  const top: Card[] = ["Kh", "As", "Kd", "Ad"]
  const controller = new GameController({
    clock, maxHands, actionDelayMs: 5, handDelayMs: 10,
    seats: [
      { seatId: "one", name: "One", type: "agent", agent: first, timeoutMs: 20, modelId: "first" },
      { seatId: "two", name: "Two", type: "agent", agent: second, timeoutMs: 40, modelId: "second" },
    ],
    createEngine: () => new HoldemEngine({ players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }], deck: [...top, ...standardDeck().filter(card => !top.includes(card))] }),
  })
  return { controller, clock }
}

function present(controller: GameController) {
  expect(controller.completePresentation(controller.getState().batch!)).toBe(true)
}

test("two LocalBots play continuously, then stop after the settled hand limit", async () => {
  const { controller, clock } = game(new LocalBot(() => 0.99), new LocalBot(() => 0.99), 3)
  controller.startMatch()
  for (let i = 0; i < 40 && controller.getState().phase !== "match-ended"; i++) {
    if (controller.getState().batch) present(controller)
    clock.tick(10)
    await Promise.resolve()
  }
  expect(controller.getState()).toMatchObject({ phase: "match-ended", completedHands: 3, endReason: "hand-limit", viewpoint: { kind: "spectator" } })
  expect(controller.getState().table?.hand).toMatchObject({ id: 3, pot: 0, result: { reason: "showdown" } })
  expect(clock.jobs.size).toBe(0)
  expect(controller.step()).toBe(false)
  expect(controller.nextHand()).toBe(false)
  const { matchId, records, hands } = controller.getMatchHistory()!
  expect(records.map(event => event.sequence)).toEqual(records.map((_, index) => index + 1))
  expect(records.every(event => event.matchId === matchId)).toBe(true)
  expect(records.filter(event => event.type === "hand-started").map(event => event.handId)).toEqual([1, 2, 3])
  expect(hands.map(hand => hand.handId)).toEqual([1, 2, 3])
  expect(hands[1].startingStacks).toEqual(hands[0].finalStacks)
  expect(hands[2].net.reduce((sum, seat) => sum + seat.amount, 0)).toBe(0)
  expect(records.at(-1)).toMatchObject({ type: "match-ended", reason: "hand-limit", stacks: hands[2].finalStacks })
  expect(hands[0].actions.flop.length).toBeGreaterThan(0)
  expect(hands[0].showdown).toHaveLength(2)
})

test("spectators receive no hidden cards and each agent sees only its turn and own hand", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second, 1)
  controller.startMatch()
  const state = controller.getState()
  expect(state.table?.players.map(player => player.cards)).toEqual([[null, null], [null, null]])
  expect(JSON.stringify(state.batch)).not.toMatch(/Kh|Kd|As|Ad/)
  present(controller)
  clock.tick(5)
  expect(first.calls[0].observation.holeCards).toEqual(["As", "Ad"])
  expect(JSON.stringify(first.calls[0].observation)).not.toMatch(/Kh|Kd/)
  expect(second.calls).toHaveLength(0)
  first.calls[0].reply({ type: "call" })
  await Promise.resolve()
  clock.tick(5)
  expect(second.calls).toHaveLength(0)
  present(controller)
  clock.tick(5)
  expect(second.calls[0].observation.holeCards).toEqual(["Kh", "Kd"])
  expect(JSON.stringify(second.calls[0].observation)).not.toMatch(/As|Ad/)
  second.calls[0].reply({ type: "fold" })
  await Promise.resolve()
  present(controller)
  expect(controller.getState()).toMatchObject({ endReason: "hand-limit", completedHands: 1, phase: "match-ended" })
  expect(controller.getState().table?.players.map(player => player.cards)).toEqual([[null, null], [null, null]])
  expect(controller.getState().decisions.at(-1)).toMatchObject({ source: "agent", action: { type: "fold" } })
})

test("pause, resume and confirmation invalidate ignored cancellation and never share requests", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second)
  controller.startMatch()
  present(controller)
  clock.tick(5)
  expect(controller.pause()).toBe(true)
  expect(first.calls[0].signal.aborted).toBe(true)
  expect(clock.jobs.size).toBe(0)
  first.calls[0].reply({ type: "fold" })
  await Promise.resolve()
  expect(controller.getState().table?.history).toEqual([])
  expect(controller.getState().decisions[0]).toMatchObject({ failure: "cancelled", action: null })
  expect(controller.getMatchHistory()!.records.filter(event => event.type === "decision-finished")).toMatchObject([
    { requestId: 1, failure: "cancelled", candidate: null, submitted: null, fallback: false },
  ])
  expect(controller.getMatchHistory()!.records.some(event => event.type === "action-taken")).toBe(false)
  expect(controller.resume()).toBe(true)
  clock.tick(5)
  expect(first.calls).toHaveLength(2)
  controller.requestLobby()
  expect(first.calls[1].signal.aborted).toBe(true)
  clock.tick(100)
  expect(first.calls).toHaveLength(2)
  expect(controller.step()).toBe(false)
  first.calls[1].reply({ type: "call" })
  await Promise.resolve()
  expect(controller.getState().table?.history).toEqual([])
  controller.dismissLobby()
  clock.tick(5)
  expect(first.calls).toHaveLength(3)
  controller.leaveMatch()
  const abandoned = controller.getMatchHistory()!
  expect(abandoned.records.at(-1)).toMatchObject({ type: "match-abandoned", handId: 1 })
  controller.startMatch()
  expect(controller.getMatchHistory()?.matchId).not.toBe(abandoned.matchId)
  present(controller)
  first.calls[2].reply({ type: "fold" })
  await Promise.resolve()
  expect(controller.getState().table?.history).toEqual([])
  controller.exit()
  expect(clock.jobs.size).toBe(0)
})

test("a single step executes one action or starts one hand, including all-in runout", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second)
  controller.startMatch()
  controller.pause()
  present(controller)
  expect(controller.step()).toBe(true)
  expect(controller.step()).toBe(false)
  first.calls[0].reply({ type: "fold" })
  await Promise.resolve()
  present(controller)
  expect(controller.getState()).toMatchObject({ playback: "paused", phase: "between-hands", completedHands: 1 })
  expect(controller.step()).toBe(true)
  present(controller)
  expect(controller.getState()).toMatchObject({ playback: "paused", table: { hand: { id: 2 } } })
  expect(second.calls).toHaveLength(0)
  expect(controller.step()).toBe(true)
  second.calls[0].reply({ type: "raise", to: 1005 })
  await Promise.resolve()
  present(controller)
  expect(controller.step()).toBe(true)
  first.calls[1].reply({ type: "call" })
  await Promise.resolve()
  const batch = controller.getState().batch!
  expect(batch.events.map(({ type }) => type)).toContain("hole-cards-revealed")
  expect(batch.events.filter(({ type }) => type === "board-revealed")).toHaveLength(3)
  present(controller)
  clock.tick(1000)
  expect(controller.getState()).toMatchObject({ playback: "paused", completedHands: 2, table: { hand: { id: 2 } } })
})

test("a small viewport cancels the request and enlargement requires explicit resume", async () => {
  const first = new DeferredAgent()
  const { controller, clock } = game(first, new DeferredAgent())
  controller.startMatch()
  present(controller)
  clock.tick(5)
  const hand = controller.getState().table?.hand
  controller.setViewportAvailable(false)
  expect(first.calls[0].signal.aborted).toBe(true)
  expect(controller.getDecisionWait()).toBeNull()
  expect(controller.getState()).toMatchObject({ playback: "paused", thinking: false })
  expect(controller.resume()).toBe(false)
  expect(controller.step()).toBe(false)
  first.calls[0].reply({ type: "fold" })
  await Promise.resolve()
  expect(controller.getState().table?.hand).toEqual(hand)
  controller.setViewportAvailable(true)
  clock.tick(100)
  expect(first.calls).toHaveLength(1)
  expect(controller.resume()).toBe(true)
  expect(controller.resume()).toBe(false)
  clock.tick(5)
  expect(first.calls).toHaveLength(2)
  expect(first.calls[1].observation).toEqual(first.calls[0].observation)
  controller.exit()
})

test("waiting time describes only the active request and ends when it completes or is cancelled", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second)
  controller.startMatch()
  expect(controller.getDecisionWait()).toBeNull()
  present(controller)
  clock.tick(5)
  const wait = controller.getDecisionWait()
  expect(wait).toMatchObject({ seatId: "one", elapsedMs: 0, timeoutMs: 20 })
  clock.tick(11)
  expect(controller.getDecisionWait()).toEqual({ ...wait!, elapsedMs: 11 })
  first.calls[0].reply({ type: "call" })
  await Promise.resolve()
  expect(controller.getDecisionWait()).toBeNull()
  present(controller)
  clock.tick(5)
  expect(controller.getDecisionWait()).toMatchObject({ seatId: "two", elapsedMs: 0, timeoutMs: 40 })
  controller.pause()
  expect(controller.getDecisionWait()).toBeNull()
  clock.tick(100)
  expect(clock.jobs.size).toBe(0)
})

test("shrinking during confirmation cancels autoplay even after the dialog closes", () => {
  const first = new DeferredAgent()
  const { controller, clock } = game(first, new DeferredAgent())
  controller.startMatch()
  present(controller)
  controller.requestLobby()
  controller.setViewportAvailable(false)
  controller.setViewportAvailable(true)
  controller.dismissLobby()
  clock.tick(100)
  expect(controller.getState()).toMatchObject({ playback: "paused", confirmLobby: false })
  expect(first.calls).toHaveLength(0)
})

test("per-seat deadlines cover an agent that never returns and reject late results", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second)
  controller.startMatch()
  present(controller)
  clock.tick(5)
  first.calls[0].reply({ type: "call" })
  await Promise.resolve()
  present(controller)
  clock.tick(5 + 39)
  expect(controller.getState().thinking).toBe(true)
  clock.tick(1)
  expect(second.calls[0].signal.aborted).toBe(true)
  expect(controller.getState().decisions.at(-1)).toMatchObject({ failure: "timeout", source: "fallback", elapsedMs: 40, action: { type: "check" } })
  expect(controller.getState().decisions.at(-1)?.usage).toBeUndefined()
  second.calls[0].reply({ type: "fold" })
  await Promise.resolve()
  expect(controller.getState().table?.history).toHaveLength(2)
  expect(clock.jobs.size).toBe(0)

  controller.leaveMatch()
  controller.startMatch()
  present(controller)
  clock.tick(25)
  expect(controller.getState().decisions.at(-1)).toMatchObject({ failure: "timeout", action: { type: "fold" } })
  controller.exit()
  expect(clock.jobs.size).toBe(0)
})

test.each([
  [() => Promise.reject(new AgentError("parse-error")), "parse-error"],
  [() => { throw new Error("private provider details") }, "provider-error"],
  [() => Promise.resolve({ type: "raise", to: 3 } as const), "illegal-action"],
] as const)("records one fallback when the decision fails (%p)", async (decide, failure) => {
  const { controller, clock } = game({ decide }, new DeferredAgent())
  controller.startMatch()
  present(controller)
  clock.tick(5)
  await Promise.resolve()
  expect(controller.getState().decisions).toHaveLength(1)
  expect(controller.getState().decisions[0]).toMatchObject({ failure, source: "fallback", action: { type: "fold" } })
  const committed = controller.getMatchHistory()!.records.filter(event => event.type === "action-taken")
  expect(committed).toMatchObject([{ requestId: 1, handId: 1, action: { type: "fold" } }])
  expect(controller.getMatchHistory()!.records.filter(event => event.type === "decision-finished")).toMatchObject([
    { requestId: 1, failure, fallback: true, actionVersion: committed[0].actionVersion,
      candidate: failure === "illegal-action" ? { type: "raise", to: 3 } : null, submitted: { type: "fold" } },
  ])
  expect(JSON.stringify(controller.getState())).not.toContain("private provider details")
  clock.tick(100)
  expect(controller.getState().table?.history).toHaveLength(1)
})

test("animation failures recover to the committed view and acknowledge only once", async () => {
  const { controller, clock } = game(new DeferredAgent(), new DeferredAgent())
  controller.startMatch()
  const batch = controller.getState().batch!
  const recorded = controller.getMatchHistory()
  const frames = [batch.before]
  const completions: number[] = []
  const presentation = new TablePresentation(view => frames.push(view), identity => {
    completions.push(identity.batchId)
    controller.completePresentation(identity)
  })
  presentation.play(batch, (event) => event.type === "hole-cards-dealt" ? Promise.reject(new Error("interrupted")) : undefined)
  expect(frames.at(-1)?.hand?.pot).toBe(15)
  expect(frames.at(-1)?.players.map(({ stack, streetContribution, cards }) => ({ stack, streetContribution, cards }))).toEqual([
    { stack: 995, streetContribution: 5, cards: [] }, { stack: 990, streetContribution: 10, cards: [] },
  ])
  await Promise.resolve()
  presentation.skip()
  expect(frames.at(-1)).toEqual(batch.after)
  expect(completions).toEqual([batch.batchId])
  expect(controller.getMatchHistory()).toEqual(recorded)
  expect(clock.jobs.size).toBe(1)
  controller.exit()
})

test("fold animation frames retain the pot until the refund and award actually apply", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second, 1)
  controller.startMatch()
  present(controller)
  clock.tick(5)
  first.calls[0].reply({ type: "raise", to: 60 })
  await Promise.resolve()
  present(controller)
  clock.tick(5)
  second.calls[0].reply({ type: "fold" })
  await Promise.resolve()
  const batch = controller.getState().batch!
  expect(batch.events.map(({ type }) => type)).toEqual(["action-taken", "uncalled-returned", "hand-settled", "match-ended"])
  const folded = applyVisibleEvent(batch.before, batch.events[0])
  expect(folded.hand?.pot).toBe(70)
  expect(folded.history.at(-1)).toMatchObject({ action: { type: "fold" }, seatId: "two" })
  const refunded = applyVisibleEvent(folded, batch.events[1])
  expect(refunded.hand?.pot).toBe(20)
  expect(refunded.players.map(({ stack, streetContribution }) => [stack, streetContribution])).toEqual([[990, 10], [990, 10]])
  const finished = applyVisibleEvent(refunded, batch.events[2])
  expect(finished.players.map(({ stack, cards }) => [stack, cards])).toEqual([[1010, [null, null]], [990, [null, null]]])
  expect(applyVisibleEvent(finished, batch.events[3])).toEqual(batch.after)
  controller.exit()
})

test("a fallback replaces the displayed model decision only when its action becomes visible", async () => {
  const first = new DeferredAgent()
  const second = new DeferredAgent()
  const { controller, clock } = game(first, second)
  controller.startMatch()
  present(controller)
  clock.tick(5)
  first.calls[0].reply({ type: "call" })
  await Promise.resolve()
  present(controller)
  clock.tick(5)
  second.calls[0].reply({ type: "raise", to: 3 })
  await Promise.resolve()
  const { batch, decisions } = controller.getState()
  expect(decisions.at(-1)).toMatchObject({ seatId: "two", source: "fallback", failure: "illegal-action" })
  expect(latestVisibleDecision(batch!.before.history, decisions)).toMatchObject({ seatId: "one", source: "agent" })
  expect(batch!.events[0].type).toBe("action-taken")
  const shown = applyVisibleEvent(batch!.before, batch!.events[0])
  expect(latestVisibleDecision(shown.history, decisions)).toMatchObject({ seatId: "two", source: "fallback", action: { type: "check" } })
  controller.exit()
})

test("a response completing after the deadline cannot win a race with the timer callback", async () => {
  const first = new DeferredAgent()
  const { controller, clock } = game(first, new DeferredAgent())
  controller.startMatch()
  present(controller)
  clock.tick(5)
  clock.time += 21
  first.calls[0].reply({ type: "call" })
  await Promise.resolve()
  expect(controller.getState().decisions).toMatchObject([{ failure: "timeout", action: { type: "fold" }, elapsedMs: 21 }])
  expect(controller.getMatchHistory()!.records.filter(event => event.type === "decision-finished")).toMatchObject([
    { requestId: 1, failure: "timeout", fallback: true, submitted: { type: "fold" } },
  ])
  expect(first.calls[0].signal.aborted).toBe(true)
  expect(clock.jobs.size).toBe(0)
  controller.exit()
})

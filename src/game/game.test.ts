import { describe, expect, test } from "bun:test"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine, type Action, type MatchOptions } from "../holdem/engine"
import { LocalBot, type PlayerAgent } from "./bot"
import { GameController, type TurnIdentity } from "./controller"
import { applyVisibleEvent, TablePresentation } from "./presentation"
import { observePlayer, projectEvents, projectTable, type PlayerObservation, type TableView } from "./views"

const humanView = { kind: "player", seatId: "human" } as const

const acesDeck = ordered("Kh", "As", "Kd", "Ad", "8c", "2h", "3d", "7s", "8d", "9s", "9h", "Tc")
const tieDeck = ordered("2h", "3s", "4c", "5d", "6d", "Ts", "Js", "Qs", "7d", "Ks", "8d", "As")

function ordered(...top: Card[]): Card[] {
  return [...top, ...standardDeck().filter((card) => !top.includes(card))]
}

function engine(human = 1_000, bot = 1_000, deck: MatchOptions["deck"] = acesDeck) {
  return new HoldemEngine({ players: [{ seatId: "human", stack: human }, { seatId: "bot", stack: bot }], deck })
}

function act(game: HoldemEngine, action: Action) {
  const hand = game.getSnapshot().hand!
  const result = game.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat!, action })
  if (!result.ok) throw new Error(result.reason)
  return result
}

class FakeAgent implements PlayerAgent {
  requests: { observation: PlayerObservation; signal: AbortSignal; reply: (action: Action) => void }[] = []

  decide(observation: PlayerObservation, signal: AbortSignal): Promise<Action> {
    return new Promise((reply) => this.requests.push({ observation, signal, reply }))
  }
}

function controller(agent: PlayerAgent, createEngine = () => engine()) {
  return new GameController({ createEngine, seats: [{ type: "human", seatId: "human", name: "You" }, { type: "agent", seatId: "bot", name: "Vela", agent, timeoutMs: 15_000 }] })
}

function turn(game: GameController): TurnIdentity {
  const { table, matchId } = game.getState()
  const hand = table!.hand!
  return { matchId, handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat! }
}

function presented(game: GameController) {
  const batch = game.getState().batch
  expect(batch).not.toBeNull()
  expect(game.completePresentation(batch!)).toBe(true)
}

describe("player views and local bot", () => {
  test("decision input contains only the active player's cards and the public table", () => {
    const table = engine()
    table.startHand()
    const human = table.getSnapshot()
    expect(projectTable(human, humanView, []).players.map(({ cards }) => cards)).toEqual([["As", "Ad"], [null, null]])
    expect(observePlayer(human, "bot", [])).toBeNull()
    const call = act(table, { type: "call" })
    const history = projectEvents(call.events, humanView, "preflop").filter((event) => event.type === "action-taken")
    const bot = observePlayer(call.snapshot, "bot", history)!
    expect(bot).toMatchObject({ seatId: "bot", dealerSeat: "human", street: "preflop", toCall: 0, pot: 20, history })
    expect(bot.holeCards).toEqual(["Kh", "Kd"])
    expect(bot.players[0]).toEqual({ seatId: "human", stack: 990, contribution: 10, streetContribution: 10, status: "active" })
    expect(JSON.stringify(bot)).not.toMatch(/As|Ad|deck|random/)
    expect(projectTable(call.snapshot, humanView, []).hand?.legalActions).toEqual([])
    const cards = bot.holeCards as Card[]
    cards.push("Ac")
    expect(table.getSnapshot().players[1].holeCards).toEqual(["Kh", "Kd"])
  })

  test("same-batch deal and showdown reveal the opponent only at the reveal event", () => {
    const table = engine(3, 3)
    const started = table.startHand()
    if (!started.ok) throw new Error(started.reason)
    const events = projectEvents(started.events, humanView, "preflop")
    const deal = events.find((event) => event.type === "hole-cards-dealt")!
    const reveal = events.find((event) => event.type === "hole-cards-revealed")!
    expect(events.indexOf(deal)).toBeLessThan(events.indexOf(reveal))
    expect(deal.hands[1].cards).toEqual([null, null])
    expect(JSON.stringify(events.slice(0, events.indexOf(reveal)))).not.toMatch(/Kh|Kd/)
    expect(reveal.hands[1].cards).toEqual(["Kh", "Kd"])
    expect(projectTable(started.snapshot, humanView, []).players[1].cards).toEqual(["Kh", "Kd"])
  })

  test("a fold leaves opponent cards hidden in the queue and settled table", () => {
    const table = engine()
    const started = table.startHand()
    const folded = act(table, { type: "fold" })
    const events = projectEvents([...started.events, ...folded.events], humanView, "preflop")
    expect(events.some(({ type }) => type === "hole-cards-revealed")).toBe(false)
    expect(JSON.stringify(events)).not.toMatch(/Kh|Kd/)
    expect(projectTable(folded.snapshot, humanView, []).players[1].cards).toEqual([null, null])
  })

  test("seeded decisions check, fold, call, bet and raise within engine bounds", async () => {
    const table = engine()
    table.startHand()
    const signal = new AbortController().signal
    const initial = observePlayer(table.getSnapshot(), "human", [])!
    const strong = new LocalBot(() => 0)
    const quiet = new LocalBot(() => 0.99)
    expect(await quiet.decide(initial, signal)).toEqual({ type: "call" })
    const raised = await strong.decide(initial, signal)
    expect(raised.type).toBe("raise")
    const reply = act(table, raised)
    const facing = observePlayer(reply.snapshot, "bot", [])!
    expect(await new LocalBot(() => 0.5).decide({ ...facing, holeCards: ["2c", "7s"], pot: 20, toCall: 60 }, signal)).toEqual({ type: "fold" })

    const second = engine()
    second.startHand()
    act(second, { type: "call" })
    const flop = act(second, { type: "check" })
    const postflop = observePlayer(flop.snapshot, "bot", [])!
    expect(await quiet.decide(postflop, signal)).toEqual({ type: "check" })
    const bet = await strong.decide(postflop, signal)
    expect(bet.type).toBe("bet")
    expect(act(second, bet).ok).toBe(true)
    act(second, { type: "call" })
    expect(second.getSnapshot().hand?.street).toBe("turn")
    expect(await quiet.decide(observePlayer(second.getSnapshot(), "bot", [])!, signal)).toEqual({ type: "check" })
  })

  test("cancels a delayed decision without consuming randomness", async () => {
    const table = engine()
    table.startHand()
    const observation = observePlayer(table.getSnapshot(), "human", [])!
    const abort = new AbortController()
    const bot = new LocalBot(() => { throw new Error("Should not draw randomness") }, 5_000)
    const pending = bot.decide(observation, abort.signal)
    abort.abort()
    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  })
})

describe("controller and presentation", () => {
  test("waits for rendered turns, rejects stale inputs and plays multiple hands", async () => {
    const bot = new FakeAgent()
    const game = controller(bot)
    expect(game.getState().phase).toBe("ready")
    game.startMatch()
    const first = turn(game)
    const openingLog = game.getMatchHistory()
    expect(game.submitPlayer(first, { type: "call" })).toBe(false)
    presented(game)
    expect(game.submitPlayer({ ...first, seatId: "bot" }, { type: "call" })).toBe(false)
    expect(game.submitPlayer(first, { type: "raise", to: 19 })).toBe(false)
    expect(game.getMatchHistory()).toEqual(openingLog)
    expect(game.submitPlayer(first, { type: "call" })).toBe(true)
    expect(game.submitPlayer(first, { type: "call" })).toBe(false)
    expect(game.getMatchHistory()!.records.filter(event => event.type === "action-taken")).toHaveLength(1)
    expect(bot.requests).toHaveLength(0)
    presented(game)
    expect(bot.requests).toHaveLength(1)
    expect(game.submitPlayer(turn(game), { type: "check" })).toBe(false)
    bot.requests[0].reply({ type: "fold" })
    await Promise.resolve()
    expect(game.getState().phase).toBe("settling")
    expect(game.nextHand()).toBe(false)
    presented(game)
    expect(game.getState().phase).toBe("between-hands")
    expect(game.getState().table?.hand?.result?.winners).toEqual(["human"])
    expect(game.nextHand()).toBe(true)
    expect(game.getState().table?.hand).toMatchObject({ id: 2, dealerSeat: "bot" })
    expect(game.getState().table?.history).toEqual([])
    presented(game)
    expect(bot.requests).toHaveLength(2)
    bot.requests[1].reply({ type: "fold" })
    await Promise.resolve()
    presented(game)
    expect(game.getState().phase).toBe("between-hands")
  })

  test("discards late replies across return to lobby, new match and exit", async () => {
    const bot = new FakeAgent()
    const game = controller(bot)

    function reachBot() {
      game.startMatch()
      presented(game)
      const human = turn(game)
      game.submitPlayer(human, { type: "call" })
      presented(game)
      return human
    }

    const oldTurn = reachBot()
    const old = bot.requests[0]
    game.leaveMatch()
    expect(old.signal.aborted).toBe(true)
    const newTurn = reachBot()
    expect(newTurn).toEqual({ ...oldTurn, matchId: oldTurn.matchId + 1 })
    const before = game.getState()
    old.reply({ type: "fold" })
    await Promise.resolve()
    expect(game.getState()).toEqual(before)
    game.exit()
    expect(bot.requests[1].signal.aborted).toBe(true)
    bot.requests[1].reply({ type: "raise", to: 500 })
    await Promise.resolve()
    expect(game.getState().phase).toBe("exited")
    expect(game.startMatch()).toBe(false)
  })

  test("ends the match when a player busts and ignores old batch completion", async () => {
    const bot = new FakeAgent()
    const game = controller(bot, () => engine(50, 20))
    game.startMatch()
    const first = game.getState().batch!
    presented(game)
    expect(game.submitPlayer(turn(game), { type: "all-in" })).toBe(true)
    expect(game.completePresentation(first)).toBe(false)
    presented(game)
    bot.requests[0].reply({ type: "call" })
    await Promise.resolve()
    presented(game)
    expect(game.getState().phase).toBe("match-ended")
    expect(game.getState().table?.winner).toBe("human")
    expect(game.nextHand()).toBe(false)
  })

  test("plays a complete check/call hand without a terminal through to showdown", async () => {
    const bot = new FakeAgent()
    const game = controller(bot)
    game.startMatch()
    for (let step = 0; step < 9; step++) {
      presented(game)
      const state = game.getState()
      if (state.phase === "between-hands") break
      if (state.phase === "player") {
        expect(game.submitPlayer(turn(game), { type: step === 0 ? "call" : "check" })).toBe(true)
      } else {
        expect(state.phase).toBe("agent")
        bot.requests.at(-1)!.reply({ type: "check" })
        await Promise.resolve()
      }
    }
    const state = game.getState()
    expect(state.phase).toBe("between-hands")
    expect(state.table?.history.map(({ street }) => street)).toEqual([
      "preflop", "preflop", "flop", "flop", "turn", "turn", "river", "river",
    ])
    expect(state.table?.hand?.result).toMatchObject({ reason: "showdown", pot: 20, winners: ["human"] })
    expect(state.table?.players.map(({ stack, cards }) => ({ stack, cards }))).toEqual([
      { stack: 1010, cards: ["As", "Ad"] }, { stack: 990, cards: ["Kh", "Kd"] },
    ])
  })

  test("replays chips, then resets the street contribution and shows the flop", async () => {
    const table = engine()
    const initial = projectTable(table.getSnapshot(), humanView, [])
    const started = table.startHand()
    const raise = act(table, { type: "raise", to: 20 })
    const called = act(table, { type: "call" })
    const events = projectEvents([...started.events, ...raise.events, ...called.events], humanView, "preflop")
    const boardIndex = events.findIndex(({ type }) => type === "board-revealed")
    const accumulated = events.slice(0, boardIndex).reduce(applyVisibleEvent, initial)
    expect(accumulated.players.map(({ stack, streetContribution }) => [stack, streetContribution])).toEqual([[980, 20], [980, 20]])
    expect(accumulated.hand?.pot).toBe(40)
    const flop = applyVisibleEvent(accumulated, events[boardIndex])
    expect(flop.players.map(({ contribution, streetContribution }) => [contribution, streetContribution])).toEqual([[20, 0], [20, 0]])
    expect(flop.hand).toMatchObject({ street: "flop", board: ["2h", "3d", "7s"], pot: 40 })
    expect(flop.history.map(({ street }) => street)).toEqual(["preflop", "preflop"])
    const finished = await new Promise<TableView>((resolve) => {
      let view = initial
      const presentation = new TablePresentation((next) => { view = next }, () => resolve(view))
      presentation.play({ before: initial, after: projectTable(called.snapshot, humanView, flop.history), events, batchId: 1, matchId: 1 }, async () => {})
    })
    expect(finished).toEqual(projectTable(called.snapshot, humanView, flop.history))
  })

  test("settlement replay tables cards, runs out the board and splits the pot in order", () => {
    const table = engine(3, 3, tieDeck)
    const initial = projectTable(table.getSnapshot(), humanView, [])
    const transition = table.startHand()
    if (!transition.ok) throw new Error(transition.reason)
    const events = projectEvents(transition.events, humanView, "preflop")
    expect(events.slice(3).map(({ type }) => type)).toEqual([
      "hole-cards-dealt", "hole-cards-revealed", "board-revealed", "board-revealed", "board-revealed", "hand-settled",
    ])
    let view = initial
    for (const event of events) {
      view = applyVisibleEvent(view, event)
      if (event.type === "hole-cards-dealt") expect(view.players[1].cards).toEqual([null, null])
      if (event.type === "hole-cards-revealed") expect(view.players[1].cards).toEqual(["2h", "4c"])
    }
    expect(view).toEqual(projectTable(transition.snapshot, humanView, []))
    expect(view.hand?.result?.winners).toEqual(["human", "bot"])
  })

  test("skip snaps to the final frame and stale animation callbacks cannot progress a new match", async () => {
    const game = controller(new FakeAgent())
    game.startMatch()
    const old = game.getState().batch!
    let view = old.before
    const complete: number[] = []
    const presentation = new TablePresentation((next) => { view = next }, (identity) => {
      complete.push(identity.matchId)
      game.completePresentation(identity)
    })
    let resolveOld!: () => void
    let oldSignal!: AbortSignal
    presentation.play(old, (_event, _view, signal) => {
      oldSignal = signal
      return new Promise<void>((resolve) => { resolveOld = resolve })
    })
    const oldTurn = turn(game)
    expect(game.submitPlayer(oldTurn, { type: "call" })).toBe(false)
    presentation.skip()
    expect(oldSignal.aborted).toBe(true)
    expect(view).toEqual(old.after)
    expect(game.getState().table?.history).toEqual([])
    game.leaveMatch()
    game.startMatch()
    const current = game.getState().batch!
    presentation.play(current, () => new Promise<void>(() => {}))
    resolveOld()
    await Promise.resolve()
    expect(complete).toEqual([old.matchId])
    expect(game.submitPlayer(turn(game), { type: "call" })).toBe(false)
    presentation.skip()
    expect(view).toEqual(current.after)
    expect(complete).toEqual([old.matchId, current.matchId])
    expect(game.submitPlayer(oldTurn, { type: "call" })).toBe(false)
  })
})

test("manual play waits for a visible viewport and cancels stale AI requests", async () => {
  const bot = new FakeAgent()
  const game = controller(bot)
  try {
    game.startMatch()
    presented(game)
    expect(game.submitPlayer(turn(game), { type: "call" })).toBe(true)
    game.setViewportAvailable(false)
    presented(game)
    expect(bot.requests).toHaveLength(0)
    game.setViewportAvailable(true)
    expect(bot.requests).toHaveLength(1)
    game.setViewportAvailable(false)
    expect(bot.requests[0].signal.aborted).toBe(true)
    bot.requests[0].reply({ type: "fold" })
    await Promise.resolve()
    expect(game.getState()).toMatchObject({ phase: "agent", thinking: false, playback: "manual" })
    game.setViewportAvailable(true)
    expect(bot.requests).toHaveLength(2)
    expect(bot.requests[1].observation).toEqual(bot.requests[0].observation)
  } finally { game.exit() }
})

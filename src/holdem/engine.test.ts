import { describe, expect, test } from "bun:test"
import { standardDeck, type Card } from "./cards"
import { HoldemEngine, type ActionInput, type GameEvent, type MatchSnapshot, type Submission } from "./engine"

function orderedDeck(...top: Card[]): Card[] {
  return [...top, ...standardDeck().filter((card) => !top.includes(card))]
}

function match(north = 1_000, south = 1_000, deck = orderedDeck("Kh", "As", "Kd", "Ad", "8c", "2h", "3d", "7s", "8d", "9s", "9h", "Tc")) {
  return new HoldemEngine({ players: [{ seatId: "north", stack: north }, { seatId: "south", stack: south }], deck })
}

function success(transition: ReturnType<HoldemEngine["submit"]>) {
  if (!transition.ok) throw new Error(`Rejected: ${transition.reason}`)
  return transition
}

function submission(engine: HoldemEngine, action: ActionInput): Submission {
  const hand = engine.getSnapshot().hand
  if (!hand?.actingSeat) throw new Error("Expected an acting seat")
  return { handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat, action }
}

function act(engine: HoldemEngine, action: ActionInput) {
  return success(engine.submit(submission(engine, action)))
}

function flop(engine: HoldemEngine) {
  success(engine.startHand())
  act(engine, { type: "call" })
  return act(engine, { type: "check" })
}

function eventTypes(events: readonly GameEvent[]) {
  return events.map(({ type }) => type)
}

describe("heads-up dealing and betting", () => {
  test("posts blinds, deals to the big blind first, and rotates the button after settlement", () => {
    const engine = match()
    const opened = success(engine.startHand())
    expect(eventTypes(opened.events)).toEqual(["hand-started", "blind-posted", "blind-posted", "hole-cards-dealt", "acting-seat-changed"])
    expect(opened.snapshot.hand).toMatchObject({ id: 1, actionVersion: 1, dealerSeat: "north", actingSeat: "north", street: "preflop", pot: 15, board: [] })
    expect(opened.snapshot.players).toEqual([
      { seatId: "north", stack: 995, streetContribution: 5, contribution: 5, holeCards: ["As", "Ad"], status: "active" },
      { seatId: "south", stack: 990, streetContribution: 10, contribution: 10, holeCards: ["Kh", "Kd"], status: "active" },
    ])
    expect(engine.startHand()).toMatchObject({ ok: false, reason: "hand-in-progress", events: [] })
    act(engine, { type: "fold" })
    const second = success(engine.startHand()).snapshot
    expect(second.hand).toMatchObject({ id: 2, dealerSeat: "south", actingSeat: "south", actionVersion: 1 })
    expect(second.players.map(({ stack }) => stack)).toEqual([985, 1000])
    expect(second.players[0].holeCards).toEqual(["Kh", "Kd"])
  })

  test("validates and copies the injected deck before use", () => {
    const deck = orderedDeck("Kh", "As", "Kd", "Ad")
    const engine = match(1_000, 1_000, deck)
    delete deck[0]
    expect(() => match(1_000, 1_000, deck)).toThrow(RangeError)
    deck[0] = deck[1]
    expect(() => match(1_000, 1_000, deck)).toThrow(RangeError)
    expect(success(engine.startHand()).snapshot.players[1].holeCards).toEqual(["Kh", "Kd"])
  })

  test("preserves the big blind's option after a limp and starts later streets off the button", () => {
    const engine = match()
    success(engine.startHand())
    const afterCall = act(engine, { type: "call" }).snapshot.hand!
    expect(afterCall).toMatchObject({ street: "preflop", actingSeat: "south", pot: 20 })
    expect(afterCall.legalActions).toContainEqual({ type: "check" })
    expect(afterCall.legalActions).toContainEqual({ type: "raise", minTo: 20, maxTo: 1_000 })

    const openedFlop = act(engine, { type: "check" })
    expect(eventTypes(openedFlop.events)).toEqual(["action-taken", "board-revealed", "acting-seat-changed"])
    expect(openedFlop.snapshot.hand).toMatchObject({ street: "flop", actingSeat: "south", board: ["2h", "3d", "7s"] })
    expect(openedFlop.snapshot.hand?.legalActions).toContainEqual({ type: "bet", minTo: 10, maxTo: 990 })
    expect(openedFlop.snapshot.players.map(({ streetContribution }) => streetContribution)).toEqual([0, 0])
    expect(act(engine, { type: "check" }).snapshot.hand?.actingSeat).toBe("north")
    expect(act(engine, { type: "check" }).snapshot.hand).toMatchObject({ street: "turn", actingSeat: "south", board: ["2h", "3d", "7s", "9s"] })
    act(engine, { type: "check" })
    expect(act(engine, { type: "check" }).snapshot.hand).toMatchObject({ street: "river", actingSeat: "south", board: ["2h", "3d", "7s", "9s", "Tc"] })
  })

  test("uses the latest full raise increment and the street total as the amount", () => {
    const engine = match()
    flop(engine)
    act(engine, { type: "bet", to: 30 })
    const raise = act(engine, { type: "raise", to: 80 })
    expect(raise.snapshot.hand?.legalActions).toContainEqual({ type: "raise", minTo: 130, maxTo: 990 })
    expect(raise.events[0]).toMatchObject({ type: "action-taken", action: { type: "raise", to: 80 }, amount: 80 })
    const reRaise = act(engine, { type: "raise", to: 130 })
    expect(reRaise.events[0]).toMatchObject({ type: "action-taken", amount: 100 })
    expect(reRaise.snapshot.hand).toMatchObject({ lastFullRaise: 50, pot: 230 })
  })

  test("handles multiple minimum re-raises with deep stacks and distinct check/call options", () => {
    const engine = match(100_000, 100_000)
    const { snapshot } = success(engine.startHand())
    expect(snapshot.hand?.legalActions).toContainEqual({ type: "call", amount: 5 })
    expect(snapshot.hand?.legalActions).not.toContainEqual({ type: "check" })
    act(engine, { type: "call" })
    expect(engine.getSnapshot().hand?.legalActions).toContainEqual({ type: "check" })
    act(engine, { type: "check" })

    act(engine, { type: "bet", to: 10 })
    for (let to = 20; to <= 120; to += 10) {
      const { legalActions } = engine.getSnapshot().hand!
      expect(legalActions).toContainEqual({ type: "raise", minTo: to, maxTo: 99_990 })
      expect(legalActions).not.toContainEqual({ type: "check" })
      act(engine, { type: "raise", to })
    }
    const { hand, players } = act(engine, { type: "call" }).snapshot
    expect(hand).toMatchObject({ street: "turn", pot: 260, lastFullRaise: 10 })
    expect(hand?.legalActions).toContainEqual({ type: "check" })
    expect(players.map(({ stack, streetContribution }) => [stack, streetContribution])).toEqual([[99_870, 0], [99_870, 0]])
  })

  test("allows only a true short all-in raise below the minimum and never raises into an all-in seat", () => {
    const engine = match(50)
    flop(engine)
    act(engine, { type: "bet", to: 30 })
    expect(engine.getSnapshot().hand?.legalActions).toContainEqual({ type: "raise", minTo: 40, maxTo: 40 })
    expect(engine.submit(submission(engine, { type: "raise", to: 39 })).ok).toBe(false)
    const short = act(engine, { type: "all-in" })
    expect(short.events[0]).toMatchObject({ type: "action-taken", action: { type: "raise", to: 40 }, amount: 40 })
    expect(short.snapshot.hand).toMatchObject({ lastFullRaise: 30, legalActions: [{ type: "fold" }, { type: "call", amount: 10 }] })
    expect(engine.submit(submission(engine, { type: "raise", to: 70 })).ok).toBe(false)
    expect(engine.submit(submission(engine, { type: "all-in" })).ok).toBe(false)
  })

  test("allows a short opening all-in and refuses extra action against a full all-in raise too", () => {
    const short = match(1_000, 17)
    flop(short)
    expect(short.getSnapshot().hand?.legalActions).toContainEqual({ type: "bet", minTo: 7, maxTo: 7 })
    expect(act(short, { type: "all-in" }).events[0]).toMatchObject({ type: "action-taken", action: { type: "bet", to: 7 } })

    const full = match(90)
    flop(full)
    act(full, { type: "bet", to: 30 })
    expect(act(full, { type: "all-in" }).snapshot.hand).toMatchObject({ lastFullRaise: 50, legalActions: [{ type: "fold" }, { type: "call", amount: 50 }] })
  })

  test("rejects wrong seats, malformed actions, illegality and stale versions without side effects", () => {
    const engine = match()
    const before = success(engine.startHand()).snapshot
    const call = submission(engine, { type: "call" })
    const bad: Submission[] = [
      { ...call, seatId: "south" },
      { ...call, handId: 0 },
      { ...call, actionVersion: 0 },
      { ...call, action: { type: "check" } },
      { ...call, action: { type: "bet", to: 20 } },
      { ...call, action: null as unknown as ActionInput },
      { ...call, action: { type: "raise" } as ActionInput },
      ...[19, 22.5, NaN, Infinity, 1_001].map((to): Submission => ({ ...call, action: { type: "raise", to } })),
    ]
    for (const command of bad) {
      expect(engine.submit(command)).toMatchObject({ ok: false, events: [] })
      expect(engine.getSnapshot()).toEqual(before)
    }
    success(engine.submit(call))
    act(engine, { type: "check" })
    act(engine, { type: "check" })
    const later = engine.getSnapshot()
    expect(later.hand?.actingSeat).toBe(call.seatId)
    expect(engine.submit(call)).toMatchObject({ ok: false, reason: "stale-turn", events: [] })
    expect(engine.getSnapshot()).toEqual(later)
    act(engine, { type: "fold" })
    actAfterNextHand(engine, call)
  })
})

function actAfterNextHand(engine: HoldemEngine, stale: Submission) {
  expect(engine.submit(stale)).toMatchObject({ ok: false, events: [] })
  const next = success(engine.startHand()).snapshot
  expect(engine.submit({ ...stale, seatId: next.hand!.actingSeat! })).toMatchObject({ ok: false, reason: "stale-turn", events: [] })
  expect(engine.getSnapshot()).toEqual(next)
}

describe("settlement and isolation", () => {
  test("fold returns the unmatched raise and awards the pot without revealing cards", () => {
    const engine = match()
    success(engine.startHand())
    act(engine, { type: "raise", to: 30 })
    const settled = act(engine, { type: "fold" })
    expect(eventTypes(settled.events)).toEqual(["action-taken", "uncalled-returned", "hand-settled"])
    expect(settled.events[1]).toMatchObject({ seatId: "north", amount: 20, pot: 20 })
    expect(settled.snapshot.hand).toMatchObject({ actingSeat: null, legalActions: [], board: [], pot: 0, result: { reason: "fold", pot: 20, winners: ["north"], awards: [{ seatId: "north", amount: 20 }] } })
    expect(settled.snapshot.players.map(({ stack }) => stack)).toEqual([1010, 990])
  })

  test("a short all-in call returns the excess and tables both hands before running out the board", () => {
    const engine = match(18)
    success(engine.startHand())
    act(engine, { type: "call" })
    act(engine, { type: "raise", to: 60 })
    expect(engine.getSnapshot().hand?.legalActions).toContainEqual({ type: "call", amount: 8 })
    const settled = act(engine, { type: "all-in" })
    expect(eventTypes(settled.events)).toEqual([
      "action-taken", "uncalled-returned", "hole-cards-revealed", "board-revealed", "board-revealed", "board-revealed", "hand-settled",
    ])
    expect(settled.events[0]).toMatchObject({ action: { type: "call" }, amount: 8 })
    expect(settled.events[1]).toMatchObject({ seatId: "south", amount: 42 })
    expect(settled.snapshot.hand?.result).toMatchObject({ reason: "showdown", pot: 36, winners: ["north"] })
    expect(settled.snapshot.players.map(({ stack }) => stack)).toEqual([36, 982])
  })

  test("the side still owing chips after a short big blind can only call the actual difference or fold", () => {
    const engine = match(1_000, 7)
    const opened = success(engine.startHand()).snapshot.hand
    expect(opened).toMatchObject({ pot: 12, actingSeat: "north", legalActions: [{ type: "fold" }, { type: "call", amount: 2 }] })
    const { snapshot, events } = act(engine, { type: "call" })
    expect(snapshot.hand?.result).toMatchObject({ reason: "showdown", pot: 14 })
    expect(snapshot.winner).toBe("north")
    expect(events.at(-1)).toEqual({ type: "match-ended", handId: 1, winner: "north" })
    expect(engine.startHand()).toMatchObject({ ok: false, reason: "match-ended", events: [] })
  })

  test.each([[3, 1_000], [1_000, 3], [5, 7], [2, 2]])("automatically runs out matched all-in blinds (%i, %i)", (north, south) => {
    const engine = match(north, south)
    const { snapshot, events } = success(engine.startHand())
    expect(snapshot.hand).toMatchObject({ actingSeat: null, pot: 0, result: { reason: "showdown" } })
    expect(eventTypes(events)).not.toContain("acting-seat-changed")
    expect(events.filter(({ type }) => type === "board-revealed")).toHaveLength(3)
    expect(events.filter(({ type }) => type === "hand-settled")).toHaveLength(1)
    expect(snapshot.players.reduce((sum, { stack }) => sum + stack, 0)).toBe(north + south)
  })

  test("splits a shared royal flush and clears the pot exactly once", () => {
    const engine = match(30, 70, orderedDeck("2h", "3s", "4c", "5d", "6d", "Ts", "Js", "Qs", "7d", "Ks", "8d", "As"))
    success(engine.startHand())
    act(engine, { type: "all-in" })
    const command = submission(engine, { type: "call" })
    const settled = success(engine.submit(command))
    expect(settled.snapshot.hand?.result).toMatchObject({ reason: "showdown", pot: 60, winners: ["north", "south"], awards: [{ seatId: "north", amount: 30 }, { seatId: "south", amount: 30 }] })
    expect(settled.snapshot.players.map(({ stack }) => stack)).toEqual([30, 70])
    expect(engine.submit(command)).toMatchObject({ ok: false, events: [] })
    expect(engine.getSnapshot()).toEqual(settled.snapshot)
  })

  test("at a regular river showdown both hole cards are revealed after the last action", () => {
    const engine = match()
    flop(engine)
    for (let i = 0; i < 5; i++) act(engine, { type: "check" })
    const settled = act(engine, { type: "check" })
    expect(eventTypes(settled.events)).toEqual(["action-taken", "hole-cards-revealed", "hand-settled"])
    expect(settled.snapshot.hand?.result).toMatchObject({ reason: "showdown", winners: ["north"] })
  })

  test("deeply detaches returned snapshots, actions and events from authoritative state", () => {
    const engine = match()
    const opened = success(engine.startHand())
    const before = engine.getSnapshot()
    // Cast away read-only types to exercise the runtime boundary too.
    const snapshot = opened.snapshot as unknown as { players: [{ stack: number; holeCards: Card[] }]; hand: { board: Card[]; legalActions: unknown[] } }
    snapshot.players[0].stack = 0
    snapshot.players[0].holeCards.push("2c")
    snapshot.hand.board.push("4c")
    snapshot.hand.legalActions.length = 0
    const dealt = opened.events.find((event) => event.type === "hole-cards-dealt")!
    const dealtCards = dealt.hands[0].cards as Card[]
    dealtCards.push("5s")
    expect(engine.getSnapshot()).toEqual(before)

    act(engine, { type: "all-in" })
    const settled = act(engine, { type: "all-in" })
    const final = engine.getSnapshot()
    const result = settled.snapshot.hand!.result!
    const winners = result.winners as string[]
    winners.length = 0
    const event = settled.events.find((item) => item.type === "hand-settled")!
    const award = event.result.awards[0] as { amount: number }
    award.amount = -1
    expect(engine.getSnapshot()).toEqual(final)
  })
})

function seeded(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 0x1_0000_0000
  }
}

function assertInvariants(snapshot: MatchSnapshot, total: number) {
  const { players, hand } = snapshot
  expect(players.reduce((sum, { stack, contribution }) => sum + stack + contribution, 0)).toBe(total)
  for (const player of players) {
    expect(player.stack).toBeGreaterThanOrEqual(0)
    expect(player.streetContribution).toBeGreaterThanOrEqual(0)
    expect(player.contribution).toBeGreaterThanOrEqual(player.streetContribution)
  }
  const cards = [...players.flatMap(({ holeCards }) => holeCards), ...(hand?.board ?? [])]
  expect(new Set(cards).size).toBe(cards.length)
  if (!hand) return
  expect(hand.pot).toBe(players.reduce((sum, { contribution }) => sum + contribution, 0))
  if (hand.result) {
    expect(hand.actingSeat).toBeNull()
    expect(hand.legalActions).toHaveLength(0)
    expect(hand.pot).toBe(0)
    expect(hand.result.awards.reduce((sum, { amount }) => sum + amount, 0)).toBe(hand.result.pot)
  } else {
    const acting = players.find(({ seatId }) => seatId === hand.actingSeat)
    expect(acting?.stack).toBeGreaterThan(0)
    expect(hand.legalActions.some(({ type }) => type === "call" || type === "check")).toBe(true)
  }
}

test("1,024 seeded matches preserve rules invariants after every transition", () => {
  const handLimit = 16
  const actionLimit = 512

  for (let seed = 0; seed < 1_024; seed++) {
    const choose = seeded(seed ^ 0x9e37_79b9)
    const random = seeded(seed)
    const players = [
      { seatId: "north", stack: 1 + Math.floor(250 * choose()) },
      { seatId: "south", stack: 1 + Math.floor(250 * choose()) },
    ] as const
    const total = players[0].stack + players[1].stack
    const engine = new HoldemEngine({ players, random })
    const trace: (Submission | "start")[] = []
    const settled = new Set<number>()

    try {
      assertInvariants(engine.getSnapshot(), total)
      for (let hand = 1; hand <= handLimit && !engine.getSnapshot().winner; hand++) {
        trace.push("start")
        let step = success(engine.startHand())
        for (;;) {
          assertInvariants(step.snapshot, total)
          const settlements = step.events.filter(({ type }) => type === "hand-settled")
          expect(settlements).toHaveLength(step.snapshot.hand?.result ? 1 : 0)
          for (const event of settlements) {
            expect(settled.has(event.handId)).toBe(false)
            settled.add(event.handId)
          }
          const live = step.snapshot.hand!
          if (live.result) break
          expect(trace.length).toBeLessThan(actionLimit)

          const option = live.legalActions[Math.floor(choose() * live.legalActions.length)]
          const action: ActionInput = "minTo" in option
            ? { type: option.type, to: option.minTo + Math.floor(choose() * (option.maxTo - option.minTo + 1)) }
            : { type: option.type }
          const command = submission(engine, action)
          trace.push(command)
          step = success(engine.submit(command))
        }
        expect(settled.size).toBe(hand)
      }
    } catch (error) {
      throw new Error(`Seed ${seed}, stacks ${JSON.stringify(players)}, actions ${JSON.stringify(trace)}`, { cause: error })
    }
  }
})

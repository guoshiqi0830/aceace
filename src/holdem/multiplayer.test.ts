import { expect, test } from "bun:test"
import { standardDeck, type Card } from "./cards"
import { HoldemEngine, type ActionInput, type MatchOptions, type Submission, type Transition } from "./engine"
import { partitionPots } from "./pots"

const ids = ["A", "B", "C", "D", "E", "F"]
const fourHands = ["Ks", "Qs", "Js", "As", "Kd", "Qd", "Jd", "Ad", "2c", "2d", "4c", "7h", "3c", "9s", "6c", "Tc"] as const

function table(stacks: readonly number[], cards: readonly Card[] = [], options: Omit<MatchOptions, "players" | "deck"> = {}) {
  return new HoldemEngine({ ...options, players: stacks.map((stack, index) => ({ seatId: ids[index], stack })),
    deck: [...cards, ...standardDeck().filter(card => !cards.includes(card))] })
}

function accepted(result: Transition) {
  if (!result.ok) throw new Error(`Rejected: ${result.reason}`)
  return result
}

function command(engine: HoldemEngine, action: ActionInput): Submission {
  const hand = engine.getSnapshot().hand!
  if (!hand.actingSeat) throw new Error("Expected an acting seat")
  return { handId: hand.id, seatId: hand.actingSeat, actionVersion: hand.actionVersion, action }
}

function act(engine: HoldemEngine, seatId: string, action: ActionInput) {
  const turn = command(engine, action)
  expect(turn.seatId).toBe(seatId)
  return accepted(engine.submit(turn))
}

const check = { type: "check" } as const
const call = { type: "call" } as const
const fold = { type: "fold" } as const
const allIn = { type: "all-in" } as const
const raise = (to: number) => ({ type: "raise", to }) as const

test.each([2, 3, 4, 5, 6])("%i seats use clockwise blinds, pitch order, and action on all streets", count => {
  const engine = table(Array(count).fill(1000))
  const starting = accepted(engine.startHand()).snapshot
  const seated = ids.slice(0, count)
  const small = count === 2 ? "A" : "B"
  const big = count === 2 ? "B" : "C"
  const fromBig = seated.indexOf(big) + 1
  const clockwiseFromSmall = [...seated.slice(1), seated[0]]
  expect(starting.hand).toMatchObject({ dealerSeat: "A", smallBlindSeat: small, bigBlindSeat: big, participatingSeats: seated })
  for (const [index, seatId] of clockwiseFromSmall.entries()) {
    expect(starting.players.find(player => player.seatId === seatId)?.holeCards).toEqual([standardDeck()[index], standardDeck()[count + index]])
  }
  const preflop = [...seated.slice(fromBig), ...seated.slice(0, fromBig)]
  for (const seat of preflop) act(engine, seat, seat === big ? check : call)
  for (const street of ["flop", "turn", "river"] as const) {
    expect(engine.getSnapshot().hand?.street).toBe(street)
    for (const seat of clockwiseFromSmall) act(engine, seat, check)
  }
  expect(engine.getSnapshot().hand?.result?.pots).toHaveLength(1)
})

test("full raises revisit active seats in order, skip a fold, and reset the minimum at the flop", () => {
  const engine = table([1000, 1000, 1000, 1000, 1000])
  accepted(engine.startHand())
  act(engine, "D", raise(25))
  act(engine, "E", fold)
  act(engine, "A", raise(50))
  act(engine, "B", call)
  act(engine, "C", raise(75))
  expect(engine.getSnapshot().hand?.legalActions).toContainEqual({ type: "raise", minTo: 100, maxTo: 1000 })
  act(engine, "D", call)
  act(engine, "A", call)
  const flop = act(engine, "B", call).snapshot
  expect(flop.hand).toMatchObject({ street: "flop", actingSeat: "B", lastFullRaise: 10, pot: 300 })
  expect(flop.hand?.legalActions).toContainEqual({ type: "bet", minTo: 10, maxTo: 925 })
  expect(flop.players[4].status).toBe("folded")
  expect(flop.hand?.participatingSeats).toEqual(["A", "B", "C", "D", "E"])
  act(engine, "B", check)
  act(engine, "C", check)
  act(engine, "D", check)
  act(engine, "A", check)
  expect(engine.getSnapshot().hand?.actingSeat).toBe("B")
})

test.each([69, 70])("a sequence of small all-ins to %i reopens only at a cumulative full raise", smallBlindStack => {
  const engine = table([55, smallBlindStack, 1000, 1000, 1000])
  accepted(engine.startHand())
  const original = command(engine, raise(40))
  act(engine, "D", raise(40))
  act(engine, "E", call)
  act(engine, "A", allIn)
  act(engine, "B", allIn)
  act(engine, "C", call)
  const before = engine.getSnapshot()
  expect(before.hand).toMatchObject({ actingSeat: "D", currentBet: smallBlindStack, lastFullRaise: 30 })
  expect(before.players.map(player => player.status)).toEqual(["all-in", "all-in", "active", "active", "active"])
  expect(engine.submit(original)).toEqual({ ok: false, reason: "stale-turn", events: [] })
  if (smallBlindStack === 69) {
    expect(before.hand?.legalActions).toEqual([fold, { type: "call", amount: 29 }])
    expect(engine.submit(command(engine, raise(100)))).toEqual({ ok: false, reason: "illegal-action", events: [] })
    expect(engine.submit(command(engine, allIn))).toEqual({ ok: false, reason: "illegal-action", events: [] })
    expect(engine.getSnapshot()).toEqual(before)
    act(engine, "D", call)
    act(engine, "E", call)
    expect(engine.getSnapshot().hand).toMatchObject({ street: "flop", actingSeat: "C" })
  } else {
    expect(before.hand?.legalActions).toContainEqual({ type: "raise", minTo: 100, maxTo: 1000 })
    act(engine, "D", raise(100))
    expect(engine.getSnapshot().hand?.actingSeat).toBe("E")
  }
})

test("reopening is tracked separately for players who last acted at different prices", () => {
  const engine = table([70, 1000, 1000, 1000, 55, 1000])
  accepted(engine.startHand())
  act(engine, "D", raise(40))
  act(engine, "E", allIn)
  act(engine, "F", call)
  act(engine, "A", allIn)
  act(engine, "B", fold)
  act(engine, "C", call)
  expect(engine.getSnapshot().hand?.legalActions).toContainEqual({ type: "raise", minTo: 100, maxTo: 1000 })
  act(engine, "D", call)
  expect(engine.getSnapshot().hand).toMatchObject({ actingSeat: "F", legalActions: [fold, { type: "call", amount: 15 }] })
  act(engine, "F", call)
  expect(engine.getSnapshot().hand).toMatchObject({ street: "flop", actingSeat: "C" })
})

test("an unacted seat may raise a short opening bet that does not reopen a prior check", () => {
  const engine = table([1000, 1000, 17, 1000])
  accepted(engine.startHand())
  for (const seat of ["D", "A", "B"]) act(engine, seat, call)
  act(engine, "C", check)
  act(engine, "B", check)
  const short = act(engine, "C", allIn)
  expect(short.events[0]).toMatchObject({ action: { type: "bet", to: 7 } })
  expect(short.snapshot.hand?.legalActions).toContainEqual({ type: "raise", minTo: 17, maxTo: 990 })
  act(engine, "D", call)
  act(engine, "A", call)
  expect(engine.getSnapshot().hand?.legalActions).toEqual([fold, { type: "call", amount: 7 }])
  act(engine, "B", call)
  expect(engine.getSnapshot().hand).toMatchObject({ street: "turn", actingSeat: "B", pot: 68 })
})

test("a short big blind preserves the nominal buy-in until only one seat can still bet", () => {
  const engine = table([100, 100, 7])
  const first = accepted(engine.startHand()).snapshot
  expect(first.hand?.legalActions).toContainEqual({ type: "call", amount: 10 })
  expect(first.hand?.legalActions).toContainEqual({ type: "raise", minTo: 20, maxTo: 100 })
  expect(first.players[2].status).toBe("all-in")
  const following = act(engine, "A", fold).snapshot
  expect(following.hand?.legalActions).toEqual([fold, { type: "call", amount: 2 }])
  const last = act(engine, "B", call)
  expect(last.snapshot.hand?.result?.pot).toBe(14)
  expect(last.events.find(event => event.type === "hole-cards-revealed")?.hands.map(hand => hand.seatId)).toEqual(["B", "C"])
})

test("side pots retain dead money, fold thresholds with identical eligibility merge, and uncalled chips return", () => {
  const seats = [
    { seatId: "A", contribution: 100, eligible: true },
    { seatId: "B", contribution: 300, eligible: true },
    { seatId: "C", contribution: 300, eligible: true },
    { seatId: "D", contribution: 300, eligible: false },
  ]
  const split = partitionPots(seats)
  expect(split.refund).toBeNull()
  expect(split.pots).toEqual([
    { id: 0, amount: 400, contributors: ["A", "B", "C", "D"], eligibleSeats: ["A", "B", "C"] },
    { id: 1, amount: 600, contributors: ["B", "C", "D"], eligibleSeats: ["B", "C"] },
  ])
  const excess = partitionPots(seats.map((player, index) => index === 1 ? { ...player, contribution: 350 } : player))
  expect(excess).toEqual({ pots: split.pots, refund: { seatId: "B", amount: 50 } })
  const dead = partitionPots(seats.map((player, index) => index === 3 ? { ...player, contribution: 60 } : player))
  expect(dead.pots.map(({ amount, eligibleSeats }) => ({ amount, eligibleSeats }))).toEqual([
    { amount: 360, eligibleSeats: ["A", "B", "C"] }, { amount: 400, eligibleSeats: ["B", "C"] },
  ])
})

test("multi-level all-in awards three pots to different seats and returns the unmatched top layer", () => {
  const engine = table([60, 120, 250, 450], fourHands)
  accepted(engine.startHand())
  act(engine, "D", allIn)
  act(engine, "A", allIn)
  act(engine, "B", allIn)
  const settled = act(engine, "C", allIn)
  expect(settled.events.map(event => event.type)).toEqual([
    "action-taken", "uncalled-returned", "hole-cards-revealed", "board-revealed", "board-revealed", "board-revealed", "hand-settled",
  ])
  expect(settled.events[1]).toMatchObject({ seatId: "D", amount: 200, pot: 680 })
  expect(settled.snapshot.hand?.result).toMatchObject({
    pot: 680, eliminatedSeats: [],
    pots: [
      { id: 0, amount: 240, eligibleSeats: ["A", "B", "C", "D"], winners: ["A"], awards: [{ seatId: "A", amount: 240 }] },
      { id: 1, amount: 180, eligibleSeats: ["B", "C", "D"], winners: ["B"], awards: [{ seatId: "B", amount: 180 }] },
      { id: 2, amount: 260, eligibleSeats: ["C", "D"], winners: ["C"], awards: [{ seatId: "C", amount: 260 }] },
    ],
    players: [{ seatId: "A", stack: 240, net: 180 }, { seatId: "B", stack: 180, net: 60 },
      { seatId: "C", stack: 260, net: 10 }, { seatId: "D", stack: 200, net: -250 }],
  })
  expect(settled.snapshot.winner).toBeNull()
})

test("one seat wins several pots and three seats can be eliminated by the same hand", () => {
  const engine = table([450, 60, 120, 250], fourHands, { maxHands: 1 })
  accepted(engine.startHand())
  act(engine, "D", allIn)
  expect(engine.getSnapshot().hand?.legalActions).toEqual([fold, { type: "call", amount: 250 }])
  act(engine, "A", call)
  act(engine, "B", allIn)
  const settled = act(engine, "C", allIn)
  expect(settled.snapshot.hand?.result).toMatchObject({
    winners: ["A"], awards: [{ seatId: "A", amount: 680 }], eliminatedSeats: ["B", "C", "D"],
    pots: [{ winners: ["A"] }, { winners: ["A"] }, { winners: ["A"] }],
  })
  expect(settled.snapshot).toMatchObject({ winner: "A", result: { reason: "bust", rankings: [
    { seatId: "A", stack: 880, rank: 1 }, { seatId: "B", stack: 0, rank: 2 },
    { seatId: "C", stack: 0, rank: 2 }, { seatId: "D", stack: 0, rank: 2 },
  ] } })
  expect(engine.startHand()).toEqual({ ok: false, reason: "match-ended", events: [] })
})

test("folded chips fund both tiers without exposing the folded player's cards", () => {
  const engine = table([100, 300, 300, 300], fourHands)
  accepted(engine.startHand())
  act(engine, "D", raise(60))
  act(engine, "A", allIn)
  act(engine, "B", call)
  act(engine, "C", call)
  act(engine, "D", call)
  act(engine, "B", allIn)
  act(engine, "C", allIn)
  const settled = act(engine, "D", fold)
  expect(settled.snapshot.hand?.result).toMatchObject({ pots: [
    { id: 0, amount: 400, contributors: ["A", "B", "C", "D"], winners: ["A"] },
    { id: 1, amount: 400, contributors: ["B", "C"], winners: ["B"] },
  ] })
  expect(settled.events.find(event => event.type === "hole-cards-revealed")?.hands.map(hand => hand.seatId)).toEqual(["A", "B", "C"])
  expect(settled.snapshot.players[3].status).toBe("folded")
})

test("the last live player wins the dead blinds without a reveal", () => {
  const engine = table([100, 100, 100, 100, 100, 100])
  accepted(engine.startHand())
  let result
  for (const seat of ["D", "E", "F", "A", "B"]) result = act(engine, seat, fold)
  expect(result!.events.map(event => event.type)).toEqual(["action-taken", "uncalled-returned", "hand-settled"])
  expect(result!.snapshot.hand?.result).toMatchObject({
    reason: "fold", pot: 10, winners: ["C"], awards: [{ seatId: "C", amount: 10 }],
  })
  expect(result!.snapshot.hand?.board).toEqual([])
})

test("a tied pot awards the odd chip to the first winner clockwise after the button", () => {
  // Pitch order B, C, A. A and B play six-high straights, C plays the board.
  const engine = table([11, 100, 100], ["6d", "Kh", "6c", "Kd", "Qh", "Ad", "7c", "2c", "3d", "4h", "8c", "5s", "Tc", "9c"])
  accepted(engine.startHand())
  act(engine, "A", allIn)
  act(engine, "B", call)
  act(engine, "C", call)
  for (let street = 0; street < 3; street++) {
    act(engine, "B", check)
    act(engine, "C", check)
  }
  expect(engine.getSnapshot().hand?.result?.pots).toEqual([{
    id: 0, amount: 33, contributors: ["A", "B", "C"], eligibleSeats: ["A", "B", "C"], winners: ["A", "B"],
    awards: [{ seatId: "A", amount: 16 }, { seatId: "B", amount: 17 }],
  }])
})

test("the transition to heads-up avoids consecutive big blinds and keeps eliminated seats in place", () => {
  const engine = table([30, 100, 100], ["2c", "As", "Kh", "3d", "Ad", "Kd", "8c", "2h", "4d", "7s", "8d", "9s", "9h", "Tc"])
  accepted(engine.startHand())
  act(engine, "A", allIn)
  act(engine, "B", fold)
  const done = act(engine, "C", call)
  expect(done.snapshot.hand?.result?.eliminatedSeats).toEqual(["A"])
  expect(done.snapshot.winner).toBeNull()
  const headsUp = accepted(engine.startHand())
  expect(headsUp.snapshot.hand).toMatchObject({
    dealerSeat: "C", smallBlindSeat: "C", bigBlindSeat: "B", actingSeat: "C", participatingSeats: ["B", "C"],
  })
  expect(headsUp.snapshot.players[0]).toMatchObject({ seatId: "A", status: "eliminated", holeCards: [] })
  expect(headsUp.events.find(event => event.type === "hole-cards-dealt")?.hands.map(hand => hand.seatId)).toEqual(["B", "C"])
  act(engine, "C", call)
  expect(act(engine, "B", check).snapshot.hand).toMatchObject({ street: "flop", actingSeat: "B" })
  act(engine, "B", fold)
  expect(accepted(engine.startHand()).snapshot.hand).toMatchObject({ dealerSeat: "B", bigBlindSeat: "C" })
})

test("when the previous big blind is eliminated, the next surviving seat pays it heads-up", () => {
  const engine = table([100, 100, 30], ["2c", "Kh", "As", "3d", "Kd", "Ad", "8c", "2h", "4d", "7s", "8d", "9s", "9h", "Tc"])
  accepted(engine.startHand())
  act(engine, "A", raise(30))
  act(engine, "B", fold)
  expect(act(engine, "C", allIn).snapshot.hand?.result?.eliminatedSeats).toEqual(["C"])
  expect(accepted(engine.startHand()).snapshot.hand).toMatchObject({
    dealerSeat: "B", smallBlindSeat: "B", bigBlindSeat: "A", actingSeat: "B", participatingSeats: ["A", "B"],
  })
})

test("after an elimination leaves three live seats the button and both blinds complete a full rotation", () => {
  const engine = table([30, 100, 100, 100], ["Qs", "Js", "As", "Ks", "Qd", "Jd", "Ad", "Kd", ...fourHands.slice(8)])
  accepted(engine.startHand())
  act(engine, "D", raise(30))
  act(engine, "A", allIn)
  act(engine, "B", fold)
  expect(act(engine, "C", fold).snapshot.hand?.result?.eliminatedSeats).toEqual(["A"])
  for (const [dealer, small, big] of [["B", "C", "D"], ["C", "D", "B"], ["D", "B", "C"]]) {
    const { snapshot, events } = accepted(engine.startHand())
    expect(snapshot.players[0]).toMatchObject({ seatId: "A", status: "eliminated", holeCards: [] })
    expect(snapshot.hand).toMatchObject({ dealerSeat: dealer, smallBlindSeat: small, bigBlindSeat: big, actingSeat: dealer })
    expect(events.filter(event => event.type === "blind-posted").map(event => event.seatId)).toEqual([small, big])
    act(engine, dealer, fold)
    act(engine, small, fold)
  }
})

test("a hand limit settles first, then ranks by stack and preserves ties", () => {
  const engine = table([100, 100, 100], ["2c", "3c", "4c", "5c", "6c", "7c", "8c", "Ts", "Js", "Qs", "9c", "Ks", "Tc", "As"], { maxHands: 1 })
  accepted(engine.startHand())
  act(engine, "A", call)
  act(engine, "B", call)
  act(engine, "C", check)
  for (let street = 0; street < 3; street++) for (const seat of ["B", "C", "A"]) act(engine, seat, check)
  expect(engine.getSnapshot().result).toEqual({ reason: "hand-limit", rankings: ids.slice(0, 3).map(seatId => ({ seatId, stack: 100, rank: 1 })) })
  expect(engine.getSnapshot().winner).toBeNull()
  expect(engine.startHand()).toEqual({ ok: false, reason: "match-ended", events: [] })
})

test("rankings leave a gap after a tie below the chip leader", () => {
  const engine = table([100, 100, 100, 100], [], { maxHands: 1 })
  accepted(engine.startHand())
  for (const seat of ["D", "A", "B"]) act(engine, seat, fold)
  expect(engine.getSnapshot().result).toEqual({ reason: "hand-limit", rankings: [
    { seatId: "C", stack: 105, rank: 1 }, { seatId: "A", stack: 100, rank: 2 },
    { seatId: "D", stack: 100, rank: 2 }, { seatId: "B", stack: 95, rank: 4 },
  ] })
})

test("rejects invalid seat lists and preserves the safe-integer maximum when a full raise is unaffordable", () => {
  expect(() => table([100])).toThrow("two to six")
  expect(() => new HoldemEngine({
    players: Array.from({ length: 7 }, (_, index) => ({ seatId: `seat-${index}`, stack: 100 })),
  })).toThrow("two to six")
  expect(() => new HoldemEngine({ players: [{ seatId: "A", stack: 1 }, { seatId: "A", stack: 2 }] })).toThrow("distinct")
  expect(() => table([100, 0, 200])).toThrow("Each seat must start")
  expect(() => table([Number.MAX_SAFE_INTEGER, 1])).toThrow("safe integer")
  expect(() => table([100, 100], [], { maxHands: 0 })).toThrow("Hand limit")

  const largest = Math.floor(Number.MAX_SAFE_INTEGER / 2)
  const game = table([largest + 1, largest])
  accepted(game.startHand())
  act(game, "A", raise(largest - 1))
  expect(game.getSnapshot().hand?.legalActions).toContainEqual({ type: "raise", minTo: largest, maxTo: largest })
  act(game, "B", allIn)
  expect(act(game, "A", call).snapshot.players.reduce((total, player) => total + player.stack, 0)).toBe(Number.MAX_SAFE_INTEGER)
})

function randomFor(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 0x1_0000_0000
  }
}

test.each([2, 3, 4, 5, 6])("256 seeded %i-seat tables preserve bankroll, cards, eligibility and turn invariants", count => {
  const handLimit = 12
  for (let seed = 0; seed < 256; seed++) {
    const decide = randomFor(seed * 31 + count)
    const blinds = seed % 4 === 3 ? { small: 11, big: 23 } : { small: 5, big: 10 }
    const players = ids.slice(0, count).map((seatId, index) => ({
      seatId, stack: [
        () => 1 + Math.floor(decide() * 28),
        () => 50 + Math.floor(decide() * 700),
        () => index === seed % count ? 1 + Math.floor(decide() * blinds.big) : 250,
        () => 500,
      ][seed % 4](),
    }))
    const total = players.reduce((sum, row) => sum + row.stack, 0)
    const engine = new HoldemEngine({ players, blinds, maxHands: handLimit, random: randomFor(seed ^ (count << 16)) })
    const eliminated = new Set<string>()
    const settled = new Set<number>()
    let trace: Submission[] = []
    try {
      for (let step = 0; step < handLimit && !engine.getSnapshot().result; step++) {
        trace = []
        const folded = new Set<string>()
        let move = accepted(engine.startHand())
        for (;;) {
          const { players: seats, hand, result } = move.snapshot
          if (!hand) throw Error("Missing hand")
          const cards = [...hand.board, ...seats.flatMap(player => player.holeCards)]
          expect(new Set(cards).size).toBe(cards.length)
          expect(seats.map(player => player.seatId)).toEqual(players.map(player => player.seatId))
          expect(seats.every(player => [player.stack, player.contribution, player.streetContribution].every(
            amount => Number.isSafeInteger(amount) && amount >= 0) && player.contribution >= player.streetContribution)).toBe(true)
          expect(seats.reduce((sum, player) => sum + player.stack, 0) + hand.pot).toBe(total)
          expect(seats.reduce((sum, player) => sum + player.contribution, 0)).toBe(hand.pot)
          for (const seat of eliminated) {
            expect(hand.participatingSeats).not.toContain(seat)
            expect(seats.find(player => player.seatId === seat)).toMatchObject({ status: "eliminated", stack: 0, holeCards: [] })
          }

          for (const event of move.events) {
            if (event.type === "action-taken" && event.action.type === "fold") folded.add(event.seatId)
            if (event.type === "hole-cards-revealed") {
              expect(event.hands.every(player => !folded.has(player.seatId) && hand.participatingSeats.includes(player.seatId))).toBe(true)
            }
          }
          const settlements = move.events.filter(event => event.type === "hand-settled")
          expect(settlements).toHaveLength(hand.result ? 1 : 0)
          if (hand.result) {
            const outcome = hand.result
            expect(settled.has(hand.id)).toBe(false)
            settled.add(hand.id)
            expect(settlements[0].result).toEqual(outcome)
            expect(hand.actingSeat).toBeNull()
            expect(hand.legalActions).toEqual([])
            expect(hand.pot).toBe(0)
            expect(outcome.pots.reduce((sum, pot) => sum + pot.amount, 0)).toBe(outcome.pot)
            expect(outcome.awards.reduce((sum, award) => sum + award.amount, 0)).toBe(outcome.pot)
            expect(outcome.players.reduce((sum, player) => sum + player.net, 0)).toBe(0)
            for (const pot of outcome.pots) {
              expect(pot.eligibleSeats.length).toBeGreaterThan(0)
              expect(pot.winners.every(winner => pot.eligibleSeats.includes(winner) && !folded.has(winner))).toBe(true)
              expect(pot.awards.every(award => Number.isSafeInteger(award.amount) && award.amount >= 0)).toBe(true)
              expect(pot.awards.reduce((sum, award) => sum + award.amount, 0)).toBe(pot.amount)
            }
            for (const seatId of outcome.eliminatedSeats) {
              expect(eliminated.has(seatId)).toBe(false)
              eliminated.add(seatId)
              expect(seats.find(player => player.seatId === seatId)).toMatchObject({ status: "eliminated", stack: 0 })
            }
            if (result) {
              expect(result.rankings.map(player => player.stack)).toEqual(seats.map(player => player.stack).sort((a, b) => b - a))
              expect(engine.startHand()).toMatchObject({ ok: false, reason: "match-ended" })
            }
            break
          }

          const actor = seats.find(seat => seat.seatId === hand.actingSeat)
          expect(actor?.stack).toBeGreaterThan(0)
          expect(actor?.status).toBe("active")
          expect(folded.has(hand.actingSeat!)).toBe(false)
          expect(hand.legalActions.some(action => action.type === "call" || action.type === "check")).toBe(true)
          const passive = hand.legalActions.find(action => action.type === "call" || action.type === "check")!
          const option = decide() < 0.45 ? passive : hand.legalActions[Math.floor(decide() * hand.legalActions.length)]
          const action: ActionInput = "minTo" in option ? {
            type: option.type, to: [option.minTo, option.maxTo, option.minTo + Math.floor(decide() * (option.maxTo - option.minTo + 1))][Math.floor(decide() * 3)],
          } : { type: option.type }
          const submission = command(engine, action)
          trace.push(submission)
          if (trace.length > 512) throw Error("Exceeded per-hand action bound")
          move = accepted(engine.submit(submission))
        }
      }
      expect(engine.getSnapshot().result).not.toBeNull()
    } catch (cause) {
      throw Error(`Seats ${count}, seed ${seed}, starting stacks ${JSON.stringify(players)}, hand ${engine.getSnapshot().hand?.id}, actions ${JSON.stringify(trace)}`, { cause })
    }
  }
}, 20_000)

test("separate odd pots split among different pairs, including winners with a net loss", () => {
  const front: Card[] = [
    "6h", "6c", "6d", "Kh", "6s", "7h", "Kc", "Qc", "Qh", "7s",
    "Ac", "2d", "3d", "4h", "Ad", "5s", "Ah", "9c",
  ]
  const engine = table([11, 11, 22, 22, 22], front)
  accepted(engine.startHand())
  act(engine, "D", allIn)
  act(engine, "E", call)
  act(engine, "A", call)
  act(engine, "B", call)
  const { snapshot } = act(engine, "C", call)
  expect(snapshot.hand?.result).toMatchObject({
    pot: 88,
    pots: [
      { amount: 55, eligibleSeats: ["A", "B", "C", "D", "E"], winners: ["A", "B"], awards: [{ seatId: "A", amount: 27 }, { seatId: "B", amount: 28 }] },
      { amount: 33, eligibleSeats: ["C", "D", "E"], winners: ["C", "D"], awards: [{ seatId: "C", amount: 17 }, { seatId: "D", amount: 16 }] },
    ],
    players: [{ seatId: "A", net: 16 }, { seatId: "B", net: 17 }, { seatId: "C", net: -5 }, { seatId: "D", net: -6 }, { seatId: "E", net: -22 }],
    eliminatedSeats: ["E"],
  })
})

import { bestFive, compareHands, shuffleDeck, validateDeck, type Card, type HandValue } from "./cards"
import { partitionPots, splitPot, type ChipAmount, type Pot, type PotResult } from "./pots"

export type { Pot, PotResult } from "./pots"

export function wagerType(streetBet: number, to: number): "bet" | "raise" | undefined {
  if (to > streetBet) return streetBet === 0 ? "bet" : "raise"
}

export type SeatId = string
export type Street = "preflop" | "flop" | "turn" | "river"
export type SeatStatus = "active" | "folded" | "all-in" | "eliminated"

export function priceToMatch(
  opponents: readonly Pick<PlayerSnapshot, "status" | "streetContribution">[], streetBet: number,
): number {
  if (opponents.some(player => player.status === "active")) return streetBet
  // A lone seat with chips can only match live wagers actually posted.
  return opponents.reduce((highest, player) => player.status === "active" || player.status === "all-in"
    ? Math.max(highest, player.streetContribution) : highest, 0)
}

type BettingSeat = Pick<PlayerSnapshot, "status" | "streetContribution"> & { actedAt: number | null }

export function wagerRange(players: readonly (BettingSeat & { stack: number })[], actor: number, bet: number, lastFullRaise: number) {
  const player = players[actor]
  if (player.actedAt !== null && bet - player.actedAt < lastFullRaise) return
  if (!players.some(other => other !== player && other.status === "active" && other.stack + other.streetContribution > bet)) return
  const maxTo = player.streetContribution + player.stack
  const type = wagerType(bet, maxTo)
  if (type) return { type, minTo: Math.min(maxTo, bet + lastFullRaise), maxTo }
}

// Start after the big blind preflop, the dealer on later streets, or the last actor.
// A lone active player only acts when there are live chips left to match.
export function nextBettingStep(players: readonly BettingSeat[], after: number, streetBet: number, street: Street):
  number | "next-street" | "finish" {
  const active = players.flatMap((player, index) => player.status === "active" ? [index] : [])
  if (active.length === 0) return "finish"
  if (active.length === 1) {
    const [sole] = active
    const price = priceToMatch(players.filter((_, index) => index !== sole), streetBet)
    return players[sole].streetContribution < price ? sole : "finish"
  }
  for (let offset = 1; offset <= players.length; offset++) {
    const index = (after + offset) % players.length
    const player = players[index]
    if (player.status === "active" && (player.actedAt === null || player.streetContribution < streetBet)) return index
  }
  return street === "river" ? "finish" : "next-street"
}

export function chipsToCall(stack: number, streetContribution: number, price: number): number {
  return Math.min(stack, Math.max(0, price - streetContribution))
}

export type Action =
  | { readonly type: "fold" | "check" | "call" }
  | { readonly type: "bet" | "raise"; readonly to: number }

export type ActionInput = Action | { readonly type: "all-in" }

export type LegalAction =
  | { readonly type: "fold" | "check" }
  | { readonly type: "call" | "all-in"; readonly amount: number }
  | { readonly type: "bet" | "raise"; readonly minTo: number; readonly maxTo: number }

export interface Submission {
  readonly handId: number
  readonly actionVersion: number
  readonly seatId: SeatId
  readonly action: ActionInput
}

interface SeatStack {
  readonly seatId: SeatId
  readonly stack: number
}

export interface MatchOptions {
  readonly players: readonly SeatStack[]
  readonly maxHands?: number | null
  readonly blinds?: { readonly small: number; readonly big: number }
  readonly random?: () => number
  /** Full deck in draw order, reused for each hand when supplied. */
  readonly deck?: readonly Card[]
  readonly randomForHand?: (handId: number) => () => number
}

export interface PlayerSnapshot extends SeatStack {
  readonly status: SeatStatus
  readonly streetContribution: number
  readonly contribution: number
  readonly holeCards: readonly Card[]
}

interface SeatCards {
  readonly seatId: SeatId
  readonly cards: readonly Card[]
}

export type HandOutcome = {
  readonly pot: number
  readonly winners: readonly SeatId[]
  readonly awards: readonly ChipAmount[]
} & (
  | { readonly reason: "fold" }
  | { readonly reason: "showdown"; readonly hands: readonly (SeatCards & { readonly value: HandValue })[] }
)

export interface PlayerSettlement extends SeatStack {
  readonly startingStack: number
  readonly net: number
  readonly status: SeatStatus
}

export type HandResult = HandOutcome & {
  readonly pots: readonly PotResult[]
  readonly players: readonly PlayerSettlement[]
  readonly eliminatedSeats: readonly SeatId[]
}

export interface MatchResult {
  readonly reason: "bust" | "hand-limit"
  readonly rankings: readonly (SeatStack & { readonly rank: number })[]
}

export function rankStacks(players: readonly SeatStack[]): MatchResult["rankings"] {
  const descending = [...players].sort((first, second) => second.stack - first.stack)
  let rank = 0
  return descending.map(({ seatId, stack }, index) => {
    if (index === 0 || descending[index - 1].stack !== stack) rank = index + 1
    return { seatId, stack, rank }
  })
}

interface HandSnapshot {
  readonly id: number
  readonly actionVersion: number
  readonly dealerSeat: SeatId
  readonly smallBlindSeat: SeatId
  readonly bigBlindSeat: SeatId
  readonly participatingSeats: readonly SeatId[]
  /** Legacy alias for the acting seat’s effective price, or zero with no actor. */
  readonly currentBet: number
  /** Nominal wager on this street, including a full big blind when it is posted short. */
  readonly streetBet: number
  /** Effective total street contribution to match, before any stack cap. */
  readonly actingBetToMatch: number | null
  /** Additional chips the current seat can legally call with. */
  readonly actingCallAmount: number
  readonly actingSeat: SeatId | null
  readonly street: Street
  readonly board: readonly Card[]
  readonly pot: number
  readonly lastFullRaise: number
  readonly legalActions: readonly LegalAction[]
  readonly result: HandResult | null
}

export interface MatchSnapshot {
  readonly blinds: { readonly small: number; readonly big: number }
  readonly players: readonly PlayerSnapshot[]
  readonly hand: HandSnapshot | null
  readonly winner: SeatId | null
  readonly result: MatchResult | null
}

type ChipMovement = ChipAmount & {
  readonly status?: SeatStatus
  readonly stack: number
  readonly streetContribution: number
  readonly pot: number
}

export type GameEvent = { readonly handId: number } & (
  | { readonly type: "hand-started"; readonly dealerSeat: SeatId }
  | ({ readonly type: "blind-posted"; readonly blind: "small" | "big" } & ChipMovement)
  | { readonly type: "hole-cards-dealt"; readonly hands: readonly SeatCards[]; readonly dealOrder?: readonly SeatId[] }
  | { readonly type: "hole-cards-revealed"; readonly hands: readonly SeatCards[] }
  | { readonly type: "acting-seat-changed"; readonly seatId: SeatId; readonly actionVersion: number; readonly callAmount?: number }
  | ({ readonly type: "action-taken"; readonly action: Action; readonly actionVersion: number } & ChipMovement)
  | { readonly type: "board-revealed"; readonly street: Exclude<Street, "preflop">; readonly cards: readonly Card[] }
  | ({ readonly type: "uncalled-returned" } & ChipMovement)
  | { readonly type: "hand-settled"; readonly result: HandResult; readonly stacks: readonly SeatStack[] }
  | { readonly type: "match-ended"; readonly winner: SeatId | null }
)

type Rejection = "hand-in-progress" | "match-ended" | "no-active-turn" | "stale-turn" | "wrong-seat" | "illegal-action"

export type Transition =
  | { readonly ok: true; readonly snapshot: MatchSnapshot; readonly events: readonly GameEvent[] }
  | { readonly ok: false; readonly reason: Rejection; readonly events: readonly [] }

interface PlayerState {
  readonly seatId: SeatId
  stack: number
  contribution: number
  streetContribution: number
  holeCards: Card[]
  status: SeatStatus
  /** Current street price after this seat last checked, called, bet or raised. Blinds do not count as actions. */
  actedAt: number | null
}

interface HandState {
  readonly id: number
  readonly dealer: number
  readonly smallBlind: number
  readonly bigBlind: number
  readonly participants: readonly number[]
  readonly openingStacks: readonly number[]
  readonly deck: readonly Card[]
  nextCard: number
  actionVersion: number
  acting: number | null
  street: Street
  board: Card[]
  bet: number
  lastFullRaise: number
  result: HandResult | null
}

function positiveChips(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount > 0
}

function rejected(reason: Rejection): Transition {
  return { ok: false, reason, events: [] }
}

function eligible({ status }: PlayerState) {
  return status === "active" || status === "all-in"
}

export class HoldemEngine {
  readonly #players: PlayerState[]
  readonly #blinds: NonNullable<MatchOptions["blinds"]>
  readonly #random: () => number
  readonly #randomForHand?: MatchOptions["randomForHand"]
  readonly #deck?: readonly Card[]
  #maxHands: number | null
  #hand: HandState | null = null
  #winner: SeatId | null = null
  #result: MatchResult | null = null

  constructor(options: MatchOptions) {
    const { players } = options
    if (players.length < 2 || players.length > 6 || players.some(player => !player.seatId.trim())
      || new Set(players.map(player => player.seatId)).size !== players.length) {
      throw new RangeError("Expected two to six distinct, nonempty seat IDs")
    }
    if (players.some(player => !positiveChips(player.stack)) || !positiveChips(players.reduce((sum, { stack }) => sum + stack, 0))) {
      throw new RangeError("Each seat must start with chips and the total must be a safe integer")
    }
    const { small, big } = options.blinds ?? { small: 5, big: 10 }
    if (!positiveChips(small) || !positiveChips(big) || small >= big) {
      throw new RangeError("Blinds must be positive integers with small < big")
    }
    this.#maxHands = options.maxHands ?? null
    if (this.#maxHands !== null && !positiveChips(this.#maxHands)) throw new RangeError("Hand limit must be a positive safe integer")
    this.#randomForHand = options.randomForHand
    if (options.deck) {
      validateDeck(options.deck)
      this.#deck = [...options.deck]
    }
    this.#players = players.map(({ seatId, stack }) => ({
      seatId, stack, contribution: 0, streetContribution: 0, holeCards: [], status: "active", actedAt: null,
    }))
    this.#blinds = { small, big }
    this.#random = options.random ?? Math.random
  }

  get maxHands(): number | null { return this.#maxHands }

  setHandLimit(maxHands: number | null): void {
    if (this.#hand) throw new Error("Set the hand limit before starting the match")
    if (maxHands !== null && !positiveChips(maxHands)) throw new RangeError("Hand limit must be a positive safe integer")
    this.#maxHands = maxHands
  }

  getSnapshot(): MatchSnapshot {
    const hand = this.#hand
    const legalActions = hand ? this.#legalActions(hand) : []
    const call = legalActions.find(action => action.type === "call")
    const actingBetToMatch = hand && hand.acting !== null ? this.#price(hand, hand.acting) : null
    return structuredClone({
      blinds: this.#blinds,
      players: this.#players.map(({ actedAt: _actedAt, ...player }) => player),
      winner: this.#winner,
      result: this.#result,
      hand: hand && {
        id: hand.id,
        actionVersion: hand.actionVersion,
        dealerSeat: this.#players[hand.dealer].seatId,
        smallBlindSeat: this.#players[hand.smallBlind].seatId,
        bigBlindSeat: this.#players[hand.bigBlind].seatId,
        participatingSeats: hand.participants.map(seat => this.#players[seat].seatId),
        currentBet: actingBetToMatch ?? 0,
        streetBet: hand.result ? 0 : hand.bet,
        actingBetToMatch,
        actingCallAmount: call && "amount" in call ? call.amount : 0,
        actingSeat: hand.acting === null ? null : this.#players[hand.acting].seatId,
        street: hand.street,
        board: hand.board,
        pot: this.#pot(),
        lastFullRaise: hand.lastFullRaise,
        legalActions,
        result: hand.result,
      },
    })
  }

  startHand(): Transition {
    const previous = this.#hand
    if (this.#result) return rejected("match-ended")
    if (previous && !previous.result) return rejected("hand-in-progress")

    const participants = this.#players.flatMap(({ stack }, seat) => stack > 0 ? [seat] : [])
    const nextLive = (seat: number) => this.#clockwiseAfter(seat).find(next => participants.includes(next))!
    const headsUp = participants.length === 2
    // With two players remaining, move the big blind first. This can leave the button
    // on its previous seat when a three-handed small blind has just busted.
    const headsUpBigBlind = headsUp && previous ? nextLive(previous.bigBlind) : undefined
    const dealer = headsUpBigBlind === undefined
      ? (previous ? nextLive(previous.dealer) : participants[0]) : nextLive(headsUpBigBlind)
    const smallBlind = headsUp ? dealer : nextLive(dealer)
    const bigBlind = headsUpBigBlind ?? nextLive(smallBlind)
    const hand: HandState = {
      id: (previous?.id ?? 0) + 1, dealer, smallBlind, bigBlind, participants,
      openingStacks: this.#players.map(({ stack }) => stack),
      deck: this.#deck ?? shuffleDeck(this.#randomForHand?.((previous?.id ?? 0) + 1) ?? this.#random), nextCard: 0,
      actionVersion: 0, acting: null, street: "preflop", board: [],
      bet: this.#blinds.big, lastFullRaise: this.#blinds.big, result: null,
    }
    this.#hand = hand
    for (const player of this.#players) {
      player.holeCards = []
      player.actedAt = null
      player.status = player.stack > 0 ? "active" : "eliminated"
    }

    const events: GameEvent[] = [{ type: "hand-started", handId: hand.id, dealerSeat: this.#players[dealer].seatId }]
    for (const [blind, seat] of [["small", smallBlind], ["big", bigBlind]] as const) {
      const player = this.#players[seat]
      events.push({ type: "blind-posted", handId: hand.id, blind, ...this.#commit(player, Math.min(player.stack, this.#blinds[blind])) })
    }

    const dealOrder = this.#clockwiseAfter(dealer).filter(seat => participants.includes(seat))
    for (let card = 0; card < 2; card++) {
      for (const seat of dealOrder) this.#players[seat].holeCards.push(hand.deck[hand.nextCard++])
    }
    events.push({ type: "hole-cards-dealt", handId: hand.id, hands: this.#seatCards(participants),
      dealOrder: dealOrder.map(seat => this.#players[seat].seatId),
    })
    this.#advance(hand, bigBlind, events)
    return this.#accepted(events)
  }

  submit(command: Submission): Transition {
    const hand = this.#hand
    if (!hand || hand.acting === null) return rejected("no-active-turn")
    if (!command || command.handId !== hand.id || command.actionVersion !== hand.actionVersion) return rejected("stale-turn")
    const actor = hand.acting
    const player = this.#players[actor]
    if (command.seatId !== player.seatId) return rejected("wrong-seat")

    const options = this.#legalActions(hand)
    const action = normalize(command.action, options)
    if (!action) return rejected("illegal-action")

    const price = this.#price(hand, actor)
    const amount = "to" in action ? action.to - player.streetContribution
      : action.type === "call" ? Math.min(player.stack, price - player.streetContribution) : 0
    if ("to" in action) {
      hand.lastFullRaise = Math.max(hand.lastFullRaise, action.to - hand.bet)
      hand.bet = action.to
    }
    player.actedAt = "to" in action ? action.to : price
    if (action.type === "fold") player.status = "folded"

    const events: GameEvent[] = [{
      type: "action-taken", handId: hand.id, actionVersion: hand.actionVersion, action, ...this.#commit(player, amount),
    }]
    this.#advance(hand, actor, events)
    return this.#accepted(events)
  }

  #clockwiseAfter(seat: number): number[] {
    return this.#players.map((_, offset) => (seat + offset + 1) % this.#players.length)
  }

  #price(hand: HandState, acting: number): number {
    return priceToMatch(this.#players.filter((_, seat) => seat !== acting), hand.bet)
  }

  #legalActions(hand: HandState): readonly LegalAction[] {
    if (hand.acting === null) return []
    const player = this.#players[hand.acting]
    const toCall = chipsToCall(player.stack, player.streetContribution, this.#price(hand, hand.acting))
    const legal: LegalAction[] = [{ type: "fold" }, toCall > 0 ? { type: "call", amount: toCall } : { type: "check" }]
    const range = wagerRange(this.#players, hand.acting, hand.bet, hand.lastFullRaise)
    if (range) {
      legal.push(range, { type: "all-in", amount: player.stack })
    } else if (player.stack <= toCall) {
      legal.push({ type: "all-in", amount: player.stack })
    }
    return legal
  }

  #advance(hand: HandState, after: number, events: GameEvent[]) {
    const next = nextBettingStep(this.#players, after, hand.bet, hand.street)
    if (typeof next === "number") {
      this.#actNext(hand, events, next)
    } else if (next === "finish") {
      this.#finishHand(hand, hand.participants.filter(seat => eligible(this.#players[seat])), events)
    } else {
      for (const player of this.#players) {
        player.streetContribution = 0
        player.actedAt = null
      }
      hand.bet = 0
      hand.lastFullRaise = this.#blinds.big
      this.#revealNextStreet(hand, events)
      this.#advance(hand, hand.dealer, events)
    }
  }

  #actNext(hand: HandState, events: GameEvent[], seat: number) {
    hand.acting = seat
    hand.actionVersion++
    const call = this.#legalActions(hand).find(action => action.type === "call")
    events.push({ type: "acting-seat-changed", handId: hand.id, seatId: this.#players[seat].seatId, actionVersion: hand.actionVersion,
      callAmount: call && "amount" in call ? call.amount : 0 })
  }

  #revealNextStreet(hand: HandState, events: GameEvent[]) {
    const street = hand.street === "preflop" ? "flop" : hand.street === "flop" ? "turn" : "river"
    const count = street === "flop" ? 3 : 1
    hand.nextCard++ // Burn one card before each street.
    const cards = hand.deck.slice(hand.nextCard, hand.nextCard + count)
    hand.board.push(...cards)
    hand.nextCard += count
    hand.street = street
    events.push({ type: "board-revealed", handId: hand.id, street, cards })
  }

  #finishHand(hand: HandState, live: readonly number[], events: GameEvent[]) {
    const { pots, refund } = partitionPots(this.#players.map(player => ({
      seatId: player.seatId, contribution: player.contribution, eligible: eligible(player),
    })))
    if (refund) {
      const player = this.#players.find(({ seatId }) => seatId === refund.seatId)!
      player.stack += refund.amount
      player.contribution -= refund.amount
      player.streetContribution -= refund.amount
      if (player.status === "all-in") player.status = "active"
      events.push({ type: "uncalled-returned", handId: hand.id, ...this.#movement(player, refund.amount) })
    }
    if (live.length === 1) {
      this.#settle(hand, pots, events)
    } else {
      const tabled = this.#seatCards(live)
      events.push({ type: "hole-cards-revealed", handId: hand.id, hands: tabled })
      while (hand.street !== "river") this.#revealNextStreet(hand, events)
      const hands = tabled.map(({ seatId, cards }) => ({ seatId, cards, value: bestFive([...cards, ...hand.board]) }))
      this.#settle(hand, pots, events, hands)
    }
  }

  #settle(hand: HandState, pots: readonly Pot[], events: GameEvent[], hands?: Extract<HandOutcome, { reason: "showdown" }>["hands"]) {
    const pot = this.#pot()
    const values = new Map(hands?.map(({ seatId, value }) => [seatId, value]))
    const clockwise = this.#clockwiseAfter(hand.dealer).map(seat => this.#players[seat].seatId)
    const totals = new Map<SeatId, number>()
    const resolved = pots.map(entry => {
      const winners: SeatId[] = []
      for (const seat of entry.eligibleSeats) {
        const comparison = hands && winners.length ? compareHands(values.get(seat)!, values.get(winners[0])!) : 1
        if (comparison > 0) winners.length = 0
        if (comparison >= 0) winners.push(seat)
      }
      const result = splitPot(entry, winners, clockwise)
      for (const { seatId, amount } of result.awards) totals.set(seatId, (totals.get(seatId) ?? 0) + amount)
      return result
    })

    const awards: ChipAmount[] = []
    const eliminatedSeats: SeatId[] = []
    const players = this.#players.map((player, index): PlayerSettlement => {
      const { seatId } = player
      const amount = totals.get(seatId)
      if (amount !== undefined) {
        awards.push({ seatId, amount })
        player.stack += amount
      }
      player.contribution = 0
      player.streetContribution = 0
      const startingStack = hand.openingStacks[index]
      if (player.stack === 0) {
        player.status = "eliminated"
        if (startingStack > 0) eliminatedSeats.push(seatId)
      } else if (player.status === "all-in") {
        player.status = "active"
      }
      return { seatId, stack: player.stack, startingStack, net: player.stack - startingStack, status: player.status }
    })
    hand.acting = null
    const outcome = { pot, awards, winners: awards.map(award => award.seatId), pots: resolved, players, eliminatedSeats }
    hand.result = hands ? { ...outcome, reason: "showdown", hands } : { ...outcome, reason: "fold" }
    events.push({
      type: "hand-settled", handId: hand.id, result: hand.result,
      stacks: players.map(({ seatId, stack }) => ({ seatId, stack })),
    })

    const survivors = players.filter(({ stack }) => stack > 0)
    if (survivors.length === 1 || hand.id === this.#maxHands) {
      this.#winner = survivors.length === 1 ? survivors[0].seatId : null
      this.#result = { reason: this.#winner === null ? "hand-limit" : "bust", rankings: rankStacks(players) }
      events.push({ type: "match-ended", handId: hand.id, winner: this.#winner })
    }
  }

  #commit(player: PlayerState, amount: number): ChipMovement {
    player.stack -= amount
    player.contribution += amount
    player.streetContribution += amount
    if (player.stack === 0) player.status = "all-in"
    return this.#movement(player, amount)
  }

  #movement({ seatId, stack, streetContribution, status }: PlayerState, amount: number): ChipMovement {
    return { seatId, stack, streetContribution, amount, pot: this.#pot(), status }
  }

  #pot(): number {
    return this.#players.reduce((sum, { contribution }) => sum + contribution, 0)
  }

  #seatCards(seats: readonly number[]): SeatCards[] {
    return seats.map(seat => ({ seatId: this.#players[seat].seatId, cards: this.#players[seat].holeCards }))
  }

  #accepted(events: GameEvent[]): Transition {
    return { ok: true, snapshot: this.getSnapshot(), events: structuredClone(events) }
  }
}

function normalize(input: ActionInput, legal: readonly LegalAction[]): Action | undefined {
  const option = legal.find(({ type }) => type === input?.type)
  if (!option) return
  if (option.type === "all-in") {
    const wager = legal.find((option) => "minTo" in option)
    return wager ? { type: wager.type, to: wager.maxTo } : { type: "call" }
  }
  if ("minTo" in option) {
    if (!("to" in input) || !Number.isSafeInteger(input.to) || input.to < option.minTo || input.to > option.maxTo) return
    return { type: option.type, to: input.to }
  }
  return { type: option.type }
}

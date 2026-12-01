import { bestFive, compareHands, shuffleDeck, validateDeck, type Card, type HandValue } from "./cards"

export type SeatId = string
export type Street = "preflop" | "flop" | "turn" | "river"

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
  readonly players: readonly [SeatStack, SeatStack]
  readonly blinds?: { readonly small: number; readonly big: number }
  readonly random?: () => number
  /** Full deck in draw order, reused for each hand when supplied. */
  readonly deck?: readonly Card[]
}

interface PlayerSnapshot extends SeatStack {
  readonly streetContribution: number
  readonly contribution: number
  readonly holeCards: readonly Card[]
}

interface SeatCards {
  readonly seatId: SeatId
  readonly cards: readonly Card[]
}

interface ChipAmount {
  readonly seatId: SeatId
  readonly amount: number
}

export type HandResult = {
  readonly pot: number
  readonly winners: readonly SeatId[]
  readonly awards: readonly ChipAmount[]
} & (
  | { readonly reason: "fold" }
  | { readonly reason: "showdown"; readonly hands: readonly (SeatCards & { readonly value: HandValue })[] }
)

interface HandSnapshot {
  readonly id: number
  readonly actionVersion: number
  readonly dealerSeat: SeatId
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
  readonly players: readonly [PlayerSnapshot, PlayerSnapshot]
  readonly hand: HandSnapshot | null
  readonly winner: SeatId | null
}

type ChipMovement = ChipAmount & {
  readonly stack: number
  readonly streetContribution: number
  readonly pot: number
}

export type GameEvent = { readonly handId: number } & (
  | { readonly type: "hand-started"; readonly dealerSeat: SeatId }
  | ({ readonly type: "blind-posted"; readonly blind: "small" | "big" } & ChipMovement)
  | { readonly type: "hole-cards-dealt"; readonly hands: readonly SeatCards[] }
  | { readonly type: "hole-cards-revealed"; readonly hands: readonly SeatCards[] }
  | { readonly type: "acting-seat-changed"; readonly seatId: SeatId; readonly actionVersion: number }
  | ({ readonly type: "action-taken"; readonly action: Action; readonly actionVersion: number } & ChipMovement)
  | { readonly type: "board-revealed"; readonly street: Exclude<Street, "preflop">; readonly cards: readonly Card[] }
  | ({ readonly type: "uncalled-returned" } & ChipMovement)
  | { readonly type: "hand-settled"; readonly result: HandResult; readonly stacks: readonly SeatStack[] }
  | { readonly type: "match-ended"; readonly winner: SeatId }
)

type Rejection = "hand-in-progress" | "match-ended" | "no-active-turn" | "stale-turn" | "wrong-seat" | "illegal-action"

export type Transition =
  | { readonly ok: true; readonly snapshot: MatchSnapshot; readonly events: readonly GameEvent[] }
  | { readonly ok: false; readonly reason: Rejection; readonly events: readonly [] }

type SeatIndex = 0 | 1

interface PlayerState {
  readonly seatId: SeatId
  stack: number
  contribution: number
  streetContribution: number
  holeCards: Card[]
}

interface HandState {
  readonly id: number
  readonly dealer: SeatIndex
  readonly deck: readonly Card[]
  nextCard: number
  actionVersion: number
  acting: SeatIndex | null
  pending: SeatIndex[]
  street: Street
  board: Card[]
  lastFullRaise: number
  result: HandResult | null
}

function opponent(seat: SeatIndex): SeatIndex {
  return seat === 0 ? 1 : 0
}

function positiveChips(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount > 0
}

function rejected(reason: Rejection): Transition {
  return { ok: false, reason, events: [] }
}

export class HoldemEngine {
  readonly #players: [PlayerState, PlayerState]
  readonly #blinds: NonNullable<MatchOptions["blinds"]>
  readonly #random: () => number
  readonly #deck?: readonly Card[]
  #hand: HandState | null = null
  #winner: SeatId | null = null

  constructor(options: MatchOptions) {
    const [first, second] = options.players
    if (options.players.length !== 2 || !first.seatId.trim() || !second.seatId.trim() || first.seatId === second.seatId) {
      throw new RangeError("Expected two distinct, nonempty seat IDs")
    }
    if (!positiveChips(first.stack) || !positiveChips(second.stack) || !positiveChips(first.stack + second.stack)) {
      throw new RangeError("Each seat must start with chips and the total must be a safe integer")
    }
    const { small, big } = options.blinds ?? { small: 5, big: 10 }
    if (!positiveChips(small) || !positiveChips(big) || small >= big) {
      throw new RangeError("Blinds must be positive integers with small < big")
    }
    if (options.deck) {
      validateDeck(options.deck)
      this.#deck = [...options.deck]
    }
    const createPlayer = ({ seatId, stack }: SeatStack): PlayerState => ({
      seatId, stack, contribution: 0, streetContribution: 0, holeCards: [],
    })
    this.#players = [createPlayer(first), createPlayer(second)]
    this.#blinds = { small, big }
    this.#random = options.random ?? Math.random
  }

  getSnapshot(): MatchSnapshot {
    const hand = this.#hand
    return structuredClone({
      blinds: this.#blinds,
      players: this.#players,
      winner: this.#winner,
      hand: hand && {
        id: hand.id,
        actionVersion: hand.actionVersion,
        dealerSeat: this.#players[hand.dealer].seatId,
        actingSeat: hand.acting === null ? null : this.#players[hand.acting].seatId,
        street: hand.street,
        board: hand.board,
        pot: this.#pot(),
        lastFullRaise: hand.lastFullRaise,
        legalActions: this.#legalActions(hand),
        result: hand.result,
      },
    })
  }

  startHand(): Transition {
    const previous = this.#hand
    if (this.#winner !== null) return rejected("match-ended")
    if (previous && !previous.result) return rejected("hand-in-progress")

    const dealer = previous ? opponent(previous.dealer) : 0
    const bigBlind = opponent(dealer)
    const hand: HandState = {
      id: (previous?.id ?? 0) + 1,
      dealer,
      deck: this.#deck ?? shuffleDeck(this.#random),
      nextCard: 0,
      actionVersion: 0,
      acting: null,
      pending: [dealer, bigBlind],
      street: "preflop",
      board: [],
      lastFullRaise: this.#blinds.big,
      result: null,
    }
    this.#hand = hand

    const smallPlayer = this.#players[dealer]
    const bigPlayer = this.#players[bigBlind]
    const events: GameEvent[] = [{ type: "hand-started", handId: hand.id, dealerSeat: smallPlayer.seatId }]
    events.push({ type: "blind-posted", handId: hand.id, blind: "small", ...this.#commit(smallPlayer, Math.min(smallPlayer.stack, this.#blinds.small)) })
    events.push({ type: "blind-posted", handId: hand.id, blind: "big", ...this.#commit(bigPlayer, Math.min(bigPlayer.stack, this.#blinds.big)) })

    // Deal one card at a time, starting off the button.
    bigPlayer.holeCards = [hand.deck[0], hand.deck[2]]
    smallPlayer.holeCards = [hand.deck[1], hand.deck[3]]
    hand.nextCard = 4
    events.push({ type: "hole-cards-dealt", handId: hand.id, hands: this.#seatCards() })
    this.#advance(hand, events)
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

    const otherPlayer = this.#players[opponent(actor)]
    const amount = "to" in action ? action.to - player.streetContribution
      : action.type === "call" ? Math.min(player.stack, otherPlayer.streetContribution - player.streetContribution) : 0

    if ("to" in action) {
      const previousBet = Math.max(player.streetContribution, otherPlayer.streetContribution)
      hand.lastFullRaise = Math.max(hand.lastFullRaise, action.to - previousBet)
      hand.pending = [opponent(actor)]
    } else {
      hand.pending = hand.pending.filter((seat) => seat !== actor)
    }

    const events: GameEvent[] = [{
      type: "action-taken", handId: hand.id, actionVersion: hand.actionVersion, action, ...this.#commit(player, amount),
    }]
    if (action.type === "fold") {
      this.#returnUncalled(hand, events)
      this.#settle(hand, events, [otherPlayer.seatId])
    } else {
      this.#advance(hand, events)
    }
    return this.#accepted(events)
  }

  #legalActions(hand: HandState): LegalAction[] {
    if (hand.acting === null) return []
    const player = this.#players[hand.acting]
    const other = this.#players[opponent(hand.acting)]
    const toCall = other.streetContribution - player.streetContribution
    const legal: LegalAction[] = [{ type: "fold" }]

    if (toCall > 0) legal.push({ type: "call", amount: Math.min(toCall, player.stack) })
    else legal.push({ type: "check" })

    const bet = Math.max(player.streetContribution, other.streetContribution)
    const maxTo = player.streetContribution + player.stack
    if (other.stack > 0 && maxTo > bet) {
      // A short shove is the only legal amount when the full raise is unaffordable.
      const minTo = maxTo - bet < hand.lastFullRaise ? maxTo : bet + hand.lastFullRaise
      legal.push({ type: bet === 0 ? "bet" : "raise", minTo, maxTo })
      legal.push({ type: "all-in", amount: player.stack })
    } else if (player.stack <= toCall) {
      legal.push({ type: "all-in", amount: player.stack })
    }
    return legal
  }

  #advance(hand: HandState, events: GameEvent[]) {
    const [first, second] = this.#players
    const allIn = first.stack === 0 ? 0 : second.stack === 0 ? 1 : null
    if (allIn !== null) {
      const remaining = opponent(allIn)
      const player = this.#players[remaining]
      if (player.stack > 0 && player.streetContribution < this.#players[allIn].streetContribution) {
        this.#actNext(hand, events, remaining)
      } else {
        this.#showdown(hand, events)
      }
      return
    }

    if (hand.pending.length === 0) {
      if (hand.street === "river") {
        this.#showdown(hand, events)
        return
      }
      for (const player of this.#players) player.streetContribution = 0
      hand.lastFullRaise = this.#blinds.big
      this.#revealNextStreet(hand, events)
      hand.pending = [opponent(hand.dealer), hand.dealer]
    }
    this.#actNext(hand, events, hand.pending[0])
  }

  #actNext(hand: HandState, events: GameEvent[], seat: SeatIndex) {
    hand.acting = seat
    hand.actionVersion++
    events.push({ type: "acting-seat-changed", handId: hand.id, seatId: this.#players[seat].seatId, actionVersion: hand.actionVersion })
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

  #showdown(hand: HandState, events: GameEvent[]) {
    this.#returnUncalled(hand, events)
    const tabled = this.#seatCards()
    events.push({ type: "hole-cards-revealed", handId: hand.id, hands: tabled })
    while (hand.street !== "river") this.#revealNextStreet(hand, events)

    const hands = tabled.map(({ seatId, cards }) => ({ seatId, cards, value: bestFive([...cards, ...hand.board]) }))
    const [first, second] = hands
    const comparison = compareHands(first.value, second.value)
    const winners = comparison === 0 ? [first.seatId, second.seatId] : [comparison > 0 ? first.seatId : second.seatId]
    this.#settle(hand, events, winners, hands)
  }

  #returnUncalled(hand: HandState, events: GameEvent[]) {
    const [first, second] = this.#players
    const difference = first.contribution - second.contribution
    if (difference === 0) return
    const player = difference > 0 ? first : second
    const amount = Math.abs(difference)
    player.stack += amount
    player.contribution -= amount
    player.streetContribution -= amount
    events.push({ type: "uncalled-returned", handId: hand.id, ...this.#movement(player, amount) })
  }

  #settle(hand: HandState, events: GameEvent[], winners: SeatId[], hands?: Extract<HandResult, { reason: "showdown" }>["hands"]) {
    const pot = this.#pot()
    const share = pot / winners.length
    const awards = winners.map((seatId) => ({ seatId, amount: share }))
    for (const player of this.#players) {
      if (winners.includes(player.seatId)) player.stack += share
      player.contribution = 0
      player.streetContribution = 0
    }
    hand.acting = null
    hand.pending = []
    hand.result = hands ? { reason: "showdown", pot, winners, awards, hands } : { reason: "fold", pot, winners, awards }
    events.push({
      type: "hand-settled", handId: hand.id, result: hand.result,
      stacks: this.#players.map(({ seatId, stack }) => ({ seatId, stack })),
    })

    if (this.#players.some(({ stack }) => stack === 0)) {
      this.#winner = this.#players[0].stack > 0 ? this.#players[0].seatId : this.#players[1].seatId
      events.push({ type: "match-ended", handId: hand.id, winner: this.#winner })
    }
  }

  #commit(player: PlayerState, amount: number): ChipMovement {
    player.stack -= amount
    player.contribution += amount
    player.streetContribution += amount
    return this.#movement(player, amount)
  }

  #movement({ seatId, stack, streetContribution }: PlayerState, amount: number): ChipMovement {
    return { seatId, stack, streetContribution, amount, pot: this.#pot() }
  }

  #pot(): number {
    return this.#players[0].contribution + this.#players[1].contribution
  }

  #seatCards(): SeatCards[] {
    return this.#players.map(({ seatId, holeCards }) => ({ seatId, cards: holeCards }))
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

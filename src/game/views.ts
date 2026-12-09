import type { Card } from "../holdem/cards"
import type { GameEvent, HandOutcome, HandResult, MatchSnapshot, SeatId, Street } from "../holdem/engine"
import type { SeatMemory } from "./memory"

type Player = MatchSnapshot["players"][number]
type Hand = NonNullable<MatchSnapshot["hand"]>
type PublicPlayer = Pick<Player, "seatId" | "stack" | "contribution" | "streetContribution">
type BlindInfo = MatchSnapshot["blinds"]

export type Viewpoint = { readonly kind: "player"; readonly seatId: SeatId } | { readonly kind: "spectator" }

export type PublicAction = Extract<GameEvent, { type: "action-taken" }> & { readonly street: Street }

export type RecordedSettlement = Omit<Extract<GameEvent, { type: "hand-settled" }>, "result"> & { readonly result: HandOutcome }

export type VisibleGameEvent = Exclude<GameEvent, { type: "hole-cards-dealt" | "action-taken" | "hand-settled" }>
  | PublicAction
  | RecordedSettlement
  | {
    readonly type: "hole-cards-dealt"
    readonly handId: number
    readonly hands: readonly { readonly seatId: SeatId; readonly cards: readonly (Card | null)[] }[]
  }

export interface TablePlayer extends PublicPlayer {
  readonly cards: readonly (Card | null)[]
}

export interface TableView {
  readonly blinds: BlindInfo
  readonly players: readonly TablePlayer[]
  readonly hand: Pick<Hand, "id" | "actionVersion" | "dealerSeat" | "actingSeat" | "street" | "board" | "pot" | "legalActions">
    & { readonly result: HandOutcome | null } | null
  readonly history: readonly PublicAction[]
  readonly winner: SeatId | null
}

export interface PlayerObservation {
  readonly memory?: SeatMemory
  readonly seatId: SeatId
  readonly handId: number
  readonly dealerSeat: SeatId
  readonly street: Street
  readonly holeCards: readonly Card[]
  readonly board: readonly Card[]
  readonly players: readonly PublicPlayer[]
  readonly pot: number
  readonly blinds: BlindInfo
  readonly toCall: number
  readonly legalActions: Hand["legalActions"]
  readonly history: readonly PublicAction[]
}

function publicPlayer({ seatId, stack, contribution, streetContribution }: Player): PublicPlayer {
  return { seatId, stack, contribution, streetContribution }
}

/** CP1 keeps the current two-seat presentation and V1 recording format stable. */
export function headsUpOutcome(result: HandResult): HandOutcome {
  const { pot, awards, winners, reason } = result
  return reason === "showdown" ? { pot, awards, winners, reason, hands: result.hands } : { pot, awards, winners, reason }
}

export function observePlayer(snapshot: MatchSnapshot, seatId: SeatId, history: readonly PublicAction[]): PlayerObservation | null {
  const { hand } = snapshot
  const player = snapshot.players.find((player) => player.seatId === seatId)
  if (!player || !hand || hand.actingSeat !== seatId) return null
  const call = hand.legalActions.find((action) => action.type === "call")

  return structuredClone({
    seatId, handId: hand.id, dealerSeat: hand.dealerSeat, street: hand.street,
    holeCards: player.holeCards, board: hand.board, players: snapshot.players.map(publicPlayer),
    pot: hand.pot, blinds: snapshot.blinds, toCall: call && "amount" in call ? call.amount : 0,
    legalActions: hand.legalActions, history,
  })
}

export function projectTable(snapshot: MatchSnapshot, viewpoint: Viewpoint, history: readonly PublicAction[]): TableView {
  const { hand } = snapshot
  const viewer = viewpoint.kind === "player" ? viewpoint.seatId : null
  return structuredClone({
    blinds: snapshot.blinds,
    winner: snapshot.winner,
    history,
    players: snapshot.players.map((player) => ({
      ...publicPlayer(player),
      cards: player.seatId === viewer || hand?.result?.reason === "showdown" && hand.result.hands.some(revealed => revealed.seatId === player.seatId)
        ? player.holeCards : player.holeCards.map(() => null),
    })),
    hand: hand && {
      id: hand.id, actionVersion: hand.actionVersion, dealerSeat: hand.dealerSeat, actingSeat: hand.actingSeat,
      street: hand.street, board: hand.board, pot: hand.pot, result: hand.result && headsUpOutcome(hand.result),
      legalActions: hand.actingSeat === viewer ? hand.legalActions : [],
    },
  })
}

export function projectEvents(events: readonly GameEvent[], viewpoint: Viewpoint, initialStreet: Street): VisibleGameEvent[] {
  const viewer = viewpoint.kind === "player" ? viewpoint.seatId : null
  let street = initialStreet
  return events.map((event) => {
    switch (event.type) {
      case "hand-started":
        street = "preflop"
        return event
      case "board-revealed":
        street = event.street
        return event
      case "hole-cards-dealt":
        return {
          type: event.type, handId: event.handId,
          hands: event.hands.map(({ seatId, cards }) => ({ seatId, cards: seatId === viewer ? [...cards] : cards.map(() => null) })),
        }
      case "action-taken":
        return { ...event, street }
      case "hand-settled":
        return { ...event, result: headsUpOutcome(event.result) }
      case "blind-posted":
      case "hole-cards-revealed":
      case "acting-seat-changed":
      case "uncalled-returned":
      case "match-ended":
        return event
    }
  })
}

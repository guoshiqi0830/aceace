import type { Card } from "../holdem/cards"
import type { GameEvent, HandOutcome, HandResult, MatchSnapshot, SeatId, Street } from "../holdem/engine"
import { contributionLayers, type ContributionLayer } from "../holdem/pots"
import type { SeatMemory } from "./memory"

type Player = MatchSnapshot["players"][number]
type Hand = NonNullable<MatchSnapshot["hand"]>
type PublicPlayer = Pick<Player, "seatId" | "stack" | "contribution" | "streetContribution">
type BlindInfo = MatchSnapshot["blinds"]

export type Viewpoint = { readonly kind: "player"; readonly seatId: SeatId } | { readonly kind: "spectator" }

export type PublicAction = Extract<GameEvent, { type: "action-taken" }> & { readonly street: Street }

type VisibleHandOutcome = HandOutcome & Partial<Pick<HandResult, "pots" | "players" | "eliminatedSeats">>

export type RecordedSettlement = Omit<Extract<GameEvent, { type: "hand-settled" }>, "result"> & { readonly result: HandOutcome }

export type VisibleGameEvent = Exclude<GameEvent, { type: "hole-cards-dealt" | "action-taken" | "hand-settled" }>
  | PublicAction
  | (RecordedSettlement & { readonly result: VisibleHandOutcome })
  | {
    readonly type: "hole-cards-dealt"
    readonly handId: number
    readonly hands: readonly { readonly seatId: SeatId; readonly cards: readonly (Card | null)[] }[]
  }

export interface TablePlayer extends PublicPlayer {
  readonly status?: Player["status"]
  readonly cards: readonly (Card | null)[]
}

export interface TableView {
  readonly blinds: BlindInfo
  readonly players: readonly TablePlayer[]
  readonly hand: Pick<Hand, "id" | "actionVersion" | "dealerSeat" | "actingSeat" | "street" | "board" | "pot" | "legalActions">
    & { readonly result: VisibleHandOutcome | null } | null
  readonly history: readonly PublicAction[]
  readonly winner: SeatId | null
}

interface PotView {
  readonly matched: readonly ContributionLayer[]
  readonly unmatched: readonly ContributionLayer[]
}

function potView(players: readonly Player[], callingSeat?: SeatId, callAmount = 0): PotView {
  const layers = contributionLayers(players.map(player => ({
    seatId: player.seatId,
    contribution: player.contribution + (player.seatId === callingSeat ? callAmount : 0),
    eligible: player.status === "active" || player.status === "all-in",
  })))
  return {
    matched: layers.filter(layer => layer.contributors.length > 1),
    unmatched: layers.filter(layer => layer.contributors.length === 1),
  }
}

export interface PlayerObservation {
  readonly memory?: SeatMemory
  readonly seatId: SeatId
  readonly handId: number
  readonly dealerSeat: SeatId
  readonly smallBlindSeat: SeatId
  readonly bigBlindSeat: SeatId
  readonly participatingSeats: readonly SeatId[]
  readonly contendingSeats: readonly SeatId[]
  readonly street: Street
  readonly holeCards: readonly Card[]
  readonly board: readonly Card[]
  readonly players: readonly (PublicPlayer & Pick<Player, "status">)[]
  readonly pot: number
  readonly blinds: BlindInfo
  readonly streetBet: number
  readonly betToMatch: number
  readonly toCall: number
  readonly pots: { readonly current: PotView; readonly ifCall?: PotView }
  readonly legalActions: Hand["legalActions"]
  readonly history: readonly PublicAction[]
}

function publicPlayer({ seatId, stack, contribution, streetContribution }: Player): PublicPlayer {
  return { seatId, stack, contribution, streetContribution }
}

/** Fields shared by the two-seat presentation and existing V1 replay. */
export function headsUpOutcome(result: HandResult): HandOutcome {
  const { pot, awards, winners, reason } = result
  return reason === "showdown" ? { pot, awards, winners, reason, hands: result.hands } : { pot, awards, winners, reason }
}

export function observePlayer(snapshot: MatchSnapshot, seatId: SeatId, history: readonly PublicAction[]): PlayerObservation | null {
  const { hand } = snapshot
  const player = snapshot.players.find((player) => player.seatId === seatId)
  if (player?.status !== "active" || !hand || hand.actingSeat !== seatId || hand.actingBetToMatch === null) return null

  return structuredClone({
    seatId, handId: hand.id, dealerSeat: hand.dealerSeat, street: hand.street,
    smallBlindSeat: hand.smallBlindSeat, bigBlindSeat: hand.bigBlindSeat, participatingSeats: hand.participatingSeats,
    contendingSeats: snapshot.players.filter(row => row.status === "active" || row.status === "all-in").map(row => row.seatId),
    holeCards: player.holeCards, board: hand.board, players: snapshot.players.map(row => ({ ...publicPlayer(row), status: row.status })),
    pot: hand.pot, blinds: snapshot.blinds, streetBet: hand.streetBet, betToMatch: hand.actingBetToMatch, toCall: hand.actingCallAmount,
    pots: {
      current: potView(snapshot.players),
      ...(hand.actingCallAmount > 0 ? { ifCall: potView(snapshot.players, seatId, hand.actingCallAmount) } : {}),
    },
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
      ...(snapshot.players.length > 2 ? { status: player.status } : {}),
      cards: player.seatId === viewer || hand?.result?.reason === "showdown" && hand.result.hands.some(revealed => revealed.seatId === player.seatId)
        ? player.holeCards : player.holeCards.map(() => null),
    })),
    hand: hand && {
      id: hand.id, actionVersion: hand.actionVersion, dealerSeat: hand.dealerSeat, actingSeat: hand.actingSeat,
      street: hand.street, board: hand.board, pot: hand.pot, result: hand.result && (snapshot.players.length > 2 ? hand.result : headsUpOutcome(hand.result)),
      legalActions: hand.actingSeat === viewer ? hand.legalActions : [],
    },
  })
}

export function projectEvents(events: readonly GameEvent[], viewpoint: Viewpoint, initialStreet: Street, multiplayer = false): VisibleGameEvent[] {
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
        return { ...event, result: multiplayer ? event.result : headsUpOutcome(event.result) }
      case "blind-posted":
      case "hole-cards-revealed":
      case "acting-seat-changed":
      case "uncalled-returned":
      case "match-ended":
        return event
    }
  })
}

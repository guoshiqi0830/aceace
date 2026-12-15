import type { MatchRecord } from "./match-history"
import { validStatsId, type FinalResult, type RecordedSeat, type RecordingMode } from "./recording-types"

export function safeRecordingMode(mode: RecordingMode, seats: readonly RecordedSeat[]): RecordingMode {
  return mode === "full" && seats.some(seat => seat.provider === "codex") ? "public" : mode
}

export function publicSeat({ seatId, name, type, avatarId, accentColor, statsId }: RecordedSeat): RecordedSeat {
  return { seatId, name, type, ...(validStatsId(statsId) ? { statsId } : {}),
    ...(avatarId ? { avatarId } : {}), ...(accentColor ? { accentColor } : {}) }
}

const stacks = (rows: readonly { seatId: string; stack: number }[]) => rows.map(({ seatId, stack }) => ({ seatId, stack }))
const awards = (rows: readonly { seatId: string; amount: number }[]) => rows.map(({ seatId, amount }) => ({ seatId, amount }))
function finalResult(result: FinalResult): FinalResult {
  const { kind, pot, rankings } = result
  const players = result.players.map(({ seatId, stack, net }) => ({ seatId, stack, net }))
  const values = { pot, players, ...(rankings ? { rankings: rankings.map(({ seatId, stack, rank }) => ({ seatId, stack, rank })) } : {}) }
  if (kind === "bust") return { ...values, kind, winner: result.winner }
  if (kind === "hand-limit") return { ...values, kind, leader: result.leader }
  return { ...values, kind }
}

export function publicRecord(record: MatchRecord): MatchRecord | undefined {
  const { type, matchId, sequence, at } = record
  const identity = { matchId, sequence, at }
  const hand = (handId: number) => ({ ...identity, handId })
  const movement = ({ handId, seatId, amount, stack, streetContribution, pot, status }:
    Extract<MatchRecord, { type: "blind-posted" | "action-taken" | "uncalled-returned" }>) =>
    ({ ...hand(handId), seatId, amount, stack, streetContribution, pot, status })
  switch (type) {
    case "decision-requested":
    case "decision-sent":
    case "decision-finished":
    case "strategy-updated":
      return
    case "match-started":
      return { ...identity, type, seats: record.seats.map(publicSeat), startingStacks: stacks(record.startingStacks),
        blinds: { small: record.blinds.small, big: record.blinds.big }, maxHands: record.maxHands }
    case "hand-started":
      return { ...hand(record.handId), type, dealerSeat: record.dealerSeat, smallBlindSeat: record.smallBlindSeat,
        bigBlindSeat: record.bigBlindSeat, participatingSeats: record.participatingSeats }
    case "blind-posted":
      return { ...movement(record), type, blind: record.blind }
    case "action-taken":
      return { ...movement(record), type, street: record.street, actionVersion: record.actionVersion, source: record.source,
        action: "to" in record.action ? { type: record.action.type, to: record.action.to } : { type: record.action.type } }
    case "uncalled-returned":
      return { ...movement(record), type }
    case "acting-seat-changed":
      return { ...hand(record.handId), type, seatId: record.seatId, actionVersion: record.actionVersion, callAmount: record.callAmount }
    case "board-revealed":
      return { ...hand(record.handId), type, street: record.street, cards: record.cards }
    case "hole-cards-dealt":
      return { ...hand(record.handId), type, dealOrder: record.dealOrder, hands: record.hands.map(({ seatId, cards }) => ({ seatId, cards: cards.map(() => null) })) }
    case "hole-cards-revealed":
      return { ...hand(record.handId), type, hands: record.hands.map(({ seatId, cards }) => ({ seatId, cards })) }
    case "hand-settled": {
      const { result } = record
      const settlement = { pot: result.pot, winners: result.winners, awards: awards(result.awards),
        pots: result.pots?.map(({ id, amount, contributors, eligibleSeats, winners, awards: shares }) =>
          ({ id, amount, contributors, eligibleSeats, winners, awards: awards(shares) })),
        players: result.players?.map(({ seatId, stack, startingStack, status, net }) => ({ seatId, stack, startingStack, status, net })),
        eliminatedSeats: result.eliminatedSeats,
      }
      return { ...hand(record.handId), type, stacks: stacks(record.stacks), result: result.reason === "fold" ? { ...settlement, reason: "fold" }
        : { ...settlement, reason: "showdown", hands: result.hands.map(({ seatId, cards, value }) =>
          ({ seatId, cards, value: { cards: value.cards, category: value.category, tieBreak: value.tieBreak } })) } }
    }
    case "match-ended":
      return { ...hand(record.handId), type, reason: record.reason, stacks: stacks(record.stacks), result: finalResult(record.result) }
    case "match-abandoned":
    case "match-interrupted":
      return { ...identity, type, handId: record.handId, pot: record.pot, stacks: stacks(record.stacks), result: finalResult(record.result) }
  }
}

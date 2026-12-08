import type { MatchRecord } from "./match-history"
import type { RecordedSeat, RecordingMode } from "./recording-types"

export function safeRecordingMode(mode: RecordingMode, seats: readonly RecordedSeat[]): RecordingMode {
  return mode === "full" && seats.some(seat => seat.provider === "codex") ? "public" : mode
}

export function publicSeat({ seatId, name, type }: RecordedSeat): RecordedSeat {
  return { seatId, name, type }
}

export function publicRecord(record: MatchRecord): MatchRecord | undefined {
  switch (record.type) {
    case "decision-requested":
    case "decision-sent":
    case "decision-finished":
    case "strategy-updated":
      return
    case "match-started":
      return { ...record, seats: record.seats.map(publicSeat) }
    case "hole-cards-dealt":
      return { ...record, hands: record.hands.map(hand => ({ seatId: hand.seatId, cards: hand.cards.map(() => null) })) }
    case "action-taken": {
      const { requestId: _request, ...action } = record
      return action
    }
    case "hand-started":
    case "blind-posted":
    case "hole-cards-revealed":
    case "acting-seat-changed":
    case "board-revealed":
    case "uncalled-returned":
    case "hand-settled":
    case "match-ended":
    case "match-abandoned":
    case "match-interrupted":
      return record
  }
}

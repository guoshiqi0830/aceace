import type { HistoryRecord, MatchRecord } from "./match-history"
import { headsUpOutcome } from "./views"
import type { RecordedSeat, RecordingMode } from "./recording-types"

export function safeRecordingMode(mode: RecordingMode, seats: readonly RecordedSeat[]): RecordingMode {
  return mode === "full" && seats.some(seat => seat.provider === "codex") ? "public" : mode
}

export function publicSeat({ seatId, name, type }: RecordedSeat): RecordedSeat {
  return { seatId, name, type }
}

export function versionOneRecord(record: HistoryRecord): MatchRecord {
  switch (record.type) {
    case "hand-started": {
      const { smallBlindSeat: _small, bigBlindSeat: _big, participatingSeats: _participants, ...legacy } = record
      return legacy
    }
    case "hand-settled":
      return { ...record, result: headsUpOutcome(record.result) }
    case "match-ended": {
      const { rankings: _rankings, ...legacy } = record
      return legacy
    }
    default:
      return record
  }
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

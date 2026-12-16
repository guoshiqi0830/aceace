import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { MatchRecord } from "./match-history"
import { object } from "./model-config"
import { isMatchId, MatchValidator, metadataShape, recordShape } from "./record-validation"
import type { TableView, VisibleGameEvent } from "./views"
import type { MatchMetadata } from "./recording-types"

export class MatchMetadataError extends Error {
  constructor(readonly kind: "unavailable" | "invalid" | "unsupported", message: string) { super(message) }
}

export async function readMatchMetadata(directory: string): Promise<MatchMetadata> {
  const source = await readFile(join(directory, "metadata.json"), "utf8").catch(() => {
    throw new MatchMetadataError("unavailable", "Match metadata unavailable")
  })
  let value: unknown
  try { value = JSON.parse(source) } catch { throw new MatchMetadataError("invalid", "Invalid match metadata JSON") }
  if (object(value) && typeof value.schemaVersion === "number" && value.schemaVersion !== 1 && value.schemaVersion !== 2) {
    throw new MatchMetadataError("unsupported", "Unsupported match record schema version")
  }
  if (!object(value) || !isMatchId(value.matchId) || basename(directory) !== value.matchId) {
    throw new MatchMetadataError("invalid", "Invalid match ID")
  }
  if (!metadataShape(value)) throw new MatchMetadataError("invalid", "Invalid match metadata")
  return value
}

export async function readMatch(directory: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const metadata = await readMatchMetadata(directory)
  signal?.throwIfAborted()
  const validator = new MatchValidator(metadata)
  const issues: string[] = []
  const records: MatchRecord[] = []
  const eventsFile = await readFile(join(directory, "events.jsonl"), { encoding: "utf8", signal }).catch(() => {
    signal?.throwIfAborted()
    issues.push("Events file unavailable")
    return ""
  })
  const lines = eventsFile.split("\n")
  if (lines.pop() !== "") issues.push("Unterminated JSONL tail")

  let previous = 0
  let settled = 0
  let terminal = false
  for (const [index, line] of lines.entries()) {
    if (signal && index % 1024 === 0) {
      if (index) await Bun.sleep(1)
      signal.throwIfAborted()
    }
    let value: unknown
    try { value = JSON.parse(line) } catch { /* Keep the valid prefix. */ }
    if (!object(value) || value.matchId !== metadata.matchId || !recordShape(value, metadata.recordingMode === "full", metadata.schemaVersion === 2)) {
      issues.push(`Invalid event fields at line ${index + 1}`)
      break
    }
    const record = value as MatchRecord
    if (record.sequence <= previous || (metadata.recordingMode === "full" && record.sequence !== previous + 1)
      || terminal || (index === 0 ? record.type !== "match-started" || record.sequence !== 1 : record.type === "match-started")) {
      issues.push(`Invalid event at line ${index + 1}`)
      break
    }
    const issue = validator.accept(record)
    if (issue) {
      issues.push(`${issue} at line ${index + 1}`)
      break
    }
    records.push(record)
    previous = record.sequence
    if (record.type === "hand-settled") settled++
    terminal = record.type === "match-ended" || record.type === "match-abandoned" || record.type === "match-interrupted"
  }

  if (metadata.status === "running") {
    issues.push("Recording is not finalized and may still be active")
    return { metadata, records, issues, complete: false, status: "running" as const }
  }
  const final = records.at(-1)
  if (metadata.integrity !== "complete" || metadata.status === "interrupted") issues.push("Recording integrity is incomplete")
  if (metadata.lastSequence !== previous || metadata.recordCount !== records.length || metadata.completedHands !== settled) {
    issues.push("Metadata counts disagree with events")
  }
  const expected = metadata.status === "completed" ? "match-ended" : metadata.status === "abandoned" ? "match-abandoned" : "match-interrupted"
  if (final?.type !== expected || final.at !== metadata.endedAt || !isDeepStrictEqual(final.result, metadata.finalResult)) {
    issues.push("Terminal state disagrees with metadata")
  }
  const complete = issues.length === 0
  return { metadata, records, issues, complete, status: complete ? metadata.status : "interrupted" as const }
}

export type ReadMatch = Awaited<ReturnType<typeof readMatch>>

/** Adapt validated disk records to the shared presentation contract. */
export function recordedEvent(record: MatchRecord): VisibleGameEvent | undefined {
  switch (record.type) {
    case "hand-started": {
      const { handId, dealerSeat, smallBlindSeat, bigBlindSeat, participatingSeats } = record
      return { type: record.type, handId, dealerSeat,
        ...(smallBlindSeat && bigBlindSeat && participatingSeats ? { positions: { smallBlindSeat, bigBlindSeat, participatingSeats } } : {}) }
    }
    case "action-taken": {
      const { matchId, sequence, at, requestId, source, ...event } = record
      return event
    }
    case "match-ended": {
      const { result, handId, reason } = record
      const winner = result.kind === "bust" ? result.winner : null
      return result.rankings ? { type: record.type, handId, winner, result: { reason, rankings: result.rankings } }
        : winner === null ? undefined : { type: record.type, handId, winner }
    }
    case "acting-seat-changed":
    case "blind-posted":
    case "hole-cards-dealt":
    case "hole-cards-revealed":
    case "board-revealed":
    case "uncalled-returned":
    case "hand-settled": {
      const { matchId, sequence, at, ...event } = record
      return event
    }
    default:
      return
  }
}

export function recordedOpening({ config, schemaVersion }: MatchMetadata): TableView {
  return { blinds: config.blinds, players: config.startingStacks.map(player => ({
    ...player, cards: [], contribution: 0, streetContribution: 0, ...(schemaVersion === 2 ? { status: "active" } : {}),
  })), hand: null, history: [], winner: null }
}

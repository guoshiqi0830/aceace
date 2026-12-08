import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { MatchRecord } from "./match-history"
import { object } from "./model-config"
import type { MatchMetadata } from "./recording-types"
import { publicRecord, publicSeat } from "./record-projection"

const types = new Set([
  "match-started", "hand-started", "blind-posted", "hole-cards-dealt", "hole-cards-revealed",
  "acting-seat-changed", "action-taken", "board-revealed", "uncalled-returned", "hand-settled",
  "match-ended", "match-abandoned", "match-interrupted", "decision-requested", "decision-sent", "decision-finished", "strategy-updated",
])

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function stacks(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value.every(row => object(row)
    && typeof row.seatId === "string" && integer(row.stack)) && value[0].seatId !== value[1].seatId
}

function resultShape(result: unknown): boolean {
  if (!object(result) || !stacks(result.players) || !integer(result.pot)) return false
  if (result.kind === "bust") return typeof result.winner === "string"
  if (result.kind === "hand-limit") return typeof result.leader === "string"
  return result.kind === "tie" || result.kind === "abandoned" || result.kind === "interrupted"
}

function validateMetadata(value: unknown, directory: string): MatchMetadata {
  if (!object(value) || value.schemaVersion !== 1) throw new Error("Unsupported match record schema version")
  if (typeof value.matchId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.matchId)
    || basename(directory) !== value.matchId) throw new Error("Invalid match ID")
  if ((value.recordingMode !== "public" && value.recordingMode !== "full")
    || !["running", "completed", "abandoned", "interrupted"].includes(String(value.status))
    || !["pending", "complete", "incomplete"].includes(String(value.integrity))
    || !integer(value.startedAt) || !(value.endedAt === null || integer(value.endedAt))
    || !integer(value.completedHands) || !integer(value.recordCount) || !integer(value.lastSequence)
    || !object(value.config) || !Array.isArray(value.config.seats) || value.config.seats.length !== 2
    || !value.config.seats.every(seat => object(seat) && typeof seat.seatId === "string" && typeof seat.name === "string"
      && (seat.type === "human" || seat.type === "agent"))
    || !stacks(value.config.startingStacks) || !object(value.config.blinds)
    || !integer(value.config.blinds.small) || !integer(value.config.blinds.big)
    || !(value.config.maxHands === null || integer(value.config.maxHands))
    || (value.config.mode !== "human" && value.config.mode !== "spectator")
    || (value.finalResult !== null && !resultShape(value.finalResult))) throw new Error("Invalid match metadata")
  const metadata = value as unknown as MatchMetadata
  if (metadata.recordingMode === "public" && !isDeepStrictEqual(metadata.config.seats.map(publicSeat), metadata.config.seats)) {
    throw new Error("Private fields in public match metadata")
  }
  return metadata
}

function eventShape(event: Record<string, unknown>) {
  switch (event.type) {
    case "match-started":
      return Array.isArray(event.seats) && event.seats.every(object) && stacks(event.startingStacks) && object(event.blinds)
    case "hole-cards-dealt":
    case "hole-cards-revealed":
      return Array.isArray(event.hands) && event.hands.every(hand => object(hand) && typeof hand.seatId === "string" && Array.isArray(hand.cards))
    case "decision-sent":
      return integer(event.requestId) && object(event.request)
    case "decision-requested":
    case "decision-finished":
      return integer(event.requestId)
    case "strategy-updated":
      return typeof event.seatId === "string" && typeof event.prompt === "string" && integer(event.createdAt)
        && integer(event.previousVersion) && event.version === event.previousVersion + 1
    case "action-taken":
      return object(event.action) && ["human", "agent", "fallback"].includes(String(event.source))
    case "match-ended":
    case "match-abandoned":
    case "match-interrupted":
      return resultShape(event.result) && stacks(event.stacks)
    case "hand-settled":
      return object(event.result) && stacks(event.stacks)
    case "board-revealed":
      return integer(event.handId) && Array.isArray(event.cards) && event.cards.every(card => typeof card === "string")
    default:
      return integer(event.handId)
  }
}

function terminalResultMatches(final: Extract<MatchRecord, { readonly type: "match-ended" }>
  | (MatchRecord & { readonly type: "match-abandoned" | "match-interrupted" })) {
  if (final.type === "match-ended") {
    return final.reason === "bust" ? final.result.kind === "bust" : final.result.kind === "hand-limit" || final.result.kind === "tie"
  }
  return final.type === "match-abandoned" ? final.result.kind === "abandoned" : final.result.kind === "interrupted"
}

export async function readMatch(directory: string) {
  const source = await readFile(join(directory, "metadata.json"), "utf8")
  let parsed: unknown
  try { parsed = JSON.parse(source) } catch { throw new Error("Invalid match metadata JSON") }
  const metadata = validateMetadata(parsed, directory)
  const issues: string[] = []
  const records: MatchRecord[] = []
  const eventsFile = await readFile(join(directory, "events.jsonl"), "utf8").catch(() => {
    issues.push("Events file unavailable")
    return ""
  })
  const lines = eventsFile.split("\n")
  if (lines.at(-1) === "") lines.pop()
  else {
    issues.push("Unterminated JSONL tail")
    lines.pop()
  }

  let previous = 0
  let settled = 0
  let terminal = false
  for (const [index, line] of lines.entries()) {
    let value: unknown
    try { value = JSON.parse(line) } catch { /* Keep the valid prefix. */ }
    if (!object(value) || typeof value.type !== "string" || !types.has(value.type) || value.matchId !== metadata.matchId
      || !integer(value.at) || !integer(value.sequence) || value.sequence <= previous || (metadata.recordingMode === "full" && value.sequence !== previous + 1)
      || !eventShape(value) || terminal || (index === 0 ? value.type !== "match-started" || value.sequence !== 1 : value.type === "match-started")) {
      issues.push(`Invalid event at line ${index + 1}`)
      break
    }
    const record = value as unknown as MatchRecord
    if (metadata.recordingMode === "public" && !isDeepStrictEqual(publicRecord(record), record)) {
      issues.push(`Private event or fields at line ${index + 1}`)
      break
    }
    records.push(record)
    previous = record.sequence
    if (record.type === "hand-settled") settled++
    terminal = record.type === "match-ended" || record.type === "match-abandoned" || record.type === "match-interrupted"
  }

  const start = records[0]
  if (start?.type === "match-started" && (start.at !== metadata.startedAt
    || !isDeepStrictEqual(start.seats, metadata.config.seats.map(publicSeat))
    || !isDeepStrictEqual(start.startingStacks, metadata.config.startingStacks)
    || !isDeepStrictEqual(start.blinds, metadata.config.blinds) || start.maxHands !== metadata.config.maxHands)) {
    issues.push("Match start disagrees with metadata")
  }
  const final = records.at(-1)
  if (metadata.status === "running") issues.push("Recording was not finalized")
  if (metadata.integrity !== "complete") issues.push("Recording integrity is incomplete")
  if (metadata.lastSequence !== previous || metadata.recordCount !== records.length || metadata.completedHands !== settled) {
    issues.push("Metadata counts disagree with events")
  }
  const expected = metadata.status === "completed" ? "match-ended" : metadata.status === "abandoned" ? "match-abandoned" : "match-interrupted"
  if (final?.type !== expected || final.at !== metadata.endedAt || !isDeepStrictEqual(final.result, metadata.finalResult)) {
    issues.push("Terminal state disagrees with metadata")
  } else if (!terminalResultMatches(final)) {
    issues.push("Invalid terminal result")
  }
  const complete = issues.length === 0
  return { metadata, records, issues, complete, status: complete ? metadata.status : "interrupted" as const }
}

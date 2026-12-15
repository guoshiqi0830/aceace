import type { MatchRecord } from "../game/match-history"
import type { RecordRedactor } from "../game/trace"
import type { ReadMatch } from "../game/match-reader"
import { publicRecord } from "../game/record-projection"
import { rankStacks } from "../holdem/engine"
import { decisionStats } from "./decision-stats"
import { settledHands } from "./hand-summary"
import { playerStats, ratio } from "./player-stats"
import { profitSeries } from "./profit-series"

export function matchReport(match: ReadMatch, events: readonly MatchRecord[] = match.records) {
  const { metadata } = match
  const { blinds, startingStacks, seats } = metadata.config
  const end = events.findLastIndex(row => row.type === "hand-settled")
  if (end < 0) return
  const records = events.slice(0, end + 1)
  const hands = settledHands(records, startingStacks, blinds.big)
  const last = hands.at(-1)!
  const players = rankStacks(last.finalStacks).map(({ seatId, rank, stack }) => {
    const seat = seats.find(p => p.seatId === seatId)!
    const opening = startingStacks.find(p => p.seatId === seatId)!.stack
    const stats = playerStats(hands, seatId)
    const net = stack - opening
    const netBB = net / blinds.big
    return {
      seatId, rank, name: seat.name, type: seat.type, opening, stack, net, netBB,
      bb100: ratio(netBB * 100, stats.hands), ...stats,
      ...profitSeries(hands, seatId, opening, blinds.big),
      ai: seat.type === "agent" ? decisionStats(records, seatId, stats.hands) : null,
    }
  })
  const pots = hands.map(h => ({ handId: h.handId, amount: h.pot }))
  pots.sort((a, b) => b.amount - a.amount)
  const biggestPot = pots[0]
  let biggestWin: { handId: number; seatId: string; amount: number } | undefined
  for (const hand of hands) for (const row of hand.net) {
    if (row.amount > (biggestWin?.amount ?? 0)) biggestWin = { ...row, handId: hand.handId }
  }
  const completed = match.complete && metadata.status === "completed"
  const until = completed ? metadata.endedAt ?? last.endedAt : last.endedAt
  return {
    matchId: metadata.matchId, count: hands.length, players, blinds, completed, biggestPot, biggestWin,
    durationMs: Math.max(0, until - metadata.startedAt),
    actions: records.filter(r => r.type === "action-taken").length,
    fallbacks: players.reduce((total, p) => total + (p.ai?.fallbacks ?? 0), 0),
    keyHands: pots,
  }
}

export type MatchReport = NonNullable<ReturnType<typeof matchReport>>
export type ReportPlayer = MatchReport["players"][number]

// Keep private decisions inside the aggregate calculation. Live replay uses the
// same public projection regardless of whether disk recording was enabled.
export function liveReport(events: readonly MatchRecord[], redactor: RecordRedactor) {
  const first = events[0], last = events.at(-1)
  if (first?.type !== "match-started" || last?.type !== "match-ended") return
  const records = events.flatMap(event => {
    const record = publicRecord(event)
    return record ? [record] : []
  })
  const seats = first.seats.map(seat => ({ ...seat, name: redactor.text(seat.name).text }))
  records[0] = { ...first, seats }
  const { startingStacks, blinds, maxHands } = first
  const match: ReadMatch = {
    complete: true, issues: [], records, status: "completed",
    metadata: {
      schemaVersion: 2, matchId: first.matchId, recordingMode: "public", status: "completed", integrity: "complete",
      startedAt: first.at, endedAt: last.at, lastSequence: last.sequence, recordCount: records.length,
      completedHands: last.handId, finalResult: last.result,
      config: { startingStacks, blinds, seats, maxHands, mode: seats.some(p => p.type === "human") ? "human" : "spectator" },
    },
  }
  const report = matchReport(match, events)
  if (report) return redactor.seatReferences({ match, report })
}

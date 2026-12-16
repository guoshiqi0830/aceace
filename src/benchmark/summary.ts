import { decisionRates, type DecisionCounts } from "../analytics/decision-stats"
import { playerRates, ratio, type PlayerCounts } from "../analytics/player-stats"
import { cell } from "../analytics/export"
import type { Usage } from "./budget"

export interface Result {
  index: number
  matchId: string
  hands: number
  players: { entry: number, seatId: string, netBB: number, counts: PlayerCounts, ai: DecisionCounts }[]
}

export function leaderboard(matches: Result[], identities: { alias: string, strategyVersion: string, profile: string }[], usage: Usage[]) {
  if (!matches.length) return []
  return identities.map((identity, index) => {
    const rows = matches.map(m => m.players.find(p => p.entry === index)!)
    const merged = { ...rows[0].counts }
    for (const row of rows.slice(1)) {
      for (const key of Object.keys(merged) as (keyof PlayerCounts)[]) merged[key] += row.counts[key]
    }
    const netBB = rows.reduce((n, p) => n + p.netBB, 0)
    const { counts, af, ...stats } = playerRates(merged)
    const { counts: samples, ...ai } = decisionRates(rows.map(p => p.ai), stats.hands)
    return { ...identity, ...stats, af: af === Infinity ? "Infinity" : af,
      netBB, bb100: ratio(netBB * 100, stats.hands), ...ai, requests: usage[index].requests }
  }).sort((a, b) => (b.bb100 ?? -Infinity) - (a.bb100 ?? -Infinity) || b.netBB - a.netBB)
    .map((p, i) => ({ rank: i + 1, ...p }))
}

export function csv(id: string, rows: ReturnType<typeof leaderboard>) {
  const columns = Object.keys(rows[0] ?? {}) as (keyof typeof rows[number])[]
  return [["experiment", ...columns].join(","), ...rows.map(row =>
    [id, ...columns.map(key => row[key])].map(cell).join(",")), ""].join("\r\n")
}

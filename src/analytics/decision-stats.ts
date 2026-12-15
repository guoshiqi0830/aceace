import type { MatchRecord } from "../game/match-history"
import { ratio } from "./player-stats"

type Finished = Extract<MatchRecord, { type: "decision-finished" }>
type Played = Extract<MatchRecord, { type: "action-taken" }>

function sum(values: (number | undefined)[]) {
  if (!values.length || values.some(n => n === undefined)) return null
  return values.reduce<number>((total, n) => total + n!, 0)
}

// Restrict samples to committed actions. A cancelled attempt and its retry are not two turns.
export function decisionStats(records: readonly MatchRecord[], seatId: string, hands: number) {
  const actions: Played[] = []
  const finished = new Map<number, Finished>()
  for (const row of records) {
    if (row.type === "action-taken" && row.seatId === seatId) actions.push(row)
    if (row.type === "decision-finished" && row.seatId === seatId && row.failure !== "cancelled") finished.set(row.requestId, row)
  }
  const samples = actions.flatMap(row => row.requestId !== undefined && finished.has(row.requestId) ? [finished.get(row.requestId)!] : [])
  const n = actions.length
  const fallbacks = actions.filter(a => a.source === "fallback").length
  const complete = n > 0 && samples.length === n
  const times = samples.map(s => s.elapsedMs).sort((a, b) => a - b)
  const percentile = (p: number) => complete ? times[Math.ceil(n * p) - 1] : null
  const rate = (predicate: (s: Finished) => boolean) => complete ? samples.filter(predicate).length / n : null
  const tokens = complete ? sum(samples.map(({ usage }) => usage?.totalTokens ??
    (usage?.promptTokens != null && usage.completionTokens != null ? usage.promptTokens + usage.completionTokens : undefined))) : null
  return {
    actions: n, fallbacks, fallbackRate: ratio(fallbacks, n),
    avgMs: complete ? times.reduce((a, b) => a + b, 0) / n : null,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    errorRate: rate(s => !!s.failure), timeoutRate: rate(s => s.failure === "timeout"),
    illegalRate: rate(s => s.failure === "illegal-action" || s.legality === "illegal"),
    inputTokens: complete ? sum(samples.map(s => s.usage?.promptTokens)) : null,
    outputTokens: complete ? sum(samples.map(s => s.usage?.completionTokens)) : null,
    tokens, tokens100: tokens === null ? null : ratio(tokens * 100, hands),
  }
}

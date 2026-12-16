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
  return decisionRates([{
    actions: actions.length, fallbacks: actions.filter(a => a.source === "fallback").length,
    times: samples.map(s => s.elapsedMs),
    errors: samples.filter(s => s.failure).length,
    timeouts: samples.filter(s => s.failure === "timeout").length,
    illegal: samples.filter(s => s.failure === "illegal-action" || s.legality === "illegal").length,
    inputTokens: sum(samples.map(s => s.usage?.promptTokens)),
    outputTokens: sum(samples.map(s => s.usage?.completionTokens)),
    tokens: sum(samples.map(({ usage }) => usage?.totalTokens ??
      (usage?.promptTokens != null && usage.completionTokens != null ? usage.promptTokens + usage.completionTokens : undefined))),
  }], hands)
}

export interface DecisionCounts {
  actions: number
  fallbacks: number
  times: number[]
  errors: number
  timeouts: number
  illegal: number
  inputTokens: number | null
  outputTokens: number | null
  tokens: number | null
}

export function decisionRates(rows: DecisionCounts[], hands: number) {
  const total = (key: "actions" | "fallbacks" | "errors" | "timeouts" | "illegal") =>
    rows.reduce((n, row) => n + row[key], 0)
  const times = rows.flatMap(row => row.times).sort((a, b) => a - b)
  const n = total("actions"), fallbacks = total("fallbacks")
  const complete = n > 0 && times.length === n
  const percentile = (p: number) => complete ? times[Math.ceil(n * p) - 1] : null
  const rate = (count: number) => complete ? count / n : null
  const usage = (key: "inputTokens" | "outputTokens" | "tokens") =>
    complete ? sum(rows.filter(row => row.actions).map(row => row[key] ?? undefined)) : null
  const counts = {
    actions: n, fallbacks, times, errors: total("errors"), timeouts: total("timeouts"), illegal: total("illegal"),
    inputTokens: usage("inputTokens"), outputTokens: usage("outputTokens"), tokens: usage("tokens"),
  }
  const { inputTokens, outputTokens, tokens } = counts
  return {
    counts, actions: n, fallbacks, fallbackRate: ratio(fallbacks, n),
    avgMs: complete ? times.reduce((a, b) => a + b, 0) / n : null,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    errorRate: rate(counts.errors), timeoutRate: rate(counts.timeouts), illegalRate: rate(counts.illegal),
    inputTokens, outputTokens, tokens, tokens100: tokens === null ? null : ratio(tokens * 100, hands),
  }
}

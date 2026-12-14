import type { Action } from "../holdem/engine"
import type { PlayerObservation } from "./views"
import type { DecisionTraceSink, SentDecision, StrategyVersion } from "./trace"

export const DEFAULT_TIMEOUT_MS = 15_000

export function isTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647
}

export interface TokenUsage {
  readonly promptTokens?: number
  readonly completionTokens?: number
  readonly reasoningTokens?: number
  readonly totalTokens?: number
}

export function readTokenUsage(counts: Partial<Record<keyof TokenUsage, unknown>>): TokenUsage | undefined {
  const known = Object.entries(counts).filter(([, value]) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  return known.length ? Object.fromEntries(known) : undefined
}

export type AgentDecision = Action & { readonly usage?: TokenUsage }

export interface PlayerAgent {
  readonly modelInfo?: Pick<SentDecision, "provider" | "model"> & { readonly strategyPrompt?: string }
  protectTrace?(protect: (secret: string) => void): void
  validateStrategy?(prompt: string): void
  decide(observation: PlayerObservation, signal: AbortSignal, trace?: DecisionTraceSink, strategy?: StrategyVersion): Promise<AgentDecision>
}

export type DecisionFailure = "timeout" | "provider-error" | "parse-error" | "illegal-action" | "cancelled"
export type ProviderIssue = "authentication" | "request-rejected" | "rate-limit" | "network" | "cli-missing" | "cli-login" | "cli-disabled"

export class AgentError extends Error {
  constructor(readonly kind: "provider-error" | "parse-error", readonly usage?: TokenUsage, readonly providerIssue?: ProviderIssue) {
    super(kind)
  }
}

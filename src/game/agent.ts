import type { Action } from "../holdem/engine"
import type { PlayerObservation } from "./views"

export const DEFAULT_TIMEOUT_MS = 15_000

export function isTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647
}

export interface TokenUsage {
  readonly promptTokens?: number
  readonly completionTokens?: number
  readonly totalTokens?: number
}

export type AgentDecision = Action & { readonly usage?: TokenUsage }

export interface PlayerAgent {
  decide(observation: PlayerObservation, signal: AbortSignal): Promise<AgentDecision>
}

export type DecisionFailure = "timeout" | "provider-error" | "parse-error" | "illegal-action" | "cancelled"

export class AgentError extends Error {
  constructor(readonly kind: "provider-error" | "parse-error", readonly usage?: TokenUsage) {
    super(kind)
  }
}

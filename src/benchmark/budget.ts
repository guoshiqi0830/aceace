import { AgentError, type PlayerAgent, type TokenUsage } from "../game/agent"
import type { OpenAICompatibleAgent } from "../game/openai-agent"
import type { Experiment } from "./experiment"

export const emptyUsage = () => ({ requests: 0, tokens: 0, unconfirmed: 0, reservedTokens: 0 })
export type Usage = ReturnType<typeof emptyUsage>

function reported(usage?: TokenUsage) {
  if (!usage) return
  const { promptTokens, completionTokens, reasoningTokens = 0, totalTokens } = usage
  // Reasoning is part of completion, so never count it twice.
  if (completionTokens != null && reasoningTokens > completionTokens) return
  const minimum = (promptTokens ?? 0) + (completionTokens ?? reasoningTokens)
  if (!Number.isSafeInteger(minimum) || (totalTokens != null && totalTokens < minimum)) return
  if (promptTokens == null || completionTokens == null) return totalTokens
  return totalTokens ?? minimum
}

// All workers share this synchronous gate. Persist before dispatch so a crash
// can leave an overcharge, but cannot release an outstanding reservation.
export class Budget {
  checkpointFailed = false
  readonly pending = new Set<Promise<unknown>>()
  constructor(readonly limits: Experiment, readonly usage: Usage[], readonly save: () => void, readonly stop: AbortController) {}

  #reserve(index: number, amount: number) {
    const { maxRequests, maxTokens } = this.limits
    const requests = this.usage.reduce((n, u) => n + u.requests, 0)
    const tokens = this.usage.reduce((n, u) => n + u.tokens + u.reservedTokens, 0)
    if (requests >= maxRequests) this.stop.abort("request-limit")
    if (amount > maxTokens - tokens) this.stop.abort("token-limit")
    if (this.pending.size >= this.limits.concurrency) this.stop.abort("in-flight-limit")
    this.stop.signal.throwIfAborted()
    const u = this.usage[index]
    u.requests++
    u.unconfirmed++
    u.reservedTokens += amount
    this.#checkpoint()
    return (usage?: TokenUsage) => {
      const actual = reported(usage)
      if (actual === undefined) {
        if (!this.stop.signal.aborted) this.stop.abort("unknown-usage")
        return
      }
      u.tokens += actual
      u.unconfirmed--
      u.reservedTokens -= amount
      this.#checkpoint()
      if (actual > amount) this.stop.abort("reservation-exceeded")
    }
  }

  #checkpoint() {
    try { this.save() }
    catch (error) {
      this.checkpointFailed = true
      this.stop.abort("checkpoint-error")
      throw error
    }
  }

  wrap(agent: OpenAICompatibleAgent, index: number): PlayerAgent {
    return {
      modelInfo: agent.modelInfo,
      protectTrace: protect => agent.protectTrace?.(protect),
      decide: (view, signal, trace, strategy) => {
        let settle: ((usage?: TokenUsage) => void) | undefined
        const task = agent.decide(view, signal, trace, strategy, bytes => {
          settle = this.#reserve(index, bytes + 256 + this.limits.maxOutputTokens)
        }).then(result => {
          settle?.(result.usage)
          return result
        }, error => {
          settle?.(error instanceof AgentError ? error.usage : undefined)
          throw error
        }).finally(() => this.pending.delete(task))
        this.pending.add(task)
        return task
      },
    }
  }
}

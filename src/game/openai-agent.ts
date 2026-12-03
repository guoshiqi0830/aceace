import { AgentError, type AgentDecision, type PlayerAgent, type TokenUsage } from "./agent"
import { parseAction, pokerInstructions } from "./model-action"
import { normalizeModelBaseUrl, type HttpModelConfig } from "./model-config"
import type { PlayerObservation } from "./views"

const prompt = pokerInstructions
  + ' Return exactly one JSON object, such as {"action":"raise","to":120} or {"action":"check"}. No Markdown or explanation.'

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function readUsage(value: unknown): TokenUsage | undefined {
  const usage = object(value)
  if (!usage) return
  const tokens = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  const promptTokens = tokens(usage.prompt_tokens)
  const completionTokens = tokens(usage.completion_tokens)
  const totalTokens = tokens(usage.total_tokens)
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) return
  return { promptTokens, completionTokens, totalTokens }
}

export class OpenAICompatibleAgent implements PlayerAgent {
  readonly #endpoint: string
  readonly #model: string
  readonly #apiKey?: string
  readonly #thinking?: HttpModelConfig["thinking"]

  constructor(config: Pick<HttpModelConfig, "baseUrl" | "model" | "allowInsecureHttp" | "thinking">, apiKey?: string) {
    this.#endpoint = `${normalizeModelBaseUrl(config.baseUrl, config.allowInsecureHttp)}/chat/completions`
    this.#model = config.model
    this.#apiKey = apiKey
    this.#thinking = config.thinking
  }

  async decide(observation: PlayerObservation, signal: AbortSignal): Promise<AgentDecision> {
    signal.throwIfAborted()
    let response: Response
    try {
      response = await fetch(this.#endpoint, {
        method: "POST", signal, redirect: "error",
        headers: { "Content-Type": "application/json", ...(this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {}) },
        body: JSON.stringify({
          model: this.#model, stream: false,
          ...(this.#thinking === undefined ? {} : { thinking: { type: this.#thinking } }),
          messages: [
            { role: "system", content: prompt },
            { role: "user", content: JSON.stringify(observation) },
          ],
        }),
      })
    } catch {
      signal.throwIfAborted()
      throw new AgentError("provider-error")
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new AgentError("provider-error")
    }

    let payload: Record<string, unknown> | undefined
    try {
      payload = object(await response.json())
    } catch (error) {
      signal.throwIfAborted()
      throw new AgentError(error instanceof SyntaxError ? "parse-error" : "provider-error")
    }
    signal.throwIfAborted()
    if (payload?.error) throw new AgentError("provider-error")
    const usage = readUsage(payload?.usage)
    const first = Array.isArray(payload?.choices) ? object(payload.choices[0]) : undefined
    const action = parseAction(object(first?.message)?.content)
    if (!action) throw new AgentError("parse-error", usage)
    return usage ? { ...action, usage } : action
  }
}

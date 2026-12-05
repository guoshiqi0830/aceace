import { AgentError, readTokenUsage, type AgentDecision, type PlayerAgent } from "./agent"
import { buildPokerPrompt, parseAction } from "./model-action"
import { normalizeModelBaseUrl, validateRequestOptions, type HttpModelConfig, type RequestOptions } from "./model-config"
import type { PlayerObservation } from "./views"

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function readUsage(value: unknown) {
  const usage = object(value)
  if (!usage) return
  return readTokenUsage({
    promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens,
    reasoningTokens: object(usage.completion_tokens_details)?.reasoning_tokens ?? usage.reasoning_tokens,
    totalTokens: usage.total_tokens,
  })
}

export class OpenAICompatibleAgent implements PlayerAgent {
  readonly #endpoint: string
  readonly #model: string
  readonly #apiKey?: string
  readonly #options: RequestOptions
  readonly #strategyPrompt?: string

  constructor(config: Pick<HttpModelConfig, "baseUrl" | "model" | "allowInsecureHttp" | "thinking" | "requestOptions" | "strategyPrompt">, apiKey?: string) {
    this.#endpoint = `${normalizeModelBaseUrl(config.baseUrl, config.allowInsecureHttp)}/chat/completions`
    this.#model = config.model
    this.#apiKey = apiKey
    const options = validateRequestOptions(config.requestOptions)
    this.#options = { ...(config.thinking ? { thinking: { type: config.thinking } } : {}), ...structuredClone(options) }
    this.#strategyPrompt = config.strategyPrompt
  }

  async decide(observation: PlayerObservation, signal: AbortSignal): Promise<AgentDecision> {
    signal.throwIfAborted()
    const prompt = buildPokerPrompt(observation, this.#strategyPrompt)
    const body = JSON.stringify({
      ...this.#options,
      model: this.#model, stream: false,
      messages: [
        { role: "system", content: prompt.protocol },
        { role: "user", content: prompt.input },
      ],
    })
    let response: Response
    try {
      response = await fetch(this.#endpoint, {
        method: "POST", signal, redirect: "manual",
        headers: { "Content-Type": "application/json", ...(this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {}) },
        body,
      })
    } catch {
      signal.throwIfAborted()
      throw new AgentError("provider-error", undefined, "network")
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      const status = response.status
      const issue = status === 401 || status === 403 ? "authentication" : status === 429 ? "rate-limit"
        : status >= 400 && status < 500 ? "request-rejected" : undefined
      throw new AgentError("provider-error", undefined, issue)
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
    const first = Array.isArray(payload?.choices) && payload.choices.length === 1 ? object(payload.choices[0]) : undefined
    const message = object(first?.message)
    const calls = message?.tool_calls
    const hasToolCalls = Array.isArray(calls) ? calls.length > 0 : calls != null
    const action = hasToolCalls || message?.function_call != null ? undefined : parseAction(message?.content)
    if (!action) throw new AgentError("parse-error", usage)
    return usage ? { ...action, usage } : action
  }
}

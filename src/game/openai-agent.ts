import { AgentError, readTokenUsage, type AgentDecision, type PlayerAgent } from "./agent"
import { buildPokerPrompt, parseDecisionOutput } from "./model-action"
import { httpRequestParameters, normalizeModelBaseUrl, type HttpModelConfig, type RequestOptions } from "./model-config"
import type { PlayerObservation } from "./views"
import { validateStrategyCredential, type DecisionTraceSink, type StrategyVersion } from "./trace"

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
  protectTrace(protect: (secret: string) => void): void {
    if (this.#apiKey) protect(this.#apiKey)
  }

  readonly #endpoint: string
  readonly #model: string
  readonly #apiKey?: string
  readonly #options: RequestOptions
  readonly #strategyPrompt?: string
  readonly #decisionRationale: boolean

  constructor(config: Pick<HttpModelConfig, "baseUrl" | "model" | "allowInsecureHttp" | "thinking" | "requestOptions" | "strategyPrompt">
    & { readonly decisionRationale?: boolean }, apiKey?: string) {
    this.#endpoint = `${normalizeModelBaseUrl(config.baseUrl, config.allowInsecureHttp)}/chat/completions`
    this.#model = config.model
    this.#apiKey = apiKey
    this.#options = httpRequestParameters(config)
    this.#strategyPrompt = config.strategyPrompt
    this.#decisionRationale = config.decisionRationale === true
    this.validateStrategy(config.strategyPrompt ?? "")
  }

  get modelInfo() {
    return { provider: "openai-compatible" as const, model: this.#model, strategyPrompt: this.#strategyPrompt }
  }

  validateStrategy(prompt: string) {
    validateStrategyCredential(prompt, this.#apiKey)
  }

  async decide(observation: PlayerObservation, signal: AbortSignal, trace?: DecisionTraceSink, strategy?: StrategyVersion,
    beforeSend?: (bodyBytes: number) => void): Promise<AgentDecision> {
    signal.throwIfAborted()
    const strategyPrompt = strategy?.prompt ?? this.#strategyPrompt
    this.validateStrategy(strategyPrompt ?? "")
    const prompt = buildPokerPrompt(observation, strategyPrompt, false, this.#decisionRationale)
    const parameters = { ...this.#options, stream: false }
    const body = JSON.stringify({
      ...parameters,
      model: this.#model,
      messages: [
        { role: "system", content: prompt.protocol },
        { role: "user", content: prompt.input },
      ],
    })
    if (this.#apiKey) trace?.protect?.(this.#apiKey)
    trace?.sent({ ...prompt, provider: "openai-compatible", model: this.#model, parameters })
    signal.throwIfAborted()
    beforeSend?.(Buffer.byteLength(body))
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
    const parsed = hasToolCalls || message?.function_call != null ? undefined : parseDecisionOutput(message?.content, false, this.#decisionRationale)
    if (trace) {
      const summary = message?.reasoning_summary
      const reasoningSummary = typeof summary === "string" ? summary : Array.isArray(summary)
        ? summary.flatMap(entry => {
          const part = object(entry)
          return part?.type === "summary_text" && typeof part.text === "string" ? [part.text] : []
        }).join("\n") || undefined : undefined
      trace.received({
        parse: parsed ? "parsed" : "invalid",
        text: typeof message?.content === "string" ? message.content : undefined,
        rationale: parsed?.rationale, reasoningSummary,
        reasoningInformation: typeof message?.reasoning_content === "string" ? message.reasoning_content : undefined,
      })
    }
    if (!parsed) throw new AgentError("parse-error", usage)
    const { action } = parsed
    return usage ? { ...action, usage } : action
  }
}

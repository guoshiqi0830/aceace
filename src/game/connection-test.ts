import { standardDeck } from "../holdem/cards"
import { HoldemEngine, type Action } from "../holdem/engine"
import { AgentError, type ProviderIssue, type TokenUsage } from "./agent"
import { checkCodexLogin, type CodexTiming } from "./codex-agent"
import { MissingCredential, type CredentialStore } from "./credentials"
import { createModelAgent } from "./model-agent"
import type { ModelConfig } from "./model-config"
import { observePlayer } from "./views"

const failureLabels: Record<ProviderIssue, string> = {
  authentication: "Authentication failed", "request-rejected": "Request rejected", "rate-limit": "Rate limited",
  network: "Network error", "cli-missing": "CLI not installed", "cli-login": "CLI login unavailable · Run codex login status",
  "cli-disabled": "Codex is disabled for this process",
}

export interface ConnectionResult {
  readonly status: "Success" | "Failed" | "Cancelled"
  readonly elapsedMs: number
  readonly detail?: string
  readonly action?: Action
  readonly legal?: boolean
  readonly usage?: TokenUsage
  readonly timing?: CodexTiming
}

async function inspectModel(model: ModelConfig, credentials: CredentialStore, signal: AbortSignal): Promise<ConnectionResult> {
  const started = performance.now()
  const elapsedMs = () => Math.round(performance.now() - started)
  let timing: CodexTiming | undefined
  try {
    if (model.provider === "codex") await checkCodexLogin(signal)
    const agent = createModelAgent(model, credentials, measured => { timing = measured })
    const engine = new HoldemEngine({
      players: [{ seatId: "test-seat", stack: 500 }, { seatId: "test-opponent", stack: 500 }],
      deck: standardDeck(),
    })
    engine.startHand()
    const hand = engine.getSnapshot().hand!
    const seatId = hand.actingSeat!
    const observation = observePlayer(engine.getSnapshot(), seatId, [])!
    const decision = await agent.decide(observation, signal)
    signal.throwIfAborted()
    const { usage, ...action } = decision
    const legal = engine.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId, action }).ok
    return { status: legal ? "Success" : "Failed", elapsedMs: elapsedMs(), action, legal,
      ...(legal ? {} : { detail: "Illegal action" }), usage, timing }
  } catch (error) {
    if (signal.aborted) throw error
    if (error instanceof AgentError) {
      const detail = error.kind === "parse-error" ? "Invalid response" : error.providerIssue ? failureLabels[error.providerIssue] : "Provider error"
      return { status: "Failed", detail, elapsedMs: elapsedMs(), usage: error.usage, timing }
    }
    return { status: "Failed", detail: error instanceof MissingCredential ? "Missing credential" : "Provider error", elapsedMs: elapsedMs(), timing }
  }
}

export class ModelConnectionTest {
  #active?: AbortController

  constructor(private readonly inspect: typeof inspectModel = inspectModel) {}

  start(model: ModelConfig, credentials: CredentialStore): Promise<ConnectionResult> | undefined {
    if (this.#active) return
    const lifecycle = new AbortController()
    this.#active = lifecycle
    const started = performance.now()
    const timer = setTimeout(() => lifecycle.abort("timeout"), model.timeoutMs)
    let onAbort: () => void = () => {}
    const aborted = new Promise<ConnectionResult>(resolve => {
      onAbort = () => {
        const elapsedMs = Math.round(performance.now() - started)
        resolve(lifecycle.signal.reason === "timeout"
          ? { status: "Failed", detail: "Timeout", elapsedMs }
          : { status: "Cancelled", elapsedMs })
      }
      lifecycle.signal.addEventListener("abort", onAbort, { once: true })
    })
    // Race the operation so tests can finish even if an adapter ignores cancellation.
    const operation = Promise.resolve().then(() => this.inspect(model, credentials, lifecycle.signal))
      .catch((): ConnectionResult => ({ status: "Failed", detail: "Provider error", elapsedMs: Math.round(performance.now() - started) }))
    return Promise.race([aborted, operation]).then(result => {
      const elapsed = performance.now() - started
      if (result.status === "Cancelled" || elapsed < model.timeoutMs) return result
      lifecycle.abort("timeout")
      return { status: "Failed", detail: "Timeout", elapsedMs: Math.round(elapsed) } satisfies ConnectionResult
    }).finally(() => {
      clearTimeout(timer)
      lifecycle.signal.removeEventListener("abort", onAbort)
      if (this.#active === lifecycle) this.#active = undefined
    })
  }

  cancel() {
    this.#active?.abort("cancelled")
  }
}

import type { RequestOptions } from "./model-config"

export interface StrategyVersion {
  readonly seatId: string
  readonly version: number
  readonly prompt: string
  readonly redacted?: boolean
  readonly createdAt: number
  readonly effectiveFrom?: { readonly handId: number; readonly actionVersion: number }
}

export interface SentDecision {
  readonly provider: "openai-compatible" | "codex"
  readonly model: string
  readonly protocol: string
  readonly input: string
  readonly parameters: RequestOptions
  readonly promptVersion: number
}
export interface ProviderReply {
  readonly parse: "parsed" | "invalid"
  readonly text?: string
  readonly rationale?: string
  readonly reasoningSummary?: string
  readonly reasoningSummaryTruncated?: boolean
  readonly reasoningInformation?: string
}
export interface RecordedText {
  readonly text: string
  readonly redacted: boolean
  readonly truncated: boolean
}
export interface RecordedReply {
  readonly receivedAt: number
  readonly parse: ProviderReply["parse"]
  readonly text?: RecordedText
  readonly rationale?: RecordedText
  readonly reasoningSummary?: RecordedText
  readonly reasoningInformation?: RecordedText
}
export interface DecisionTraceSink {
  protect?(secret: string): void
  sent(request: Omit<SentDecision, "promptVersion">): void
  received(reply: ProviderReply): void
}

export class RecordRedactor {
  #secrets: string[] = []

  constructor(secrets: readonly string[] = []) {
    for (const secret of secrets) this.add(secret)
  }

  add(secret: string) {
    if (!secret || this.#secrets.includes(secret)) return
    this.#secrets = [...this.#secrets, secret].sort((a, b) => b.length - a.length)
  }

  validateStrategy(prompt: string): void {
    if (this.#secrets.some(secret => containsCredential(prompt, secret))) {
      throw new Error("Remove the authentication credential from the strategy text.")
    }
  }

  strategy<T extends { readonly prompt: string }>(value: T): T & { readonly redacted?: boolean } {
    const prompt = this.text(value.prompt)
    return { ...value, prompt: prompt.text, ...(prompt.redacted ? { redacted: true } : {}) }
  }

  text(input: string, limit = Infinity): RecordedText {
    // Redact before truncating so a boundary cannot preserve part of a known token.
    let text = terminalText(input)
    for (const secret of this.#secrets) {
      for (const form of new Set([JSON.stringify(secret).slice(1, -1), secret])) {
        if (form.length >= 8) text = text.replaceAll(form, "[redacted]")
        else if (text.trim() === form) text = "[redacted]"
        else text = text.replace(credentialContext(form), "$1[redacted]")
      }
    }
    text = text.replace(/\bBearer[ \t]+[^\s"',;<>\\]+/ig, "Bearer [redacted]")
      .replace(/(\b(?:authorization|x[ _-]?api[ _-]?key|api[ _-]?key|access[ _-]?token|session[ _-]?key)["']?[ \t]*[:=][ \t]*)(["'])(?:\\.|(?!\2)[^\r\n\\])*\2/ig,
        "$1$2[redacted]$2")
      .replace(/(\b(?:authorization|x[ _-]?api[ _-]?key|api[ _-]?key|access[ _-]?token|session[ _-]?key)[ \t]*[:=][ \t]*)(?:Basic[ \t]+)?[^\s"',;<>\\]+/ig,
        "$1[redacted]")
      .replace(/\b(?:sk|sess)-[A-Za-z0-9_-]{12,}\b/g, "[redacted]")
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted]")
    return { text: text.slice(0, limit), truncated: text.length > limit, redacted: text !== input }
  }

  input(raw: string): RecordedText {
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return this.text(raw) }
    const cleaned = JSON.stringify(this.clean(parsed))
    const original = JSON.stringify(parsed)
    return { text: cleaned === original ? raw : cleaned, redacted: cleaned !== original, truncated: false }
  }

  clean<T>(value: T): T {
    if (typeof value === "string") return this.text(value).text as T
    if (Array.isArray(value)) return value.map(item => this.clean(item)) as T
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [this.text(key).text, this.clean(entry)])) as T
    }
    return value
  }

  reply(reply: ProviderReply): RecordedReply {
    const summary = reply.reasoningSummary === undefined ? undefined : this.text(reply.reasoningSummary, 2048)
    return {
      receivedAt: Date.now(), parse: reply.parse,
      text: reply.text === undefined ? undefined : this.text(reply.text, 4096),
      rationale: reply.rationale === undefined ? undefined : this.text(reply.rationale, 320),
      reasoningSummary: summary && { ...summary, truncated: summary.truncated || !!reply.reasoningSummaryTruncated },
      reasoningInformation: reply.reasoningInformation === undefined ? undefined : this.text(reply.reasoningInformation, 2048),
    }
  }
}

// Very short secrets can equal ordinary words. Require credential context for those values.
function containsCredential(text: string, secret: string): boolean {
  if (secret.length >= 8) return text.includes(secret)
  return text.trim() === secret || credentialContext(secret).test(text)
}

function credentialContext(secret: string) {
  const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(\\bBearer[ \\t]+|\\b(?:api[ _-]?key|access[ _-]?token|authorization|token)["']?[ \\t]*[:=][ \\t]*["']?)${escaped}(?![\\w.-])`, "ig")
}

export function validateStrategyCredential(prompt: string, secret?: string): void {
  if (secret) new RecordRedactor([secret]).validateStrategy(prompt)
}

export function terminalText(input: string): string {
  return input.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
}

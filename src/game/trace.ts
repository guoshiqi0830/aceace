import { isCredentialField, type RequestOptions } from "./model-config"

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

const seatFields = new Set(["seatId", "dealerSeat", "smallBlindSeat", "bigBlindSeat", "winner", "leader",
  "participatingSeats", "contendingSeats", "eliminatedSeats", "allInSeats", "dealOrder", "eligibleSeats", "contributors", "winners"])
const fixedValues: Readonly<Partial<Record<string, readonly string[]>>> = {
  type: ["fold", "check", "call", "bet", "raise", "all-in"],
  status: ["active", "folded", "all-in", "eliminated"],
  street: ["preflop", "flop", "turn", "river"],
  reason: ["fold", "showdown"],
  category: ["high-card", "one-pair", "two-pair", "three-of-a-kind", "straight", "flush", "full-house", "four-of-a-kind", "straight-flush"],
}
const cardFields = new Set(["cards", "holeCards", "ownHoleCards", "board", "finalBoard"])
const optionFields = new Set(["reasoning_effort", "temperature", "max_tokens", "max_completion_tokens", "top_p",
  "thinking", "type", "stream", "seed", "stop", "n", "frequency_penalty", "presence_penalty"])

export class RecordRedactor {
  #secrets: string[] = []
  #aliases = new Map<string, string>()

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

  bindSeats(seats: readonly string[]) {
    const used = new Set(seats)
    let index = 0
    this.#aliases.clear()
    for (const seat of seats) {
      if (!this.text(seat).redacted) continue
      // Generated aliases must also avoid collisions with real seats and known credentials.
      let alias: string
      do { alias = `seat-${++index}` } while (used.has(alias) || this.text(alias).redacted)
      used.add(alias)
      this.#aliases.set(seat, alias)
    }
  }

  seatReferences<T>(value: T): T {
    return this.#aliases.size ? this.#map(value, "seats") as T : value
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
    const cleaned = JSON.stringify(this.#map(parsed, "input"))
    const original = JSON.stringify(parsed)
    return { text: cleaned === original ? raw : cleaned, redacted: cleaned !== original, truncated: false }
  }

  parameters(value: RequestOptions): RequestOptions {
    return this.#map(value, "parameters") as RequestOptions
  }

  #map(value: unknown, mode: "seats" | "input" | "parameters", field = "", parent = ""): unknown {
    if (mode === "seats" && (field === "request" || field === "requestOptions")) return value
    if (typeof value === "string") {
      if (mode !== "parameters" && seatFields.has(field)) {
        return this.#aliases.get(value) ?? (mode === "input" ? this.text(value).text : value)
      }
      if (mode === "seats") return value
      if (mode === "input" && (Object.hasOwn(fixedValues, field) && fixedValues[field]?.includes(value)
        || cardFields.has(field) && /^[2-9TJQKA][cdhs]$/.test(value))) return value
      if (mode === "parameters" && parent === "thinking" && field === "type" && (value === "enabled" || value === "disabled")) return value
      return this.text(value).text
    }
    if (Array.isArray(value)) return value.map(item => this.#map(item, mode, field, parent))
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
        if (mode !== "seats" && (isCredentialField(key) && field !== "opponentStatsBySeat" || terminalText(key) !== key
          || mode === "parameters" && !optionFields.has(key) && this.text(key).redacted)) return []
        const name = mode !== "parameters" && field === "opponentStatsBySeat" ? this.#aliases.get(key) ?? key : key
        if (mode === "input" && field === "opponentStatsBySeat" && this.text(name).redacted) return []
        return [[name, this.#map(entry, mode, key, field)]]
      }))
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

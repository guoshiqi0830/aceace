import { normalizeModelBaseUrl, resolveModelKey, type HttpModelConfig, type ModelConfig } from "./model-config"

export function sessionBinding(model: ModelConfig): string | undefined {
  if (model.provider !== "openai-compatible" || model.credentialSource !== "session") return
  return JSON.stringify([model.id, model.provider, normalizeModelBaseUrl(model.baseUrl, model.allowInsecureHttp), model.credentialSource])
}

export class MissingCredential extends Error {}

export class CredentialStore {
  #sessions = new Map<string, string>()

  fork() {
    const draft = new CredentialStore()
    draft.#sessions = new Map(this.#sessions)
    return draft
  }

  replaceFrom(draft: CredentialStore, connections: readonly ModelConfig[]) {
    this.#sessions = new Map(draft.#sessions)
    this.retainConnections(connections)
  }

  retainConnections(connections: readonly ModelConfig[]) {
    const live = new Set(connections.map(sessionBinding))
    for (const binding of this.#sessions.keys()) {
      if (!live.has(binding)) this.#sessions.delete(binding)
    }
  }

  set(model: ModelConfig, key: string) {
    const binding = sessionBinding(model)
    if (!binding || !/^[!-~]{1,8192}$/.test(key)) throw new Error("Enter a valid session key")
    this.#sessions.set(binding, key)
  }

  clear(model: ModelConfig) {
    const binding = sessionBinding(model)
    if (binding) this.#sessions.delete(binding)
  }

  resolve(model: HttpModelConfig, readEnv?: (name: string) => string | undefined): string | undefined {
    const binding = sessionBinding(model)
    if (binding) {
      const key = this.#sessions.get(binding)
      if (!key) throw new MissingCredential("Missing session key. Set it in Settings.")
      return key
    }
    try { return resolveModelKey(model, readEnv) }
    catch { throw new MissingCredential("Missing or invalid credential environment variable.") }
  }

  status(model: HttpModelConfig): "Configured" | "Missing" | "Not required" {
    try { return this.resolve(model) ? "Configured" : "Not required" }
    catch { return "Missing" }
  }

  recordingSecrets(models: readonly ModelConfig[]): string[] {
    const secrets = new Set(this.#sessions.values())
    for (const model of models) {
      if (model.provider !== "openai-compatible") continue
      try {
        const secret = this.resolve(model)
        if (secret) secrets.add(secret)
      } catch { /* Missing credentials have no value to redact. */ }
    }
    return [...secrets]
  }
}

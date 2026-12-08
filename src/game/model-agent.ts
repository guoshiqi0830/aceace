import type { PlayerAgent } from "./agent"
import { CodexAgent, type CodexTiming } from "./codex-agent"
import type { CredentialStore } from "./credentials"
import type { ModelConfig } from "./model-config"
import { OpenAICompatibleAgent } from "./openai-agent"

export function createModelAgent(config: ModelConfig & { readonly decisionRationale?: boolean }, credentials: CredentialStore,
  onTiming?: (timing: CodexTiming) => void): PlayerAgent {
  return config.provider === "codex"
    ? new CodexAgent(config, undefined, onTiming)
    : new OpenAICompatibleAgent(config, credentials.resolve(config))
}

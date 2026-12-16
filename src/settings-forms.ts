import { localProfile, nextConfigId, updateModel, updatePlayer, type GameConfig, type ModelConnection, type PlayerProfile } from "./config"
import { DEFAULT_TIMEOUT_MS } from "./game/agent"
import { defaultMemory, parseMemorySettings } from "./game/memory-settings"
import { accentChoices, avatarChoices, parseIdentity } from "./player-identity"
import { normalizeModelBaseUrl, object } from "./game/model-config"

export type SettingsForm = {
  readonly kind: "model" | "player"
  readonly originalId: string | null
  readonly values: Readonly<Record<string, string>>
  readonly legacyThinking?: "enabled" | "disabled"
  readonly environmentBinding?: { readonly baseUrl: string; readonly variable: string }
}

export interface FormField {
  readonly key: string
  readonly label: string
  readonly multiline?: boolean
  readonly choices?: readonly { value: string; label: string }[]
}

export function modelForm(config: GameConfig, model?: ModelConnection, copy = false): SettingsForm {
  const originalId = model && !copy ? model.id : null
  const id = originalId ?? nextConfigId(model ? `${model.id}-copy` : "new-model", config.models.map(row => row.id))
  const http = model?.provider === "openai-compatible" ? model : undefined
  const { reasoning_effort, temperature, max_tokens, max_completion_tokens, ...remaining } = http?.requestOptions ?? {}
  const extra: Record<string, unknown> = { ...remaining }
  const { reasoning_effort: effort } = model?.requestOptions ?? {}
  // Unusual extension values stay editable in the raw options.
  const numberField = (key: string, value: unknown) => {
    if (typeof value === "number") return String(value)
    if (value !== undefined) Object.assign(extra, { [key]: value })
    return ""
  }
  const reasoning = typeof effort === "string" ? effort : ""
  if (reasoning_effort !== undefined && typeof reasoning_effort !== "string") extra.reasoning_effort = reasoning_effort
  const temperatureText = numberField("temperature", temperature)
  const maxTokensText = numberField("max_tokens", max_tokens)
  const maxCompletionText = numberField("max_completion_tokens", max_completion_tokens)
  return {
    kind: "model", originalId, legacyThinking: http?.thinking,
    environmentBinding: http?.apiKeyEnv ? { baseUrl: http.baseUrl, variable: http.apiKeyEnv } : undefined,
    values: {
      id, name: model ? model.name + (copy ? " (copy)" : "") : "", provider: model?.provider ?? "openai-compatible",
      model: model?.model ?? "", timeoutMs: String(model?.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      baseUrl: http?.baseUrl ?? "", apiKeyEnv: http?.apiKeyEnv ?? "", insecure: http?.allowInsecureHttp ? "yes" : "no",
      credentialSource: http?.credentialSource === "session" ? "session" : http?.apiKeyEnv ? "environment" : "none",
      reasoning, temperature: temperatureText, maxTokens: maxTokensText, maxCompletion: maxCompletionText,
      requestOptions: Object.keys(extra).length ? JSON.stringify(extra, null, 2) : "",
    },
  }
}

export function playerForm(config: GameConfig, player?: PlayerProfile, copy = false): SettingsForm {
  const originalId = player && !copy ? player.id : null
  const memory = player?.memory ?? defaultMemory
  return {
    kind: "player", originalId,
    values: {
      id: originalId ?? nextConfigId(player ? `${player.id}-copy` : "new-player", [localProfile.id, ...config.players.map(row => row.id)]),
      name: player ? player.name + (copy ? " (copy)" : "") : "",
      modelId: player?.modelId ?? "", avatarId: player?.avatarId ?? "", accentColor: player?.accentColor ?? "",
      publicStats: !copy && player?.statsId ? "on" : "off",
      strategyPrompt: player?.strategyPrompt ?? "",
      memoryEnabled: memory.enabled ? "on" : "off",
      recentHands: String(memory.recentHands),
      historyBudget: String(memory.maxHistoryChars),
      opponentStats: memory.opponentStats ? "on" : "off",
      decisionRationale: player?.decisionRationale ? "on" : "off",
    },
  }
}

const identity: readonly FormField[] = [{ key: "id", label: "ID" }, { key: "name", label: "Display name" }]
const reasoningField: FormField = { key: "reasoning", label: "Reasoning effort" }
const onOff = [{ value: "on", label: "On" }, { value: "off", label: "Off" }]

export function formFields(form: SettingsForm, config: GameConfig): readonly FormField[] {
  if (form.kind === "player") return [
    ...identity,
    { key: "avatarId", label: "Avatar", choices: avatarChoices },
    { key: "accentColor", label: "Accent color", choices: accentChoices },
    { key: "publicStats", label: "Public stats ID", choices: onOff },
    { key: "modelId", label: "Model", choices: [
      { value: "", label: "Local Bot" }, ...config.models.map(model => ({ value: model.id, label: `${model.name} (${model.id})` })),
    ] },
    ...(form.values.modelId ? [
      { key: "strategyPrompt", label: "Strategy (LLM)", multiline: true },
      { key: "memoryEnabled", label: "Memory", choices: onOff },
      { key: "recentHands", label: "Recent hands" },
      { key: "opponentStats", label: "Opponent stats", choices: onOff },
      { key: "decisionRationale", label: "Decision rationale", choices: onOff },
    ] : []),
  ]
  const common = [
    ...identity,
    { key: "provider", label: "Provider", choices: [
      { value: "openai-compatible", label: "HTTP · OpenAI-compatible" }, { value: "codex", label: "Codex · Experimental" },
    ] },
    { key: "model", label: "Model ID" }, { key: "timeoutMs", label: "Timeout (ms)" }, reasoningField,
  ]
  if (form.values.provider === "codex") return common
  return [
    ...common.slice(0, 4),
    { key: "baseUrl", label: "Base URL" },
    { key: "credentialSource", label: "Credential source", choices: [
      { value: "none", label: "None" }, { value: "environment", label: "Environment" }, { value: "session", label: "Session" },
    ] },
    ...(form.values.credentialSource === "environment" ? [{ key: "apiKeyEnv", label: "Environment variable" }] : []),
    { key: "insecure", label: "Allow remote HTTP", choices: [{ value: "no", label: "No" }, { value: "yes", label: "Yes" }] },
    ...common.slice(4),
    { key: "temperature", label: "Temperature" }, { key: "maxTokens", label: "Max tokens" },
    { key: "maxCompletion", label: "Max completion tokens" },
    { key: "requestOptions", label: "Extra options (JSON)", multiline: true },
  ]
}

function optionalNumber(text: string, label: string, integer = false): number | undefined {
  if (!text.trim()) return
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || integer && (!Number.isSafeInteger(value) || value === 0)) {
    throw new Error(`${label}: enter a valid ${integer ? "positive integer" : "number"}`)
  }
  return value
}

export function applyForm(config: GameConfig, form: SettingsForm): GameConfig {
  const values = form.values
  if (form.kind === "player") {
    const memory = values.modelId ? parseMemorySettings({
      enabled: values.memoryEnabled === "on", recentHands: optionalNumber(values.recentHands, "Recent hands"),
      maxHistoryChars: Number(values.historyBudget), opponentStats: values.opponentStats === "on",
    }) : undefined
    const previous = config.players.find(player => player.id === form.originalId)
    return updatePlayer(config, form.originalId, {
      ...(values.publicStats === "on" ? { statsId: previous?.statsId ?? crypto.randomUUID() } : {}),
      id: values.id.trim(), name: values.name, modelId: values.modelId || null,
      strategyPrompt: values.modelId ? values.strategyPrompt : undefined,
      ...parseIdentity({ avatarId: values.avatarId || undefined, accentColor: values.accentColor || undefined }),
      ...(memory && JSON.stringify(memory) !== JSON.stringify(defaultMemory) ? { memory } : {}),
      ...(values.modelId && values.decisionRationale === "on" ? { decisionRationale: true } : {}),
    })
  }

  const common = { id: values.id.trim(), name: values.name, model: values.model, timeoutMs: optionalNumber(values.timeoutMs, "Timeout", true) }
  const reasoning = values.reasoning.trim()
  if (values.provider === "codex") return updateModel(config, form.originalId, {
    ...common, provider: "codex", requestOptions: reasoning ? { reasoning_effort: reasoning } : undefined,
  })
  let extra: unknown
  try { extra = values.requestOptions.trim() ? JSON.parse(values.requestOptions) : {} }
  catch { throw new Error("Extra options must be a JSON object") }
  if (!object(extra)) throw new Error("Extra options must be a JSON object")
  const options: Record<string, unknown> = {
    ...extra,
    ...(reasoning ? { reasoning_effort: reasoning } : {}),
  }
  const numeric = [
    ["temperature", optionalNumber(values.temperature, "Temperature")],
    ["max_tokens", optionalNumber(values.maxTokens, "Max tokens", true)],
    ["max_completion_tokens", optionalNumber(values.maxCompletion, "Max completion tokens", true)],
  ] as const
  for (const [key, value] of numeric) if (value !== undefined) options[key] = value
  const baseUrl = normalizeModelBaseUrl(values.baseUrl, values.insecure === "yes")
  let apiKeyEnv = values.credentialSource === "environment" ? values.apiKeyEnv.trim() : undefined
  if (apiKeyEnv === "") throw new Error("Enter the credential environment variable name")
  const binding = form.environmentBinding
  if (binding && binding.baseUrl !== baseUrl && binding.variable === apiKeyEnv) apiKeyEnv = undefined
  return updateModel(config, form.originalId, {
    ...common, provider: values.provider, baseUrl, apiKeyEnv,
    credentialSource: values.credentialSource === "session" ? "session" : undefined,
    allowInsecureHttp: values.insecure === "yes" || undefined, thinking: form.legacyThinking,
    requestOptions: Object.keys(options).length ? options : undefined,
  })
}

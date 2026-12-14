import { readFile } from "node:fs/promises"
import { DEFAULT_TIMEOUT_MS, isTimeoutMs } from "./agent"

interface ModelEntry {
  readonly id: string
  readonly name: string
  readonly model: string
  readonly timeoutMs: number
  readonly strategyPrompt?: string
}

type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [name: string]: JsonValue }
export type RequestOptions = { readonly [name: string]: JsonValue }
const codexEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const
export type CodexEffort = typeof codexEfforts[number]

export interface HttpModelConfig extends ModelEntry {
  readonly provider: "openai-compatible"
  readonly baseUrl: string
  readonly apiKeyEnv?: string
  readonly credentialSource?: "session"
  readonly allowInsecureHttp?: boolean
  readonly thinking?: "enabled" | "disabled"
  readonly requestOptions?: RequestOptions
}

export interface CodexModelConfig extends ModelEntry {
  readonly provider: "codex"
  readonly requestOptions?: { readonly reasoning_effort?: CodexEffort }
}

export function httpRequestParameters(config: Pick<HttpModelConfig, "thinking" | "requestOptions">): RequestOptions {
  return { ...(config.thinking ? { thinking: { type: config.thinking } } : {}), ...structuredClone(validateRequestOptions(config.requestOptions)) }
}

export type ModelConfig = HttpModelConfig | CodexModelConfig

export interface ModelCatalog {
  readonly models: readonly ModelConfig[]
  readonly issues: readonly string[]
}

export const DEFAULT_MODEL_FILE = "models.json"

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function safeText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f]/.test(value)
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[\w][\w.-]*$/.test(value)
}

const protocolFields = new Set(["model", "messages", "stream", "streamoptions", "input", "prompt", "system", "instructions", "extrabody"])
const nonPokerFields = new Set([
  "tools", "builtintools", "toolchoice", "paralleltoolcalls", "toolconfig", "tooldeclarations", "enabletools",
  "functions", "functioncall", "websearch", "websearchoptions", "plugins", "modalities", "audio",
  "responsemodalities", "previousresponseid", "conversation",
])
const candidateFields = new Set(["numreturnsequences", "candidatecount", "bestof", "n"])
const credentialFields = new Set([
  "authorization", "proxyauthorization", "headers", "header", "extraheaders", "requestheaders", "httpheaders",
  "apikey", "xapikey", "apikeyenv", "accesstoken", "bearertoken", "authtoken", "credentials", "auth",
  "credential", "credentialsource", "sessionkey", "sessiontoken",
  "cookie", "setcookie", "proto", "prototype", "constructor",
])

const optionKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "")

export const isCredentialField = (field: string): boolean => credentialFields.has(optionKey(field))

export function validateRequestOptions(value: unknown): RequestOptions | undefined {
  if (value === undefined) return
  if (!object(value)) throw new Error("requestOptions must be an object")
  const nested: object[] = [value]
  const seen = new Set<object>()
  while (nested.length) {
    const entry = nested.pop()!
    if (seen.has(entry)) throw new Error("requestOptions must contain JSON values")
    seen.add(entry)
    for (const [key, field] of Object.entries(entry)) {
      const name = optionKey(key)
      const multipleCandidates = candidateFields.has(name) && field !== 1
      if (entry === value && protocolFields.has(name) || multipleCandidates || credentialFields.has(name) || nonPokerFields.has(name)) {
        throw new Error("requestOptions contains a reserved field")
      }
      if (field === null || typeof field === "boolean" || typeof field === "string" || typeof field === "number" && Number.isFinite(field)) continue
      if (!object(field) && !Array.isArray(field)) throw new Error("requestOptions must contain JSON values")
      nested.push(field)
    }
  }
  return value as RequestOptions
}

export function normalizeModelBaseUrl(value: unknown, allowInsecureHttp?: boolean): string {
  if (!safeText(value) || !/^https?:\/\//i.test(value.trim())) throw new Error("invalid baseUrl")
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error("invalid baseUrl")
  }
  if (url.username || url.password || /[?#]/.test(url.href)) throw new Error("invalid baseUrl")
  const isLoopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"
  if (url.protocol === "http:" && !isLoopback && allowInsecureHttp !== true) {
    throw new Error("non-loopback HTTP requires allowInsecureHttp")
  }
  return url.href.replace(/\/+$/, "")
}

export function parseModel(value: unknown): ModelConfig | string {
  if (!object(value) || !validId(value.id)) return "invalid ID"
  if (!safeText(value.name) || !safeText(value.model)) return "invalid name or model"
  if (Object.keys(value).some(key => key !== "apiKeyEnv" && key !== "credentialSource" && credentialFields.has(optionKey(key)))) return "use a credential reference"
  const timeoutMs = value.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : value.timeoutMs
  if (!isTimeoutMs(timeoutMs)) return "invalid timeoutMs"
  if (value.strategyPrompt !== undefined && typeof value.strategyPrompt !== "string") return "invalid strategyPrompt"
  const entry = { id: value.id, name: value.name.trim(), model: value.model.trim(), timeoutMs, strategyPrompt: value.strategyPrompt?.trim() || undefined }
  let requestOptions: RequestOptions | undefined
  try {
    requestOptions = validateRequestOptions(value.requestOptions)
  } catch (error) {
    return error instanceof Error ? error.message : "invalid requestOptions"
  }
  const { thinking } = value
  if (value.provider === "codex") {
    if (value.baseUrl !== undefined || value.apiKeyEnv !== undefined || value.credentialSource !== undefined || value.allowInsecureHttp !== undefined || thinking !== undefined) {
      return "Codex uses the local CLI configuration"
    }
    const effort = requestOptions?.reasoning_effort
    if (Object.keys(requestOptions ?? {}).some(key => key !== "reasoning_effort")
      || effort !== undefined && (typeof effort !== "string" || !(codexEfforts as readonly string[]).includes(effort))) {
      return "Codex requestOptions supports only reasoning_effort"
    }
    return { ...entry, provider: "codex", requestOptions: effort === undefined ? undefined : { reasoning_effort: effort as CodexEffort } }
  }
  if (value.provider !== undefined && value.provider !== "openai-compatible") return "invalid provider"
  const apiKeyEnv = value.apiKeyEnv
  if (apiKeyEnv !== undefined && (typeof apiKeyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))) {
    return "invalid apiKeyEnv"
  }
  const { credentialSource } = value
  if (credentialSource !== undefined && (credentialSource !== "session" || apiKeyEnv !== undefined)) {
    return "choose either a session key or an environment variable"
  }
  const { allowInsecureHttp } = value
  if (allowInsecureHttp !== undefined && typeof allowInsecureHttp !== "boolean") return "invalid allowInsecureHttp"
  if (thinking !== undefined && thinking !== "enabled" && thinking !== "disabled") return "invalid thinking"
  let baseUrl: string
  try {
    baseUrl = normalizeModelBaseUrl(value.baseUrl, allowInsecureHttp)
  } catch (error) {
    return error instanceof Error ? error.message : "invalid baseUrl"
  }
  return { ...entry, provider: "openai-compatible", baseUrl, apiKeyEnv, credentialSource, allowInsecureHttp, thinking, requestOptions }
}

export function parseModelCatalog(content: string): ModelCatalog {
  let config: unknown
  try {
    config = JSON.parse(content)
  } catch {
    return { models: [], issues: ["Model file contains invalid JSON"] }
  }
  if (!object(config) || !Array.isArray(config.models)) return { models: [], issues: ["Model file must contain a models array"] }
  return parseModels(config.models)
}

export function parseModels(entries: readonly unknown[]): ModelCatalog {
  const ids = new Map<string, number>()
  for (const value of entries) {
    if (object(value) && validId(value.id)) ids.set(value.id, (ids.get(value.id) ?? 0) + 1)
  }
  const models: ModelConfig[] = []
  const issues: string[] = []
  for (const [index, value] of entries.entries()) {
    const duplicate = object(value) && validId(value.id) && (ids.get(value.id) ?? 0) > 1
    const model = duplicate ? "duplicate ID" : parseModel(value)
    if (typeof model === "string") issues.push(`Model entry ${index + 1}: ${model}`)
    else models.push(model)
  }
  return { models, issues }
}

export async function loadModelCatalog(path = process.env.ACEACE_MODELS_FILE || DEFAULT_MODEL_FILE): Promise<ModelCatalog> {
  try {
    return parseModelCatalog(await readFile(path, "utf8"))
  } catch (error) {
    const missing = object(error) && error.code === "ENOENT"
    return { models: [], issues: missing ? [] : ["Could not read model file"] }
  }
}

export function resolveModelKey(model: HttpModelConfig, readEnv = (name: string) => process.env[name]): string | undefined {
  if (model.credentialSource === "session") throw new Error("Enter the session key in Settings")
  if (model.apiKeyEnv === undefined) return undefined
  const key = readEnv(model.apiKeyEnv)?.trim()
  if (!key || !/^[!-~]+$/.test(key)) throw new Error(`Set ${model.apiKeyEnv}`)
  return key
}

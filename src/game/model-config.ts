import { readFile } from "node:fs/promises"
import { DEFAULT_TIMEOUT_MS, isTimeoutMs } from "./agent"

interface ModelEntry {
  readonly id: string
  readonly name: string
  readonly model: string
  readonly timeoutMs: number
}

export interface HttpModelConfig extends ModelEntry {
  readonly provider: "openai-compatible"
  readonly baseUrl: string
  readonly apiKeyEnv?: string
  readonly allowInsecureHttp?: boolean
  readonly thinking?: "enabled" | "disabled"
}

export type ModelConfig = HttpModelConfig | (ModelEntry & { readonly provider: "codex" })

export interface ModelCatalog {
  readonly models: readonly ModelConfig[]
  readonly issues: readonly string[]
}

export const DEFAULT_MODEL_FILE = "models.json"

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function safeText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f]/.test(value)
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[\w][\w.-]*$/.test(value)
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

function parseModel(value: unknown): ModelConfig | string {
  if (!object(value) || !validId(value.id)) return "invalid ID"
  if (!safeText(value.name) || !safeText(value.model)) return "invalid name or model"
  const timeoutMs = value.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : value.timeoutMs
  if (!isTimeoutMs(timeoutMs)) return "invalid timeoutMs"
  const entry = { id: value.id, name: value.name.trim(), model: value.model.trim(), timeoutMs }
  const { thinking } = value
  if (value.provider === "codex") {
    if (value.baseUrl !== undefined || value.apiKeyEnv !== undefined || value.allowInsecureHttp !== undefined || thinking !== undefined) {
      return "Codex uses the local CLI configuration"
    }
    return { ...entry, provider: "codex" }
  }
  if (value.provider !== undefined && value.provider !== "openai-compatible") return "invalid provider"
  const apiKeyEnv = value.apiKeyEnv
  if (apiKeyEnv !== undefined && (typeof apiKeyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))) {
    return "invalid apiKeyEnv"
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
  return { ...entry, provider: "openai-compatible", baseUrl, apiKeyEnv, allowInsecureHttp, thinking }
}

export function parseModelCatalog(content: string): ModelCatalog {
  let config: unknown
  try {
    config = JSON.parse(content)
  } catch {
    return { models: [], issues: ["Model file contains invalid JSON"] }
  }
  if (!object(config) || !Array.isArray(config.models)) return { models: [], issues: ["Model file must contain a models array"] }

  const ids = new Map<string, number>()
  for (const value of config.models) {
    if (object(value) && validId(value.id)) ids.set(value.id, (ids.get(value.id) ?? 0) + 1)
  }
  const models: ModelConfig[] = []
  const issues: string[] = []
  for (const [index, value] of config.models.entries()) {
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
  if (model.apiKeyEnv === undefined) return undefined
  const key = readEnv(model.apiKeyEnv)?.trim()
  if (!key || !/^[!-~]+$/.test(key)) throw new Error(`Set ${model.apiKeyEnv}`)
  return key
}

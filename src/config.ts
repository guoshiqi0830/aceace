import { createHash, randomUUID } from "node:crypto"
import { link, open, readFile, rename, unlink } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { defaultEffects, parseEffectsConfig, validateEffects, type EffectsConfig } from "./effects-config"
import { parseMemorySettings, type MemorySettings } from "./game/memory-settings"
import { recordingMode, validStatsId, type RecordingMode } from "./game/recording-types"
import { object, parseModel, parseModelCatalog, parseModels, safeText, validId, type ModelConfig } from "./game/model-config"

import { parseIdentity, type PlayerIdentity } from "./player-identity"

export type ModelConnection = Omit<Extract<ModelConfig, { provider: "codex" }>, "strategyPrompt">
  | Omit<Extract<ModelConfig, { provider: "openai-compatible" }>, "strategyPrompt">

export interface PlayerProfile extends PlayerIdentity {
  readonly statsId?: string
  readonly id: string
  readonly name: string
  readonly modelId: string | null
  readonly strategyPrompt?: string
  readonly memory?: MemorySettings
  readonly decisionRationale?: boolean
}

export interface GameConfig {
  readonly version: 1
  readonly game: { readonly effects: EffectsConfig; readonly recording?: RecordingMode }
  readonly models: readonly ModelConnection[]
  readonly players: readonly PlayerProfile[]
  readonly human: { readonly name: string } & PlayerIdentity
}

export const localProfile: PlayerProfile = { id: "local-bot", name: "Local Bot", modelId: null }
export const defaultConfig: GameConfig = {
  version: 1, game: { effects: defaultEffects }, models: [], players: [], human: { name: "You" },
}

interface ConfigPaths {
  readonly config: string
  readonly models: string
  readonly effects: string
}

interface FileRevision {
  readonly path: string
  readonly revision: string | null | undefined
}

export interface LoadedConfig {
  readonly path: string
  readonly source: "config" | "legacy" | "defaults"
  readonly status: "ready" | "missing" | "migrated" | "invalid" | "damaged" | "incompatible" | "unreadable"
  readonly data: GameConfig
  readonly issues: readonly string[]
  readonly revisions: readonly FileRevision[]
}

type FileRead = FileRevision & { bytes?: Buffer }

function errorCode(error: unknown): unknown {
  return object(error) ? error.code : undefined
}

async function readConfigFile(path: string): Promise<FileRead> {
  try {
    const bytes = await readFile(path)
    return { path, bytes, revision: createHash("sha256").update(bytes).digest("hex") }
  } catch (error) {
    return { path, revision: errorCode(error) === "ENOENT" ? null : undefined }
  }
}

export function defaultConfigPaths(env = process.env): ConfigPaths {
  return {
    config: resolve(env.ACEACE_CONFIG_FILE || "aceace.json"),
    models: resolve(env.ACEACE_MODELS_FILE || "models.json"),
    effects: resolve(env.ACEACE_EFFECTS_FILE || "effects.json"),
  }
}

function revisionOf({ path, revision }: FileRead): FileRevision {
  return { path, revision }
}

export function nextConfigId(base: string, ids: Iterable<string>): string {
  const unavailable = new Set(ids)
  let id = base
  for (let suffix = 2; unavailable.has(id); suffix++) id = `${base}-${suffix}`
  return id
}

function connection({ strategyPrompt: _strategy, ...model }: ModelConfig): ModelConnection {
  return model
}

function parsePlayers(entries: unknown, models: readonly ModelConnection[], issues: string[]): PlayerProfile[] {
  if (entries === undefined) return []
  if (!Array.isArray(entries)) {
    issues.push("Players must be an array")
    return []
  }
  const modelIds = new Set(models.map(({ id }) => id))
  const ids = new Set([localProfile.id])
  const players: PlayerProfile[] = []
  const statsIds = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const label = `Player entry ${index + 1}`
    if (!object(entry) || !validId(entry.id) || !safeText(entry.name)
      || entry.strategyPrompt !== undefined && typeof entry.strategyPrompt !== "string"
      || entry.decisionRationale !== undefined && typeof entry.decisionRationale !== "boolean") {
      issues.push(`${label}: invalid ID, name or strategy`)
    } else if (ids.has(entry.id)) {
      issues.push(`${label}: duplicate or reserved ID`)
    } else if (entry.modelId !== null && (!validId(entry.modelId) || !modelIds.has(entry.modelId))) {
      issues.push(`${label}: model does not exist`)
    } else {
      try {
        const memory = parseMemorySettings(entry.memory)
        const identity = parseIdentity(entry)
        const statsId = entry.statsId
        if (statsId !== undefined) {
          if (!validStatsId(statsId) || statsIds.has(statsId)) throw new Error("Invalid or duplicate public stats ID")
          statsIds.add(statsId)
        }
        ids.add(entry.id)
        players.push({ ...identity, ...(statsId ? { statsId } : {}), id: entry.id, name: entry.name.trim(), modelId: entry.modelId, strategyPrompt: entry.strategyPrompt || undefined,
          ...(memory ? { memory } : {}), ...(entry.decisionRationale ? { decisionRationale: true } : {}),
        })
      } catch (error) {
        issues.push(`${label}: ${error instanceof Error ? error.message : "invalid memory settings"}`)
      }
    }
  }
  return players
}

export function validateConfig(value: unknown): { data: GameConfig; issues: string[] } {
  const issues: string[] = []
  if (!object(value) || value.version !== 1) return { data: defaultConfig, issues: ["Expected AceAce configuration version 1"] }
  const modelRows = value.models
  if (modelRows !== undefined && !Array.isArray(modelRows)) issues.push("Models must be an array")
  const catalog = parseModels(Array.isArray(modelRows) ? modelRows : [])
  issues.push(...catalog.issues)
  if (catalog.models.some(row => row.strategyPrompt)) issues.push("Move model strategy prompts into player profiles")
  const models = catalog.models.map(connection)
  const players = parsePlayers(value.players, models, issues)
  let effects = defaultEffects
  let recording: RecordingMode | undefined
  if (value.game !== undefined && !object(value.game)) issues.push("Invalid game settings")
  else {
    try { effects = validateEffects(value.game?.effects) }
    catch { issues.push("Invalid effects settings") }
    const mode = value.game?.recording
    if (recordingMode(mode)) recording = mode
    else if (mode !== undefined) issues.push("Invalid recording mode")
  }
  let human = defaultConfig.human
  if (value.human !== undefined) {
    if (object(value.human) && safeText(value.human.name)) {
      human = { name: value.human.name.trim() }
      try { human = { ...human, ...parseIdentity(value.human) } }
      catch (error) { issues.push(error instanceof Error ? error.message : "Invalid human identity") }
    } else issues.push("Invalid human player name")
  }
  return { data: { version: 1, game: { effects, ...(recording ? { recording } : {}) }, models, players, human }, issues }
}

function readUnified(file: FileRead): Pick<LoadedConfig, "status" | "data" | "issues"> {
  if (!file.bytes) return { status: "unreadable", data: defaultConfig, issues: ["Could not read configuration file"] }
  let value: unknown
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes)) }
  catch { return { status: "damaged", data: defaultConfig, issues: ["Configuration file contains invalid JSON"] } }
  if (!object(value) || value.version !== 1) {
    return { status: "incompatible", data: defaultConfig, issues: ["Unsupported configuration version. Original file is protected."] }
  }
  const validated = validateConfig(value)
  return { ...validated, status: validated.issues.length ? "invalid" : "ready" }
}

export async function loadConfig(paths = defaultConfigPaths()): Promise<LoadedConfig> {
  const file = await readConfigFile(paths.config)
  const base = { path: paths.config, revisions: [revisionOf(file)] }
  if (file.revision !== null) {
    return { ...base, source: "config", ...readUnified(file) }
  }

  const [modelsFile, effectsFile] = await Promise.all([readConfigFile(paths.models), readConfigFile(paths.effects)])
  const catalog = modelsFile.bytes ? parseModelCatalog(modelsFile.bytes.toString("utf8")) : { models: [], issues: [] }
  const issues = [...catalog.issues]
  if (modelsFile.revision === undefined) issues.push("Could not read legacy model file")
  let effects = defaultEffects
  if (effectsFile.revision === undefined) issues.push("Could not read legacy effects file")
  if (effectsFile.bytes) {
    try { effects = parseEffectsConfig(effectsFile.bytes.toString("utf8")) }
    catch { issues.push("Invalid legacy effects settings") }
  }
  const reserved = new Set(catalog.models.map(model => model.id))
  reserved.add(localProfile.id)
  const players = catalog.models.map(({ id, name, strategyPrompt }) => {
    const profileId = id === localProfile.id ? nextConfigId(id, reserved) : id
    return { id: profileId, name, modelId: id, strategyPrompt }
  })
  const missing = modelsFile.revision === null && effectsFile.revision === null
  const unreadable = modelsFile.revision === undefined || effectsFile.revision === undefined
  return {
    ...base, source: missing ? "defaults" : "legacy",
    status: unreadable ? "unreadable" : issues.length ? "invalid" : missing ? "missing" : "migrated",
    data: { ...defaultConfig, game: { effects }, models: catalog.models.map(connection), players }, issues,
    revisions: [revisionOf(file), revisionOf(modelsFile), revisionOf(effectsFile)],
  }
}

const saving = new Set<string>()

export type SaveIntent = "confirm-invalid" | "rebuild-damaged"

function requireSaveIntent(status: LoadedConfig["status"], intent?: SaveIntent) {
  if (status === "incompatible") throw new Error("Unsupported configuration version. Original file is protected.")
  if (status === "unreadable") throw new Error("Could not read configuration. Save is blocked.")
  if (status === "invalid" && intent !== "confirm-invalid") throw new Error("Confirm saving with invalid entries omitted.")
  if (status === "damaged" && intent !== "rebuild-damaged") throw new Error("Confirm backup and rebuild of damaged configuration.")
}

async function writePrivateFile(path: string, content: string | Buffer) {
  const output = await open(path, "wx", 0o600)
  try {
    try {
      await output.writeFile(content)
      await output.sync()
    } finally { await output.close() }
  } catch (error) {
    await unlink(path).catch(() => {})
    throw error
  }
}

export async function saveConfig(loaded: LoadedConfig, draft: GameConfig, intent?: SaveIntent): Promise<LoadedConfig> {
  requireSaveIntent(loaded.status, intent)
  const { data, issues } = validateConfig(draft)
  if (issues.length) throw new Error(issues[0])
  const { path } = loaded
  if (loaded.revisions[0]?.path !== path) throw new Error("Could not save configuration. Reload the original file.")
  if (saving.has(path)) throw new Error("Configuration is already being saved")
  saving.add(path)
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`)
  let staged = false
  try {
    const json = JSON.stringify(data, null, 2) + "\n"
    await writePrivateFile(temp, json)
    staged = true

    // Read the destination last, just before the atomic write.
    for (const expected of [...loaded.revisions].reverse()) {
      const current = await readConfigFile(expected.path)
      if (current.revision === undefined || current.revision !== expected.revision) {
        throw new Error("Configuration changed or could not be read. Reload before saving.")
      }
      if (expected.path === path && current.bytes) {
        const { status } = readUnified(current)
        requireSaveIntent(status, intent)
        if (status === "damaged") {
          await writePrivateFile(`${path}.damaged-${randomUUID()}.bak`, current.bytes)
          if ((await readConfigFile(path)).revision !== current.revision) {
            throw new Error("Configuration changed during backup. Reload before saving.")
          }
        }
      }
    }
    if (loaded.revisions[0].revision === null) {
      // A new file may have been created after the revision check.
      await link(temp, path)
    } else {
      await rename(temp, path)
    }
    return { path, data, source: "config", status: "ready", issues: [], revisions: [
      { path, revision: createHash("sha256").update(json).digest("hex") },
    ] }
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw new Error("Configuration changed. Reload before saving.")
    if (errorCode(error)) throw new Error("Could not save configuration. Check the directory and permissions.")
    throw error
  } finally {
    if (staged) await unlink(temp).catch(() => {})
    saving.delete(path)
  }
}

export function updateModel(config: GameConfig, originalId: string | null, input: unknown): GameConfig {
  const parsed = parseModel(input)
  if (typeof parsed === "string") throw new Error(parsed)
  if (config.models.some(model => model.id === parsed.id && model.id !== originalId)) throw new Error("This model ID is already in use")
  const model = connection(parsed)
  const models = originalId === null ? [...config.models, model] : config.models.map(row => row.id === originalId ? model : row)
  const players = originalId === null || model.id === originalId ? config.players
    : config.players.map(row => row.modelId === originalId ? { ...row, modelId: model.id } : row)
  return { ...config, models, players }
}

export function deleteModel(config: GameConfig, id: string): GameConfig {
  const references = config.players.filter(player => player.modelId === id)
  if (references.length) throw new Error(`Used by ${references[0].name}. Change or remove its player profile first.`)
  return { ...config, models: config.models.filter(model => model.id !== id) }
}

export function updatePlayer(config: GameConfig, originalId: string | null, input: PlayerProfile): GameConfig {
  const issues: string[] = []
  const players = parsePlayers([...config.players.filter(player => player.id !== originalId), input], config.models, issues)
  if (issues.length) throw new Error(issues[0])
  const current = players[players.length - 1]
  return { ...config, players: originalId === null ? players : config.players.map(row => row.id === originalId ? current : row) }
}

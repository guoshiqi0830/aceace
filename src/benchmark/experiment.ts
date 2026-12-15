import { createHash } from "node:crypto"
import { localProfile, type GameConfig } from "../config"
import { object, validId } from "../game/model-config"
import { CredentialStore } from "../game/credentials"
import { OpenAICompatibleAgent } from "../game/openai-agent"

export interface Experiment {
  version: 1
  id: string
  seed: string
  matches: number
  maxHands: number
  stack: number
  blinds: { small: number, big: number }
  concurrency: number
  maxRequests: number
  maxTokens: number
  maxOutputTokens: number
  players: { alias: string, profileId: string, strategyVersion: string }[]
}

const label = (x: unknown) => validId(x) && x.length <= 24
const integer = (x: unknown, min = 1): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= min
export function validate(value: unknown): asserts value is Experiment {
  if (!object(value) || value.version !== 1 || !label(value.id) || typeof value.seed !== "string" || !value.seed
    || !integer(value.matches) || !integer(value.maxHands) || !integer(value.stack)
    || !object(value.blinds) || !integer(value.blinds.small) || !integer(value.blinds.big) || value.blinds.small >= value.blinds.big
    || !integer(value.concurrency) || value.concurrency > 32 || !integer(value.maxTokens, 0)
    || !integer(value.maxRequests, 0) || !integer(value.maxOutputTokens)
    || !Array.isArray(value.players) || value.players.length < 2 || value.players.length > 6
    || !Number.isSafeInteger(value.stack * value.players.length)
    || value.players.some(p => !object(p) || !label(p.alias) || !validId(p.profileId) || !label(p.strategyVersion))
    || new Set(value.players.map(p => p.alias)).size !== value.players.length) throw Error("Invalid benchmark experiment")
}

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

// Separate streams make each deck independent of bot decisions and worker scheduling.
export function random(...key: (string | number)[]) {
  let state = parseInt(digest(key).slice(0, 8), 16)
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ state >>> 15, 1 | state)
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t)
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32
  }
}

export function prepare(experiment: Experiment, config: GameConfig, allowHttp: boolean) {
  validate(experiment)
  const { maxRequests, maxTokens, concurrency, ...fixed } = experiment
  const credentials = new CredentialStore()
  const entries = fixed.players.map(({ profileId, alias, strategyVersion }) => {
    const profile = profileId === localProfile.id ? localProfile : config.players.find(p => p.id === profileId)
    if (!profile) throw Error("Unknown player profile")
    const model = config.models.find(m => m.id === profile.modelId)
    const identity = { alias, strategyVersion, profile: "P" + (1 + fixed.players.findIndex(p => p.profileId === profileId)) }
    if (profile.modelId === null) return { identity, profile }
    if (!model || model.provider !== "openai-compatible" || !allowHttp) throw Error("HTTP profiles require --allow-http and an OpenAI-compatible connection")
    const options = model.requestOptions ?? {}
    if (Object.keys(options).some(k => !["temperature", "top_p", "seed", "max_tokens", "max_completion_tokens"].includes(k)))
      throw Error("Unsupported benchmark request options")
    const { max_tokens, max_completion_tokens, ...rest } = options
    const limit = max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens"
    const agent = new OpenAICompatibleAgent({
      ...model, strategyPrompt: profile.strategyPrompt, decisionRationale: profile.decisionRationale,
      requestOptions: { ...rest, [limit]: fixed.maxOutputTokens },
    }, credentials.resolve(model))
    return { identity, profile, model, agent }
  })
  return { entries, fingerprint: digest([fixed, entries.map(({ profile, model }) => [profile, model])]) }
}

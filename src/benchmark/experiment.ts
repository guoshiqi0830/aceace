import { createHash } from "node:crypto"
import { localProfile, type GameConfig } from "../config"
import { object, validId } from "../game/model-config"
import { CredentialStore } from "../game/credentials"
import { OpenAICompatibleAgent } from "../game/openai-agent"

export { random } from "../random"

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

export const label = (x: unknown): x is string => validId(x) && x.length <= 24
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

// Fingerprint and persist the same allowlisted settings. Resolve credentials and strategies afresh.
export function storedSetup(input: Experiment): Experiment {
  validate(input)
  const { id, seed, matches, maxHands, stack, blinds, concurrency, maxRequests, maxTokens, maxOutputTokens, players } = input
  return {
    version: 1, id, seed, matches, maxHands, stack, blinds: { small: blinds.small, big: blinds.big },
    concurrency, maxRequests, maxTokens, maxOutputTokens,
    players: players.map(({ alias, profileId, strategyVersion }) => ({ alias, profileId, strategyVersion })),
  }
}

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!object(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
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
  const bindings = entries.map(({ profile, model }) => [profile, model])
  const fingerprint = digest(canonical([fixed, bindings]))
  // v1 stored only the order-sensitive hash. Keep its original checksum namespace.
  const { small, big } = fixed.blinds
  const legacy = [digest([fixed, bindings])]
  if (Object.keys(fixed.blinds).length === 2) {
    for (const blinds of [{ small, big }, { big, small }]) legacy.push(digest([{ ...fixed, blinds }, bindings]))
  }
  return { entries, fingerprint, legacy }
}

export type AnimationSpeed = "normal" | "fast" | "off"

export interface EffectsConfig {
  readonly motion: boolean
  readonly actionFeedback: boolean
  readonly celebration: boolean
  readonly speed: AnimationSpeed
}

export const defaultEffects: EffectsConfig = { motion: true, actionFeedback: true, celebration: true, speed: "normal" }

export function parseEffectsConfig(content: string): EffectsConfig {
  const file = JSON.parse(content)
  if (file === null || typeof file !== "object" || Array.isArray(file)) throw new Error("Invalid effects settings")
  return validateEffects(file.effects)
}

export function validateEffects(config: unknown): EffectsConfig {
  if (config === undefined) return defaultEffects
  if (config === null || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid effects settings")
  const { motion = true, actionFeedback = true, celebration = true, speed = "normal" } = config as Record<string, unknown>
  if (typeof motion !== "boolean" || typeof actionFeedback !== "boolean" || typeof celebration !== "boolean"
    || (speed !== "normal" && speed !== "fast" && speed !== "off")) throw new Error("Invalid effects settings")
  return { motion, actionFeedback, celebration, speed }
}

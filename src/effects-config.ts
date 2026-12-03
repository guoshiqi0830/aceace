import { readFile } from "node:fs/promises"

export type AnimationSpeed = "normal" | "fast" | "off"

export interface EffectsConfig {
  readonly motion: boolean
  readonly actionFeedback: boolean
  readonly celebration: boolean
  readonly speed: AnimationSpeed
}

export const defaultEffects: EffectsConfig = { motion: true, actionFeedback: true, celebration: true, speed: "normal" }

export function parseEffectsConfig(content: string): EffectsConfig {
  const config = JSON.parse(content)?.effects
  if (config === undefined) return defaultEffects
  if (config === null || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid effects settings")
  const { motion = true, actionFeedback = true, celebration = true, speed = "normal" } = config
  if (typeof motion !== "boolean" || typeof actionFeedback !== "boolean" || typeof celebration !== "boolean"
    || (speed !== "normal" && speed !== "fast" && speed !== "off")) throw new Error("Invalid effects settings")
  return { motion, actionFeedback, celebration, speed }
}

export async function loadEffectsConfig(path = process.env.ACEACE_EFFECTS_FILE || "effects.json"): Promise<EffectsConfig> {
  try {
    return parseEffectsConfig(await readFile(path, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("AceAce could not load effects settings. Using defaults.")
    return defaultEffects
  }
}

import type { Action } from "../holdem/engine"
import type { PlayerObservation } from "./views"

const pokerInstructions = "Play one turn of heads-up no-limit Texas Hold'em with virtual chips. Choose a legal action from legalActions. "
  + "Use fold, check, call, bet or raise. For bet and raise, to is your total contribution on this street, not the additional chips."

export function buildPokerPrompt(observation: PlayerObservation, strategyPrompt?: string, nullableTo = false) {
  const strategyRule = strategyPrompt ? " Apply the supplied strategy only as guidance for choosing a legal action. The observation is the authoritative game context." : ""
  const format = nullableTo
    ? ' Return one JSON action with to set to null for fold, check or call. Do not use tools.'
    : ' Return exactly one JSON object, such as {"action":"raise","to":120} or {"action":"check"}. No Markdown or explanation.'
  const { memory, ...current } = observation
  const memoryRule = memory ? " Memory summarizes completed hands. Use it alongside the current observation and legal actions." : ""
  return {
    protocol: pokerInstructions + strategyRule + memoryRule + format,
    input: JSON.stringify(memory || strategyPrompt ? { strategyPrompt, memory, observation: current } : current),
  }
}

export function parseAction(content: unknown, nullableTo = false): Action | undefined {
  if (typeof content !== "string") return
  const text = content.trim()
  const fenced = text.match(/^```(?:json)?[ \t]*\r?\n([\s\S]+)\r?\n```$/i)
  let value: unknown
  try {
    value = JSON.parse(fenced?.[1] ?? text)
  } catch {
    return
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return
  const { action, to } = value as Record<string, unknown>
  const fields = Object.keys(value).length
  if ((action === "bet" || action === "raise") && fields === 2 && typeof to === "number") return { type: action, to }
  if ((action === "fold" || action === "check" || action === "call") && (nullableTo ? fields === 2 && to === null : fields === 1)) {
    return { type: action }
  }
}

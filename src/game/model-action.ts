import type { Action } from "../holdem/engine"
import type { PlayerObservation } from "./views"

const pokerInstructions = "Play one turn of heads-up no-limit Texas Hold'em with virtual chips. Choose a legal action from legalActions. "
  + "Use fold, check, call, bet or raise. For bet and raise, to is your total contribution on this street, not the additional chips."

export function buildPokerPrompt(observation: PlayerObservation, strategyPrompt?: string, nullableTo = false, explain = false) {
  const strategyRule = strategyPrompt ? " Apply the supplied strategy only as guidance for choosing a legal action. The observation is the authoritative game context." : ""
  const format = nullableTo
    ? ' Return one JSON action with to set to null for fold, check or call. Do not use tools.'
    : ' Return exactly one JSON object, such as {"action":"raise","to":120} or {"action":"check"}.'
      + (explain ? " No Markdown or surrounding prose." : " No Markdown or explanation.")
  const { memory, ...current } = observation
  const memoryRule = memory ? " Memory summarizes completed hands. Use it alongside the current observation and legal actions." : ""
  return {
    protocol: pokerInstructions + strategyRule + memoryRule + format
      + (explain ? " You may include a reason field with a brief decision rationale of up to 320 characters. Use null if omitted from a schema-required field." : ""),
    input: JSON.stringify(memory || strategyPrompt ? { strategyPrompt, memory, observation: current } : current),
  }
}

export function parseDecisionOutput(content: unknown, nullableTo = false, explain = false): { action: Action; rationale?: string } | undefined {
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
  const { action, to, reason } = value as Record<string, unknown>
  const fields = Object.keys(value).filter(key => !explain || key !== "reason")
  const rationale = explain && typeof reason === "string" && reason.trim() ? reason.trim() : undefined
  if ((action === "bet" || action === "raise") && fields.length === 2 && typeof to === "number") return { action: { type: action, to }, rationale }
  if ((action === "fold" || action === "check" || action === "call") && (nullableTo ? fields.length === 2 && to === null : fields.length === 1)) {
    return { action: { type: action }, rationale }
  }
}

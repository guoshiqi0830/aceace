import type { DecisionRecord, SeatLabel } from "./game/controller"
import type { PublicAction } from "./game/views"
import type { LegalAction, SeatId, Street } from "./holdem/engine"

export const colors = {
  background: "#091419", panel: "#11232A", border: "#387268", felt: "#103C36",
  ink: "#F1F5EC", muted: "#A9C4C0", dim: "#81A7A2", gold: "#FFD182", mint: "#72E2BB", sky: "#91CFFF",
  face: "#FFF5DF", blackSuit: "#102229", redSuit: "#BC3045", back: "#285361",
  empty: "#1C5048", error: "#FF9D91",
}

export const title = (word: string) => word[0].toUpperCase() + word.slice(1)
export const seatName = (seats: readonly SeatLabel[], seatId: SeatId) => seats.find(seat => seat.seatId === seatId)?.name ?? seatId
export const chips = (amount: number) => amount.toLocaleString("en-US")
export const signedChips = (amount: number) => `${amount > 0 ? "+" : ""}${chips(amount)}`
export const handRank = (category: string) => title(category.replaceAll("-", " "))

export function actionLabel(action: LegalAction): string {
  if (action.type === "call" && "amount" in action) return `Call ${action.amount}`
  return title(action.type)
}

export function visibleActionLabel(entry: PublicAction): string {
  const { action } = entry
  const prefix = entry.stack === 0 && entry.amount > 0 ? "All-in " : ""
  if ("to" in action) return `${prefix}${title(action.type)} to ${chips(action.to)}`
  if (action.type === "call") return `${prefix}Call ${chips(entry.amount)}`
  return title(action.type)
}

export function seatAction(history: readonly PublicAction[], seatId: SeatId, street: Street) {
  const last = history.findLast(entry => entry.seatId === seatId)
  if (last && (last.street === street || last.action.type === "fold" || last.stack === 0 && last.amount > 0)) return last
}

export function decisionLabel(decision: DecisionRecord, seats: readonly SeatLabel[]): string {
  const name = seatName(seats, decision.seatId)
  const elapsed = decision.elapsedMs === undefined ? "" : ` · ${decision.elapsedMs} ms`
  const enabled = seats.find(seat => seat.seatId === decision.seatId)?.memoryEnabled
  const memory = enabled === undefined ? "" : enabled ? ` · Mem ${decision.rememberedHands ?? 0}` : " · Mem off"
  const counts = [
    ["in", decision.usage?.promptTokens], ["out", decision.usage?.completionTokens],
    ["think", decision.usage?.reasoningTokens], ["total", decision.usage?.totalTokens],
  ] as const
  const usage = counts.flatMap(([label, count]) => count === undefined ? [] : [`${label} ${chips(count)}`]).join(" · ")
  const detail = elapsed + memory + (usage ? ` · ${usage}` : "")
  if (decision.source === "fallback" && decision.action) return `${name} · ${decision.failure} → ${title(decision.action.type)}${detail}`
  if (decision.failure === "cancelled") return `${name} · cancelled${elapsed}`
  return `${name}${detail}`
}

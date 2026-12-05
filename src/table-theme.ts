import type { DecisionRecord, SeatLabel } from "./game/controller"
import type { PublicAction } from "./game/views"
import type { LegalAction, SeatId, Street } from "./holdem/engine"

export const colors = {
  background: "#101A16", felt: "#193D2E", panel: "#17261E", border: "#3C5F4B",
  ink: "#F6EDD9", muted: "#A3B7A9", dim: "#708F7D", gold: "#F3CC80", face: "#F3E8CE",
  blackSuit: "#172820", redSuit: "#A62E38", back: "#315947", empty: "#204635", error: "#FFAA9E",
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

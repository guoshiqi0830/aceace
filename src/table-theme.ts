import type { DecisionRecord, SeatLabel } from "./game/controller"
import type { LegalAction, SeatId } from "./holdem/engine"

export const colors = {
  background: "#111816", felt: "#183B31", panel: "#1E2926", border: "#4C665D",
  ink: "#F1EBDD", muted: "#B0C2B8", gold: "#F1CD82", face: "#F0E6CC",
  blackSuit: "#152620", redSuit: "#9E302B", back: "#356253", empty: "#234A3E", error: "#FFAA9E",
}

export const title = (word: string) => word[0].toUpperCase() + word.slice(1)
export const seatName = (seats: readonly SeatLabel[], seatId: SeatId) => seats.find(seat => seat.seatId === seatId)?.name ?? seatId

export function actionLabel(action: LegalAction): string {
  if (action.type === "call" && "amount" in action) return `Call ${action.amount}`
  return title(action.type)
}

export function decisionLabel(decision: DecisionRecord, seats: readonly SeatLabel[]): string {
  const name = seatName(seats, decision.seatId)
  const elapsed = decision.elapsedMs === undefined ? "" : ` · ${decision.elapsedMs} ms`
  if (decision.source === "fallback" && decision.action) return `${name} · ${decision.failure} → ${title(decision.action.type)}${elapsed}`
  if (decision.failure === "cancelled") return `${name} · cancelled${elapsed}`
  return `${name}${elapsed}`
}

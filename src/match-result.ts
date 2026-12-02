import type { EndReason } from "./game/controller"
import type { TableView } from "./game/views"
import type { SeatId } from "./holdem/engine"

export function matchResult(view: TableView, reason: EndReason, opening: ReadonlyMap<SeatId, number>) {
  const [first, second] = view.players
  const leader = first.stack === second.stack ? null : (first.stack > second.stack ? first.seatId : second.seatId)
  return {
    seatId: reason === "bust" ? view.winner ?? leader : leader,
    players: view.players.map(({ seatId, stack }) => ({ seatId, stack, net: stack - (opening.get(seatId) ?? stack) })),
  }
}

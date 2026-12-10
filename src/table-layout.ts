import type { Viewpoint } from "./game/views"
import type { SeatId } from "./holdem/engine"

export const tableFits = (width: number, height: number) => width >= 42 && height >= 18
export const seatIsFeatured = (viewpoint: Viewpoint, seatId: SeatId) => viewpoint.kind === "player" && viewpoint.seatId === seatId
export const cardWidth = (compact: boolean, featured = false) => compact ? 5 : featured ? 9 : 7

export function tableLayout(width: number, height: number, seats: number): "standard" | "compact" | "too-small" {
  if (seats <= 2) return !tableFits(width, height) ? "too-small" : height < 29 || width < 58 ? "compact" : "standard"
  if (width >= 94 && height >= 29) return "standard"
  return width >= 52 && height >= 19 + Number(seats > 4) ? "compact" : "too-small"
}

// Indices follow engine order clockwise from the bottom center.
const arenaRows: Readonly<Record<number, readonly [readonly (number | null)[], readonly (number | null)[]]>> = {
  3: [[1, null, 2], [null, 0, null]],
  4: [[1, 2, 3], [null, 0, null]],
  5: [[2, null, 3], [1, 0, 4]],
  6: [[2, 3, 4], [1, 0, 5]],
}
export const arenaSeating = (seats: number) => arenaRows[seats]

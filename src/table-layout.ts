import type { Viewpoint } from "./game/views"
import type { SeatId } from "./holdem/engine"

export const minimumTableSize = (seats: number) => seats <= 2
  ? { width: 42, height: 18 }
  : { width: 52, height: seats <= 4 ? 19 : 20 }

export function tableFits(width: number, height: number, seats = 2) {
  const minimum = minimumTableSize(seats)
  return width >= minimum.width && height >= minimum.height
}

export const seatIsFeatured = (viewpoint: Viewpoint, seatId: SeatId) => viewpoint.kind === "player" && viewpoint.seatId === seatId
export const cardWidth = (compact: boolean, featured = false, tall = false) =>
  compact ? 5 : (tall ? 7 : 5) + Number(featured)

export function tableLayout(width: number, height: number, seats: number): "standard" | "compact" | "too-small" {
  if (!tableFits(width, height, seats)) return "too-small"
  return height >= 29 && width >= (seats <= 2 ? 58 : 94) ? "standard" : "compact"
}

// Indices follow engine order clockwise from the bottom center.
const arenaRows: Readonly<Record<number, readonly [readonly (number | null)[], readonly (number | null)[]]>> = {
  3: [[1, null, 2], [null, 0, null]],
  4: [[1, 2, 3], [null, 0, null]],
  5: [[2, null, 3], [1, 0, 4]],
  6: [[2, 3, 4], [1, 0, 5]],
}
export const arenaSeating = (seats: number) => arenaRows[seats]

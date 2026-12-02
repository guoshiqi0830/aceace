import type { Viewpoint } from "./game/views"
import type { SeatId } from "./holdem/engine"

export const tableFits = (width: number, height: number) => width >= 42 && height >= 18
export const seatIsFeatured = (viewpoint: Viewpoint, seatId: SeatId) => viewpoint.kind === "player" && viewpoint.seatId === seatId
export const cardWidth = (compact: boolean, featured = false) => compact ? 5 : featured ? 9 : 7

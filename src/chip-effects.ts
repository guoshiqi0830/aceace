export type Point = { x: number; y: number }
export type WinLevel = "Small Win" | "Win" | "Big Win" | "Huge Win"

export function winLevel(net: number, bigBlind: number): WinLevel | undefined {
  if (net <= 0) return
  if (net >= 40 * bigBlind) return "Huge Win"
  if (net >= 15 * bigBlind) return "Big Win"
  if (net >= 5 * bigBlind) return "Win"
  return "Small Win"
}

export function between(first: Point, last: Point, progress: number): Point {
  return {
    x: Math.round(first.x + progress * (last.x - first.x)),
    y: Math.round(first.y + progress * (last.y - first.y)),
  }
}

export function dealPosition(deck: Point, seat: Point, progress: number, slot: number): Point {
  const t = 1 - (1 - progress) ** 2
  const point = between(deck, seat, t)
  const curve = Math.min(4, Math.abs(deck.y - seat.y) / 2)
  return { x: point.x + Math.round((slot === 0 ? -1 : 1) * curve * Math.sin(Math.PI * t)), y: point.y }
}

export function chipCount(amount: number, bigBlind: number, accent?: WinLevel | "All-in"): number {
  if (accent === "Huge Win" || accent === "All-in") return 10
  if (accent === "Big Win") return 8
  if (accent === "Win") return 5
  if (accent === "Small Win") return 2
  return Math.max(2, Math.min(7, 1 + Math.ceil(Math.sqrt(amount / bigBlind))))
}

export function chipPosition(first: Point, last: Point, progress: number, index: number, count: number): Point | undefined {
  const spread = count > 5 ? 0.48 : 0.27
  const delay = spread * (index / Math.max(1, count - 1))
  const position = (progress - delay) / (1 - spread)
  if (position < 0 || position > 1) return
  return between(first, last, position * position * (3 - 2 * position))
}

export function rollAmount(from: number, to: number, progress: number): number {
  return Math.round(from + (to - from) * Math.max(0, Math.min(1, progress)))
}

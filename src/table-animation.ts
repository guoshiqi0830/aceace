import type { TableView, VisibleGameEvent } from "./game/views"
import type { Card } from "./holdem/cards"
import type { HandResult, SeatId } from "./holdem/engine"

export type AnimationSpeed = "normal" | "fast" | "off"
export const animationLabel: Record<AnimationSpeed, string> = { normal: "Normal", fast: "Fast", off: "Off" }
export const nextAnimationSpeed = (speed: AnimationSpeed): AnimationSpeed => speed === "normal" ? "fast" : speed === "fast" ? "off" : "normal"

type HoleCard = { readonly seatId: SeatId; readonly slot: number; readonly card: Card | null }
type Chip = { readonly seatId: SeatId; readonly amount: number }
type MotionEffect =
  | { readonly kind: "deal"; readonly cards: readonly HoleCard[] }
  | { readonly kind: "reveal"; readonly cards: readonly HoleCard[] }
  | { readonly kind: "board"; readonly offset: number; readonly cards: readonly Card[] }
  | { readonly kind: "chips"; readonly chips: readonly Chip[]; readonly intoPot: boolean }
  | { readonly kind: "award"; readonly result: HandResult }

export type MotionFrame = { readonly effect: MotionEffect; readonly progress: number }
export type AnimatedCard = { card: Card | null | undefined; flip: number }

export function animationFor(event: VisibleGameEvent, view: TableView, speed: AnimationSpeed):
  { effect: MotionEffect; duration: number } | undefined {
  if (speed === "off") return
  const animate = (effect: MotionEffect, duration: number) => ({
    effect, duration: speed === "fast" ? Math.round(duration * 0.5) : duration,
  })
  switch (event.type) {
    case "hole-cards-dealt": {
      const seats = [...event.hands]
      if (seats[0]?.seatId === view.hand?.dealerSeat) seats.reverse()
      const cards = [0, 1].flatMap(slot => seats.map(({ seatId, cards }) => ({ seatId, slot, card: cards[slot] })))
      return animate({ kind: "deal", cards }, 780)
    }
    case "hole-cards-revealed": {
      const cards = event.hands.flatMap(({ seatId, cards }) => cards.flatMap((card, slot) =>
        view.players.find(player => player.seatId === seatId)?.cards[slot] === null ? [{ seatId, slot, card }] : []))
      if (cards.length) return animate({ kind: "reveal", cards }, 170 * cards.length)
      return
    }
    case "board-revealed":
      return animate({ kind: "board", cards: event.cards, offset: view.hand?.board.length ?? 0 }, event.cards.length * 150)
    case "blind-posted":
    case "action-taken":
    case "uncalled-returned":
      if (event.amount > 0) return animate({
        kind: "chips", chips: [{ seatId: event.seatId, amount: event.amount }], intoPot: event.type !== "uncalled-returned",
      }, event.type === "blind-posted" ? 120 : 245)
      return
    case "hand-settled":
      return animate({ kind: "award", result: event.result }, event.result.reason === "showdown" ? 670 : 390)
  }
}

const dealTravel = 0.68

export function movingHoleCard(frame: MotionFrame): { seatId: SeatId; slot: number; progress: number } | undefined {
  if (frame.effect.kind !== "deal") return
  const time = frame.progress * frame.effect.cards.length
  const index = Math.floor(time)
  const card = frame.effect.cards[index]
  const progress = (time - index) / dealTravel
  if (card && progress < 1) return { seatId: card.seatId, slot: card.slot, progress }
}

export function animatedHoleCard(frame: MotionFrame | null, seatId: SeatId, slot: number, card: Card | null | undefined): AnimatedCard {
  const effect = frame?.effect
  if (effect?.kind === "deal" || effect?.kind === "reveal") {
    const index = effect.cards.findIndex(item => item.seatId === seatId && item.slot === slot)
    if (index !== -1) {
      const progress = frame!.progress * effect.cards.length - index
      const start = effect.kind === "deal" ? dealTravel : 0
      if (progress >= start) {
        const card = effect.cards[index].card
        return { card, flip: card === null ? 1 : (progress - start) / (1 - start) }
      }
    }
  }
  return { card, flip: 1 }
}

export function animatedBoardCard(frame: MotionFrame | null, slot: number, card: Card | undefined): AnimatedCard {
  if (frame?.effect.kind === "board") {
    const index = slot - frame.effect.offset
    const reveal = frame.effect.cards[index]
    const progress = frame.progress * frame.effect.cards.length - index
    if (reveal && progress > 0) return { card: reveal, flip: progress }
  }
  return { card, flip: 1 }
}

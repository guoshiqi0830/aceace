import type { ChipAmount } from "./holdem/pots"
import { rollAmount, winLevel, type WinLevel } from "./chip-effects"
import { defaultEffects, type AnimationSpeed, type EffectsConfig } from "./effects-config"
import type { PublicAction, TablePlayer, TableView, VisibleGameEvent } from "./game/views"
import type { Card } from "./holdem/cards"
import type { SeatId } from "./holdem/engine"

export type { AnimationSpeed } from "./effects-config"
export const animationLabel: Record<AnimationSpeed, string> = { normal: "Normal", fast: "Fast", off: "Off" }
export const nextAnimationSpeed = (speed: AnimationSpeed): AnimationSpeed => speed === "normal" ? "fast" : speed === "fast" ? "off" : "normal"

const flipMs = 200
const staggerMs = 150
const boardDuration = (count: number) => flipMs + (count - 1) * staggerMs

type HoleCard = { readonly seatId: SeatId; readonly slot: number; readonly card: Card | null }
type ChipEvent = Extract<VisibleGameEvent, { type: "blind-posted" | "uncalled-returned" }> | PublicAction
type Settlement = Extract<VisibleGameEvent, { type: "hand-settled" }>
type Win = { readonly seatId: SeatId; readonly net: number; readonly level: WinLevel }
type MotionEffect =
  | { readonly kind: "deal"; readonly cards: readonly HoleCard[] }
  | { readonly kind: "reveal"; readonly cards: readonly HoleCard[] }
  | { readonly kind: "board"; readonly offset: number; readonly cards: readonly Card[] }
  | { readonly kind: "chips"; readonly event: ChipEvent; readonly motion: boolean; readonly feedback: boolean; readonly bigBlind: number }
  | { readonly kind: "award"; readonly result: Settlement["result"]; readonly stacks: Settlement["stacks"]; readonly wins: readonly Win[]; readonly waves: readonly (readonly ChipAmount[])[]; readonly motion: boolean; readonly bigBlind: number }

export type MotionFrame = { readonly effect: MotionEffect; readonly progress: number }
export type AnimatedCard = { card: Card | null | undefined; flip: number }

export function animationFor(
  event: VisibleGameEvent, view: TableView, speed: AnimationSpeed, effects: EffectsConfig = defaultEffects,
  opening?: ReadonlyMap<SeatId, number>,
):
  { effect: MotionEffect; duration: number } | undefined {
  if (speed === "off") return
  const animate = (effect: MotionEffect, duration: number) => ({
    effect, duration: speed === "fast" ? Math.round(duration * 0.5) : duration,
  })
  switch (event.type) {
    case "hole-cards-dealt": {
      if (!effects.motion) return
      const seats = event.dealOrder
        ? event.dealOrder.flatMap(id => event.hands.filter(hand => hand.seatId === id))
        : [...event.hands]
      if (!event.dealOrder && seats[0]?.seatId === view.hand?.dealerSeat) seats.reverse()
      const cards = [0, 1].flatMap(slot => seats.map(({ seatId, cards }) => ({ seatId, slot, card: cards[slot] })))
      return animate({ kind: "deal", cards }, cards.length > 4 ? 1080 : 780)
    }
    case "hole-cards-revealed": {
      if (!effects.motion) return
      const cards = event.hands.flatMap(({ seatId, cards }) => cards.flatMap((card, slot) =>
        view.players.find(player => player.seatId === seatId)?.cards[slot] === null ? [{ seatId, slot, card }] : []))
      if (cards.length) return animate({ kind: "reveal", cards }, Math.min(1050, 170 * cards.length))
      return
    }
    case "board-revealed":
      if (!effects.motion) return
      return animate({ kind: "board", cards: event.cards, offset: view.hand?.board.length ?? 0 }, boardDuration(event.cards.length))
    case "blind-posted":
    case "action-taken":
    case "uncalled-returned": {
      const motion = effects.motion && event.amount > 0
      const feedback = effects.actionFeedback && event.type === "action-taken"
      if (!motion && !feedback) return
      const duration = event.type === "blind-posted" ? 130 : event.type === "uncalled-returned" ? 230
        : isAllIn(event) ? 310 : event.action.type === "raise" ? 260 : event.amount > 0 ? 205 : 155
      return animate({ kind: "chips", event, motion, feedback, bigBlind: view.blinds.big }, duration)
    }
    case "hand-settled": {
      const wins = effects.celebration ? event.result.winners.flatMap(seatId => {
        if (!event.result.players && event.result.winners.length !== 1) return []
        const settlement = event.result.players?.find(row => row.seatId === seatId)
        const initial = opening?.get(seatId)
        const final = event.stacks.find(player => player.seatId === seatId)?.stack
        const net = settlement?.net ?? (initial !== undefined && final !== undefined ? final - initial : 0)
        const level = winLevel(net, view.blinds.big)
        return level ? [{ seatId, net, level }] : []
      }) : []
      if (!effects.motion && !wins.length) return
      const waves = event.result.pots?.map(pot => pot.awards) ?? [event.result.awards]
      const duration = event.result.reason === "showdown" ? 650 : 370
      const emphasis = wins.some(win => win.level === "Huge Win") ? 620 : wins.some(win => win.level === "Big Win") ? 510 : 0
      return animate({ kind: "award", result: event.result, stacks: event.stacks, wins, waves, motion: effects.motion, bigBlind: view.blinds.big },
        Math.max(duration, emphasis, Math.min(1450, waves.length * 285)))
    }
  }
}

export function isAllIn(event: PublicAction): boolean {
  return event.amount > 0 && event.stack === 0
}

export function actionFeedback(frame: MotionFrame | null, seatId: SeatId): PublicAction | undefined {
  const effect = frame?.effect
  if (effect?.kind === "chips" && effect.feedback && effect.event.type === "action-taken" && effect.event.seatId === seatId) {
    return effect.event
  }
}

export function awardProgress(frame: MotionFrame): number {
  if (frame.effect.kind !== "award") return 0
  const start = frame.effect.result.reason === "showdown" ? 0.35 : 0.15
  return (frame.progress - start) / (1 - start)
}

export function awardWave(frame: MotionFrame) {
  if (frame.effect.kind !== "award") return
  const { waves } = frame.effect
  const progress = Math.max(0, Math.min(1, awardProgress(frame))) * waves.length
  const index = Math.min(waves.length - 1, Math.floor(progress))
  return { index, progress: progress - index, awards: waves[index] }
}

function awardedChips(frame: MotionFrame, seatId?: SeatId): number {
  if (frame.effect.kind !== "award") return 0
  const wave = awardWave(frame)
  if (!wave) return 0
  return frame.effect.waves.slice(0, wave.index + 1).reduce((total, awards, index) =>
    total + awards.filter(row => seatId === undefined || row.seatId === seatId).reduce((sum, row) =>
      sum + (index < wave.index ? row.amount : rollAmount(0, row.amount, wave.progress)), 0), 0)
}

export function animatedStack(frame: MotionFrame | null, player: TablePlayer): number {
  const effect = frame?.effect
  if (frame && effect?.kind === "chips" && effect.motion && effect.event.seatId === player.seatId) {
    return rollAmount(player.stack, effect.event.stack, frame.progress)
  }
  if (frame && effect?.kind === "award" && (effect.motion || effect.wins.length)) {
    return player.stack + awardedChips(frame, player.seatId)
  }
  return player.stack
}

export function animatedPot(frame: MotionFrame | null, pot: number): number {
  const effect = frame?.effect
  if (frame && effect?.kind === "chips" && effect.motion) return rollAmount(pot, effect.event.pot, frame.progress)
  if (frame && effect?.kind === "award" && (effect.motion || effect.wins.length)) return pot - awardedChips(frame)
  return pot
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
    // Start each flop card while the preceding face is opening.
    const elapsed = frame.progress * boardDuration(frame.effect.cards.length)
    const progress = (elapsed - index * staggerMs) / flipMs
    if (reveal && progress > 0) return { card: reveal, flip: progress }
  }
  return { card, flip: 1 }
}

import {
  RGBA,
  Renderable,
  createTimeline,
  getTimelineEngine,
  type BoxRenderable,
  type OptimizedBuffer,
  type RenderableOptions,
} from "@opentui/core"
import { extend, useRenderer } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { TableView, VisibleGameEvent } from "./game/views"
import type { SeatId } from "./holdem/engine"
import { animationFor, movingHoleCard, type AnimationSpeed, type MotionFrame } from "./table-animation"
import { chips, colors } from "./table-theme"

export type SeatAnchors = { cards: BoxRenderable[]; chips?: BoxRenderable; lower: boolean }
export type TableAnchors = {
  deck?: BoxRenderable
  pot?: BoxRenderable
  board: BoxRenderable[]
  seats: Map<SeatId, SeatAnchors>
}

export function useTableMotion() {
  const renderer = useRenderer()
  const engine = getTimelineEngine(renderer)
  const [frame, setFrame] = createSignal<MotionFrame | null>(null)
  const clearFrame = () => setFrame(null)

  function play(event: VisibleGameEvent, view: TableView, signal: AbortSignal, speed: AnimationSpeed): Promise<void> | undefined {
    const motion = animationFor(event, view, speed)
    if (!motion || signal.aborted) return
    const { effect, duration } = motion
    return new Promise<void>((resolve, reject) => {
      const tween = { progress: 0 }
      let finished = false
      const timeline = createTimeline({ autoplay: false, duration, onComplete: finish }, renderer)
      function finish() {
        if (finished) return
        finished = true
        timeline.pause()
        engine.unregister(timeline)
        signal.removeEventListener("abort", finish)
        if (signal.aborted) clearFrame()
        resolve()
      }
      signal.addEventListener("abort", finish, { once: true })
      setFrame({ effect, progress: 0 })
      try {
        timeline.add(tween, {
          progress: 1, duration, ease: "linear",
          onUpdate: () => {
            if (!finished) setFrame({ effect, progress: tween.progress })
          },
        })
        timeline.play()
      } catch (error) {
        reject(error)
        finish()
      }
    })
  }

  return { frame, play, clearFrame }
}

type Point = { x: number; y: number }
const center = (box: BoxRenderable): Point => ({ x: box.x + Math.floor(box.width / 2), y: box.y + Math.floor(box.height / 2) })
const between = (first: Point, last: Point, position: number): Point => ({
  x: Math.round(first.x + position * (last.x - first.x)),
  y: Math.round(first.y + position * (last.y - first.y)),
})
const beside = (box: BoxRenderable, side: number): Point => ({
  x: side < 0 ? box.x - 2 : box.x + box.width + 1,
  y: center(box).y,
})
const onBox = (box: BoxRenderable, point: Point, length: number) =>
  point.y >= box.y && point.y < box.y + box.height && point.x < box.x + box.width && point.x + length > box.x

const cardInk = RGBA.fromHex(colors.muted)
const cardBack = RGBA.fromHex(colors.back)
const chipInk = RGBA.fromHex(colors.gold)

class TableMotion extends Renderable {
  private current: MotionFrame | null = null
  anchors?: TableAnchors

  set frame(frame: MotionFrame | null) {
    this.current = frame
    this.requestRender()
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    if (!this.current || !this.anchors) return
    const { effect, progress } = this.current
    const { deck, seats } = this.anchors
    if (effect.kind === "deal" && deck) {
      const card = movingHoleCard(this.current)
      if (!card) return
      const slot = seats.get(card.seatId)?.cards[card.slot]
      if (!slot) return
      const arrive = 1 - (1 - card.progress) ** 2
      const point = between(center(deck), center(slot), arrive)
      this.drawChipOrCard(buffer, "░◆░", { x: point.x - 1, y: point.y }, cardInk, cardBack)
    } else if (effect.kind === "chips") {
      for (const chip of effect.chips) this.moveChips(buffer, chip.seatId, chip.amount, effect.intoPot ? progress : 1 - progress)
    } else if (effect.kind === "award") {
      const delay = effect.result.reason === "showdown" ? 0.43 : 0.16
      if (progress <= delay) return
      const remaining = 1 - (progress - delay) / (1 - delay)
      for (const chip of effect.result.awards) this.moveChips(buffer, chip.seatId, chip.amount, remaining)
    }
  }

  private moveChips(buffer: OptimizedBuffer, seatId: SeatId, amount: number, towardPot: number) {
    if (!this.anchors || amount === 0) return
    const { pot, seats, board } = this.anchors
    const seat = seats.get(seatId)
    if (!pot || !seat?.chips) return
    const side = seat.lower ? 1 : -1
    const from = beside(seat.chips, side)
    const to = beside(pot, side)
    const rail = side < 0 ? this.x + 2 : this.x + this.width - 3
    const middle = (towardPot - 0.22) / 0.56
    const point = middle < 0 ? between(from, { x: rail, y: from.y }, towardPot / 0.22)
      : middle > 1 ? between({ x: rail, y: to.y }, to, (towardPot - 0.78) / 0.22)
        : between({ x: rail, y: from.y }, { x: rail, y: to.y }, middle)
    const obstacles = [pot, ...board, ...Array.from(seats.values()).flatMap(item => [item.chips, ...item.cards])]
    const label = `● ${chips(amount)}`
    const labelPoint = { ...point, x: side < 0 ? point.x : point.x - label.length + 1 }
    if (!obstacles.some(box => box && onBox(box, labelPoint, label.length))) {
      this.drawChipOrCard(buffer, label, labelPoint, chipInk)
    } else if (!obstacles.some(box => box && onBox(box, point, 1))) {
      this.drawChipOrCard(buffer, "●", point, chipInk)
    }
  }

  private drawChipOrCard(buffer: OptimizedBuffer, text: string, point: Point, fg: RGBA, bg?: RGBA) {
    if (point.x >= this.x + 1 && point.x + text.length < this.x + this.width && point.y > this.y && point.y < this.y + this.height - 1) {
      buffer.drawText(text, point.x, point.y, fg, bg)
    }
  }
}

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    "table-motion": new (
      context: ConstructorParameters<typeof TableMotion>[0],
      options: RenderableOptions<TableMotion> & { frame?: MotionFrame | null; anchors?: TableAnchors },
    ) => TableMotion
  }
}

extend({ "table-motion": TableMotion })

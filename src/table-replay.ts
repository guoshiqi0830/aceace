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
import { between, chipCount, chipPosition, type Point, type WinLevel } from "./chip-effects"
import type { EffectsConfig } from "./effects-config"
import type { TableView, VisibleGameEvent } from "./game/views"
import type { SeatId } from "./holdem/engine"
import { animationFor, awardProgress, awardWave, isAllIn, movingHoleCard, type AnimationSpeed, type MotionFrame } from "./table-animation"
import { colors } from "./table-theme"

export type SeatAnchors = { cards: BoxRenderable[]; chips?: BoxRenderable; label?: BoxRenderable; lower: boolean }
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

  function play(event: VisibleGameEvent, view: TableView, signal: AbortSignal, speed: AnimationSpeed,
    effects: EffectsConfig, opening?: ReadonlyMap<SeatId, number>): Promise<void> | undefined {
    const motion = animationFor(event, view, speed, effects, opening)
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

const center = (box: BoxRenderable): Point => ({ x: box.x + Math.floor(box.width / 2), y: box.y + Math.floor(box.height / 2) })
const beside = (box: BoxRenderable, side: number): Point => ({
  x: side < 0 ? box.x - 2 : box.x + box.width + 1,
  y: center(box).y,
})
const onBox = (box: BoxRenderable, point: Point, length: number) =>
  point.y >= box.y && point.y < box.y + box.height && point.x < box.x + box.width && point.x + length > box.x

const cardInk = RGBA.fromHex(colors.muted)
const cardBack = RGBA.fromHex(colors.back)
const chipInks = [RGBA.fromHex(colors.gold), RGBA.fromHex(colors.ink), RGBA.fromHex("#DFA760")]

class TableMotion extends Renderable {
  private current: MotionFrame | null = null
  private readonly chipPaths = new Map<SeatId, { player: Point; pot: Point }>()
  anchors?: TableAnchors

  set frame(frame: MotionFrame | null) {
    if (frame?.effect !== this.current?.effect) this.chipPaths.clear()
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
    } else if (effect.kind === "chips" && effect.motion) {
      const { event, bigBlind } = effect
      const accent = event.type === "action-taken" && isAllIn(event) ? "All-in" : undefined
      this.moveChips(buffer, event.seatId, event.amount, bigBlind, progress, event.type !== "uncalled-returned", accent)
    } else if (effect.kind === "award") {
      const travel = awardProgress(this.current)
      if (effect.motion && travel >= 0) {
        const wave = awardWave(this.current)
        if (wave) {
          const limit = Math.floor(30 / Math.max(1, wave.awards.length))
          for (const chip of wave.awards) {
            this.moveChips(buffer, chip.seatId, chip.amount, effect.bigBlind, wave.progress, false,
              effect.wins.find(win => win.seatId === chip.seatId)?.level, limit)
          }
        }
      }
      for (const win of effect.wins) {
        if (win.level === "Huge Win" && progress > 0.55) this.drawStars(buffer, win.seatId, progress)
      }
    }
  }

  private moveChips(buffer: OptimizedBuffer, seatId: SeatId, amount: number, bigBlind: number,
    progress: number, intoPot: boolean, accent?: WinLevel | "All-in", limit = 12) {
    if (!this.anchors || amount === 0) return
    const { pot, seats, board } = this.anchors
    const seat = seats.get(seatId)
    if (!pot || !seat?.chips) return
    const side = seat.lower ? 1 : -1
    let path = this.chipPaths.get(seatId)
    if (!path) {
      // Rolling numbers can change the width of both layout boxes during a move.
      if (seats.size <= 2) path = { player: beside(seat.chips, side), pot: beside(pot, side) }
      else {
        const tableCenter = center(pot)
        const stackCenter = center(seat.chips)
        const direction = Math.sign(stackCenter.y - tableCenter.y) || 1
        const aim = Math.sign(stackCenter.x - tableCenter.x)
        path = { player: { x: stackCenter.x, y: stackCenter.y - direction },
          pot: { x: tableCenter.x + aim * 2, y: tableCenter.y + direction } }
      }
      this.chipPaths.set(seatId, path)
    }
    const from = intoPot ? path.player : path.pot
    const to = intoPot ? path.pot : path.player
    const obstacles = [pot, ...board, ...Array.from(seats.values()).flatMap(item => [item.chips, item.label, ...item.cards])]
    const count = Math.min(limit, chipCount(amount, bigBlind, accent))
    for (let index = count - 1; index >= 0; index--) {
      const point = chipPosition(from, to, progress, index, count)
      if (point && !obstacles.some(box => box && onBox(box, point, 1))) {
        this.drawChipOrCard(buffer, index % 3 === 0 ? "●" : "•", point, chipInks[index % chipInks.length])
      }
    }
  }

  private drawStars(buffer: OptimizedBuffer, seatId: SeatId, progress: number) {
    const seat = this.anchors?.seats.get(seatId)
    if (!seat?.chips) return
    const origin = center(seat.chips)
    const radius = Math.ceil(seat.chips.width / 2) + 3
    for (const side of [-1, 1]) {
      // Keep both marks outside the stack and hole cards.
      this.drawChipOrCard(buffer, "✦", { x: origin.x + side * radius, y: origin.y }, chipInks[0])
      if (progress > 0.74) this.drawChipOrCard(buffer, "·", {
        x: origin.x + side * (radius + 2), y: origin.y,
      }, chipInks[1])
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

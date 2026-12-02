import {
  RGBA,
  Renderable,
  createTimeline,
  getTimelineEngine,
  type OptimizedBuffer,
  type RenderableOptions,
} from "@opentui/core"
import { extend, useRenderer } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import type { Card } from "./holdem/cards"
import type { TableView, VisibleGameEvent } from "./game/views"
import { colors } from "./table-theme"

type Chip = { readonly seat: number; readonly amount: number }
type MotionEffect =
  | { readonly kind: "deal" }
  | { readonly kind: "board"; readonly offset: number; readonly cards: readonly Card[] }
  | { readonly kind: "chips"; readonly chips: readonly Chip[]; readonly intoPot: boolean }

type MotionFrame = { readonly effect: MotionEffect; readonly progress: number }

function motionFor(event: VisibleGameEvent, view: TableView): { effect: MotionEffect; duration: number } | undefined {
  switch (event.type) {
    case "hole-cards-dealt":
      return { effect: { kind: "deal" }, duration: 240 }
    case "board-revealed":
      return { effect: { kind: "board", cards: event.cards, offset: view.hand?.board.length ?? 0 }, duration: event.cards.length > 1 ? 320 : 180 }
    case "blind-posted":
    case "action-taken":
    case "uncalled-returned": {
      if (event.amount === 0) return
      const seat = view.players.findIndex(({ seatId }) => seatId === event.seatId)
      return {
        effect: { kind: "chips", chips: [{ seat, amount: event.amount }], intoPot: event.type !== "uncalled-returned" },
        duration: event.type === "blind-posted" ? 100 : 180,
      }
    }
    case "hand-settled":
      return {
        effect: { kind: "chips", chips: event.result.awards.map(({ seatId, amount }) => ({ seat: view.players.findIndex((player) => player.seatId === seatId), amount })), intoPot: false },
        duration: 260,
      }
  }
}

export function useTableMotion(enabled: Accessor<boolean>, waiting: Accessor<boolean>) {
  const renderer = useRenderer()
  const engine = getTimelineEngine(renderer)
  const [frame, setFrame] = createSignal<MotionFrame | null>(null)
  const [dots, setDots] = createSignal("…")

  function play(event: VisibleGameEvent, view: TableView, signal: AbortSignal): Promise<void> | undefined {
    const motion = motionFor(event, view)
    if (!motion || signal.aborted) return
    const { effect, duration } = motion
    return new Promise<void>((resolve) => {
      const tween = { progress: 0 }
      let finished = false
      const timeline = createTimeline({ autoplay: false, duration, onComplete: finish }, renderer)
      function finish() {
        if (finished) return
        finished = true
        timeline.pause()
        engine.unregister(timeline)
        signal.removeEventListener("abort", finish)
        setFrame(null)
        resolve()
      }
      signal.addEventListener("abort", finish, { once: true })
      setFrame({ effect, progress: 0 })
      timeline.add(tween, {
        progress: 1, duration, ease: effect.kind === "deal" ? "outQuad" : "inOutSine",
        onUpdate: () => {
          if (!finished) setFrame({ effect, progress: tween.progress })
        },
      })
      timeline.play()
    })
  }

  createEffect(() => {
    if (!enabled() || !waiting()) return
    const tween = { progress: 0 }
    const duration = 480
    const timeline = createTimeline({ autoplay: false, loop: true, duration }, renderer)
    timeline.add(tween, {
      progress: 1, duration,
      onUpdate: () => setDots(".".repeat(1 + Math.min(2, Math.floor(tween.progress * 3)))),
    }).play()
    onCleanup(() => {
      timeline.pause()
      engine.unregister(timeline)
      setDots("…")
    })
  })

  return { frame, dots, play }
}

const cardInk = RGBA.fromHex(colors.muted)
const cardBack = RGBA.fromHex(colors.back)
const chipInk = RGBA.fromHex(colors.gold)

class TableMotion extends Renderable {
  private current: MotionFrame | null = null

  set frame(frame: MotionFrame | null) {
    this.current = frame
    this.requestRender()
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    if (!this.current || this.width < 36) return
    const { effect, progress } = this.current
    const center = this.x + Math.floor(this.width / 2)
    const middle = this.y + Math.floor(this.height / 2)
    const travel = Math.max(1, Math.floor(this.height * 0.32))
    if (effect.kind === "deal") {
      const offset = Math.round(progress * travel)
      buffer.drawText("░░", center - 14, middle - offset, cardInk, cardBack)
      buffer.drawText("░░", center + 12, middle + offset, cardInk, cardBack)
    } else if (effect.kind === "chips") {
      for (const { seat, amount } of effect.chips) {
        const towardSeat = effect.intoPot ? 1 - progress : progress
        const offset = Math.round(towardSeat * travel) * (seat === 0 ? 1 : -1)
        buffer.drawText(`● ${amount}`, center + (seat === 0 ? 11 : -16), middle + offset, chipInk)
      }
    }
  }
}

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    "table-motion": new (
      context: ConstructorParameters<typeof TableMotion>[0],
      options: RenderableOptions<TableMotion> & { frame?: MotionFrame | null },
    ) => TableMotion
  }
}

extend({ "table-motion": TableMotion })

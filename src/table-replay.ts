import {
  RGBA,
  Renderable,
  createTimeline,
  getTimelineEngine,
  type OptimizedBuffer,
  type RenderableOptions,
  type Timeline,
} from "@opentui/core"
import { extend, onResize, useRenderer } from "@opentui/solid"
import { createSignal, onCleanup } from "solid-js"

type ReplayFrame = { deal: number; flip: number; chips: number }
const restingFrame: ReplayFrame = { deal: 1, flip: 1, chips: 1 }

export function useTableReplay() {
  const renderer = useRenderer()
  const engine = getTimelineEngine(renderer)
  const [frame, setFrame] = createSignal(restingFrame)
  const [enabled, setEnabled] = createSignal(true)
  let active: Timeline | undefined

  function finish() {
    if (active) {
      active.pause()
      engine.unregister(active)
      active = undefined
    }
    setFrame(restingFrame)
  }

  function play() {
    finish()
    if (!enabled()) return

    const motion: ReplayFrame = { deal: 0, flip: 0, chips: 0 }
    const sync = () => setFrame({ ...motion })
    sync()

    // The sample events only change the visual frame. The sample hand stays fixed.
    active = createTimeline({ autoplay: false, duration: 1250, onComplete: finish }, renderer)
    active.add(motion, { deal: 1, duration: 350, ease: "outQuad", onUpdate: sync })
    active.add(motion, { flip: 1, duration: 400, ease: "inOutSine", onUpdate: sync }, 350)
    active.add(motion, { chips: 1, duration: 450, ease: "inOutQuad", onUpdate: sync }, 750)
    active.play()
  }

  function toggle() {
    setEnabled(!enabled())
    finish()
  }

  onResize(finish)
  onCleanup(finish)
  return { frame, enabled, play, toggle, finish }
}

const cardInk = RGBA.fromHex("#B0C2B8")
const cardBack = RGBA.fromHex("#356253")
const chipInk = RGBA.fromHex("#F1CD82")

class TableMotion extends Renderable {
  private current: ReplayFrame = restingFrame

  set frame(frame: ReplayFrame) {
    this.current = frame
    this.requestRender()
  }

  protected override renderSelf(buffer: OptimizedBuffer) {
    const { deal, flip, chips } = this.current
    const center = this.x + Math.floor(this.width / 2)
    const middle = this.y + Math.floor(this.height / 2)
    const travel = Math.max(1, Math.floor(this.height * 0.32))

    if (deal < 1) {
      const offset = Math.round(deal * travel)
      buffer.drawText("░░", center - 14, middle - offset, cardInk, cardBack)
      buffer.drawText("░░", center + 12, middle + offset, cardInk, cardBack)
    } else if (flip === 1 && chips < 1) {
      const offset = Math.round(chips * travel)
      buffer.drawText("● +30", center + 12, middle - travel + offset, chipInk)
    }
  }
}

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    "table-motion": new (
      context: ConstructorParameters<typeof TableMotion>[0],
      options: RenderableOptions<TableMotion> & { frame?: ReplayFrame },
    ) => TableMotion
  }
}

extend({ "table-motion": TableMotion })

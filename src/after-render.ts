import { CliRenderEvents, type CliRenderer, type CliRendererFrameEvent } from "@opentui/core"
import { onCleanup } from "solid-js"

// Only acknowledge a frame that started after the preview was prepared.
export function afterRender(renderer: CliRenderer, complete: () => void) {
  const inFlight = renderer.frameId
  const onFrame = ({ frameId }: CliRendererFrameEvent) => {
    if (frameId <= inFlight) return
    renderer.off(CliRenderEvents.FRAME, onFrame)
    complete()
  }
  renderer.on(CliRenderEvents.FRAME, onFrame)
  onCleanup(() => renderer.off(CliRenderEvents.FRAME, onFrame))
  renderer.requestRender()
}

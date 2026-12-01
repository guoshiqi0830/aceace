import { CliRenderEvents, createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import { PokerTable } from "./table"

const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: false })
let renderError: Error | undefined
renderer.once(CliRenderEvents.RENDER_ERROR, ({ error }: { error: Error }) => {
  renderError = error
  renderer.destroy()
})

try {
  await render(PokerTable, renderer)
  await renderer.closed
} finally {
  renderer.destroy()
}
if (renderError) throw renderError

import { CliRenderEvents, createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import { App } from "./app"
import { loadModelCatalog } from "./game/model-config"

const catalog = await loadModelCatalog()
const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: false })
let renderError: Error | undefined
renderer.once(CliRenderEvents.RENDER_ERROR, ({ error }: { error: Error }) => {
  renderError = error
  renderer.destroy()
})

try {
  await render(() => <App catalog={catalog} />, renderer)
  await renderer.closed
} finally {
  renderer.destroy()
}
if (renderError) throw renderError

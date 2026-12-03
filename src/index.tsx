import { CliRenderEvents, createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import { App } from "./app"
import { loadEffectsConfig } from "./effects-config"
import { loadModelCatalog } from "./game/model-config"

const [catalog, effects] = await Promise.all([loadModelCatalog(), loadEffectsConfig()])
const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: false })
let renderError: Error | undefined
renderer.once(CliRenderEvents.RENDER_ERROR, ({ error }: { error: Error }) => {
  renderError = error
  renderer.destroy()
})

try {
  await render(() => <App catalog={catalog} effects={effects} />, renderer)
  await renderer.closed
} finally {
  renderer.destroy()
}
if (renderError) throw renderError

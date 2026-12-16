import { CliRenderEvents, createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import { loadStakes, saveStakes } from "./stakes"
import { stopLabRuns } from "./benchmark/session"
import { App } from "./app"
import { loadConfig } from "./config"
import type { GameController } from "./game/controller"
import { flushPendingRecordings } from "./game/match-recorder"

const config = await loadConfig()
const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: false })
let renderError: Error | undefined
const session: { active?: GameController } = {}
renderer.once(CliRenderEvents.RENDER_ERROR, ({ error }: { error: Error }) => {
  renderError = error
  session.active?.interrupt()
  renderer.destroy()
})

try {
  await render(() => <App initialConfig={config} initialStakes={loadStakes()} onStakes={saveStakes} onMatch={match => { session.active = match ?? undefined }} />, renderer)
  await renderer.closed
} catch (error) {
  session.active?.interrupt()
  throw error
} finally {
  renderer.destroy()
  session.active?.exit()
  await stopLabRuns()
  await flushPendingRecordings()
}
if (renderError) throw renderError

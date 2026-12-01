import { createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import { PokerTable } from "./table"

const renderer = await createCliRenderer({ exitOnCtrlC: true, useMouse: false })

try {
  await render(PokerTable, renderer)
  await renderer.closed
} finally {
  renderer.destroy()
}

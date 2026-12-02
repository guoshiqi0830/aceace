import { TextAttributes } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import type { ModelCatalog } from "./game/model-config"
import { colors } from "./table-theme"

export interface LobbySelection {
  readonly mode: "human" | "spectator"
  readonly firstModel: string | null
  readonly secondModel: string | null
  readonly maxHands: number | null
}

type Row = "mode" | "first" | "second" | "limit"

export function Lobby(props: {
  catalog: ModelCatalog
  animationEnabled: boolean
  toggleAnimation: () => void
  start: (selection: LobbySelection) => string | undefined
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const [mode, setMode] = createSignal<LobbySelection["mode"]>("human")
  const [focus, setFocus] = createSignal<Row>("mode")
  const [first, setFirst] = createSignal(0)
  const [second, setSecond] = createSignal(0)
  const [humanLimit, setHumanLimit] = createSignal("")
  const [spectatorLimit, setSpectatorLimit] = createSignal("20")
  const [error, setError] = createSignal("")

  const fits = () => dimensions().width >= 42 && dimensions().height >= 18
  const rows = (): readonly Row[] => mode() === "human" ? ["mode", "second", "limit"] : ["mode", "first", "second", "limit"]
  const visibleRows: readonly Row[] = ["mode", "first", "second", "limit"]
  const limit = () => mode() === "human" ? humanLimit() : spectatorLimit()
  const label = (index: number) => props.catalog.models[index - 1]?.name ?? "Local Bot"
  const modelId = (index: number) => props.catalog.models[index - 1]?.id ?? null

  useKeyboard(key => {
    if (key.ctrl || key.meta || key.repeated) return
    if (key.name === "escape") {
      key.preventDefault()
      renderer.destroy()
      return
    }
    if (key.name === "m") {
      key.preventDefault()
      props.toggleAnimation()
      return
    }
    if (!fits()) return
    if (key.name === "up" || key.name === "down" || key.name === "tab") {
      key.preventDefault()
      const fields = rows()
      const step = key.name === "up" || (key.name === "tab" && key.shift) ? -1 : 1
      setFocus(fields[(fields.indexOf(focus()) + fields.length + step) % fields.length])
      return
    }
    if ((key.name === "left" || key.name === "right") && focus() !== "limit") {
      key.preventDefault()
      setError("")
      if (focus() === "mode") setMode(mode() === "human" ? "spectator" : "human")
      else {
        const count = props.catalog.models.length + 1
        const step = key.name === "left" ? -1 : 1
        const change = focus() === "first" ? setFirst : setSecond
        change(index => (index + count + step) % count)
      }
      return
    }
    if (key.name !== "return") return
    key.preventDefault()
    const input = limit().trim()
    const maxHands = input ? Number(input) : null
    if (maxHands !== null && (!/^\d+$/.test(input) || !Number.isSafeInteger(maxHands) || maxHands < 1)) {
      setFocus("limit")
      setError("Enter a positive hand limit or leave it blank")
      return
    }
    setError(props.start({ mode: mode(), firstModel: modelId(first()), secondModel: modelId(second()), maxHands }) ?? "")
  })

  return (
    <box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
      <Show when={fits()} fallback={<text fg={colors.gold}>AceAce · Enlarge pane · Esc exits</text>}>
        <box flexGrow={1} justifyContent="center" alignItems="center" backgroundColor={colors.felt} border borderColor={colors.border}>
          <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce</text>
          <text fg={colors.ink}>Heads-up Hold’em · 1000 chips · 5/10</text>
          <box width="100%" maxWidth={54} paddingX={1} marginTop={1} marginBottom={1}>
            <For each={visibleRows}>
              {(row) => (
                <box flexDirection="row" height={1} gap={1}>
                  <text fg={focus() === row ? colors.gold : colors.muted} truncate>
                    {`${focus() === row ? "▸" : " "} ${row === "mode" ? `Mode · ${mode() === "human" ? "Human vs AI" : "AI vs AI"}`
                      : row === "first" ? `Seat 1 · ${mode() === "human" ? "You" : label(first())}` : row === "second" ? `Seat 2 · ${label(second())}` : "Max hands"}`}
                  </text>
                  <Show when={row === "limit"}>
                    <input width={10} value={limit()} focused={focus() === row} backgroundColor={colors.empty}
                      focusedBackgroundColor={colors.face} textColor={colors.ink} focusedTextColor={colors.blackSuit}
                      onInput={(value) => {
                        if (mode() === "human") setHumanLimit(value)
                        else setSpectatorLimit(value)
                        setError("")
                      }} />
                    <text fg={colors.muted}>Blank = unlimited</text>
                  </Show>
                </box>
              )}
            </For>
          </box>
          <text fg={colors.muted}>{props.catalog.models.length ? `${props.catalog.models.length} external models · Local Bot ready` : "Local Bot ready · No external models"}</text>
          <Show when={props.catalog.issues.length}><text fg={colors.error} maxWidth="100%" truncate>{props.catalog.issues[0]}</text></Show>
          <Show when={error()}><text fg={colors.error} maxWidth="100%" truncate>{error()}</text></Show>
          <text fg={colors.muted}>↑/↓ or Tab Select · ←/→ Change</text>
          <text fg={colors.gold}>{`Enter Play · M FX ${props.animationEnabled ? "on" : "off"} · Esc Exit`}</text>
        </box>
      </Show>
    </box>
  )
}

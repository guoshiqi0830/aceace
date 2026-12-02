import { TextAttributes } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import type { ModelCatalog } from "./game/model-config"
import { animationLabel, type AnimationSpeed } from "./table-animation"
import { tableFits } from "./table-layout"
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
  speed: AnimationSpeed
  cycleSpeed: () => void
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

  const fits = () => tableFits(dimensions().width, dimensions().height)
  const modelCount = () => props.catalog.models.length
  const rows = (): readonly Row[] => mode() === "human" ? ["mode", "second", "limit"] : ["mode", "first", "second", "limit"]
  const menu = [
    { mode: "human", label: "Play" },
    { mode: "spectator", label: "Watch" },
  ] as const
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
      props.cycleSpeed()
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
    <box width="100%" height="100%" paddingX={1} justifyContent="center" alignItems="center" backgroundColor={colors.background}>
      <Show when={fits()} fallback={<text fg={colors.gold}>AceAce · Enlarge pane · Esc exits</text>}>
        <box width="100%" maxWidth={62} paddingX={2} paddingY={dimensions().height >= 22 ? 2 : 0}
          border borderStyle="rounded" borderColor={colors.border} backgroundColor={colors.felt}>
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠  AceAce</text>
            <text fg={colors.muted}>5 / 10</text>
          </box>
          <text fg={colors.ink}>Heads-up Hold’em</text>
          <box flexDirection="row" gap={1} marginTop={1}>
            <For each={menu}>
              {(item) => (
                <text fg={mode() === item.mode ? colors.blackSuit : colors.muted}
                  bg={mode() === item.mode ? (focus() === "mode" ? colors.gold : colors.face) : colors.panel}
                  attributes={TextAttributes.BOLD}>
                  {`  ${item.label}  `}
                </text>
              )}
            </For>
          </box>
          <box marginTop={1}>
            <For each={rows().slice(1)}>
              {(row) => (
                <box flexDirection="row" height={1} gap={1} minWidth={0}>
                  <text width={12} flexShrink={0} fg={focus() === row ? colors.gold : colors.muted}>
                    {`${focus() === row ? "›" : " "} ${row === "limit" ? "Max hands" : mode() === "human" ? "Opponent" : row === "first" ? "Seat 1" : "Seat 2"}`}
                  </text>
                  <Show when={row === "limit"} fallback={
                    <text fg={focus() === row ? colors.gold : colors.ink} flexShrink={1} wrapMode="none" truncate>
                      {`${focus() === row ? "‹ " : ""}${label(row === "first" ? first() : second())}${focus() === row ? " ›" : ""}`}
                    </text>
                  }>
                    <input width={10} value={limit()} focused={focus() === row} backgroundColor={colors.empty}
                      focusedBackgroundColor={colors.face} textColor={colors.ink} focusedTextColor={colors.blackSuit}
                      onInput={(value) => {
                        if (mode() === "human") setHumanLimit(value)
                        else setSpectatorLimit(value)
                        setError("")
                      }} />
                    <text fg={colors.muted}>∞ if blank</text>
                  </Show>
                </box>
              )}
            </For>
          </box>
          <text marginTop={1} fg={colors.muted}>
            {modelCount() ? `${modelCount()} external model${modelCount() === 1 ? "" : "s"} available` : "Local Bot ready · Offline"}
          </text>
          <Show when={props.catalog.issues.length}><text fg={colors.error} wrapMode="none" truncate>{props.catalog.issues[0]}</text></Show>
          <Show when={error()}><text fg={colors.error} wrapMode="none" truncate>{error()}</text></Show>
          <text marginTop={1} fg={colors.gold} attributes={TextAttributes.BOLD}>
            {`Enter ${mode() === "human" ? "Play" : "Watch"}`}
          </text>
          <Show when={dimensions().width >= 52} fallback={
            <>
              <text fg={colors.muted}>↑/↓ Select · ←/→ Change</text>
              <text fg={colors.muted}>{`M ${animationLabel[props.speed]} · Esc Quit`}</text>
            </>
          }>
            <text fg={colors.muted} wrapMode="none">{`↑/↓ Select · ←/→ Change · M ${animationLabel[props.speed]} · Esc Quit`}</text>
          </Show>
        </box>
      </Show>
    </box>
  )
}

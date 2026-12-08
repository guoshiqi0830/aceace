import { TextAttributes } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import { localProfile, type LoadedConfig } from "./config"
import type { MatchSelection } from "./game/match-setup"
import { animationLabel, type AnimationSpeed } from "./table-animation"
import { tableFits } from "./table-layout"
import { colors } from "./table-theme"

const menu = [
  { id: "human", label: "Play" }, { id: "spectator", label: "Watch" },
  { id: "history", label: "History" }, { id: "settings", label: "Settings" }, { id: "quit", label: "Quit" },
] as const

export interface LobbyDraft {
  readonly menu: typeof menu[number]["id"]
  readonly first: string
  readonly second: string
  readonly humanLimit: string
  readonly spectatorLimit: string
}

type Row = "menu" | "first" | "second" | "limit"

export function Lobby(props: {
  config: LoadedConfig
  draft: LobbyDraft
  update: (patch: Partial<LobbyDraft>) => void
  speed: AnimationSpeed
  cycleSpeed: () => void
  openSettings: () => void
  openHistory: () => void
  start: (selection: MatchSelection) => string | undefined
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const [focus, setFocus] = createSignal<Row>("menu")
  const [error, setError] = createSignal("")

  const fits = () => tableFits(dimensions().width, dimensions().height)
  const page = () => props.draft.menu
  const profiles = () => [localProfile, ...props.config.data.players]
  const rows = (): readonly Row[] => {
    if (page() === "human") return ["menu", "second", "limit"]
    if (page() === "spectator") return ["menu", "first", "second", "limit"]
    return ["menu"]
  }
  const limit = () => page() === "human" ? props.draft.humanLimit : props.draft.spectatorLimit
  const selected = (row: "first" | "second") => profiles().find(profile => profile.id === props.draft[row]) ?? localProfile
  const label = (row: "first" | "second") => {
    const profile = selected(row)
    const model = props.config.data.models.find(model => model.id === profile.modelId)
    return model ? `${profile.name} · ${model.name}${profile.strategyPrompt ? " · Custom strategy" : ""}`
      : profile.id === localProfile.id ? "Local Bot · Offline" : `${profile.name} · Local Bot`
  }

  useKeyboard(key => {
    if (key.ctrl || key.meta || key.repeated) return
    if (key.name === "escape") {
      key.preventDefault()
      renderer.destroy()
      return
    }
    if (!fits()) return
    if (key.name === "m" && focus() !== "limit") {
      key.preventDefault()
      props.cycleSpeed()
      return
    }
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
      const row = focus()
      const step = key.name === "left" ? -1 : 1
      if (row === "menu") {
        const index = menu.findIndex(item => item.id === page())
        props.update({ menu: menu[(index + menu.length + step) % menu.length].id })
      } else if (row === "first" || row === "second") {
        const choices = profiles()
        const index = choices.findIndex(profile => profile.id === selected(row).id)
        props.update({ [row]: choices[(index + choices.length + step) % choices.length].id })
      }
      return
    }
    if (key.name !== "return") return
    key.preventDefault()
    const mode = page()
    if (mode === "settings") return props.openSettings()
    if (mode === "history") return props.openHistory()
    if (mode === "quit") { renderer.destroy(); return }
    const input = limit().trim()
    const maxHands = input ? Number(input) : null
    if (maxHands !== null && (!/^\d+$/.test(input) || !Number.isSafeInteger(maxHands) || maxHands < 1)) {
      setFocus("limit")
      setError("Enter a positive hand limit or leave it blank")
      return
    }
    setError(props.start({ mode, firstPlayer: selected("first").id, secondPlayer: selected("second").id, maxHands }) ?? "")
  })

  return (
    <box width="100%" height="100%" paddingX={1} justifyContent="center" alignItems="center" backgroundColor={colors.background}>
      <Show when={fits()} fallback={<text fg={colors.gold}>AceAce · Enlarge pane · Esc exits</text>}>
        <box width="100%" maxWidth={64} paddingX={dimensions().width >= 52 ? 2 : 1} paddingY={dimensions().height >= 22 ? 2 : 0}
          border borderStyle="rounded" borderColor={colors.border} backgroundColor={colors.felt}>
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠  AceAce</text>
            <text fg={colors.muted}>5 / 10</text>
          </box>
          <text fg={colors.ink}>Heads-up Hold’em</text>
          <box flexDirection="row" gap={1} marginTop={1}>
            <For each={menu}>
              {item => <text fg={page() === item.id ? colors.blackSuit : colors.muted}
                bg={page() === item.id ? (focus() === "menu" ? colors.gold : colors.face) : colors.panel}
                attributes={TextAttributes.BOLD}>{dimensions().width < 54 ? item.label : ` ${item.label} `}</text>}
            </For>
          </box>
          <box marginTop={1}>
            <Show when={page() === "human"}>
              <text fg={colors.muted} wrapMode="none" truncate>{`  Human · ${props.config.data.human.name}`}</text>
            </Show>
            <For each={rows().slice(1)}>
              {row => <box flexDirection="row" height={1} gap={1} minWidth={0}>
                <text width={12} flexShrink={0} fg={focus() === row ? colors.gold : colors.muted}>
                  {`${focus() === row ? "›" : " "} ${row === "limit" ? "Max hands" : page() === "human" ? "Opponent" : row === "first" ? "Seat 1" : "Seat 2"}`}
                </text>
                <Show when={row === "limit"} fallback={
                  <text fg={focus() === row ? colors.gold : colors.ink} flexShrink={1} wrapMode="none" truncate>
                    {`${focus() === row ? "‹ " : ""}${label(row === "first" ? "first" : "second")}${focus() === row ? " ›" : ""}`}
                  </text>
                }>
                  <input width={10} value={limit()} focused={focus() === row} backgroundColor={colors.empty}
                    focusedBackgroundColor={colors.face} textColor={colors.ink} focusedTextColor={colors.blackSuit}
                    onInput={value => {
                      props.update(page() === "human" ? { humanLimit: value } : { spectatorLimit: value })
                      setError("")
                    }} />
                  <text fg={colors.muted}>∞ if blank</text>
                </Show>
              </box>}
            </For>
          </box>
          <Show when={props.config.issues.length}>
            <text fg={colors.error} wrapMode="none" truncate>Configuration has issues · See Settings</text>
          </Show>
          <Show when={error()}><text fg={colors.error} wrapMode="none" truncate>{error()}</text></Show>
          <text marginTop={1} fg={colors.gold} attributes={TextAttributes.BOLD}>
            {`Enter ${menu.find(item => item.id === page())!.label}`}
          </text>
          <text fg={colors.muted} wrapMode="none" truncate>↑/↓ Select · ←/→ Change</text>
          <text fg={colors.muted} wrapMode="none" truncate>{`M ${animationLabel[props.speed]} · Esc Quit`}</text>
        </box>
      </Show>
    </box>
  )
}

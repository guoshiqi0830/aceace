import { TextAttributes } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal, onCleanup } from "solid-js"
import { localProfile, type LoadedConfig } from "./config"
import { checkCodexLogin } from "./game/codex-agent"
import type { CredentialStore } from "./game/credentials"
import { availableProfile, fillSeats, randomProfiles, type LobbySeats } from "./lobby-seats"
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
  readonly human: LobbySeats
  readonly spectator: LobbySeats
}

type Row = "menu" | "count" | "limit" | number

export function Lobby(props: {
  config: LoadedConfig
  credentials: CredentialStore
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
  const mode = () => page() === "spectator" ? "spectator" : "human"
  const playable = () => page() === "human" || page() === "spectator"
  const seats = () => props.draft[mode()]
  const offset = () => mode() === "human" ? 1 : 0
  const change = (patch: Partial<LobbySeats>) => {
    invalidateRandom()
    props.update({ [mode()]: { ...seats(), ...patch } })
  }
  const rows = (): readonly Row[] => playable()
    ? ["menu", "count", ...Array.from({ length: seats().count - offset() }, (_, index) => index + offset()), "limit"] : ["menu"]
  const dense = () => dimensions().height < 22
  const rowBudget = () => Math.max(1, dimensions().height - (dense() ? 9 : dimensions().height >= 25 ? 16 : 12)
    - Number(page() === "human") - Number(!!error()) - Number(!dense() && !!props.config.issues.length))
  const rowStart = () => Math.min(Math.max(0, rows().length - 1 - rowBudget()),
    Math.max(0, rows().indexOf(focus()) - rowBudget()))
  const limit = () => seats().limit
  const selected = (index: number) => availableProfile(props.config.data, seats().profiles[index])
  const label = (index: number) => {
    const profile = selected(index)
    const model = props.config.data.models.find(model => model.id === profile.modelId)
    return model ? `${profile.name} · ${model.name}${profile.strategyPrompt ? " · Custom strategy" : ""}`
      : profile.id === localProfile.id ? "Local Bot · Offline" : `${profile.name} · Local Bot`
  }
  const [checking, setChecking] = createSignal(false)
  let fillRevision = 0
  function invalidateRandom() { fillRevision++; setChecking(false) }
  const abort = new AbortController()
  onCleanup(() => abort.abort())
  async function chooseRandom() {
    const revision = ++fillRevision
    const selectedMode = mode()
    let codexAvailable = false
    setChecking(true)
    try {
      if (props.config.data.models.some(model => model.provider === "codex")) {
        await checkCodexLogin(AbortSignal.any([abort.signal, AbortSignal.timeout(600)]))
        codexAvailable = true
      }
    } catch { /* A local login check is enough to exclude an unavailable Codex profile. */ }
    if (!abort.signal.aborted && revision === fillRevision) {
      setChecking(false)
      if (playable() && mode() === selectedMode) {
        props.update({ [selectedMode]: fillSeats(seats(), offset(), randomProfiles(props.config.data, props.credentials, codexAvailable)) })
      }
    }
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
    if (playable() && focus() !== "limit" && (key.name === "l" || key.name === "r")) {
      key.preventDefault()
      setError("")
      if (key.name === "l") change(fillSeats(seats(), offset(), [localProfile.id]))
      else if (!checking()) void chooseRandom()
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
        invalidateRandom()
        const index = menu.findIndex(item => item.id === page())
        props.update({ menu: menu[(index + menu.length + step) % menu.length].id })
      } else if (row === "count") {
        change({ count: Math.min(6, Math.max(2, seats().count + step)) })
      } else if (typeof row === "number") {
        const choices = profiles()
        const index = choices.findIndex(profile => profile.id === selected(row).id)
        change({ profiles: seats().profiles.map((id, seat) => seat === row ? choices[(index + choices.length + step) % choices.length].id : id) })
      }
      return
    }
    if (key.name !== "return") return
    key.preventDefault()
    const selectedMode = page()
    if (selectedMode === "settings") return props.openSettings()
    if (selectedMode === "history") return props.openHistory()
    if (selectedMode === "quit") { renderer.destroy(); return }
    const input = limit().trim()
    const maxHands = input ? Number(input) : null
    if (maxHands !== null && (!/^\d+$/.test(input) || !Number.isSafeInteger(maxHands) || maxHands < 1)) {
      setFocus("limit")
      setError("Enter a positive hand limit or leave it blank")
      return
    }
    setError(props.start({ mode: selectedMode, playerIds: seats().profiles.slice(offset(), seats().count).map(id => availableProfile(props.config.data, id).id), maxHands }) ?? "")
  })

  return (
    <box width="100%" height="100%" paddingX={1} justifyContent="center" alignItems="center" backgroundColor={colors.background}>
      <Show when={fits()} fallback={<text fg={colors.gold}>AceAce · Enlarge pane · Esc exits</text>}>
        <box width="100%" maxWidth={64} paddingX={dimensions().width >= 52 ? 2 : 1} paddingY={dimensions().height >= 25 ? 2 : 0}
          border borderStyle="rounded" borderColor={colors.border} backgroundColor={colors.felt}>
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠  AceAce</text>
            <text fg={colors.muted}>5 / 10</text>
          </box>
          <Show when={!dense()}><text fg={colors.ink}>No-limit Hold’em</text></Show>
          <box flexDirection="row" gap={1} marginTop={dense() ? 0 : 1}>
            <For each={menu}>
              {item => <text fg={page() === item.id ? colors.blackSuit : colors.muted}
                bg={page() === item.id ? (focus() === "menu" ? colors.gold : colors.face) : colors.panel}
                attributes={TextAttributes.BOLD}>{dimensions().width < 54 ? item.label : ` ${item.label} `}</text>}
            </For>
          </box>
          <box marginTop={dense() ? 0 : 1}>
            <Show when={page() === "human"}>
              <text fg={colors.muted} wrapMode="none" truncate>{`  Human · ${props.config.data.human.name}`}</text>
            </Show>
            <For each={rows().slice(1 + rowStart(), 1 + rowStart() + rowBudget())}>
              {row => <box flexDirection="row" height={1} gap={1} minWidth={0}>
                <text width={12} flexShrink={0} fg={focus() === row ? colors.gold : colors.muted}>
                  {`${focus() === row ? "›" : " "} ${row === "limit" ? "Max hands" : row === "count" ? "Players" : row === 1 && page() === "human" && seats().count === 2 ? "Opponent" : `Seat ${Number(row) + 1}`}`}
                </text>
                <Show when={row === "limit"} fallback={
                  <text fg={focus() === row ? colors.gold : colors.ink} flexShrink={1} wrapMode="none" truncate>
                    {`${focus() === row ? "‹ " : ""}${row === "count" ? String(seats().count) : label(Number(row))}${focus() === row ? " ›" : ""}`}
                  </text>
                }>
                  <input width={10} value={limit()} focused={focus() === row} backgroundColor={colors.empty}
                    focusedBackgroundColor={colors.face} textColor={colors.ink} focusedTextColor={colors.blackSuit}
                    onInput={value => {
                      change({ limit: value })
                      setError("")
                    }} />
                  <text fg={colors.muted}>∞ if blank</text>
                </Show>
              </box>}
            </For>
          </box>
          <Show when={rows().length - 1 > rowBudget()}>
            <text fg={colors.dim} height={1} wrapMode="none" truncate>
              {`Fields ${rowStart() + 1}–${rowStart() + rowBudget()} / ${rows().length - 1} · ↑↓ Scroll`}
            </text>
          </Show>
          <Show when={!dense() && props.config.issues.length}>
            <text fg={colors.error} wrapMode="none" truncate>Configuration has issues · See Settings</text>
          </Show>
          <Show when={error()}><text fg={colors.error} wrapMode="none" truncate>{error()}</text></Show>
          <text marginTop={dimensions().height >= 20 ? 1 : 0} fg={colors.gold} attributes={TextAttributes.BOLD}>
            {`Enter ${menu.find(item => item.id === page())!.label}`}
          </text>
          <text fg={colors.muted} wrapMode="none" truncate>↑/↓ Select · ←/→ Change</text>
          <Show when={playable()}><text fg={colors.muted} wrapMode="none" truncate>{checking() ? "Checking profiles…" : "L All Local · R Random"}</text></Show>
          <text fg={colors.muted} wrapMode="none" truncate>{`M ${animationLabel[props.speed]} · Esc Quit`}</text>
        </box>
      </Show>
    </box>
  )
}

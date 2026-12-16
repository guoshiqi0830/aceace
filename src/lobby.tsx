import { TextAttributes } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal, onCleanup } from "solid-js"
import { localProfile, type LoadedConfig } from "./config"
import { checkCodexLogin } from "./game/codex-agent"
import type { CredentialStore } from "./game/credentials"
import { availableProfile, fillSeats, randomProfiles, type LobbySeats } from "./lobby-seats"
import type { MatchSelection } from "./game/match-setup"
import { animationLabel, type AnimationSpeed } from "./table-animation"
import { minimumTableSize, tableFits } from "./table-layout"
import { Card } from "./card"
import { cycleStake, editStake, type StakeField, type Stakes } from "./stakes"
import { chips, colors } from "./table-theme"

const menu = [
  { id: "human", label: "Play" }, { id: "spectator", label: "Watch" },
  { id: "history", label: "History" }, { id: "settings", label: "Settings" }, { id: "lab", label: "Lab" }, { id: "quit", label: "Quit" },
] as const

const description = {
  human: "Take a seat against the bots.",
  spectator: "Watch the bots play each other.",
  history: "Review a match or replay a hand.",
  settings: "Edit players, models and effects.",
  lab: "Browse experiments and compare runs.",
  quit: "Close AceAce and return to the terminal.",
}

function LobbyBrand(props: { stakes: Stakes }) {
  return (
    <box width={26} backgroundColor={colors.felt} justifyContent="center" alignItems="center" gap={1}>
      <box flexDirection="row" gap={1} marginBottom={1}>
        <Card card="As" compact={false} tall />
        <box marginTop={1}><Card card="Ah" compact={false} tall /></box>
      </box>
      <text fg={colors.gold} attributes={TextAttributes.BOLD}>A C E  /  A C E</text>
      <text fg={colors.ink}>No-limit Hold’em</text>
      <text fg={colors.mint} marginTop={1}>{`${props.stakes.small} / ${props.stakes.big} blinds`}</text>
      <text fg={colors.muted}>{`${chips(props.stakes.stack)} chips each`}</text>
    </box>
  )
}

export interface LobbyDraft {
  readonly menu: typeof menu[number]["id"]
  readonly stakes: Stakes
  readonly human: LobbySeats
  readonly spectator: LobbySeats
}

type Row = StakeField | "menu" | "count" | "limit" | number

export function Lobby(props: {
  config: LoadedConfig
  credentials: CredentialStore
  draft: LobbyDraft
  update: (patch: Partial<LobbyDraft>) => void
  speed: AnimationSpeed
  cycleSpeed: () => void
  openSettings: () => void
  openHistory: () => void
  openLab: () => void
  start: (selection: MatchSelection) => string | undefined
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const [focus, setFocus] = createSignal<Row>("menu")
  const [error, setError] = createSignal("")

  const stakes = () => props.draft.stakes
  const [editing, setEditing] = createSignal<StakeField>()
  const [draft, setDraft] = createSignal("")
  const stakeSelected = () => focus() === "blinds" || focus() === "stack"
  const fits = () => tableFits(dimensions().width, dimensions().height)
  const page = () => props.draft.menu
  const profiles = () => [localProfile, ...props.config.data.players]
  const mode = () => page() === "spectator" ? "spectator" : "human"
  const playable = () => page() === "human" || page() === "spectator"
  const seats = () => props.draft[mode()]
  const sizeWarning = () => {
    if (!playable() || tableFits(dimensions().width, dimensions().height, seats().count)) return
    const { width, height } = minimumTableSize(seats().count)
    return `${seats().count} seats need ${width}×${height} · Resize to start`
  }
  const offset = () => mode() === "human" ? 1 : 0
  const change = (patch: Partial<LobbySeats>) => {
    invalidateRandom()
    props.update({ [mode()]: { ...seats(), ...patch } })
  }
  const rows = (): readonly Row[] => playable()
    ? ["menu", "count", "blinds", "stack", ...Array.from({ length: seats().count - offset() }, (_, index) => index + offset()), "limit"] : ["menu"]
  const spacious = () => dimensions().width >= 84 && dimensions().height >= 24
  const dense = () => dimensions().height < (spacious() ? 24 : 26)
  const active = () => menu.find(item => item.id === page())!
  const rowBudget = () => Math.max(1, dimensions().height - (dense() ? 8 : spacious() ? 14 : 16)
    - Number(page() === "human") - Number(!!(error() || sizeWarning())) - Number(!dense() && !!props.config.issues.length))
  const rowStart = () => Math.min(Math.max(0, rows().length - 1 - rowBudget()),
    Math.max(0, rows().indexOf(focus()) - rowBudget()))
  const limit = () => seats().limit
  const selected = (index: number) => availableProfile(props.config.data, seats().profiles[index])
  function fieldLabel(row: Row) {
    if (row === "blinds") return "Blinds"
    if (row === "stack") return "Stack each"
    if (row === "count") return "Players"
    if (row === "limit") return "Max hands"
    if (row === "menu") return ""
    if (page() === "human" && seats().count === 2) return "Opponent"
    return `Seat ${row + 1}`
  }
  const label = (index: number) => {
    const profile = selected(index)
    const model = props.config.data.models.find(model => model.id === profile.modelId)
    return model ? `${profile.name} · ${model.name}${profile.strategyPrompt ? " · Custom strategy" : ""}`
      : profile.id === localProfile.id ? "Local Bot · Offline" : `${profile.name} · Local Bot`
  }
  function fieldValue(row: Row) {
    const { small, big, stack } = stakes()
    if (row === "blinds") return `${small} / ${big}`
    if (row === "stack") {
      const depth = stack / big
      return `${chips(stack)} · ${depth < 0.01 ? "<0.01" : +depth.toFixed(2)} BB`
    }
    return typeof row === "number" ? label(row) : String(seats().count)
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
    const field = editing()
    if (field) {
      if (key.name === "escape") {
        key.preventDefault()
        setEditing(undefined)
        setError("")
      } else if (key.name === "return" && fits()) {
        key.preventDefault()
        const next = editStake(stakes(), field, draft())
        if (!next) return setError(field === "blinds" ? "Use SB/BB with 0 < SB < BB" : "Use a positive, safe chip count")
        props.update({ stakes: next })
        setEditing(undefined)
        setError("")
      }
      return
    }
    if (key.name === "escape") {
      key.preventDefault()
      if (focus() !== "menu") {
        setFocus("menu")
        setError("")
      } else renderer.destroy()
      return
    }
    if (!fits()) return
    const current = focus()
    if (key.name === "e" && (current === "blinds" || current === "stack")) {
      key.preventDefault()
      setError("")
      setDraft("")
      setEditing(current)
      return
    }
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
      } else if (row === "blinds" || row === "stack") {
        props.update({ stakes: cycleStake(stakes(), row, step) })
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
    if (selectedMode === "lab") return props.openLab()
    if (selectedMode === "history") return props.openHistory()
    if (selectedMode === "quit") { renderer.destroy(); return }
    if (sizeWarning()) return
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
        <box width="100%" maxWidth={spacious() ? 90 : 62} flexDirection="row"
          border borderStyle="rounded" borderColor={colors.border} backgroundColor={colors.panel}>
          <Show when={spacious()}><LobbyBrand stakes={stakes()} /></Show>
          <box flexGrow={1} minWidth={0} paddingX={spacious() ? 3 : 1} paddingY={dense() ? 0 : 1}>
            <Show when={!spacious()}>
              <box flexDirection="row" justifyContent="space-between">
                <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce</text>
                <text fg={colors.muted}>No-limit Hold’em</text>
              </box>
            </Show>
            <box flexDirection="row" gap={1} marginTop={dense() || spacious() ? 0 : 1}>
              <For each={menu}>
                {item => <text fg={page() === item.id ? colors.blackSuit : colors.muted}
                  bg={page() === item.id ? (focus() === "menu" ? colors.gold : colors.mint) : colors.panel}
                  attributes={TextAttributes.BOLD}>{dimensions().width < 54 ? item.label : ` ${item.label} `}</text>}
              </For>
            </box>
            <box marginTop={dense() ? 0 : 1} minHeight={spacious() ? 11 : dense() ? 5 : 8}
              justifyContent={playable() ? "flex-start" : "center"}>
              <Show when={!dense() || !playable()}>
                <text fg={colors.mint} height={1} marginBottom={dense() ? 0 : 1} wrapMode="none" truncate>{description[page()]}</text>
              </Show>
              <Show when={page() === "human"}>
                <text fg={colors.muted} wrapMode="none" truncate>{`  Your seat   ${props.config.data.human.name}`}</text>
              </Show>
              <For each={rows().slice(1 + rowStart(), 1 + rowStart() + rowBudget())}>
                {row => <box flexDirection="row" height={1} gap={1} minWidth={0} backgroundColor={focus() === row ? colors.empty : undefined}>
                  <text width={13} flexShrink={0} fg={focus() === row ? colors.gold : colors.muted}>
                    {`${focus() === row ? "›" : " "} ${fieldLabel(row)}`}
                  </text>
                  <Show when={row === "limit"} fallback={
                    <Show when={editing() === row} fallback={
                      <text fg={focus() === row ? colors.gold : colors.ink} flexShrink={1} wrapMode="none" truncate>
                        {`${focus() === row ? "‹ " : ""}${fieldValue(row)}${focus() === row ? " ›" : ""}`}
                      </text>
                    }>
                      <input width="55%" focused value={draft()} placeholder={row === "blinds" ? "SB/BB e.g. 10/25" : "Chips e.g. 2500"}
                        focusedBackgroundColor={colors.face} focusedTextColor={colors.blackSuit} placeholderColor={colors.back}
                        onInput={value => { setDraft(value); setError("") }} />
                    </Show>
                  }>
                    <input width={8} value={limit()} focused={focus() === row} backgroundColor={colors.empty}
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
            <Show when={error() || sizeWarning()}>{message => <text fg={colors.error} wrapMode="none" truncate>{message()}</text>}</Show>
            <box flexDirection="row" justifyContent="space-between" marginTop={dense() ? 0 : 1}>
              <text fg={colors.blackSuit} bg={colors.gold} attributes={TextAttributes.BOLD}>{editing() ? " Enter  Apply " : ` Enter  ${active().label} `}</text>
              <text fg={colors.muted}>{editing() ? "Esc Cancel" : stakeSelected() ? "←→ Preset  E Custom" : playable() ? "↑↓ Select  ←→ Change" : "←→ Menu"}</text>
            </box>
            <box flexDirection={dimensions().width >= 56 ? "row" : "column"} justifyContent="space-between" marginTop={dense() ? 0 : 1}>
              <Show when={playable() && !editing()}><text fg={colors.muted}>{checking() ? "Checking profiles…" : "L All local · R Random"}</text></Show>
              <text fg={colors.dim}>{editing() ? (editing() === "blinds" ? "Small / Big" : "Chips per player") : `M ${animationLabel[props.speed]} · Esc ${focus() === "menu" ? "Quit" : "Menu"}`}</text>
            </box>
          </box>
        </box>
      </Show>
    </box>
  )
}

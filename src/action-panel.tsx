import { TextAttributes } from "@opentui/core"
import { For, Match, Show, Switch } from "solid-js"
import type { DecisionWait, GameState } from "./game/controller"
import type { LegalAction } from "./holdem/engine"
import type { ActionMenu } from "./player-input"
import { actionLabel, chips, colors, seatName, signedChips, title } from "./table-theme"
import type { WagerPreset } from "./wager-presets"

export const actionPanelHeight = 6

export function ActionPanel(props: {
  state: GameState
  actions: readonly LegalAction[]
  selected: number
  menu: ActionMenu
  presets: readonly WagerPreset[]
  presetKey: string
  amount: string
  onAmount: (value: string) => void
  investment: { add: number; to: number } | undefined
  result: { title: string; detail: string; players: readonly { name: string; stack: number; net: number }[] } | undefined
  waiting: DecisionWait | null
  notice: string | null
  status: string
  latest: string
  compact: boolean
  viewingHistory: boolean
  potOpen?: boolean
  animationLabel: string
}) {
  const wager = () => props.actions.find(option => "minTo" in option)
  const recording = () => {
    const info = props.state.recording
    if (info?.status === "error") return "REC Error"
    return info?.mode === "full" ? "REC Full" : info?.mode === "public" ? "REC Public" : "REC Off"
  }
  const recordLocation = () => {
    const info = props.state.recording
    if (info?.status === "saved") return `Saved · ${info.path}`
    if (info?.status === "error") return info.path ? `Incomplete · ${info.path}` : "Recording unavailable"
    return info?.mode && info.mode !== "off" ? "Saving record…" : ""
  }
  const help = () => {
    if (props.state.phase === "match-ended") return props.state.seats.length > 2 ? "Enter Lobby · D Last pots" : "Enter Lobby"
    if (props.state.batch) return "Enter / Space Skip"
    if (props.state.playback === "manual" && props.state.phase === "between-hands") return "Enter Next hand"
    return ""
  }
  const actionHelp = () => props.actions.map(action => {
    if (action.type === "fold") return "F Fold"
    if (action.type === "check") return "C Check"
    if (action.type === "call") return "C Call"
    return action.type === "all-in" ? "A All-in" : "R Size"
  }).join(" · ")
  const investment = () => props.investment
    ? `Add ${chips(props.investment.add)} · Total ${chips(props.investment.to)}` : ""
  const footer = () => {
    const inspecting = props.state.viewpoint.kind === "spectator" ? "I Inspect · " : ""
    if (props.result) return `${inspecting}Enter Lobby · ${recording()}`
    const log = props.viewingHistory ? "" : "H Log · "
    if (props.state.seats.length > 2 && props.compact) return `${inspecting}D Pots · ${log}M ${props.animationLabel} · B Lobby`
    const pots = props.state.seats.length > 2 ? "D Pots · " : ""
    const exit = props.menu === "actions" && !props.viewingHistory ? " · Esc Exit" : ""
    return `${inspecting}${recording()} · ${pots}${log}M ${props.animationLabel} · B Lobby${exit}`
  }
  const presetRow = (presets: readonly WagerPreset[]) => (
    <box flexDirection="row" height={1} gap={1}>
      <For each={presets}>
        {(preset) => <text fg={preset.key === props.presetKey ? colors.blackSuit : colors.ink}
          bg={preset.key === props.presetKey ? colors.gold : colors.back} wrapMode="none">
          {`${preset.key} ${preset.label}${preset.add === null ? "" : ` +${chips(preset.add)}`}`}
        </text>}
      </For>
    </box>
  )

  return (
    <box height={actionPanelHeight} flexShrink={0} paddingX={1} backgroundColor={colors.panel}>
      <Switch>
        <Match when={props.state.confirmLobby}>
          <text fg={colors.gold} attributes={TextAttributes.BOLD}>Leave match?</text>
          <text fg={colors.muted}>Enter Confirm · Esc Cancel</text>
        </Match>
        <Match when={props.state.phase === "human-eliminated"}>
          <text fg={colors.gold} attributes={TextAttributes.BOLD}>You are out</text>
          <text fg={colors.ink}>Enter Continue watching</text>
          <text fg={colors.muted}>B End match · Esc Exit</text>
        </Match>
        <Match when={props.potOpen}>
          <text fg={colors.gold}>D / Esc Close pots · ↑↓ Scroll</text>
          <text fg={colors.muted}>B Lobby</text>
        </Match>
        <Match when={props.viewingHistory}>
          <text fg={colors.gold} attributes={TextAttributes.BOLD}>History · H / Esc Close</text>
          <text fg={colors.muted}>PgUp/PgDn Scroll</text>
        </Match>
        <Match when={props.state.phase === "match-ended" && props.state.seats.length > 2}>
          <text height={1} fg={colors.gold} wrapMode="none" truncate>{help()}</text>
          <text height={1} fg={props.state.recording?.status === "error" ? colors.error : colors.muted} wrapMode="none" truncate>
            {recordLocation()}
          </text>
        </Match>
        <Match when={props.result}>
          {(result) => (
            <>
              <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD} wrapMode="none" truncate>{result().title}</text>
              <text height={1} fg={colors.muted}>{result().detail}</text>
              <For each={result().players}>
                {(player) => <text height={1} fg={colors.ink} wrapMode="none" truncate>{`${player.name} · ${chips(player.stack)} (${signedChips(player.net)})`}</text>}
              </For>
              <text height={1} fg={props.state.recording?.status === "error" ? colors.error : colors.muted} wrapMode="none" truncate>{recordLocation()}</text>
            </>
          )}
        </Match>
        <Match when={props.actions.length}>
          <Switch>
            <Match when={props.menu === "presets"}>
              <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD}>
                {`${title(wager()!.type)} size · ${wager()!.minTo}–${wager()!.maxTo} total`}
              </text>
              {presetRow(props.compact ? props.presets.filter(preset => Number(preset.key) <= 3) : props.presets)}
              {presetRow(props.compact ? props.presets.filter(preset => Number(preset.key) > 3) : [])}
            </Match>
            <Match when={props.menu === "custom"}>
              <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD}>Custom amount</text>
              <box flexDirection="row" height={1} gap={1}>
                <text fg={colors.ink}>{title(wager()!.type)} to</text>
                <input width={7} value={props.amount} maxLength={16} focused={props.state.phase === "player"}
                  backgroundColor={colors.empty} focusedBackgroundColor={colors.face}
                  textColor={colors.ink} focusedTextColor={colors.blackSuit} onInput={props.onAmount} />
                <text fg={colors.muted}>{`/ ${wager()!.minTo}–${wager()!.maxTo}`}</text>
              </box>
              <text height={1} fg={colors.error} wrapMode="none" truncate>{props.notice ?? ""}</text>
            </Match>
            <Match when={props.menu === "all-in"}>
              <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD}>Confirm all-in</text>
              <text height={2} fg={colors.muted}>Commit your remaining chips?</text>
            </Match>
            <Match when={props.menu === "actions"}>
              <box flexDirection="row" height={1} gap={props.compact ? 0 : 1}>
                <For each={props.actions}>
                  {(action, index) => (
                    <text fg={index() === props.selected ? colors.blackSuit : colors.ink}
                      bg={index() === props.selected ? colors.gold : colors.back} attributes={TextAttributes.BOLD}>
                      {` ${actionLabel(action)} `}
                    </text>
                  )}
                </For>
              </box>
              <text height={1} fg={colors.muted} wrapMode="none" truncate>{actionHelp()}</text>
              <text height={1} fg={props.notice ? colors.error : colors.muted} wrapMode="none" truncate>{props.notice ?? props.latest}</text>
            </Match>
          </Switch>
          <text height={1} fg={colors.ink} wrapMode="none">{investment()}</text>
          <text height={1} fg={colors.muted} wrapMode="none" truncate>
            {props.menu === "actions" ? `←/→ Select · Enter OK${wager() ? " · Tab Custom" : ""}`
              : props.menu === "presets" ? "←/→ or # · Enter OK · Esc Back"
              : props.menu === "custom" ? "Enter OK · Tab Sizes · Esc Back" : "Enter All-in · Esc Cancel"}
          </text>
        </Match>
        <Match when={true}>
          <Show when={props.waiting} fallback={
            <text height={1} fg={colors.gold} wrapMode="none" truncate attributes={TextAttributes.BOLD}>{props.status || help()}</text>
          }>
            {(wait) => (
              <box flexDirection="row" height={1} gap={1}>
                <text fg={colors.gold} attributes={TextAttributes.BOLD} flexShrink={1} minWidth={0} wrapMode="none" truncate>
                  {seatName(props.state.seats, wait().seatId)}
                </text>
                <text fg={colors.gold} flexShrink={0}>
                  {`· Thinking… ${(Math.floor(wait().elapsedMs / 100) / 10).toFixed(1)}s / ${wait().timeoutMs / 1000}s${props.state.viewpoint.kind === "spectator" ? ` · #${wait().requestId}` : ""}`}
                </text>
              </box>
            )}
          </Show>
          <text height={1} fg={colors.muted} wrapMode="none" truncate>{props.status ? help() : ""}</text>
          <text height={1} fg={colors.muted} wrapMode="none" truncate>{props.latest}</text>
          <text height={1} fg={colors.muted} wrapMode="none" truncate>
            {props.state.phase !== "match-ended" && props.state.playback !== "manual"
              ? props.state.playback === "paused" ? `Paused · P Resume${props.state.batch ? "" : " · S Step"}`
                : props.state.playback === "stepping" ? "Single step · P Pause" : "Auto · P Pause"
              : ""}
          </text>
        </Match>
      </Switch>
      <Show when={!props.state.confirmLobby && !props.potOpen && props.state.phase !== "human-eliminated" && props.menu !== "custom" && props.menu !== "all-in"}>
        <text height={1} fg={colors.muted} wrapMode="none" truncate>
          {footer()}
        </text>
      </Show>
    </box>
  )
}

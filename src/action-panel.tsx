import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { For, Match, Show, Switch, createMemo } from "solid-js"
import type { DecisionWait, GameState } from "./game/controller"
import type { LegalAction } from "./holdem/engine"
import { actionKeys, type ActionMenu } from "./player-input"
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
  settled?: { stack: number; net: number }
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
    if (props.state.phase === "match-ended") return props.state.seats.length > 2 ? "T Report · Enter Lobby · D Last pots" : "Enter Lobby"
    if (props.state.batch) return "Enter / Space Skip"
    if (props.state.playback === "manual" && props.state.phase === "between-hands") return "Enter Next hand"
    return ""
  }
  const selected = () => props.actions[props.selected]
  const hint = () => {
    const action = selected()
    if (!action) return ""
    switch (action.type) {
      case "fold": return "Give up this hand"
      case "check": return "Stay in for free"
      case "bet":
      case "raise": return `Choose size · ${chips(action.minTo)}–${chips(action.maxTo)}`
      case "all-in": return "Confirmation required"
      case "call": return "Match the current bet"
    }
  }
  const footer = () => {
    const inspecting = props.state.viewpoint.kind === "spectator" ? "I Inspect · " : ""
    if (props.compact && !props.result) {
      const pots = props.state.seats.length > 2 ? "D Pots  " : ""
      const inspect = inspecting ? "I AI  " : ""
      const log = props.viewingHistory ? "" : "H Log  "
      const rec = props.state.recording?.status === "error" ? "REC!  " : ""
      return `${rec}${inspect}${pots}${log}M ${props.animationLabel}  B Lobby`
    }
    if (props.result) return `T Report · Enter Lobby · ${inspecting}${recording()}`
    const log = props.viewingHistory ? "" : "H Log · "
    const pots = props.state.seats.length > 2 ? "D Pots · " : ""
    const exit = props.menu === "actions" && !props.viewingHistory ? " · Esc Exit" : ""
    return `${inspecting}${recording()} · ${pots}${log}M ${props.animationLabel} · B Lobby${exit}`
  }
  const dimensions = useTerminalDimensions()
  // The table and panel each reserve one column on either side.
  const available = () => dimensions().width - 4
  const investment = createMemo(() => {
    if (!props.investment) return ""
    const add = `Add ${chips(props.investment.add)}`
    const total = `Total ${chips(props.investment.to)}`
    const line = `${add} · ${total}`
    return Bun.stringWidth(line) <= available() ? line : `${add}\n${total}`
  })
  const splitAmount = () => investment().includes("\n")
  const presetRows = createMemo(() => {
    const rows: { key: string; text: string }[][] = []
    let used = 0
    for (const preset of props.presets) {
      const text = `${preset.key} ${preset.label}${preset.add === null ? "" : ` +${chips(preset.add)}`}`
      const width = Bun.stringWidth(text)
      if (!rows.length || used + width > available()) {
        rows.push([])
        used = 0
      }
      rows.at(-1)!.push({ key: preset.key, text })
      used += width + 1
    }
    // Preserve the confirmation and navigation lines even for 16-digit stacks.
    const selectedRow = rows.findIndex(row => row.some(item => item.key === props.presetKey))
    const start = Math.max(0, Math.min(rows.length - 3, selectedRow - 1))
    return rows.slice(start, start + 3)
  })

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
        <Match when={props.settled}>
          {summary => <>
            <box height={1} flexDirection="row" gap={2}>
              <text fg={colors.ink} attributes={TextAttributes.BOLD}>{`HAND ${props.state.completedHands}`}</text>
              <text fg={summary().net > 0 ? colors.mint : summary().net < 0 ? colors.error : colors.muted}>
                {signedChips(summary().net)}
              </text>
              <text fg={colors.ink}>{`Stack ${chips(summary().stack)}`}</text>
            </box>
            <text fg={colors.muted} height={1} wrapMode="none" truncate>{props.latest}</text>
            <text marginTop={1} marginBottom={1} alignSelf="flex-start" fg={colors.blackSuit} bg={colors.gold}
              attributes={TextAttributes.BOLD}>{" Enter  Next hand "}</text>
          </>}
        </Match>
        <Match when={props.actions.length}>
          <Switch>
            <Match when={props.menu === "presets"}>
              <Show when={presetRows().length < 3}>
                <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD}>
                  {`${title(wager()!.type)} size · ${wager()!.minTo}–${wager()!.maxTo} total`}
                </text>
              </Show>
              <For each={presetRows()}>{row =>
                <box flexDirection="row" height={1} gap={1}>
                  <For each={row}>{item =>
                    <text flexShrink={0} fg={item.key === props.presetKey ? colors.blackSuit : colors.ink}
                      bg={item.key === props.presetKey ? colors.gold : colors.back} wrapMode="none">{item.text}</text>
                  }</For>
                </box>
              }</For>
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
              <box flexDirection="row" height={1} gap={1}>
                <text fg={colors.mint} attributes={TextAttributes.BOLD}>YOUR TURN</text>
                <text fg={colors.muted} wrapMode="none" truncate>{`· ${hint()}`}</text>
              </box>
              <box flexDirection="row" height={1} gap={1}>
                <For each={props.actions}>
                  {(action, index) => {
                    const active = () => index() === props.selected
                    const padding = () => props.compact ? "" : "  "
                    return <text fg={active() ? colors.blackSuit : colors.ink}
                      bg={active() ? colors.gold : colors.back} attributes={TextAttributes.BOLD}>
                      {`${padding()}${actionKeys[action.type].toUpperCase()} ${actionLabel(action)}${padding()}`}
                    </text>
                  }}
                </For>
              </box>
              <text height={1} fg={props.notice ? colors.error : colors.muted} wrapMode="none" truncate>{props.notice ?? props.latest}</text>
            </Match>
          </Switch>
          <text height={splitAmount() ? 2 : 1} flexShrink={0} fg={colors.gold} wrapMode="none">{investment()}</text>
          <text height={1} fg={colors.muted} wrapMode="none" truncate>
            {props.menu === "actions" ? `←/→ Select · Enter OK${wager() ? " · Tab Custom" : ""}`
              : props.menu === "presets" ? "←/→ or # · Enter OK · Esc Back"
              : props.menu === "custom" ? "Enter OK · Tab Sizes · Esc Back" : "Enter All-in · Esc Cancel"}
          </text>
        </Match>
        <Match when={true}>
          <Show when={props.waiting} fallback={
            <text height={1} fg={colors.gold} wrapMode="none" truncate attributes={TextAttributes.BOLD}>{props.status || help() || (props.state.phase === "between-hands" ? "Hand complete" : "")}</text>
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
      <Show when={!props.state.confirmLobby && !props.potOpen && props.state.phase !== "human-eliminated" && props.menu !== "custom" && props.menu !== "all-in" && !splitAmount()}>
        <text height={1} fg={colors.muted} wrapMode="none" truncate>
          {footer()}
        </text>
      </Show>
    </box>
  )
}

import { For, Show } from "solid-js"
import type { GameState } from "./game/controller"
import type { LegalAction } from "./holdem/engine"
import { actionLabel, colors, title } from "./table-theme"

export function ActionPanel(props: {
  state: GameState
  actions: readonly LegalAction[]
  selected: number
  amount: string
  editing: boolean
  onAmount: (value: string) => void
  notice: string | null
  status: string
  latest: string
  result: string
  wide: boolean
  compact: boolean
  viewingHistory: boolean
  animationEnabled: boolean
}) {
  const wager = () => props.actions.find(option => "minTo" in option)
  const showActions = () => !props.viewingHistory && props.actions.length > 0
  const help = () => {
    if (props.state.phase === "match-ended") {
      const { completedHands, endReason } = props.state
      return `Enter Lobby · ${completedHands} ${completedHands === 1 ? "hand" : "hands"} · ${endReason === "bust" ? "Bust" : "Hand limit"}`
    }
    if (props.state.batch) return "Enter Skip animation"
    if (props.state.playback === "manual" && props.state.phase === "between-hands") return "Enter Next hand"
    return ""
  }

  return (
    <box height={5} flexShrink={0} paddingX={1} backgroundColor={colors.panel}>
      <Show when={!props.state.confirmLobby} fallback={
        <>
          <text fg={colors.gold}>Leave this match for the lobby?</text>
          <text fg={colors.muted}>Enter Confirm · Esc Cancel</text>
        </>
      }>
        <Show when={showActions()} fallback={
          <box height={2}>
            <text fg={colors.gold} truncate>{props.viewingHistory ? "History · H / Esc Close" : props.status}</text>
            <text fg={colors.muted} truncate>{props.viewingHistory ? "PgUp/PgDn Scroll" : help()}</text>
          </box>
        }>
          <box flexDirection="row" height={1} gap={props.compact ? 0 : 1}>
            <For each={props.actions}>
              {(action, index) => <text fg={index() === props.selected ? colors.blackSuit : colors.ink} bg={index() === props.selected ? colors.gold : colors.back}>{` ${actionLabel(action)} `}</text>}
            </For>
          </box>
          <box flexDirection="row" height={1} gap={1}>
            <Show when={wager()}>
              {(range) => <>
                <text fg={colors.muted}>{`${title(range().type)} to`}</text>
                <input width={7} value={props.amount} focused={props.editing && props.state.phase === "player"}
                  backgroundColor={colors.empty} focusedBackgroundColor={colors.face}
                  textColor={colors.ink} focusedTextColor={colors.blackSuit} onInput={props.onAmount} />
                <text fg={colors.muted}>{`${range().minTo}–${range().maxTo}`}</text>
              </>}
            </Show>
          </box>
        </Show>
        <text fg={props.notice ? colors.error : colors.muted} truncate>{props.viewingHistory ? "" : props.notice ?? props.latest}</text>
        <text fg={colors.muted} truncate>
          {props.viewingHistory ? "" : showActions() ? "←/→ Select · Tab Amount · Enter OK"
            : props.state.phase === "match-ended" ? props.result : props.state.playback !== "manual"
              ? props.state.playback === "paused" ? "Paused · P Resume · S Step" : props.state.playback === "stepping" ? "Single step · P Pause" : "Auto · P Pause" : ""}
        </text>
        <text fg={colors.muted} truncate>{`${props.wide ? "" : "H Log · "}M FX ${props.animationEnabled ? "on" : "off"} · B Lobby · Esc Exit`}</text>
      </Show>
    </box>
  )
}

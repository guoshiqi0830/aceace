import { TextAttributes } from "@opentui/core"
import { For } from "solid-js"
import type { DecisionRecord, SeatLabel } from "./game/controller"
import { decisionForAction } from "./game/presentation"
import type { PublicAction } from "./game/views"
import { colors, seatName, title, visibleActionLabel } from "./table-theme"

export function HistoryPanel(props: {
  history: readonly PublicAction[]
  decisions: readonly DecisionRecord[]
  seats: readonly SeatLabel[]
  rows: number
  offset: number
}) {
  const end = () => Math.max(0, props.history.length - props.offset)
  const start = () => Math.max(0, end() - props.rows)
  const failure = (entry: PublicAction) => decisionForAction(entry, props.decisions)?.source === "fallback"
  const action = (entry: PublicAction) => {
    const street = entry.street === "preflop" ? "Pre" : title(entry.street)
    return `${failure(entry) ? "! " : ""}${street} · ${visibleActionLabel(entry)}`
  }
  return (
    <box width="100%" height="100%" paddingX={1} paddingY={1} overflow="hidden" backgroundColor={colors.panel}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={colors.mint} attributes={TextAttributes.BOLD}>HAND LOG</text>
        <text fg={colors.dim}>{props.offset ? "↑ Earlier" : "↓ Latest"}</text>
      </box>
      <text fg={colors.dim} wrapMode="none" marginBottom={1}>
        {props.history.length ? `PgUp/PgDn · ${start() + 1}–${end()}/${props.history.length}` : "Waiting for first action…"}
      </text>
      <For each={props.history.slice(start(), end())}>
        {(entry, index) => (
          <box flexDirection="row" height={1} gap={1}>
            <text fg={colors.gold}>{start() + index() === props.history.length - 1 ? "›" : " "}</text>
            <text fg={failure(entry) ? colors.error : colors.ink} flexShrink={0} wrapMode="none">{action(entry)}</text>
            <text fg={colors.muted} flexShrink={1} minWidth={0} wrapMode="none" truncate>
              {`· ${seatName(props.seats, entry.seatId)}`}
            </text>
          </box>
        )}
      </For>
    </box>
  )
}

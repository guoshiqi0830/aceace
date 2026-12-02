import { TextAttributes } from "@opentui/core"
import { For } from "solid-js"
import type { DecisionRecord, SeatLabel } from "./game/controller"
import type { PublicAction } from "./game/views"
import { colors, seatName, title } from "./table-theme"

export function HistoryPanel(props: {
  history: readonly PublicAction[]
  decisions: readonly DecisionRecord[]
  seats: readonly SeatLabel[]
  status: string
  rows: number
  offset: number
}) {
  const end = () => Math.max(0, props.history.length - props.offset)
  const start = () => Math.max(0, end() - props.rows)
  const failure = (entry: PublicAction) => props.decisions.some(record => record.source === "fallback"
    && record.handId === entry.handId && record.actionVersion === entry.actionVersion && record.seatId === entry.seatId)
  const line = (entry: PublicAction) => {
    const { action, seatId, street, amount } = entry
    const label = "to" in action ? `${action.type} ${action.to}` : action.type === "call" ? `call ${amount}` : action.type
    const seat = props.seats.findIndex(player => player.seatId === seatId) + 1
    return `${failure(entry) ? "! " : ""}${street === "preflop" ? "Pre" : title(street)} · #${seat} ${label} · ${seatName(props.seats, seatId)}`
  }
  return (
    <box border borderColor={colors.border} width="100%" height="100%" paddingX={1} backgroundColor={colors.panel}>
      <text fg={colors.gold} attributes={TextAttributes.BOLD}>ACTION HISTORY</text>
      <text fg={colors.muted} truncate>{props.status}</text>
      <text fg={colors.muted} truncate>{`PgUp/PgDn · ${props.history.length ? start() + 1 : 0}–${end()}/${props.history.length}`}</text>
      <For each={props.history.slice(start(), end())}>
        {(entry) => <text fg={failure(entry) ? colors.error : colors.muted} truncate>{line(entry)}</text>}
      </For>
    </box>
  )
}

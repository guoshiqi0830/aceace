import { TextAttributes } from "@opentui/core"
import { Show } from "solid-js"
import { Card } from "./card"
import type { DecisionRecord } from "./game/controller"
import { decisionForAction } from "./game/presentation"
import type { TablePlayer, TableView } from "./game/views"
import type { HandResult } from "./holdem/engine"
import { animatedHoleCard, type MotionFrame } from "./table-animation"
import type { SeatAnchors } from "./table-replay"
import { chips, colors, handRank, signedChips, visibleActionLabel } from "./table-theme"

export function Seat(props: {
  player: TablePlayer
  name: string
  view: TableView
  hand: NonNullable<TableView["hand"]>
  compact: boolean
  lower?: boolean
  featured?: boolean
  delta?: number
  result?: HandResult | null
  motion: MotionFrame | null
  anchors: SeatAnchors
  decisions: readonly DecisionRecord[]
}) {
  const acting = () => props.player.seatId === props.hand.actingSeat
  const won = () => props.result?.winners.includes(props.player.seatId)
  const position = () => props.player.seatId === props.hand.dealerSeat ? "D/SB" : "BB"
  const lastAction = () => props.view.history.findLast(entry => entry.seatId === props.player.seatId)
  const lastDecision = () => {
    const entry = lastAction()
    return entry ? decisionForAction(entry, props.decisions) : undefined
  }
  const stateLabel = () => won() ? (props.result!.winners.length === 1 ? "WINNER" : "SPLIT")
    : lastAction()?.action.type === "fold" ? "FOLDED" : !props.hand.result && (props.player.stack === 0 || lastAction()?.stack === 0)
      ? "ALL-IN" : acting() ? "TO ACT" : ""
  const handValue = () => {
    const result = props.result
    return result?.reason === "showdown" ? result.hands.find(({ seatId }) => seatId === props.player.seatId)?.value : undefined
  }

  const card = (slot: number) => animatedHoleCard(props.motion, props.player.seatId, slot, props.player.cards[slot])
  const highlight = (slot: number) => won() && handValue()?.cards.includes(card(slot).card!)

  return (
    <box alignItems="center" flexDirection={props.lower ? "column-reverse" : "column"} gap={props.compact ? 0 : 1}>
      <box alignItems="center">
        <box flexDirection="row" gap={1} alignItems="center">
          <text fg={acting() || won() ? colors.gold : colors.ink} attributes={TextAttributes.BOLD}
            maxWidth={props.compact ? 17 : 28} height={1} wrapMode="none" truncate>
            {props.name}
          </text>
          <text fg={colors.muted} bg={colors.empty}>{` ${position()} `}</text>
          <Show when={stateLabel()}>
            <text fg={acting() || won() ? colors.blackSuit : colors.muted}
              bg={acting() || won() ? colors.gold : colors.panel}>{` ${stateLabel()} `}</text>
          </Show>
        </box>
        <box flexDirection="row" gap={1} ref={box => {
          props.anchors.chips = box
          props.anchors.lower = props.lower === true
        }}>
          <text fg={colors.ink}>{chips(props.player.stack)}</text>
          <Show when={handValue()} fallback={
            <>
              <Show when={!props.hand.result && props.player.streetContribution > 0}>
                <text fg={colors.muted}>{`· ${chips(props.player.streetContribution)} in`}</text>
              </Show>
              <Show when={lastAction()}>
                {(entry) => <text fg={lastDecision()?.source === "fallback" ? colors.error : colors.muted}>
                  {`· ${lastDecision()?.source === "fallback" ? "! " : ""}${visibleActionLabel(entry())}`}
                </text>}
              </Show>
            </>
          }>
            {(value) => <text fg={won() ? colors.gold : colors.muted}>{`· ${handRank(value().category)}`}</text>}
          </Show>
          <Show when={props.delta === undefined ? undefined : { value: props.delta }}>
            {(delta) => <text fg={delta().value > 0 ? colors.gold : colors.muted}>{`(${signedChips(delta().value)})`}</text>}
          </Show>
        </box>
      </box>
      <box flexDirection="row" gap={1}>
        <Card compact={props.compact} featured={props.featured} card={card(0).card} flip={card(0).flip} highlight={highlight(0)} anchor={box => { props.anchors.cards[0] = box }} />
        <Card compact={props.compact} featured={props.featured} card={card(1).card} flip={card(1).flip} highlight={highlight(1)} anchor={box => { props.anchors.cards[1] = box }} />
      </box>
    </box>
  )
}

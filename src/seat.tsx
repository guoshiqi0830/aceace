import { TextAttributes } from "@opentui/core"
import { Show } from "solid-js"
import { Card } from "./card"
import type { DecisionRecord } from "./game/controller"
import { decisionForAction } from "./game/presentation"
import type { TablePlayer, TableView } from "./game/views"
import type { HandOutcome } from "./holdem/engine"
import { actionFeedback, animatedHoleCard, animatedStack, isAllIn, type MotionFrame } from "./table-animation"
import type { SeatAnchors } from "./table-replay"
import { chips, colors, handRank, seatAction, signedChips, visibleActionLabel } from "./table-theme"

export function Seat(props: {
  player: TablePlayer
  name: string
  view: TableView
  hand: NonNullable<TableView["hand"]>
  compact: boolean
  lower?: boolean
  featured?: boolean
  delta?: number
  result?: HandOutcome | null
  motion: MotionFrame | null
  anchors: SeatAnchors
  decisions: readonly DecisionRecord[]
}) {
  const acting = () => props.player.seatId === props.hand.actingSeat
  const won = () => props.result?.winners.includes(props.player.seatId)
  const flash = () => actionFeedback(props.motion, props.player.seatId)
  const win = () => {
    const effect = props.motion?.effect
    return effect?.kind === "award" && effect.win?.seatId === props.player.seatId ? effect.win : undefined
  }
  const folding = () => flash()?.action.type === "fold"
  const dimCards = () => folding() && (props.motion?.progress ?? 0) >= 0.2
  const flashLabel = () => {
    const entry = flash()
    if (!entry) return
    const fallback = decisionForAction(entry, props.decisions)?.source === "fallback"
    const label = isAllIn(entry) ? `ALL-IN ${signedChips(entry.amount)}` : visibleActionLabel(entry).toUpperCase()
    return fallback ? `! ${label}` : label
  }
  const flashFill = () => {
    const entry = flash()
    if (win() && win()?.level !== "Small Win" || entry && (isAllIn(entry) || entry.action.type === "raise")) return colors.gold
    if (entry?.action.type === "bet") return "#DFA760"
    if (entry?.action.type === "call") return colors.back
    if (entry?.action.type === "check" || win()) return colors.empty
    return folding() ? colors.panel : undefined
  }
  const position = () => props.player.seatId === props.hand.dealerSeat ? "D/SB" : "BB"
  const lastAction = () => seatAction(props.view.history, props.player.seatId, props.hand.street)
  const lastDecision = () => {
    const entry = lastAction()
    return entry ? decisionForAction(entry, props.decisions) : undefined
  }
  const stateLabel = () => won() ? (props.result!.winners.length === 1 ? "WINNER" : "SPLIT")
    : lastAction()?.action.type === "fold" ? "FOLDED" : !props.hand.result && (props.player.stack === 0 || lastAction()?.stack === 0)
      ? "ALL-IN" : acting() ? "TO ACT" : ""
  const badge = () => {
    const reward = win()
    return reward ? `${reward.level.toUpperCase()} ${signedChips(reward.net)}` : flashLabel() ?? stateLabel()
  }
  const handValue = () => {
    const result = props.result
    return result?.reason === "showdown" ? result.hands.find(({ seatId }) => seatId === props.player.seatId)?.value : undefined
  }

  const card = (slot: number) => animatedHoleCard(props.motion, props.player.seatId, slot, props.player.cards[slot])
  const highlight = (slot: number) => won() && handValue()?.cards.includes(card(slot).card!)

  return (
    <box alignItems="center" flexDirection={props.lower ? "column-reverse" : "column"} gap={props.compact ? 0 : 1}>
      <box alignItems="center">
        <box flexDirection="row" gap={1} alignItems="center" ref={box => { props.anchors.label = box }}>
          <text fg={folding() ? colors.dim : acting() || won() || win() || flash() ? colors.gold : colors.ink} attributes={TextAttributes.BOLD}
            maxWidth={props.compact ? badge().length > 9 ? 11 : 17 : 28} height={1} wrapMode="none" truncate>
            {props.name}
          </text>
          <text fg={colors.muted} bg={colors.empty}>{` ${position()} `}</text>
          <Show when={badge()}>
            <text fg={flashFill() === colors.gold || flashFill() === "#DFA760" || !flashFill() && (acting() || won()) ? colors.blackSuit : colors.ink}
              bg={flashFill() ?? (acting() || won() ? colors.gold : colors.panel)}>{` ${badge()} `}</text>
          </Show>
        </box>
        <box flexDirection="row" gap={1} ref={box => {
          props.anchors.chips = box
          props.anchors.lower = props.lower === true
        }}>
          <text fg={win() || flash() && !folding() ? colors.gold : colors.ink}>{chips(animatedStack(props.motion, props.player))}</text>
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
        <Card compact={props.compact} featured={props.featured} card={card(0).card} flip={card(0).flip} highlight={highlight(0)} dim={dimCards()} anchor={box => { props.anchors.cards[0] = box }} />
        <Card compact={props.compact} featured={props.featured} card={card(1).card} flip={card(1).flip} highlight={highlight(1)} dim={dimCards()} anchor={box => { props.anchors.cards[1] = box }} />
      </box>
    </box>
  )
}

import { TextAttributes } from "@opentui/core"
import { Show } from "solid-js"
import { Card } from "./card"
import type { DecisionRecord, SeatLabel } from "./game/controller"
import { decisionForAction } from "./game/presentation"
import type { TablePlayer, TableView } from "./game/views"
import type { HandOutcome } from "./holdem/engine"
import { actionFeedback, animatedHoleCard, animatedStack, isAllIn, type MotionFrame } from "./table-animation"
import type { SeatAnchors } from "./table-replay"
import { accents, avatarGlyph } from "./player-identity"
import { chips, colors, handRank, seatAction, signedChips, visibleActionLabel } from "./table-theme"

export function Seat(props: {
  player: TablePlayer
  name: string
  view: TableView
  hand: NonNullable<TableView["hand"]>
  compact: boolean
  tall: boolean
  arena?: boolean
  thinking?: boolean
  identity?: SeatLabel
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
    return effect?.kind === "award" ? effect.wins.find(win => win.seatId === props.player.seatId) : undefined
  }
  const folding = () => flash()?.action.type === "fold"
  const dimCards = () => folded() || folding() && (props.motion?.progress ?? 0) >= 0.2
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
  const dealer = () => props.player.seatId === props.hand.dealerSeat
  const blind = () => {
    const { positions } = props.hand
    if (!positions) return dealer() ? "SB" : "BB"
    if (props.player.seatId === positions.smallBlindSeat) return "SB"
    if (props.player.seatId === positions.bigBlindSeat) return "BB"
  }
  const position = () => (
    <box flexDirection="row" gap={1} flexShrink={0} height={1} alignItems="center">
      <Show when={dealer()}>
        <text fg={colors.blackSuit} bg={colors.face} attributes={TextAttributes.BOLD}>
          {props.compact ? "D" : " DEALER "}
        </text>
      </Show>
      <Show when={blind()}>
        {role => <text fg={colors.blackSuit} bg={role() === "SB" ? colors.mint : colors.sky} attributes={TextAttributes.BOLD}>
          {props.compact ? role() : props.arena && dealer() ? ` ${role()} ` : role() === "SB" ? " SMALL BLIND " : " BIG BLIND "}
        </text>}
      </Show>
    </box>
  )
  const out = () => props.player.status === "eliminated"
  const folded = () => props.player.status === "folded"
  const avatar = () => avatarGlyph(props.identity?.avatarId ?? (props.featured ? "spade" : "bot"))
  const accent = () => props.identity?.accentColor ? accents[props.identity.accentColor].hex : colors.ink
  const lastAction = () => seatAction(props.view.history, props.player.seatId, props.hand.street)
  const lastDecision = () => {
    const entry = lastAction()
    return entry ? decisionForAction(entry, props.decisions) : undefined
  }
  const stateLabel = () => props.arena ? (
    out() ? "OUT" : folded() ? "FOLD" : props.player.status === "all-in" ? "ALL-IN"
      : props.thinking ? "THINKING" : acting() ? "TO ACT" : won() ? "PAID" : props.hand.result ? "" : "ACTIVE"
  ) : won() ? (props.result!.winners.length === 1 ? "WINNER" : "SPLIT")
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

  const identity = () => <text width={2} flexShrink={0} fg={folded() || out() ? colors.dim : accent()} wrapMode="none" truncate>{avatar()}</text>
  const holeCards = () => (
    <Show when={!out() || props.player.cards.length > 0}>
      <box flexDirection="row" gap={1} flexShrink={0}>
        <Card tall={props.tall} compact={props.compact} featured={props.featured} card={card(0).card} flip={card(0).flip} highlight={highlight(0)} dim={dimCards()} anchor={box => { props.anchors.cards[0] = box }} />
        <Card tall={props.tall} compact={props.compact} featured={props.featured} card={card(1).card} flip={card(1).flip} highlight={highlight(1)} dim={dimCards()} anchor={box => { props.anchors.cards[1] = box }} />
      </box>
    </Show>
  )
  const latest = () => {
    const action = lastAction()
    return action && action.action.type !== "fold" ? `${lastDecision()?.source === "fallback" ? "! " : ""}${visibleActionLabel(action)}` : ""
  }
  const compactStatus = () => {
    const current = badge()
    return current === "ACTIVE" ? latest() || current : current || latest()
  }
  const seatColor = () => folded() || out() ? colors.dim : acting() || won() || win() || flash() ? colors.gold : accent()

  if (props.arena) return (
    <Show when={props.compact} fallback={
      <box width="100%" alignItems="center" minWidth={0} height={props.tall ? 8 : 6}
        justifyContent="center" gap={0} backgroundColor={acting() ? colors.empty : undefined}
        flexDirection={props.lower ? "column-reverse" : "column"}>
        <box width="100%" alignItems="center" minWidth={0} ref={box => { props.anchors.label = box }}>
          <box flexDirection="row" alignItems="center" minWidth={0} maxWidth="100%">
            {identity()}
            <text fg={seatColor()} attributes={TextAttributes.BOLD} wrapMode="none" truncate minWidth={0}>
              {`${props.player.seatId} · ${props.name}`}
            </text>
          </box>
          <box flexDirection="row" gap={1} maxWidth="100%" ref={box => {
            props.anchors.chips = box; props.anchors.lower = props.lower === true
          }}>
            {position()}
            <text fg={out() ? colors.dim : colors.ink} minWidth={0} wrapMode="none" truncate>
              {`${chips(animatedStack(props.motion, props.player))}${props.delta !== undefined ? ` (${signedChips(props.delta)})` : props.player.streetContribution ? ` · ${chips(props.player.streetContribution)} in` : ""}`}
            </text>
          </box>
          <text height={1} maxWidth="100%" fg={seatColor()} wrapMode="none" truncate>
            {[badge(), handValue() ? handRank(handValue()!.category) : latest()].filter(Boolean).join(" · ")}
          </text>
        </box>
        {holeCards()}
      </box>
    }>
      <box width="100%" height={1} minWidth={0} paddingX={1} flexDirection="row" alignItems="center"
        backgroundColor={acting() ? colors.empty : undefined}>
        {identity()}
        <text flexGrow={1} flexBasis={12} minWidth={9} maxWidth={22} fg={seatColor()} wrapMode="none" truncate>{props.name}</text>
        <box width={5} flexShrink={0} alignItems="center">{position()}</box>
        <box flexGrow={1} flexBasis={8} minWidth={8} maxWidth={15} ref={box => {
          props.anchors.chips = box; props.anchors.lower = props.lower === true
        }}>
          <text fg={seatColor()} wrapMode="none" truncate>
            {`${chips(animatedStack(props.motion, props.player))}${props.delta !== undefined ? ` (${signedChips(props.delta)})` : props.player.streetContribution ? `/${chips(props.player.streetContribution)}` : ""}`}
          </text>
        </box>
        <box flexGrow={1} flexBasis={8} minWidth={6}>
          <box alignSelf="flex-start" maxWidth="100%" ref={box => { props.anchors.label = box }}>
            <text minWidth={0} maxWidth="100%" fg={seatColor()} wrapMode="none" truncate>
              {compactStatus()}
            </text>
          </box>
        </box>
        <box width={11} flexShrink={0}>{holeCards()}</box>
      </box>
    </Show>
  )

  return (
    <box alignItems="center" flexDirection={props.lower ? "column-reverse" : "column"} gap={props.compact ? 0 : 1}>
      <box alignItems="center">
        <box flexDirection="row" gap={1} maxWidth="100%" alignItems="center" ref={box => { props.anchors.label = box }}>
          {identity()}
          <text fg={folding() ? colors.dim : acting() || won() || win() || flash() ? colors.gold : accent()} attributes={TextAttributes.BOLD}
            maxWidth={props.compact ? badge().length > 9 ? 8 : 14 : 28} height={1} wrapMode="none" truncate>
            {props.name}
          </text>
          {position()}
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
      {holeCards()}
    </box>
  )
}

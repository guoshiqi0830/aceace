import { TextAttributes } from "@opentui/core"
import { For, Show } from "solid-js"
import { Card } from "./card"
import { Seat } from "./seat"
import type { DecisionRecord, SeatLabel } from "./game/controller"
import type { TablePlayer, TableView, Viewpoint } from "./game/views"
import type { Card as CardValue } from "./holdem/cards"
import type { TableAnchors } from "./table-replay"
import { animatedBoardCard, animatedPot, isAllIn, type MotionFrame } from "./table-animation"
import { seatIsFeatured } from "./table-layout"
import { chips, colors, seatName } from "./table-theme"

const slots = [0, 1, 2, 3, 4]

export function TableFelt(props: {
  view: TableView; seats: readonly SeatLabel[]; viewpoint: Viewpoint; compact: boolean
  motion: MotionFrame | null; anchors: TableAnchors; decisions: readonly DecisionRecord[]
  delta: (player: TablePlayer) => number | undefined
}) {
  const hand = () => props.view.hand
  const name = (seatId: string) => seatName(props.seats, seatId)
  const resultTitle = () => {
    const result = hand()?.result
    if (!result) return ""
    const winner = result.winners[0]
    return result.winners.length > 1 ? "Split pot"
      : seatIsFeatured(props.viewpoint, winner) ? "You win" : `${name(winner)} wins`
  }
  const displayedResult = () => {
    const effect = props.motion?.effect
    return hand()?.result ?? (effect?.kind === "award" && effect.result.reason === "showdown" ? effect.result : null)
  }
  function winningCard(card: CardValue | undefined) {
    const result = displayedResult()
    return card !== undefined && result?.reason === "showdown"
      && result.hands.some(({ seatId, value }) => result.winners.includes(seatId) && value.cards.includes(card))
  }
  const borderColor = () => {
    const effect = props.motion?.effect
    if (effect?.kind === "chips" && effect.feedback && effect.event.type === "action-taken" && isAllIn(effect.event)) return colors.gold
    return effect?.kind === "award" && effect.win?.level === "Huge Win" ? colors.gold : colors.border
  }
  const boardCard = (slot: number) => animatedBoardCard(props.motion, slot, hand()?.board[slot])
  const player = (index: number) => props.view.players[index]
  const seat = (index: number, lower: boolean, current: () => NonNullable<TableView["hand"]>) =>
    <Seat player={player(index)} name={name(player(index).seatId)} view={props.view} hand={current()}
      featured={seatIsFeatured(props.viewpoint, player(index).seatId)} delta={props.delta(player(index))}
      compact={props.compact} lower={lower} result={displayedResult()} motion={props.motion}
      anchors={props.anchors.seats.get(player(index).seatId)!} decisions={props.decisions} />

  return <box flexGrow={1} minWidth={0} border borderStyle="rounded" borderColor={borderColor()}
    alignItems="center" justifyContent="space-around" backgroundColor={colors.felt}>
    <Show when={hand()} fallback={
      <text fg={colors.muted} wrapMode="word">{props.view.players.map(player => `${name(player.seatId)} · ${chips(player.stack)}`).join("\n")}</text>
    }>
      {current => <>
        {seat(1, false, current)}
        <box alignItems="center" width="100%" gap={props.compact ? 0 : 1}>
          <box flexDirection="row" alignItems="center" gap={1}>
            <box ref={box => { props.anchors.deck = box }}><text fg={colors.dim}>▰</text></box>
            <text fg={colors.muted}>
              {current().result ? (current().result?.reason === "showdown" ? "SHOWDOWN" : "BY FOLD") : current().street.toUpperCase()}
            </text>
            <box ref={box => { props.anchors.pot = box }}>
              <text fg={colors.gold} bg={colors.panel} attributes={TextAttributes.BOLD}>
                {` ● ${current().result ? `${chips(current().result!.pot)} AWARDED` : `POT ${chips(animatedPot(props.motion, current().pot))}`} `}
              </text>
            </box>
          </box>
          <box flexDirection="row" gap={props.compact ? 1 : 2}>
            <For each={slots}>
              {slot => <Card compact={props.compact} card={boardCard(slot).card} flip={boardCard(slot).flip}
                highlight={winningCard(current().board[slot])} anchor={box => { props.anchors.board[slot] = box }} />}
            </For>
          </box>
          <Show when={resultTitle()}>
            {heading => <text fg={colors.gold} maxWidth="90%" height={1} wrapMode="none" truncate
              attributes={TextAttributes.BOLD}>{`Hand result · ${heading()}`}</text>}
          </Show>
        </box>
        {seat(0, true, current)}
      </>}
    </Show>
    <table-motion position="absolute" width="100%" height="100%" zIndex={1} frame={props.motion} anchors={props.anchors} />
  </box>
}

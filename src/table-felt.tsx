import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { For, Show, createMemo } from "solid-js"
import { Card } from "./card"
import { Seat } from "./seat"
import type { DecisionRecord, SeatLabel } from "./game/controller"
import type { TablePlayer, TableView, Viewpoint } from "./game/views"
import type { Card as CardValue } from "./holdem/cards"
import type { TableAnchors } from "./table-replay"
import { animatedBoardCard, animatedPot, awardWave, isAllIn, type MotionFrame } from "./table-animation"
import { arenaSeating, seatIsFeatured } from "./table-layout"
import { chips, colors, seatName } from "./table-theme"

const streets = ["preflop", "flop", "turn", "river"] as const
const slots = [0, 1, 2, 3, 4]

export function TableFelt(props: {
  view: TableView; seats: readonly SeatLabel[]; viewpoint: Viewpoint; compact: boolean
  motion: MotionFrame | null; anchors: TableAnchors; decisions: readonly DecisionRecord[]
  delta: (player: TablePlayer) => number | undefined
  thinkingSeat?: string
}) {
  const dimensions = useTerminalDimensions()
  const arena = () => props.view.players.length > 2
  const tall = () => !props.compact && dimensions().height >= (arena() ? 37 : 36)
  const hand = () => props.view.hand
  const name = (seatId: string) => seatName(props.seats, seatId)
  const resultTitle = () => {
    const result = hand()?.result
    if (!result) return ""
    if (arena()) return result.pots?.length === 1 ? "Main pot awarded" : `${result.pots?.length ?? 0} pots awarded`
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
    return effect?.kind === "award" && effect.wins.some(win => win.level === "Huge Win") ? colors.gold : colors.border
  }
  const boardCard = (slot: number) => animatedBoardCard(props.motion, slot, hand()?.board[slot])
  const player = (index: number) => props.view.players[index]
  const seat = (index: number, lower: boolean, current: () => NonNullable<TableView["hand"]>) =>
    <Seat player={player(index)} name={name(player(index).seatId)} view={props.view} hand={current()}
      arena={arena()} identity={props.seats.find(label => label.seatId === player(index).seatId)}
      thinking={props.thinkingSeat === player(index).seatId}
      featured={seatIsFeatured(props.viewpoint, player(index).seatId)} delta={props.delta(player(index))}
      compact={props.compact} tall={tall()} lower={lower} result={displayedResult()} motion={props.motion}
      anchors={props.anchors.seats.get(player(index).seatId)!} decisions={props.decisions} />
  const rows = createMemo(() => arenaSeating(props.view.players.length))
  const compactOrder = createMemo(() => {
    const seats = props.view.players.map((_, index) => index)
    return props.seats[0]?.type === "human" ? [...seats.slice(1), 0] : seats
  })
  const arenaRow = (indices: readonly (number | null)[], lower: boolean, current: () => NonNullable<TableView["hand"]>) =>
    <box width="100%" flexDirection="row" justifyContent="space-around" paddingX={1}>
      <For each={indices}>{index =>
        <box width="32%" minWidth={0}>{index !== null ? seat(index, lower, current) : null}</box>
      }</For>
    </box>

  return <box flexGrow={1} minWidth={0} border borderStyle="rounded" borderColor={borderColor()}
    alignItems="center" justifyContent="space-around" backgroundColor={colors.felt}>
    <Show when={hand()} fallback={
      <text fg={colors.muted} wrapMode="word">{props.view.players.map(player => `${name(player.seatId)} · ${chips(player.stack)}`).join("\n")}</text>
    }>
      {current => <>
        <Show when={arena()} fallback={seat(1, false, current)}>
          <Show when={!props.compact} fallback={
            <box width="100%">
              <For each={compactOrder()}>{index => seat(index, index === 0, current)}</For>
            </box>
          }>{arenaRow(rows()![0], false, current)}</Show>
        </Show>
        <box alignItems="center" width="100%" gap={props.compact || (arena() && dimensions().height < 31) ? 0 : 1}>
          <box flexDirection="row" alignItems="center" gap={1}>
            <box ref={box => { props.anchors.deck = box }}><text fg={colors.dim}>▰</text></box>
            <Show when={!props.compact && !current().result} fallback={
              <text fg={colors.mint}>
                {current().result ? (current().result?.reason === "showdown" ? "SHOWDOWN" : "BY FOLD") : current().street.toUpperCase()}
              </text>
            }>
              <For each={streets}>{street =>
                <text fg={current().street === street ? colors.mint : colors.dim}
                  attributes={current().street === street ? TextAttributes.BOLD : TextAttributes.NONE}>
                  {current().street === street ? street.toUpperCase() : street}
                </text>
              }</For>
            </Show>
            <box ref={box => { props.anchors.pot = box }}>
              <text fg={colors.blackSuit} bg={colors.gold} attributes={TextAttributes.BOLD}>
                {` ● ${current().result ? `${chips(current().result!.pot)} AWARDED` : `${arena() ? "TOTAL " : ""}POT ${chips(animatedPot(props.motion, current().pot))}`} `}
              </text>
            </box>
          </box>
          <box flexDirection="row" gap={props.compact ? 1 : 2}>
            <For each={slots}>
              {slot => <Card compact={props.compact} tall={tall()} card={boardCard(slot).card} flip={boardCard(slot).flip}
                highlight={winningCard(current().board[slot])} anchor={box => { props.anchors.board[slot] = box }} />}
            </For>
          </box>
          <Show when={arena() && !current().result && current().layers &&
            (current().layers!.matched.length > 1 || current().layers!.unmatched.length > 0)}>
            <text fg={colors.muted} maxWidth="96%" height={1} wrapMode="none" truncate>
              {`Matched ${current().layers!.matched.map(layer => chips(layer.amount)).join(" / ") || "·"}${current().layers!.unmatched.length ? ` · Unmatched ${current().layers!.unmatched.map(layer => chips(layer.amount)).join(" / ")}` : ""}`}
            </text>
          </Show>
          <Show when={arena() && (current().result?.pots ?? (props.motion?.effect.kind === "award" ? props.motion.effect.result.pots : undefined))}>
            {pots => <text fg={colors.gold} height={1} maxWidth="96%" wrapMode="none" truncate>
              {props.motion?.effect.kind === "award"
                ? (() => {
                  const wave = awardWave(props.motion!)!
                  return `${wave.index === 0 ? "Main pot" : `Side pot ${wave.index}`} · ${wave.awards.map(row => `${row.seatId} +${chips(row.amount)}`).join(" / ")}`
                })()
                : pots().map((pot, index) => `${index === 0 ? "Main" : `Side ${index}`} ${chips(pot.amount)} → ${pot.winners.join("/")}`).join(" · ")}
            </text>}
          </Show>
          <Show when={resultTitle()}>
            {heading => <text fg={colors.gold} maxWidth="90%" height={1} wrapMode="none" truncate
              attributes={TextAttributes.BOLD}>{`Hand result · ${heading()}`}</text>}
          </Show>
        </box>
        <Show when={arena()} fallback={seat(0, true, current)}>
          <Show when={!props.compact}>{arenaRow(rows()![1], true, current)}</Show>
        </Show>
      </>}
    </Show>
    <table-motion position="absolute" width="100%" height="100%" zIndex={1} frame={props.motion} anchors={props.anchors} />
  </box>
}

import { CliRenderEvents, TextAttributes, type CliRendererFrameEvent } from "@opentui/core"
import { onResize, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js"
import { ActionPanel } from "./action-panel"
import { HistoryPanel } from "./history-panel"
import type { Card as CardValue } from "./holdem/cards"
import type { ActionInput, SeatId } from "./holdem/engine"
import type { BatchIdentity, GameController } from "./game/controller"
import { latestVisibleDecision, TablePresentation } from "./game/presentation"
import type { TablePlayer, TableView } from "./game/views"
import { useTableMotion } from "./table-replay"
import { chips, colors, decisionLabel, handRank, seatName } from "./table-theme"

const slots = [0, 1, 2, 3, 4]
const tableFits = (width: number, height: number) => width >= 42 && height >= 18
const suits = { c: "♣", d: "♦", h: "♥", s: "♠" } as const
const suitGlyph = (card: CardValue) => suits[card[1] as keyof typeof suits]
const cardRank = (card: CardValue) => card[0] === "T" ? "10" : card[0]

function Card(props: { card?: CardValue | null; compact: boolean; near?: boolean; flip?: number; highlight?: boolean }) {
  const size = () => props.compact ? 5 : props.near ? 9 : 7
  const progress = () => Math.max(0, Math.min(1, props.flip ?? 1))
  const visibleWidth = () => Math.max(1, Math.round(size() * Math.abs(2 * progress() - 1)))
  const back = () => props.card === null || (props.card !== undefined && progress() < 0.5)
  const red = () => props.card?.[1] === "h" || props.card?.[1] === "d"
  const faceInk = () => red() ? colors.redSuit : colors.blackSuit

  return (
    <box width={size()} height={props.compact ? 1 : 3} alignItems="center">
      <box width={visibleWidth()} height="100%" justifyContent="center" alignItems="center"
        backgroundColor={back() ? colors.back : props.card ? (props.highlight ? colors.gold : colors.face) : colors.empty}>
        <Show when={!back() && props.card} fallback={
          <text fg={back() ? colors.muted : colors.dim} wrapMode="none">
            {back() ? (visibleWidth() >= 5 ? "░◆░" : "░") : "·"}
          </text>
        }>
          {(card) => (
            <Show when={!props.compact && visibleWidth() >= 5} fallback={
              <text fg={faceInk()} attributes={TextAttributes.BOLD} wrapMode="none">
                {visibleWidth() >= 3 ? cardRank(card()) + suitGlyph(card()) : suitGlyph(card())}
              </text>
            }>
              <text width="100%" paddingLeft={1} fg={faceInk()} attributes={TextAttributes.BOLD}>{cardRank(card())}</text>
              <text fg={faceInk()} attributes={TextAttributes.BOLD}>{suitGlyph(card())}</text>
              <text alignSelf="flex-end" paddingRight={1} fg={faceInk()} attributes={TextAttributes.BOLD}>{cardRank(card())}</text>
            </Show>
          )}
        </Show>
      </box>
    </box>
  )
}

function Seat(props: {
  player: TablePlayer
  name: string
  view: TableView
  hand: NonNullable<TableView["hand"]>
  compact: boolean
  near?: boolean
  delta?: number
}) {
  const acting = () => props.player.seatId === props.hand.actingSeat
  const won = () => props.hand.result?.winners.includes(props.player.seatId)
  const position = () => props.player.seatId === props.hand.dealerSeat ? "D/SB" : "BB"
  const lastAction = () => props.view.history.findLast(entry => entry.seatId === props.player.seatId)
  const stateLabel = () => won() ? (props.hand.result!.winners.length === 1 ? "WINNER" : "SPLIT")
    : lastAction()?.action.type === "fold" ? "FOLDED" : !props.hand.result && (props.player.stack === 0 || lastAction()?.stack === 0)
      ? "ALL-IN" : acting() ? "TO ACT" : ""
  const handValue = () => {
    const result = props.hand.result
    return result?.reason === "showdown" ? result.hands.find(({ seatId }) => seatId === props.player.seatId)?.value : undefined
  }

  return (
    <box alignItems="center" flexDirection={props.near ? "column-reverse" : "column"} gap={props.compact ? 0 : 1}>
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
        <box flexDirection="row" gap={1}>
          <text fg={colors.ink}>{chips(props.player.stack)}</text>
          <Show when={handValue()} fallback={
            <Show when={!props.hand.result && props.player.streetContribution > 0}>
              <text fg={colors.muted}>{`· ${chips(props.player.streetContribution)} in`}</text>
            </Show>
          }>
            {(value) => <text fg={won() ? colors.gold : colors.muted}>{`· ${handRank(value().category)}`}</text>}
          </Show>
          <Show when={props.delta !== undefined}>
            <text fg={props.delta! > 0 ? colors.gold : colors.muted}>
              {`(${props.delta! > 0 ? "+" : ""}${chips(props.delta!)})`}
            </text>
          </Show>
        </box>
      </box>
      <box flexDirection="row" gap={1}>
        <Card compact={props.compact} near={props.near} card={props.player.cards[0]} highlight={won() && handValue()?.cards.includes(props.player.cards[0]!)} />
        <Card compact={props.compact} near={props.near} card={props.player.cards[1]} highlight={won() && handValue()?.cards.includes(props.player.cards[1]!)} />
      </box>
    </box>
  )
}

export function PokerTable(props: {
  controller: GameController
  animationEnabled: boolean
  toggleAnimation: () => void
  onLobby: () => void
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const controller = props.controller
  const [state, setState] = createSignal(controller.getState())
  const [shown, setShown] = createSignal<TableView | null>(null)
  const [prepared, setPrepared] = createSignal<BatchIdentity | null>(null)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [historyOffset, setHistoryOffset] = createSignal(0)
  const [selected, setSelected] = createSignal(0)
  const [editing, setEditing] = createSignal(false)
  const [amount, setAmount] = createSignal("")
  const [notice, setNotice] = createSignal<string | null>(null)
  const [opening, setOpening] = createSignal<{ handId: number; players: TableView["players"] }>()

  const name = (seatId: SeatId) => seatName(state().seats, seatId)
  const humanSeat = () => {
    const view = state().viewpoint
    return view.kind === "player" ? view.seatId : null
  }
  const wide = () => dimensions().width >= 94
  const compact = () => dimensions().height < 29 || dimensions().width < 58
  const fits = () => tableFits(dimensions().width, dimensions().height)
  const viewingHistory = () => !wide() && historyOpen()
  const historyRows = () => Math.max(1, dimensions().height - 11)
  const hand = () => shown()?.hand

  const motion = useTableMotion(() => props.animationEnabled, () => state().thinking)
  const presentation = new TablePresentation(setShown, setPrepared)
  let lastBatch = 0
  controller.setViewportAvailable(fits())
  const unsubscribe = controller.subscribe(next => {
    setState(next)
    if (next.batch && next.batch.batchId !== lastBatch) {
      lastBatch = next.batch.batchId
      const start = next.batch.events.find(event => event.type === "hand-started")
      if (start) setOpening({ handId: start.handId, players: next.batch.before.players })
      presentation.play(next.batch, props.animationEnabled ? motion.play : undefined)
    }
    if (!next.table) {
      presentation.cancel()
      setPrepared(null)
      setShown(null)
      if (next.phase === "ready") props.onLobby()
    }
  })
  onCleanup(() => {
    unsubscribe()
    presentation.cancel()
    controller.exit()
  })
  onResize((width, height) => {
    controller.setViewportAvailable(tableFits(width, height))
    presentation.skip()
  })

  createEffect(() => {
    const identity = prepared()
    if (!identity || (humanSeat() !== null && hand()?.actingSeat === humanSeat() && (!fits() || viewingHistory() || state().confirmLobby))) return
    // Only acknowledge a frame started after the new visible actions were prepared.
    const inFlightFrame = renderer.frameId
    const onFrame = ({ frameId }: CliRendererFrameEvent) => {
      if (frameId <= inFlightFrame) return
      renderer.off(CliRenderEvents.FRAME, onFrame)
      controller.completePresentation(identity)
      setPrepared(previous => previous === identity ? null : previous)
    }
    renderer.on(CliRenderEvents.FRAME, onFrame)
    onCleanup(() => renderer.off(CliRenderEvents.FRAME, onFrame))
    renderer.requestRender()
  })

  const options = () => {
    const { phase, batch } = state()
    const queued = prepared()
    const showPrepared = queued && batch?.batchId === queued.batchId && batch.matchId === queued.matchId
    return (phase === "player" || showPrepared) && hand()?.actingSeat === humanSeat() ? hand()?.legalActions ?? [] : []
  }
  const visibleTurn = () => {
    const current = hand()
    return current && options().length ? `${state().matchId}/${current.id}/${current.actionVersion}` : null
  }
  createEffect(on(visibleTurn, () => {
    const defaultAction = options().findIndex(({ type }) => type === "call" || type === "check")
    const wager = options().find(option => "minTo" in option)
    setSelected(Math.max(0, defaultAction))
    setAmount(wager ? String(wager.minTo) : "")
    setEditing(false)
    setNotice(null)
  }))
  createEffect(on(() => hand()?.id, () => setHistoryOffset(0)))

  const resultTitle = () => {
    const result = hand()?.result
    if (!result) return ""
    const winner = result.winners[0]
    return result.winners.length > 1 ? "Split pot" : winner === humanSeat() ? "You win" : `${name(winner)} wins`
  }
  const stackDelta = (player: TablePlayer) => {
    const start = opening()
    if (!start || !hand()?.result || start.handId !== hand()?.id) return
    const initial = start.players.find(({ seatId }) => seatId === player.seatId)
    if (initial) return player.stack - initial.stack
  }
  const status = () => {
    const { phase, thinking, playback, endReason } = state()
    if (phase === "match-ended") {
      const winner = shown()?.winner
      if (endReason === "hand-limit") return "Match over · Hand limit reached"
      return winner === humanSeat() ? "Match over · You win" : `Match over · ${winner ? name(winner) : "Opponent"} wins`
    }
    if (phase === "between-hands" || hand()?.result) return ""
    if (phase === "settling") return "Settling hand…"
    if (phase === "player") return "Your turn"
    const acting = hand()?.actingSeat
    if (phase === "agent" && acting) {
      if (thinking) return `${name(acting)} thinking${motion.dots()}`
      return `${playback === "paused" ? "Paused · " : ""}${name(acting)} to act`
    }
    return "Updating table…"
  }
  const latest = () => {
    const recent = latestVisibleDecision(shown()?.history ?? [], state().decisions)
    return recent ? decisionLabel(recent, state().seats) : ""
  }

  useKeyboard(key => {
    if (key.repeated || key.ctrl || key.meta) return
    const { phase, playback, confirmLobby } = state()
    if (confirmLobby) {
      key.preventDefault()
      if (key.name === "escape") controller.dismissLobby()
      if (key.name === "return") controller.leaveMatch()
      return
    }
    if (key.name === "escape") {
      key.preventDefault()
      if (fits() && viewingHistory()) setHistoryOpen(false)
      else renderer.destroy()
      return
    }
    if (key.name === "m") {
      key.preventDefault()
      props.toggleAnimation()
      presentation.skip()
      return
    }
    if (key.name === "b" && state().table) {
      key.preventDefault()
      controller.requestLobby()
      presentation.skip()
      return
    }
    if (key.name === "p" && playback !== "manual") {
      key.preventDefault()
      if (playback === "paused") controller.resume()
      else if (controller.pause()) presentation.skip()
      return
    }
    if (!fits()) return
    if (key.name === "s" && playback !== "manual") {
      key.preventDefault()
      controller.step()
      return
    }
    if (key.name === "h" && shown() && !wide()) {
      key.preventDefault()
      setHistoryOpen(!historyOpen())
      return
    }
    if ((wide() || viewingHistory()) && (key.name === "pageup" || key.name === "pagedown")) {
      key.preventDefault()
      const change = key.name === "pageup" ? historyRows() : -historyRows()
      const maximum = Math.max(0, (shown()?.history.length ?? 0) - historyRows())
      setHistoryOffset(offset => Math.min(maximum, Math.max(0, offset + change)))
      return
    }
    if (viewingHistory()) {
      key.preventDefault()
      return
    }
    if (phase !== "player") {
      if ((phase === "presenting" || phase === "settling") && (key.name === "return" || key.name === "space")) {
        key.preventDefault()
        presentation.skip()
      } else if (key.name === "return") {
        key.preventDefault()
        if (phase === "between-hands") controller.nextHand()
        if (phase === "match-ended") controller.leaveMatch()
      }
      return
    }
    if (key.name === "tab") {
      key.preventDefault()
      const index = options().findIndex(option => "minTo" in option)
      if (index >= 0) {
        setEditing(!editing())
        if (editing()) setSelected(index)
        setNotice(null)
      }
    } else if (!editing() && (key.name === "left" || key.name === "right")) {
      key.preventDefault()
      const length = options().length
      if (!length) return
      const offset = key.name === "left" ? -1 : 1
      setSelected(current => (current + offset + length) % length)
      setNotice(null)
    } else if (key.name === "return") {
      key.preventDefault()
      const choice = options()[selected()]
      const current = hand()
      const seatId = humanSeat()
      if (!choice || !current || seatId === null || current.actingSeat !== seatId) return
      let action: ActionInput
      if ("minTo" in choice) {
        if (!editing()) {
          setEditing(true)
          return
        }
        action = { type: choice.type, to: /^\d+$/.test(amount()) ? Number(amount()) : NaN }
      } else {
        action = { type: choice.type }
      }
      if (!controller.submitPlayer({ matchId: state().matchId, handId: current.id, actionVersion: current.actionVersion, seatId }, action)) {
        setNotice("minTo" in choice ? `Enter ${choice.minTo}–${choice.maxTo} chips.` : "This action is unavailable.")
      }
    }
  })

  function winningCard(card: CardValue | undefined) {
    const result = hand()?.result
    return card !== undefined && result?.reason === "showdown"
      && result.hands.some(({ seatId, value }) => result.winners.includes(seatId) && value.cards.includes(card))
  }

  function boardCard(slot: number) {
    const frame = motion.frame()
    const effect = frame?.effect
    if (frame && effect?.kind === "board" && slot >= effect.offset && slot < effect.offset + effect.cards.length) {
      return { card: effect.cards[slot - effect.offset], flip: frame.progress * effect.cards.length - (slot - effect.offset) }
    }
    return { card: hand()?.board[slot], flip: 1 }
  }

  const history = () => (
    <HistoryPanel history={shown()?.history ?? []} decisions={state().decisions} seats={state().seats}
      rows={historyRows()} offset={Math.min(historyOffset(), Math.max(0, (shown()?.history.length ?? 0) - historyRows()))} />
  )

  return (
    <box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
      <Show when={fits()} fallback={
        <box>
          <Show when={state().confirmLobby} fallback={
            <>
              <text fg={colors.gold}>AceAce · Enlarge pane</text>
              <text fg={colors.muted}>B Lobby · Esc Exit</text>
              <Show when={state().playback === "paused"}><text fg={colors.muted}>Paused · Enlarge, then P Resume</text></Show>
            </>
          }>
            <text fg={colors.gold}>Leave match?</text>
            <text fg={colors.muted}>Enter Leave · Esc Cancel</text>
          </Show>
        </box>
      }>
        <Show when={shown()}>
          {(view) => (
            <>
              <box height={compact() ? 1 : 2} flexShrink={0} flexDirection="row" justifyContent="space-between" alignItems="center"
                paddingX={compact() ? 0 : 1}>
                <box flexDirection="row" gap={2}>
                  <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce</text>
                  <Show when={wide()}>
                    <text fg={colors.dim}>{state().viewpoint.kind === "spectator" ? "WATCH" : "HEADS-UP"}</text>
                  </Show>
                </box>
                <text fg={colors.muted} wrapMode="none" truncate>
                  {`HAND ${hand()?.id ?? "–"}${state().maxHands ? `/${state().maxHands}` : ""}  ·  BLINDS ${view().blinds.small}/${view().blinds.big}`}
                </text>
              </box>
              <box flexGrow={1} minHeight={0} flexDirection="row" gap={1}>
                <Show when={!viewingHistory()} fallback={history()}>
                  <box flexGrow={1} minWidth={0} border borderStyle="rounded" borderColor={colors.border}
                    alignItems="center" justifyContent="space-around" backgroundColor={colors.felt}>
                    <Show when={hand()}>
                      {(current) => (
                        <>
                          <Seat player={view().players[1]} name={name(view().players[1].seatId)} view={view()} hand={current()}
                            delta={stackDelta(view().players[1])} compact={compact()} />
                          <box alignItems="center" width="100%" gap={compact() ? 0 : 1}>
                            <box flexDirection="row" alignItems="center" gap={1}>
                              <text fg={colors.muted}>
                                {current().result ? (current().result?.reason === "showdown" ? "SHOWDOWN" : "BY FOLD") : current().street.toUpperCase()}
                              </text>
                              <text fg={colors.gold} bg={colors.panel} attributes={TextAttributes.BOLD}>
                                {` ● ${current().result ? `${chips(current().result!.pot)} AWARDED` : `POT ${chips(current().pot)}`} `}
                              </text>
                            </box>
                            <box flexDirection="row" gap={compact() ? 1 : 2}>
                              <For each={slots}>
                                {(slot) => <Card compact={compact()} card={boardCard(slot).card} flip={boardCard(slot).flip} highlight={winningCard(current().board[slot])} />}
                              </For>
                            </box>
                            <Show when={resultTitle()}>
                              {(heading) => <text fg={colors.gold} maxWidth="90%" height={1} wrapMode="none" truncate
                                attributes={TextAttributes.BOLD}>{`◆ ${heading()}`}</text>}
                            </Show>
                          </box>
                          <Seat player={view().players[0]} name={name(view().players[0].seatId)} view={view()} hand={current()}
                            delta={stackDelta(view().players[0])} compact={compact()} near />
                        </>
                      )}
                    </Show>
                    <table-motion position="absolute" width="100%" height="100%" zIndex={1} frame={motion.frame()} />
                  </box>
                  <Show when={wide()}>
                    <box width={30} flexShrink={0}>{history()}</box>
                  </Show>
                </Show>
              </box>
              <ActionPanel state={state()} actions={options()} selected={selected()} amount={amount()} editing={editing()}
                onAmount={value => { setAmount(value); setNotice(null) }} notice={notice()} status={status()} latest={latest()}
                wide={wide()} compact={dimensions().width < 60} viewingHistory={viewingHistory()} animationEnabled={props.animationEnabled} />
            </>
          )}
        </Show>
      </Show>
    </box>
  )
}

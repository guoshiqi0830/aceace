import { CliRenderEvents, TextAttributes, type CliRendererFrameEvent } from "@opentui/core"
import { onResize, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js"
import type { Card as CardValue } from "./holdem/cards"
import { HoldemEngine, type ActionInput, type LegalAction, type SeatId } from "./holdem/engine"
import { LocalBot } from "./game/bot"
import { GameController, type BatchIdentity } from "./game/controller"
import { TablePresentation } from "./game/presentation"
import type { PublicAction, TablePlayer, TableView } from "./game/views"
import { useTableMotion } from "./table-replay"

const colors = {
  background: "#111816", felt: "#183B31", panel: "#1E2926", border: "#4C665D",
  ink: "#F1EBDD", muted: "#B0C2B8", gold: "#F1CD82", face: "#F0E6CC",
  blackSuit: "#152620", redSuit: "#9E302B", back: "#356253", empty: "#234A3E", error: "#FFAA9E",
}
const humanSeat = "human"
const botSeat = "bot"
const startingStack = 1_000
const blinds = { small: 5, big: 10 }
const slots = [0, 1, 2, 3, 4]
const suits = { c: "♣", d: "♦", h: "♥", s: "♠" } as const
const cardFace = (card: CardValue) => card[0] + suits[card[1] as keyof typeof suits]
const seatName = (seat: SeatId) => seat === humanSeat ? "You" : "Vela"
const title = (word: string) => word[0].toUpperCase() + word.slice(1)

function Card(props: { card?: CardValue | null; compact: boolean; flip?: number; highlight?: boolean }) {
  const size = () => props.compact ? 5 : 7
  const progress = () => Math.max(0, Math.min(1, props.flip ?? 1))
  const visibleWidth = () => Math.max(1, Math.round(size() * Math.abs(2 * progress() - 1)))
  const back = () => props.card === null || (props.card !== undefined && progress() < 0.5)
  const red = () => props.card?.[1] === "h" || props.card?.[1] === "d"

  return (
    <box width={size()} height={props.compact ? 1 : 3} alignItems="center">
      <box width={visibleWidth()} height="100%" justifyContent="center" alignItems="center"
        backgroundColor={back() ? colors.back : props.card ? (props.highlight ? colors.gold : colors.face) : colors.empty}>
        <text fg={props.card && !back() ? (red() ? colors.redSuit : colors.blackSuit) : colors.muted}>
          {visibleWidth() < 2 ? "" : back() ? "░░" : props.card ? cardFace(props.card) : "·"}
        </text>
      </box>
    </box>
  )
}

function Seat(props: { player: TablePlayer; hand: NonNullable<TableView["hand"]>; compact: boolean }) {
  const acting = () => props.player.seatId === props.hand.actingSeat
  const won = () => props.hand.result?.winners.includes(props.player.seatId)
  const handValue = () => {
    const result = props.hand.result
    return result?.reason === "showdown" ? result.hands.find(({ seatId }) => seatId === props.player.seatId)?.value : undefined
  }

  return (
    <box alignItems="center">
      <text fg={acting() || won() ? colors.gold : colors.muted} attributes={TextAttributes.BOLD}>
        {`${acting() ? "▸ " : won() ? "◆ " : ""}${seatName(props.player.seatId).toUpperCase()}  ·  ${props.player.seatId === props.hand.dealerSeat ? "BTN / SB" : "BB"}`}
      </text>
      <text fg={won() ? colors.gold : colors.ink}>
        {`${props.player.stack} chips  ·  ${handValue()?.category.replaceAll("-", " ") ?? `${props.player.streetContribution} in`}`}
      </text>
      <box flexDirection="row" gap={1} marginTop={props.compact ? 0 : 1}>
        <Card compact={props.compact} card={props.player.cards[0]} highlight={won() && handValue()?.cards.includes(props.player.cards[0]!)} />
        <Card compact={props.compact} card={props.player.cards[1]} highlight={won() && handValue()?.cards.includes(props.player.cards[1]!)} />
      </box>
    </box>
  )
}

function historyLine(entry: PublicAction): string {
  const { action, seatId, street, amount } = entry
  const label = "to" in action ? `${action.type} ${action.to}` : action.type === "call" ? `call ${amount}` : action.type
  return `${street === "preflop" ? "Pre" : title(street)} · ${seatName(seatId)} ${label}`
}

function History(props: { table: TableView; status: string; height: number }) {
  return (
    <box border borderColor={colors.border} width="100%" height="100%" paddingX={1} backgroundColor={colors.panel}>
      <text fg={colors.gold} attributes={TextAttributes.BOLD}>ACTION HISTORY</text>
      <text fg={colors.ink}>Vela · Local Bot</text>
      <text fg={colors.muted}>{props.status}</text>
      <box marginTop={1}>
        <For each={props.table.history.slice(-Math.max(1, props.height - 13))}>
          {(entry) => <text fg={colors.muted} truncate>{historyLine(entry)}</text>}
        </For>
      </box>
    </box>
  )
}

function actionLabel(action: LegalAction): string {
  if (action.type === "call" && "amount" in action) return `Call ${action.amount}`
  return title(action.type)
}

function resultText(view: TableView | null): string {
  const result = view?.hand?.result
  if (!result) return ""
  const winner = result.winners[0]
  const winnerText = result.winners.length > 1 ? "Split pot" : `${seatName(winner)} ${winner === humanSeat ? "win" : "wins"}`
  return `${winnerText} · ${result.pot} chips`
}

export function PokerTable(props: { controller?: GameController } = {}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const controller = props.controller ?? new GameController({
    humanSeat,
    bot: new LocalBot(undefined, 350),
    createEngine: () => new HoldemEngine({ blinds, players: [{ seatId: humanSeat, stack: startingStack }, { seatId: botSeat, stack: startingStack }] }),
  })
  const [state, setState] = createSignal(controller.getState())
  const [shown, setShown] = createSignal<TableView | null>(null)
  const [prepared, setPrepared] = createSignal<BatchIdentity | null>(null)
  const [animationEnabled, setAnimationEnabled] = createSignal(true)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [selected, setSelected] = createSignal(0)
  const [editing, setEditing] = createSignal(false)
  const [amount, setAmount] = createSignal("")
  const [notice, setNotice] = createSignal<{ text: string; kind: "error" | "info" } | null>(null)

  const motion = useTableMotion(animationEnabled, () => state().phase === "bot")
  const presentation = new TablePresentation(setShown, setPrepared)
  const unsubscribe = controller.subscribe((next) => {
    setState(next)
    if (next.batch) presentation.play(next.batch, animationEnabled() ? motion.play : undefined)
    if (!next.table) {
      presentation.cancel()
      setPrepared(null)
      setShown(null)
      setHistoryOpen(false)
    }
  })
  onCleanup(() => {
    unsubscribe()
    presentation.cancel()
    controller.exit()
  })
  onResize(() => presentation.skip())

  const wide = () => dimensions().width >= 94
  const compact = () => dimensions().height < 29 || dimensions().width < 58
  const fits = () => dimensions().width >= 42 && dimensions().height >= 18
  const viewingHistory = () => !wide() && historyOpen()
  const hand = () => shown()?.hand

  createEffect(() => {
    const identity = prepared()
    if (!identity || (hand()?.actingSeat === humanSeat && (!fits() || viewingHistory()))) return
    // The next turn is actionable only after the final, visible controls reach the terminal.
    const inFlightFrame = renderer.frameId
    const onFrame = ({ frameId }: CliRendererFrameEvent) => {
      if (frameId <= inFlightFrame) return
      renderer.off(CliRenderEvents.FRAME, onFrame)
      controller.completePresentation(identity)
      setPrepared(null)
    }
    renderer.on(CliRenderEvents.FRAME, onFrame)
    onCleanup(() => renderer.off(CliRenderEvents.FRAME, onFrame))
    renderer.requestRender()
  })
  const options = () => {
    const { phase, batch } = state()
    const queued = prepared()
    const showPreparedOptions = queued && batch?.batchId === queued.batchId && batch.matchId === queued.matchId
    return (phase === "player" || showPreparedOptions) && hand()?.actingSeat === humanSeat ? hand()!.legalActions : []
  }
  const wager = () => options().find((action) => "minTo" in action)
  const visibleTurn = () => {
    const current = hand()
    return current && options().length ? `${state().matchId}/${current.id}/${current.actionVersion}` : null
  }
  createEffect(on(visibleTurn, () => {
    const defaultAction = options().findIndex(({ type }) => type === "call" || type === "check")
    setSelected(Math.max(0, defaultAction))
    setAmount(wager() ? String(wager()!.minTo) : "")
    setEditing(false)
    setNotice(null)
  }))

  const status = () => {
    switch (state().phase) {
      case "player": return "Your turn"
      case "bot": return `Vela thinking${motion.dots()}`
      case "settling": return resultText(shown()) || "Settling hand…"
      case "between-hands": return resultText(shown())
      case "match-ended": return shown()?.winner === humanSeat ? "Match over · You win" : "Match over · Vela wins"
      default: return "Updating table…"
    }
  }

  useKeyboard((key) => {
    if (key.repeated || key.ctrl || key.meta) return
    if (key.name === "escape") {
      key.preventDefault()
      if (viewingHistory()) setHistoryOpen(false)
      else renderer.destroy()
      return
    }
    const phase = state().phase
    if (key.name === "b" && shown()) {
      key.preventDefault()
      controller.leaveMatch()
      return
    }
    if (key.name === "m") {
      key.preventDefault()
      setAnimationEnabled(!animationEnabled())
      presentation.skip()
      return
    }
    if (!fits()) return
    if (key.name === "h" && shown() && !wide()) {
      key.preventDefault()
      setHistoryOpen(!historyOpen())
      return
    }
    if (viewingHistory()) {
      key.preventDefault()
      return
    }
    if (phase !== "player") {
      if (phase === "presenting" || phase === "settling") {
        if (key.name === "return" || key.name === "space") {
          key.preventDefault()
          presentation.skip()
        }
        return
      }
      if (key.name !== "return") return
      key.preventDefault()
      if (phase === "ready") controller.startMatch()
      if (phase === "between-hands") controller.nextHand()
      if (phase === "match-ended") controller.leaveMatch()
      return
    }

    if (key.name === "tab") {
      key.preventDefault()
      const index = options().findIndex((action) => "minTo" in action)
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
      setSelected((current) => (current + offset + length) % length)
      setNotice(null)
    } else if (key.name === "return") {
      key.preventDefault()
      const choice = options()[selected()]
      const current = hand()
      if (!choice || !current || current.actingSeat !== humanSeat) return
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
      if (!controller.submitPlayer({ matchId: state().matchId, handId: current.id, actionVersion: current.actionVersion, seatId: humanSeat }, action)) {
        setNotice({ kind: "error", text: "minTo" in choice ? `Enter ${choice.minTo}–${choice.maxTo} chips.` : "This action is unavailable." })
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

  const motionHint = () => `M FX ${animationEnabled() ? "on" : "off"}`

  return (
    <box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
      <Show when={fits()} fallback={<text fg={colors.gold}>AceAce · Enlarge pane · Esc exits</text>}>
        <Show when={shown()} fallback={
          <box flexGrow={1} justifyContent="center" alignItems="center" backgroundColor={colors.felt} border borderColor={colors.border} gap={1}>
            <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce</text>
            <text fg={colors.ink}>Heads-up Hold’em</text>
            <text fg={colors.muted}>You vs Vela · Local Bot</text>
            <text fg={colors.muted}>{`${startingStack} chips each · blinds ${blinds.small}/${blinds.big}`}</text>
            <text fg={colors.gold}>{`Enter Play · ${motionHint()} · Esc Exit`}</text>
          </box>
        }>
          {(view) => (
            <>
              <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
                <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce</text>
                <text fg={colors.muted}>{`HAND ${hand()?.id ?? "–"} · BLINDS ${view().blinds.small}/${view().blinds.big}`}</text>
              </box>
              <box flexGrow={1} minHeight={0} flexDirection="row" gap={1}>
                <Show when={!viewingHistory()} fallback={<History table={view()} status={status()} height={dimensions().height} />}>
                  <box flexGrow={1} minWidth={0} border borderColor={colors.border} alignItems="center" justifyContent="space-around" backgroundColor={colors.felt}>
                    <Show when={hand()}>
                      {(current) => (
                        <>
                          <Seat player={view().players[1]} hand={current()} compact={compact()} />
                          <box alignItems="center">
                            <text fg={colors.gold} attributes={TextAttributes.BOLD}>
                              {`${current().result?.reason === "showdown" ? "SHOWDOWN" : current().street.toUpperCase()}  ·  POT ${current().result?.pot ?? current().pot}`}
                            </text>
                            <box flexDirection="row" gap={1} marginTop={compact() ? 0 : 1}>
                              <For each={slots}>
                                {(slot) => <Card compact={compact()} card={boardCard(slot).card} flip={boardCard(slot).flip} highlight={winningCard(current().board[slot])} />}
                              </For>
                            </box>
                          </box>
                          <Seat player={view().players[0]} hand={current()} compact={compact()} />
                        </>
                      )}
                    </Show>
                    <table-motion position="absolute" width="100%" height="100%" zIndex={1} frame={motion.frame()} />
                  </box>
                  <Show when={wide()}>
                    <box width={29} flexShrink={0}><History table={view()} status={status()} height={dimensions().height} /></box>
                  </Show>
                </Show>
              </box>
              <box height={5} flexShrink={0} paddingX={1} backgroundColor={colors.panel}>
                <Show when={!viewingHistory() && options().length > 0} fallback={
                  <box height={2}>
                    <text fg={colors.gold}>{viewingHistory() ? "History · H / Esc Close" : status()}</text>
                    <Show when={!viewingHistory()}>
                      <text fg={colors.muted}>
                        {state().phase === "between-hands" ? "Enter Next hand"
                          : state().phase === "match-ended" ? "Enter Lobby" : state().batch ? "Enter Skip animation" : ""}
                      </text>
                    </Show>
                  </box>
                }>
                  <box flexDirection="row" height={1} gap={dimensions().width < 60 ? 0 : 1}>
                    <For each={options()}>
                      {(action, index) => <text fg={index() === selected() ? colors.blackSuit : colors.ink} bg={index() === selected() ? colors.gold : colors.back}>{` ${actionLabel(action)} `}</text>}
                    </For>
                  </box>
                  <box flexDirection="row" height={1} gap={1}>
                    <Show when={wager()}>
                      {(range) => <>
                        <text fg={colors.muted}>{`${title(range().type)} to`}</text>
                        <input width={7} value={amount()} focused={editing() && state().phase === "player"}
                          backgroundColor={colors.empty} focusedBackgroundColor={colors.face}
                          textColor={colors.ink} focusedTextColor={colors.blackSuit}
                          onInput={(value) => { setAmount(value); setNotice(null) }} />
                        <text fg={colors.muted}>{`${range().minTo}–${range().maxTo}`}</text>
                      </>}
                    </Show>
                  </box>
                </Show>
                <text fg={notice()?.kind === "error" ? colors.error : colors.gold}>{viewingHistory() ? "" : notice()?.text ?? (options().length ? "Your turn" : "")}</text>
                <text fg={colors.muted}>{!viewingHistory() && options().length ? "←/→ Select · Tab Amount · Enter OK" : ""}</text>
                <text fg={colors.muted}>{`${wide() ? "" : "H Log · "}${motionHint()} · B Lobby · Esc Exit`}</text>
              </box>
            </>
          )}
        </Show>
      </Show>
    </box>
  )
}

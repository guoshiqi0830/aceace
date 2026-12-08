import { CliRenderEvents, TextAttributes, type CliRendererFrameEvent } from "@opentui/core"
import { onResize, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { ActionPanel, actionPanelHeight } from "./action-panel"
import { Card } from "./card"
import { Seat } from "./seat"
import { HistoryPanel } from "./history-panel"
import { Inspector } from "./inspector"
import type { Card as CardValue } from "./holdem/cards"
import type { ActionInput, LegalAction, SeatId } from "./holdem/engine"
import type { BatchIdentity, DecisionWait, GameController } from "./game/controller"
import { latestVisibleDecision, TablePresentation } from "./game/presentation"
import type { TablePlayer, TableView } from "./game/views"
import { matchResult } from "./match-result"
import { actionShortcut, isAmountEditKey, needsAllInConfirmation, type ActionMenu } from "./player-input"
import { seatIsFeatured, tableFits } from "./table-layout"
import { animatedBoardCard, animatedPot, animationLabel, isAllIn, type AnimationSpeed } from "./table-animation"
import { defaultEffects, type EffectsConfig } from "./effects-config"
import { useTableMotion, type TableAnchors } from "./table-replay"
import { chips, colors, decisionLabel, seatName } from "./table-theme"
import { wagerPresets } from "./wager-presets"

const slots = [0, 1, 2, 3, 4]

export function PokerTable(props: {
  controller: GameController
  speed: AnimationSpeed
  effects?: EffectsConfig
  cycleSpeed: () => void
  onLobby: () => void
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const controller = props.controller
  const [state, setState] = createSignal(controller.getState())
  const [shown, setShown] = createSignal<TableView | null>(null)
  const [prepared, setPrepared] = createSignal<BatchIdentity | null>(null)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [inspectorOpen, setInspectorOpen] = createSignal(false)
  const [historyOffset, setHistoryOffset] = createSignal(0)
  const [selected, setSelected] = createSignal(0)
  const [menu, setMenu] = createSignal<ActionMenu>("actions")
  const [presetKey, setPresetKey] = createSignal("1")
  const [amount, setAmount] = createSignal("")
  const [notice, setNotice] = createSignal<string | null>(null)
  const [opening, setOpening] = createSignal<{ handId: number; stacks: Map<SeatId, number> }>()
  const [matchOpening, setMatchOpening] = createSignal<ReadonlyMap<SeatId, number>>(new Map())
  const [waiting, setWaiting] = createSignal<DecisionWait | null>(null)
  const anchors: TableAnchors = {
    board: [],
    seats: new Map(state().seats.map(({ seatId }) => [seatId, { cards: [], lower: false }])),
  }

  const name = (seatId: SeatId) => seatName(state().seats, seatId)
  const humanSeat = () => {
    const view = state().viewpoint
    return view.kind === "player" ? view.seatId : null
  }
  const wide = () => dimensions().width >= 94
  const compact = () => dimensions().height < 29 || dimensions().width < 58
  const fits = () => tableFits(dimensions().width, dimensions().height)
  const viewingHistory = historyOpen
  const historyRows = () => Math.max(1, dimensions().height - (compact() ? 1 : 2) - actionPanelHeight - 5)
  const hand = () => shown()?.hand

  const motion = useTableMotion()
  const presentation = new TablePresentation(view => batch(() => {
    setShown(view)
    motion.clearFrame()
  }), setPrepared)
  let lastBatch = 0
  controller.setViewportAvailable(fits())
  const unsubscribe = controller.subscribe(next => {
    setState(next)
    if (next.batch && next.batch.batchId !== lastBatch) {
      lastBatch = next.batch.batchId
      const start = next.batch.events.find(event => event.type === "hand-started")
      if (start) {
        const stacks = new Map(next.batch.before.players.map(({ seatId, stack }) => [seatId, stack]))
        if (!opening()) setMatchOpening(stacks)
        setOpening({ handId: start.handId, stacks })
      }
      const speed = props.speed
      const effects = props.effects ?? defaultEffects
      const handOpening = opening()
      presentation.play(next.batch, speed === "off" ? undefined : (event, view, signal) =>
        motion.play(event, view, signal, speed, effects, event.handId === handOpening?.handId ? handOpening.stacks : undefined))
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

  createEffect(on(() => state().thinking, thinking => {
    if (!thinking) {
      setWaiting(null)
      return
    }
    const update = () => setWaiting(controller.getDecisionWait())
    update()
    const timer = setInterval(update, 100)
    onCleanup(() => clearInterval(timer))
  }))

  function afterRender(complete: () => void) {
    const inFlightFrame = renderer.frameId
    const onFrame = ({ frameId }: CliRendererFrameEvent) => {
      if (frameId <= inFlightFrame) return
      renderer.off(CliRenderEvents.FRAME, onFrame)
      complete()
    }
    renderer.on(CliRenderEvents.FRAME, onFrame)
    onCleanup(() => renderer.off(CliRenderEvents.FRAME, onFrame))
    renderer.requestRender()
  }

  createEffect(() => {
    const identity = prepared()
    if (!identity || (humanSeat() !== null && hand()?.actingSeat === humanSeat() && (!fits() || viewingHistory() || state().confirmLobby))) return
    // Only acknowledge a frame started after the new visible actions were prepared.
    afterRender(() => {
      controller.completePresentation(identity)
      setPrepared(previous => previous === identity ? null : previous)
    })
  })

  const options = () => {
    const { phase, batch } = state()
    const queued = prepared()
    const showPrepared = queued && batch?.batchId === queued.batchId && batch.matchId === queued.matchId
    return (phase === "player" || showPrepared) && hand()?.actingSeat === humanSeat() ? hand()?.legalActions ?? [] : []
  }
  const visibleTurn = createMemo(() => {
    const current = hand()
    return current && options().length ? `${state().matchId}/${current.id}/${current.actionVersion}` : null
  })
  const wager = () => options().find(option => "minTo" in option)
  const actionAmount = (type: "call" | "all-in") => {
    const option = options().find(action => action.type === type)
    return option && "amount" in option ? option.amount : undefined
  }
  const allIn = () => actionAmount("all-in")
  const invested = () => shown()?.players.find(player => player.seatId === humanSeat())?.streetContribution ?? 0
  const presets = createMemo(() => {
    const range = wager()
    return range ? wagerPresets(range, hand()?.pot ?? 0, actionAmount("call") ?? 0, invested(), allIn()) : []
  })
  const selectedPreset = () => presets().find(preset => preset.key === presetKey())
  const customTotal = () => {
    const range = wager()
    const to = /^\d+$/.test(amount()) ? Number(amount()) : NaN
    if (range && Number.isSafeInteger(to) && to >= range.minTo && to <= range.maxTo) return to
  }
  const investment = () => {
    const choice = options()[selected()]
    const preset = selectedPreset()
    if (menu() === "presets" && preset?.to != null && preset.add != null) return { to: preset.to, add: preset.add }
    if (menu() === "custom") {
      const to = customTotal()
      return to === undefined ? undefined : { to, add: to - invested() }
    }
    const add = menu() === "all-in" ? allIn() : menu() === "actions" && choice && "amount" in choice ? choice.amount : undefined
    if (add !== undefined) return { add, to: invested() + add }
  }
  const investmentPrompt = createMemo(() => {
    const turn = visibleTurn()
    const choice = investment()
    if (turn && choice && menu() !== "actions" && state().phase === "player" && fits() && !state().confirmLobby && !viewingHistory()) {
      return `${turn}/${menu()}/${presetKey()}/${choice.to}`
    }
    return null
  })
  let shownInvestment: string | null = null
  createEffect(() => {
    const prompt = investmentPrompt()
    shownInvestment = null
    if (prompt) afterRender(() => { shownInvestment = prompt })
  })
  const canConfirmAmount = () => shownInvestment !== null && shownInvestment === investmentPrompt()
  createEffect(on(visibleTurn, () => {
    const defaultAction = options().findIndex(({ type }) => type === "call" || type === "check")
    setSelected(Math.max(0, defaultAction))
    setAmount(wager() ? String(wager()!.minTo) : "")
    setPresetKey(presets()[0]?.key ?? "5")
    setMenu("actions")
    setNotice(null)
  }))
  const handId = createMemo(() => hand()?.id)
  createEffect(on(handId, () => setHistoryOffset(0)))

  const resultTitle = () => {
    const result = hand()?.result
    if (!result) return ""
    const winner = result.winners[0]
    return result.winners.length > 1 ? "Split pot" : winner === humanSeat() ? "You win" : `${name(winner)} wins`
  }
  const handDelta = (player: TablePlayer) => {
    const start = opening()
    if (!start || !hand()?.result || start.handId !== hand()?.id) return
    const initial = start.stacks.get(player.seatId)
    if (initial !== undefined) return player.stack - initial
  }
  const finalResult = createMemo(() => {
    const view = shown()
    const { phase, endReason, completedHands } = state()
    if (phase !== "match-ended" || !endReason || !view) return
    const result = matchResult(view, endReason, matchOpening())
    const winner = result.seatId
    const outcome = winner === null ? "Tie" : winner === humanSeat() ? (endReason === "bust" ? "You win" : "You lead")
      : `${name(winner)} ${endReason === "bust" ? "wins" : "leads"}`
    return {
      title: `Match result · ${outcome}`,
      detail: `${endReason === "bust" ? "Bust" : "Hand limit"} · ${completedHands} ${completedHands === 1 ? "hand" : "hands"}`,
      players: result.players.map(player => ({ ...player, name: name(player.seatId) })),
    }
  })
  const status = () => {
    const { phase, playback } = state()
    if (phase === "match-ended") return ""
    if (phase === "between-hands" || hand()?.result) return ""
    if (phase === "settling") return "Settling hand…"
    if (phase === "player") return "Your turn"
    const acting = hand()?.actingSeat
    if (phase === "agent" && acting) {
      return `${playback === "paused" ? "Paused · " : ""}${name(acting)} to act`
    }
    return "Updating table…"
  }
  const latest = () => {
    const recent = latestVisibleDecision(shown()?.history ?? [], state().decisions)
    return recent ? decisionLabel(recent, state().seats) : ""
  }

  function submit(action: ActionInput) {
    const current = hand()
    const seatId = humanSeat()
    if (!current || seatId === null || current.actingSeat !== seatId || !visibleTurn()) return
    if (!controller.submitPlayer({ matchId: state().matchId, handId: current.id, actionVersion: current.actionVersion, seatId }, action)) {
      setNotice("This action is unavailable.")
    }
  }

  function chooseAction(choice: LegalAction) {
    if ("minTo" in choice) setMenu("presets")
    else if (needsAllInConfirmation(choice, allIn(), "amount" in choice ? choice.amount : 0)) setMenu("all-in")
    else submit({ type: choice.type })
  }

  function chooseWager(to: number) {
    const range = wager()
    if (!range) return
    if (needsAllInConfirmation(range, allIn(), to - invested())) setMenu("all-in")
    else submit({ type: range.type, to })
  }

  useKeyboard(key => {
    if (inspectorOpen() || key.repeated || key.ctrl || key.meta) return
    const { phase, playback, confirmLobby } = state()
    if (confirmLobby) {
      key.preventDefault()
      if (key.name === "escape") controller.dismissLobby()
      if (key.name === "return") controller.leaveMatch()
      return
    }
    if (fits() && phase === "player" && !viewingHistory() && menu() === "custom") {
      if (isAmountEditKey(key.name)) return
      key.preventDefault()
      if (key.name === "escape") setMenu("actions")
      if (key.name === "tab") setMenu("presets")
      if (key.name === "return") {
        const to = customTotal()
        if (to !== undefined) {
          if (canConfirmAmount()) chooseWager(to)
        }
        else if (wager()) setNotice(`Enter ${wager()!.minTo}–${wager()!.maxTo} chips.`)
      }
      return
    }
    if (key.name === "escape") {
      key.preventDefault()
      if (fits() && viewingHistory()) setHistoryOpen(false)
      else if (fits() && phase === "player" && menu() !== "actions") setMenu("actions")
      else renderer.destroy()
      return
    }
    if (key.name === "m") {
      key.preventDefault()
      props.cycleSpeed()
      presentation.skip()
      return
    }
    if (key.name === "b" && state().table) {
      key.preventDefault()
      controller.requestLobby()
      presentation.skip()
      return
    }
    if (key.name === "i" && controller.openInspector()) {
      key.preventDefault()
      presentation.skip()
      setInspectorOpen(true)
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
    if (key.name === "h" && shown()) {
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
    if (!visibleTurn()) return
    key.preventDefault()
    if (menu() === "all-in") {
      if (key.name === "return" && allIn() !== undefined && canConfirmAmount()) submit({ type: "all-in" })
      return
    }
    if (key.name === "tab" && wager()) {
      setNotice(null)
      setMenu("custom")
      return
    }
    const offset = key.name === "left" ? -1 : key.name === "right" ? 1 : 0
    if (menu() === "presets") {
      const sizes = presets()
      const preset = selectedPreset()
      if (offset && sizes.length) {
        const index = sizes.findIndex(item => item.key === presetKey())
        setPresetKey(sizes[(index + offset + sizes.length) % sizes.length].key)
      } else if (key.name === "return" && preset) {
        if (preset.to === null) setMenu("custom")
        else if (canConfirmAmount()) chooseWager(preset.to)
      } else if (sizes.some(item => item.key === key.name)) {
        setPresetKey(key.name)
      }
      return
    }
    const actions = options()
    if (offset) {
      setSelected(current => (current + offset + actions.length) % actions.length)
      setNotice(null)
    } else {
      const choice = key.name === "return" ? actions[selected()] : actionShortcut(key.name, actions)
      if (choice) {
        setSelected(actions.indexOf(choice))
        chooseAction(choice)
      }
    }
  })

  function winningCard(card: CardValue | undefined) {
    const result = displayedResult()
    return card !== undefined && result?.reason === "showdown"
      && result.hands.some(({ seatId, value }) => result.winners.includes(seatId) && value.cards.includes(card))
  }

  const displayedResult = () => {
    const effect = motion.frame()?.effect
    return hand()?.result ?? (effect?.kind === "award" && effect.result.reason === "showdown" ? effect.result : null)
  }
  const borderColor = () => {
    const effect = motion.frame()?.effect
    if (effect?.kind === "chips" && effect.feedback && effect.event.type === "action-taken" && isAllIn(effect.event)) return colors.gold
    return effect?.kind === "award" && effect.win?.level === "Huge Win" ? colors.gold : colors.border
  }
  const boardCard = (slot: number) => animatedBoardCard(motion.frame(), slot, hand()?.board[slot])

  const history = () => (
    <HistoryPanel history={shown()?.history ?? []} decisions={state().decisions} seats={state().seats}
      rows={historyRows()} offset={Math.min(historyOffset(), Math.max(0, (shown()?.history.length ?? 0) - historyRows()))} />
  )

  return <Show when={inspectorOpen()} fallback={
    <box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
      <Show when={fits()} fallback={
        <box>
          <Show when={state().confirmLobby} fallback={
            <>
              <text fg={colors.gold}>AceAce · Enlarge pane</text>
              <text fg={colors.muted}>{controller.canInspect() ? "I Inspect · " : ""}B Lobby · Esc Exit</text>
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
                  <box flexGrow={1} minWidth={0} border borderStyle="rounded" borderColor={borderColor()}
                    alignItems="center" justifyContent="space-around" backgroundColor={colors.felt}>
                    <Show when={hand()}>
                      {(current) => (
                        <>
                          <Seat player={view().players[1]} name={name(view().players[1].seatId)} view={view()} hand={current()}
                            featured={seatIsFeatured(state().viewpoint, view().players[1].seatId)} delta={handDelta(view().players[1])} compact={compact()}
                            result={displayedResult()} motion={motion.frame()} anchors={anchors.seats.get(view().players[1].seatId)!} decisions={state().decisions} />
                          <box alignItems="center" width="100%" gap={compact() ? 0 : 1}>
                            <box flexDirection="row" alignItems="center" gap={1}>
                              <box ref={box => { anchors.deck = box }}><text fg={colors.dim}>▰</text></box>
                              <text fg={colors.muted}>
                                {current().result ? (current().result?.reason === "showdown" ? "SHOWDOWN" : "BY FOLD") : current().street.toUpperCase()}
                              </text>
                              <box ref={box => { anchors.pot = box }}>
                                <text fg={colors.gold} bg={colors.panel} attributes={TextAttributes.BOLD}>
                                  {` ● ${current().result ? `${chips(current().result!.pot)} AWARDED` : `POT ${chips(animatedPot(motion.frame(), current().pot))}`} `}
                                </text>
                              </box>
                            </box>
                            <box flexDirection="row" gap={compact() ? 1 : 2}>
                              <For each={slots}>
                                {(slot) => <Card compact={compact()} card={boardCard(slot).card} flip={boardCard(slot).flip}
                                  highlight={winningCard(current().board[slot])} anchor={box => { anchors.board[slot] = box }} />}
                              </For>
                            </box>
                            <Show when={resultTitle()}>
                              {(heading) => <text fg={colors.gold} maxWidth="90%" height={1} wrapMode="none" truncate
                                attributes={TextAttributes.BOLD}>{`Hand result · ${heading()}`}</text>}
                            </Show>
                          </box>
                          <Seat player={view().players[0]} name={name(view().players[0].seatId)} view={view()} hand={current()}
                            delta={handDelta(view().players[0])} compact={compact()} lower featured={seatIsFeatured(state().viewpoint, view().players[0].seatId)}
                            result={displayedResult()} motion={motion.frame()} anchors={anchors.seats.get(view().players[0].seatId)!} decisions={state().decisions} />
                        </>
                      )}
                    </Show>
                    <table-motion position="absolute" width="100%" height="100%" zIndex={1} frame={motion.frame()} anchors={anchors} />
                  </box>
                  <Show when={wide()}>
                    <box width={30} flexShrink={0}>{history()}</box>
                  </Show>
                </Show>
              </box>
              <ActionPanel state={state()} actions={options()} selected={selected()} amount={amount()} menu={menu()}
                presets={presets()} presetKey={presetKey()} investment={investment()} result={finalResult()} waiting={waiting()}
                onAmount={value => { setAmount(value); setNotice(null) }} notice={notice()} status={status()} latest={latest()}
                compact={dimensions().width < 75} viewingHistory={viewingHistory()} animationLabel={animationLabel[props.speed]} />
            </>
          )}
        </Show>
      </Show>
    </box>
  }>
    <Inspector controller={controller} seats={state().seats} onClose={() => setInspectorOpen(false)} />
  </Show>
}

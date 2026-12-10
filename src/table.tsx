import { CliRenderEvents, TextAttributes, type CliRendererFrameEvent } from "@opentui/core"
import { onResize, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { Show, batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { ActionPanel, actionPanelHeight } from "./action-panel"
import { ArenaDetails, arenaRankingRows, potDetailRows, wrapDetailRows } from "./arena-details"
import { TableFelt } from "./table-felt"
import { HistoryPanel } from "./history-panel"
import { Inspector } from "./inspector"
import type { ActionInput, LegalAction, SeatId } from "./holdem/engine"
import type { BatchIdentity, DecisionWait, GameController } from "./game/controller"
import { latestVisibleDecision, TablePresentation } from "./game/presentation"
import type { TablePlayer, TableView } from "./game/views"
import { matchResult } from "./match-result"
import { actionShortcut, isAmountEditKey, needsAllInConfirmation, type ActionMenu } from "./player-input"
import { tableLayout } from "./table-layout"
import { animationLabel, type AnimationSpeed } from "./table-animation"
import { defaultEffects, type EffectsConfig } from "./effects-config"
import { useTableMotion, type TableAnchors } from "./table-replay"
import { colors, decisionLabel, seatName } from "./table-theme"
import { wagerPresets } from "./wager-presets"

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
  const [potOpen, setPotOpen] = createSignal(false)
  const [potOffset, setPotOffset] = createSignal(0)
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
  const arena = () => state().seats.length > 2
  const layout = () => tableLayout(dimensions().width, dimensions().height, state().seats.length)
  const wide = () => dimensions().width >= (arena() ? 124 : 94)
  const compact = () => layout() === "compact"
  const fits = () => layout() !== "too-small"
  const viewingHistory = historyOpen
  const historyRows = () => Math.max(1, dimensions().height - (compact() ? 1 : 2) - actionPanelHeight - 5)
  const hand = () => shown()?.hand
  const potRows = () => shown() ? wrapDetailRows(potDetailRows(shown()!), dimensions().width - 6) : []
  const potBodyRows = () => Math.max(1, dimensions().height - (compact() ? 1 : 2) - actionPanelHeight - 3)

  const motion = useTableMotion()
  const presentation = new TablePresentation(view => batch(() => {
    setShown(view)
    motion.clearFrame()
  }), setPrepared)
  let lastBatch = 0
  controller.setViewportAvailable(fits())
  const unsubscribe = controller.subscribe(next => {
    const changedViewpoint = next.viewpoint.kind !== state().viewpoint.kind
    setState(next)
    if (changedViewpoint && next.table && !next.batch) setShown(next.table)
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
    const available = tableLayout(width, height, state().seats.length) !== "too-small"
    controller.setViewportAvailable(available)
    if (!available) setPotOpen(false)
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
    if (!identity || (humanSeat() !== null && hand()?.actingSeat === humanSeat() && (!fits() || viewingHistory() || potOpen() || state().confirmLobby))) return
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
    return !potOpen() && (phase === "player" || showPrepared) && hand()?.actingSeat === humanSeat() ? hand()?.legalActions ?? [] : []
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
  createEffect(on(handId, () => { setHistoryOffset(0); setPotOffset(0) }))

  const handDelta = (player: TablePlayer) => {
    const start = opening()
    if (!start || !hand()?.result || start.handId !== hand()?.id) return
    const authoritative = hand()?.result?.players?.find(row => row.seatId === player.seatId)
    if (authoritative) return authoritative.net
    const initial = start.stacks.get(player.seatId)
    if (initial !== undefined) return player.stack - initial
  }
  const finalResult = createMemo(() => {
    const view = shown()
    const { phase, endReason, completedHands } = state()
    if (arena() || phase !== "match-ended" || !endReason || !view) return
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
    if (phase === "match-ended") return arena() ? "Enter Lobby · D Last pots" : ""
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
    if (fits() && phase === "player" && !viewingHistory() && !potOpen() && menu() === "custom") {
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
      if (potOpen()) setPotOpen(false)
      else if (fits() && viewingHistory()) setHistoryOpen(false)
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
      if (phase === "human-eliminated") controller.endAfterElimination()
      else controller.requestLobby()
      presentation.skip()
      return
    }
    if (phase === "human-eliminated" && key.name === "return") {
      key.preventDefault()
      controller.continueWatching()
      return
    }
    if (arena() && fits() && key.name === "d" && hand()) {
      key.preventDefault()
      if (!potOpen()) {
        controller.pause()
        presentation.skip()
        setPotOffset(0)
      }
      setPotOpen(!potOpen())
      return
    }
    if (potOpen()) {
      const step = { pageup: -potBodyRows(), pagedown: potBodyRows(), up: -1, down: 1 }[key.name]
      if (step !== undefined) {
        key.preventDefault()
        setPotOffset(value => Math.max(0, Math.min(Math.max(0, potRows().length - potBodyRows()), value + step)))
      }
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

  const history = () => (
    <HistoryPanel history={shown()?.history ?? []} decisions={state().decisions} seats={state().seats}
      rows={historyRows()} offset={Math.min(historyOffset(), Math.max(0, (shown()?.history.length ?? 0) - historyRows()))} />
  )

  const arenaResult = () => arena() && state().phase === "match-ended" && shown()?.matchResult
  const rankingTitle = () => {
    const result = shown()?.matchResult
    const leaders = result?.rankings.filter(row => row.rank === 1) ?? []
    const reason = result?.reason === "bust" ? "Last player standing" : "Hand limit"
    const outcome = leaders.length > 1 ? "Tie for first" : leaders[0] ? name(leaders[0].seatId) : ""
    const count = state().completedHands
    return `Match result · ${reason} · ${count} ${count === 1 ? "hand" : "hands"} · ${outcome}`
  }

  return <Show when={inspectorOpen()} fallback={
    <box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
      <Show when={fits()} fallback={
        <box>
          <Show when={state().confirmLobby} fallback={
            <>
              <text fg={colors.gold} wrapMode="none" truncate>{arena() ? "AceAce · Enlarge for multiplayer" : "AceAce · Enlarge pane"}</text>
              <Show when={state().phase === "human-eliminated"}>
                <text fg={colors.gold} wrapMode="none" truncate>Enter Watch · B End match</text>
              </Show>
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
                  <Show when={arena() || wide()}>
                    <text fg={colors.dim}>{arena() ? `${state().seats.length} SEATS · ${compact() ? "COMPACT" : "ARENA"}` : state().viewpoint.kind === "spectator" ? "WATCH" : "HEADS-UP"}</text>
                  </Show>
                </box>
                <text fg={colors.muted} wrapMode="none" truncate>
                  {`HAND ${hand()?.id ?? "–"}${state().maxHands ? `/${state().maxHands}` : ""}  ·  BLINDS ${view().blinds.small}/${view().blinds.big}`}
                </text>
              </box>
              <box flexGrow={1} minHeight={0} flexDirection="row" gap={1}>
                <Show when={!potOpen()} fallback={<ArenaDetails title="Pot details · ↑↓ Scroll · D / Esc Close"
                  rows={potRows()} offset={Math.min(potOffset(), Math.max(0, potRows().length - potBodyRows()))} limit={potBodyRows()} />}>
                  <Show when={!viewingHistory()} fallback={history()}>
                    <Show when={!arenaResult()} fallback={<ArenaDetails title={rankingTitle()}
                      rows={arenaRankingRows(view(), state().seats, matchOpening())} />}>
                      <TableFelt view={view()} seats={state().seats} viewpoint={state().viewpoint} compact={compact()}
                        motion={motion.frame()} anchors={anchors} decisions={state().decisions} delta={handDelta}
                        thinkingSeat={waiting()?.seatId} />
                    </Show>
                    <Show when={wide()}><box width={30} flexShrink={0}>{history()}</box></Show>
                  </Show>
                </Show>
              </box>
              <ActionPanel state={state()} actions={options()} selected={selected()} amount={amount()} menu={menu()}
                presets={presets()} presetKey={presetKey()} investment={investment()} result={finalResult()} waiting={waiting()}
                onAmount={value => { setAmount(value); setNotice(null) }} notice={notice()} status={status()} latest={latest()}
                compact={dimensions().width < 75} viewingHistory={viewingHistory()} potOpen={potOpen()} animationLabel={animationLabel[props.speed]} />
            </>
          )}
        </Show>
      </Show>
    </box>
  }>
    <Inspector source={controller} editor={controller} seats={state().seats}
      activeSeat={arena() ? hand()?.actingSeat ?? undefined : undefined} outSeats={shown()?.players.filter(player => player.status === "eliminated").map(player => player.seatId)}
      status={state().endReason ? "Match ended" : "Paused"} onClose={() => queueMicrotask(() => setInspectorOpen(false))} />
  </Show>
}

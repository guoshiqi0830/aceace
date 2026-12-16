import { TextAttributes } from "@opentui/core"
import { onResize, useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createSignal, onCleanup, Show } from "solid-js"
import { ArenaDetails, arenaRankingRows, equityRows, potDetailRows, wrapDetailRows } from "./arena-details"
import type { EffectsConfig } from "./effects-config"
import { matchOutcome } from "./game/match-library"
import type { ReadMatch } from "./game/match-reader"
import { TablePresentation } from "./game/presentation"
import { ReplayController } from "./game/replay"
import type { TablePlayer, Viewpoint } from "./game/views"
import { HistoryPanel } from "./history-panel"
import { Inspector } from "./inspector"
import { animationLabel, type AnimationSpeed } from "./table-animation"
import { TableFelt } from "./table-felt"
import { tableLayout } from "./table-layout"
import { useTableMotion, type TableAnchors } from "./table-replay"
import { colors, decisionLabel, visibleActionLabel } from "./table-theme"

const spectator: Viewpoint = { kind: "spectator" }

export function ReplayScreen(props: { match: ReadMatch; initialHand?: number; speed: AnimationSpeed; effects: EffectsConfig; cycleSpeed: () => void; onBack: () => void }) {
  const dimensions = useTerminalDimensions()
  const controller = new ReplayController(props.match)
  if (props.initialHand !== undefined) controller.seekHand(props.initialHand)
  const seats = props.match.metadata.config.seats
  const isPublic = props.match.metadata.recordingMode === "public"
  const [state, setState] = createSignal(controller.getState())
  const [shown, setShown] = createSignal(state().table)
  const [inspecting, setInspecting] = createSignal(false)
  const [viewLog, setViewLog] = createSignal(false)
  const [offset, setOffset] = createSignal(0)
  const [potOpen, setPotOpen] = createSignal(false)
  const [detailOffset, setDetailOffset] = createSignal(0)
  const initial = new Map(props.match.metadata.config.startingStacks.map(row => [row.seatId, row.stack]))
  const details = () => !!state().analysis || potOpen()
  const detailRows = () => {
    const analysis = state().analysis
    return wrapDetailRows(analysis ? equityRows(analysis, seats) : potDetailRows(shown()), dimensions().width - 6)
  }
  const motion = useTableMotion()
  const anchors: TableAnchors = { board: [], seats: new Map(seats.map(seat => [seat.seatId, { cards: [], lower: false }])) }
  const arena = seats.length > 2
  const layout = () => tableLayout(dimensions().width, dimensions().height, seats.length)
  const fits = () => layout() !== "too-small"
  const compact = () => layout() === "compact"
  const wide = () => dimensions().width >= (arena ? 124 : 94)
  const hasPots = () => !!(shown().hand?.layers || shown().hand?.result?.pots)
  const ranks = () => arena && props.match.complete && state().position === state().total && !state().batch && shown().matchResult
  const detailPage = () => Math.max(1, dimensions().height - 9)
  const logRows = () => Math.max(1, dimensions().height - 10)
  const position = () => `${state().position}/${state().total}`
  let batchId: number | undefined
  const presenter = new TablePresentation(view => {
    motion.clearFrame()
    setShown(view)
  }, identity => controller.completePresentation(identity))

  const stop = controller.subscribe(next => {
    if (state().table.hand?.id !== next.table.hand?.id) { setOffset(0); setDetailOffset(0) }
    setState(next)
    if (!next.batch) {
      batchId = undefined
      presenter.cancel()
      motion.clearFrame()
      setShown(next.table)
    } else if (next.batch.batchId !== batchId) {
      batchId = next.batch.batchId
      const speed = props.speed
      presenter.play(next.batch, speed === "off" || !fits() || viewLog() || potOpen() ? undefined : (event, view, signal) =>
        motion.play(event, view, signal, speed, props.effects, controller.openingStacks(event.handId)))
    }
  })
  onCleanup(() => { stop(); presenter.cancel(); controller.dispose() })
  onResize((width, height) => {
    if (tableLayout(width, height, seats.length) === "too-small") { controller.pause(); controller.closeEquity(); setPotOpen(false) }
    presenter.skip()
  })

  useKeyboard(key => {
    if (inspecting() || key.ctrl || key.meta) return
    if (key.repeated && !["left", "right", "up", "down", "pageup", "pagedown"].includes(key.name)) return
    key.preventDefault()
    if (details()) {
      if (state().analysis && (["[", "]", "left", "right", "s", "p", "space", "r"].includes(key.name) || !isPublic && key.name === "o")) {
        controller.closeEquity()
      } else {
        if (key.name === "escape" || key.name === (potOpen() ? "d" : "e")) {
          controller.closeEquity()
          setPotOpen(false)
        }
        const delta = { up: -1, down: 1, pageup: -detailPage(), pagedown: detailPage() }[key.name]
        if (delta !== undefined) setDetailOffset(value => Math.max(0, Math.min(Math.max(0, detailRows().length - detailPage()), value + delta)))
        return
      }
    }
    switch (key.name) {
      case "escape": props.onBack(); break
      case "p":
      case "space":
        if (state().playing || state().batch && state().position === state().total) { controller.pause(); presenter.skip() }
        else if (fits()) controller.play()
        break
      case "s":
      case "right": controller.stepForward(); break
      case "left": controller.stepBackward(); break
      case "[": controller.previousHand(); break
      case "]": controller.nextHand(); break
      case "r": controller.restart(); break
      case "m": props.cycleSpeed(); presenter.skip(); break
      case "o": controller.toggleOmniscient(); break
      case "e":
        if (fits()) {
          controller.pause()
          presenter.skip()
          setDetailOffset(0)
          void controller.showEquity()
        }
        break
      case "d": if (fits() && hasPots()) { controller.pause(); presenter.skip(); setDetailOffset(0); setPotOpen(true) }; break
      case "h": setViewLog(open => !open); presenter.skip(); break
      case "i": controller.pause(); presenter.skip(); setInspecting(true); break
      case "pageup":
      case "pagedown":
        if (viewLog() || wide()) setOffset(value => Math.max(0, Math.min(shown().history.length - logRows(),
          value + (key.name === "pageup" ? logRows() : -logRows()))))
        break
    }
  })

  const delta = (player: TablePlayer) => {
    const hand = shown().hand
    const opening = hand?.result && controller.openingStacks(hand.id).get(player.seatId)
    return typeof opening === "number" ? player.stack - opening : undefined
  }
  const history = () => <HistoryPanel history={shown().history} seats={seats} decisions={state().decisions} rows={logRows()}
    offset={Math.min(offset(), Math.max(0, shown().history.length - logRows()))} />
  const status = () => {
    if (state().position === 0) return "At start"
    if (state().position !== state().total || state().batch) return state().playing ? "Playing" : "Paused"
    return props.match.complete ? matchOutcome(props.match.metadata.finalResult, seats) : "End of validated prefix"
  }

  return <Show when={inspecting()} fallback={<box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
    <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0} gap={1}>
      <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce · Replay</text>
      <text fg={colors.muted} wrapMode="none" truncate>{`Hand ${shown().hand?.id ?? "—"} · ${position()}`}</text>
    </box>
    <Show when={fits()} fallback={<box flexGrow={1}><text fg={colors.muted}>Enlarge pane for the table</text></box>}>
      <box flexGrow={1} minHeight={0} flexDirection="row" gap={1}>
        <Show when={!details()} fallback={<ArenaDetails title={state().analysis ? "Equity · ↑↓ Scroll · E / Esc Close" : "Pot details · ↑↓ Scroll · D / Esc Close"}
          rows={detailRows()} offset={Math.min(detailOffset(), Math.max(0, detailRows().length - detailPage()))} limit={detailPage()} />}>
          <Show when={!viewLog()} fallback={history()}>
            <Show when={!ranks()} fallback={<ArenaDetails title="Final rankings" rows={arenaRankingRows(shown(), seats, initial)} />}>
              <TableFelt view={shown()} seats={seats} viewpoint={spectator} compact={compact()} motion={motion.frame()}
                anchors={anchors} decisions={state().decisions} delta={delta} />
            </Show>
            <Show when={wide()}><box width={30} flexShrink={0}>{history()}</box></Show>
          </Show>
        </Show>
      </box>
    </Show>
    <box backgroundColor={colors.panel} paddingX={compact() ? 0 : 1} flexShrink={0}>
      <text fg={colors.gold} height={1} wrapMode="none" truncate>{`${status()} · ${state().omniscient ? "Omniscient" : "Normal view"}`}</text>
      <Show when={!state().batch && !details() && state().currentAction}>
        {action => <text fg={colors.muted} height={1} wrapMode="none" truncate>
          {(() => {
            const decision = state().decisions.at(-1)
            return `${visibleActionLabel(action())}${decision?.source === "fallback" ? " · Fallback" : ""}${decision?.requestId === undefined ? "" : ` · #${decision.requestId}`}${decision?.elapsedMs !== undefined ? ` · ${decisionLabel(decision, seats)}` : ""}`
          })()}
        </text>}
      </Show>
      <Show when={!potOpen()}>
        <text fg={colors.ink} height={1} wrapMode="none" truncate>{state().analysis
          ? state().position === state().total ? "← Back" : "P / Space Play · ←/→ Step · S Next"
          : `P ${state().playing ? "Pause" : "Play"} · ←/→ Step · S Next · H Log`}</text>
        <text fg={colors.muted} height={1} wrapMode="none" truncate>{`[ ] Hand · R Restart${state().analysis
          ? isPublic ? "" : " · O View" : " · M " + animationLabel[props.speed]}`}</text>
      </Show>
      <text fg={colors.muted} height={1} wrapMode="none" truncate>{state().analysis ? "E / Esc Close · ↑↓ Scroll" : potOpen() ? "D / Esc Close · ↑↓ Scroll" : `E Equity · I Inspect${hasPots() ? " · D Pots" : ""}${isPublic ? "" : ` · O ${state().omniscient ? "Hide cards" : "Reveal cards"}`} · Esc History`}</text>
    </box>
  </box>}>
    <Inspector source={controller} seats={seats} publicRecord={isPublic} status="Read only" outSeats={shown().players.filter(row => row.status === "eliminated").map(row => row.seatId)} requestId={state().decisionId}
      replayPosition={`Replay position ${position()} · Hand ${state().table.hand?.id ?? "—"}`} onClose={() => queueMicrotask(() => setInspecting(false))} />
  </Show>
}

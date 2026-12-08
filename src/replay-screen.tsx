import { TextAttributes } from "@opentui/core"
import { onResize, useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createSignal, onCleanup, Show } from "solid-js"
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
import { tableFits } from "./table-layout"
import { useTableMotion, type TableAnchors } from "./table-replay"
import { colors, visibleActionLabel } from "./table-theme"

const spectator: Viewpoint = { kind: "spectator" }
const noDecisions = [] as const

export function ReplayScreen(props: { match: ReadMatch; speed: AnimationSpeed; effects: EffectsConfig; cycleSpeed: () => void; onBack: () => void }) {
  const dimensions = useTerminalDimensions()
  const controller = new ReplayController(props.match)
  const seats = props.match.metadata.config.seats
  const isPublic = props.match.metadata.recordingMode === "public"
  const [state, setState] = createSignal(controller.getState())
  const [shown, setShown] = createSignal(state().table)
  const [inspecting, setInspecting] = createSignal(false)
  const [viewLog, setViewLog] = createSignal(false)
  const [offset, setOffset] = createSignal(0)
  const motion = useTableMotion()
  const anchors: TableAnchors = { board: [], seats: new Map(seats.map(seat => [seat.seatId, { cards: [], lower: false }])) }
  const fits = () => tableFits(dimensions().width, dimensions().height)
  const compact = () => dimensions().width < 58 || dimensions().height < 29
  const wide = () => dimensions().width >= 94
  const logRows = () => Math.max(1, dimensions().height - 10)
  const position = () => `${state().position}/${state().total}`
  let batchId: number | undefined
  const presenter = new TablePresentation(view => {
    motion.clearFrame()
    setShown(view)
  }, identity => controller.completePresentation(identity))

  const stop = controller.subscribe(next => {
    if (state().table.hand?.id !== next.table.hand?.id) setOffset(0)
    setState(next)
    if (!next.batch) {
      batchId = undefined
      presenter.cancel()
      motion.clearFrame()
      setShown(next.table)
    } else if (next.batch.batchId !== batchId) {
      batchId = next.batch.batchId
      const speed = props.speed
      presenter.play(next.batch, speed === "off" || !fits() || viewLog() ? undefined : (event, view, signal) =>
        motion.play(event, view, signal, speed, props.effects, controller.openingStacks(event.handId)))
    }
  })
  onCleanup(() => { stop(); presenter.cancel(); controller.dispose() })
  onResize((width, height) => {
    if (!tableFits(width, height)) controller.pause()
    presenter.skip()
  })

  useKeyboard(key => {
    if (inspecting() || key.ctrl || key.meta) return
    if (key.repeated && !["left", "right", "pageup", "pagedown"].includes(key.name)) return
    key.preventDefault()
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
  const history = () => <HistoryPanel history={shown().history} seats={seats} decisions={noDecisions} rows={logRows()}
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
        <Show when={!viewLog()} fallback={history()}>
          <TableFelt view={shown()} seats={seats} viewpoint={spectator} compact={compact()} motion={motion.frame()}
            anchors={anchors} decisions={noDecisions} delta={delta} />
          <Show when={wide()}><box width={30} flexShrink={0}>{history()}</box></Show>
        </Show>
      </box>
    </Show>
    <box backgroundColor={colors.panel} paddingX={compact() ? 0 : 1} flexShrink={0}>
      <text fg={colors.gold} height={1} wrapMode="none" truncate>{`${status()} · ${state().omniscient ? "Omniscient" : "Normal view"}`}</text>
      <Show when={!compact() && !state().batch && state().currentAction}>
        {action => <text fg={colors.muted} height={1} wrapMode="none" truncate>{visibleActionLabel(action())}</text>}
      </Show>
      <text fg={colors.ink} height={1} wrapMode="none" truncate>{`P ${state().playing ? "Pause" : "Play"} · ←/→ Step · S Next · H Log`}</text>
      <text fg={colors.muted} height={1} wrapMode="none" truncate>{`[ ] Hand · R Restart · M ${animationLabel[props.speed]}`}</text>
      <text fg={colors.muted} height={1} wrapMode="none" truncate>{`I Inspect${isPublic ? "" : ` · O ${state().omniscient ? "Hide cards" : "Reveal cards"}`} · Esc History`}</text>
    </box>
  </box>}>
    <Inspector source={controller} seats={seats} publicRecord={isPublic} status="Read only" requestId={state().decisionId}
      replayPosition={`Replay position ${position()} · Hand ${state().table.hand?.id ?? "—"}`} onClose={() => setInspecting(false)} />
  </Show>
}

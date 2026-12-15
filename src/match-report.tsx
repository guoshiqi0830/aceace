import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { exportReport } from "./analytics/export"
import type { MatchReport, ReportPlayer } from "./analytics/match-report"
import type { EffectsConfig } from "./effects-config"
import type { ReadMatch } from "./game/match-reader"
import { ProfitChart } from "./profit-chart"
import { ReplayScreen } from "./replay-screen"
import type { AnimationSpeed } from "./table-animation"
import { chips, colors, signedChips } from "./table-theme"

const tabs = ["Overview", "Players", "Graph", "AI", "Replay"]
const pct = (n: number | null) => n == null ? "—" : (100 * n).toFixed(1) + "%"
const fixed = (n: number | null) => n == null ? "—" : n === Infinity ? "∞" : n.toFixed(2)
const time = (ms: number | null) => ms == null ? "—" : (ms / 1000).toFixed(2) + "s"
const count = (n: number | null) => n == null ? "—" : chips(n)
const duration = (ms: number) => `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`

function PlayerLine(props: { player: ReportPlayer; wide: boolean }) {
  const p = props.player
  return <box flexDirection={props.wide ? "row" : "column"} flexShrink={0} marginBottom={props.wide ? 0 : 1}>
    <text fg={colors.ink} flexGrow={1} minWidth={0} truncate height={1} wrapMode="none">{`${p.rank}  ${p.name}`}</text>
    <Show when={props.wide} fallback={
      <text fg={colors.muted}>{`Stack ${chips(p.stack)} · Net ${signedChips(p.net)} · BB/100 ${fixed(p.bb100)}\nVPIP ${pct(p.vpip)} · PFR ${pct(p.pfr)}`}</text>
    }>
      <text fg={p.net > 0 ? colors.mint : p.net < 0 ? colors.error : colors.ink} flexShrink={0}>
        {chips(p.stack).padStart(11) + signedChips(p.net).padStart(12) + fixed(p.bb100).padStart(11) + pct(p.vpip).padStart(9) + pct(p.pfr).padStart(9)}
      </text>
    </Show>
  </box>
}

function PlayerDetail(props: { player: ReportPlayer; ai: boolean }) {
  const p = props.player
  return <box marginBottom={1} flexShrink={0}>
    <text fg={colors.mint} attributes={TextAttributes.BOLD}>{`${p.name}  ·  ${p.seatId}  ·  ${p.hands} ${p.hands === 1 ? "hand" : "hands"}`}</text>
    <Show when={props.ai && p.ai} fallback={
      <>
        <text fg={colors.ink}>{`Net BB ${fixed(p.netBB)}    BB/100 ${fixed(p.bb100)}    All-in ${p.allIns}`}</text>
        <text fg={colors.muted}>{`VPIP ${pct(p.vpip)}    PFR ${pct(p.pfr)}    3Bet ${pct(p.threeBet)}    Fold to raise ${pct(p.foldToRaise)}`}</text>
        <text fg={colors.muted}>{`WTSD ${pct(p.wtsd)}    W$SD ${pct(p.wsd)}    AF ${fixed(p.af)}`}</text>
      </>
    }>{ai => <>
      <text fg={colors.ink}>{`Actions ${ai().actions}    Fallbacks ${ai().fallbacks} (${pct(ai().fallbackRate)})    Error ${pct(ai().errorRate)}`}</text>
      <text fg={colors.muted}>{`Avg ${time(ai().avgMs)}    P50 ${time(ai().p50Ms)}    P95 ${time(ai().p95Ms)}`}</text>
      <text fg={colors.muted}>{`Timeout ${pct(ai().timeoutRate)}    Illegal ${pct(ai().illegalRate)}`}</text>
      <text fg={colors.muted}>{`Tokens in ${count(ai().inputTokens)}    out ${count(ai().outputTokens)}    total ${count(ai().tokens)}    /100 hands ${fixed(ai().tokens100)}`}</text>
    </>}</Show>
  </box>
}

export function ReportScreen(props: {
  match: ReadMatch; report: MatchReport; live?: boolean
  speed: AnimationSpeed; effects: EffectsConfig; cycleSpeed: () => void; onBack: () => void
}) {
  const report = props.report
  const dims = useTerminalDimensions()
  const [tab, setTab] = createSignal(0)
  const [solo, setSolo] = createSignal(-1)
  const [stack, setStack] = createSignal(false)
  const [cursor, setCursor] = createSignal(0)
  const [replay, setReplay] = createSignal<number>()
  const [message, setMessage] = createSignal("")
  const narrow = () => dims().width < 65
  const body = () => Math.max(1, dims().height - 10)
  const start = () => Math.max(0, cursor() - body() + 1)
  const win = report.biggestWin
  const name = (id: string) => report.players.find(p => p.seatId === id)!.name
  const hints = [
    win ? "P Pot · W Win · ↑↓ Scroll" : "P Pot · ↑↓ Scroll",
    "↑↓ Scroll", "←→ All / player · U BB / chips", "↑↓ Scroll", "↑↓ Hand · Enter Replay",
  ]
  const wide = () => dims().width >= 78 && report.players.every(p =>
    chips(p.stack).length < 11 && signedChips(p.net).length < 12 && fixed(p.bb100).length < 11)
  let scroll: ScrollBoxRenderable | undefined
  let saving = false
  async function save() {
    if (saving) return
    saving = true
    try { setMessage("CSV · " + await exportReport(report)) }
    catch { setMessage("Could not write CSV to ~/.aceace/reports") }
    finally { saving = false }
  }
  function select(index: number) {
    setTab(index)
    setCursor(0)
    scroll?.scrollTo(0)
  }
  useKeyboard(key => {
    if (replay() || key.ctrl || key.meta) return
    key.preventDefault()
    if (key.repeated && !["up", "down", "pageup", "pagedown"].includes(key.name)) return
    setMessage("")
    if (key.name === "escape") return props.onBack()
    if (key.name === "x") return void save()
    if (/^[1-5]$/.test(key.name)) return select(Number(key.name) - 1)
    if (key.name === "tab") return select((tab() + (key.shift ? 4 : 1)) % 5)
    const step = key.name === "left" ? -1 : key.name === "right" ? 1 : 0
    if (step) {
      if (tab() !== 2) return select((tab() + step + 5) % 5)
      const size = report.players.length + 1
      setSolo(i => (i + 1 + step + size) % size - 1)
      scroll?.scrollTo(0)
    }
    if (tab() === 2 && key.name === "u") setStack(value => !value)
    const delta = { up: -1, down: 1, pageup: -body(), pagedown: body() }[key.name]
    if (delta) {
      if (tab() === 4) setCursor(i => Math.max(0, Math.min(report.count - 1, i + delta)))
      else scroll?.scrollBy(delta)
    }
    if (tab() === 0 && key.name === "p") setReplay(report.biggestPot.handId)
    if (tab() === 0 && key.name === "w" && win) setReplay(win.handId)
    if (tab() === 4 && key.name === "return") setReplay(report.keyHands[cursor()].handId)
  })

  return <Show when={replay()} keyed fallback={
    <box width="100%" height="100%" backgroundColor={colors.background} paddingX={1}>
      <box flexDirection="row" justifyContent="space-between" height={1}>
        <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ MATCH REPORT</text>
        <text fg={report.completed ? colors.mint : colors.error}>{report.completed ? "Final" : "Settled hands only"}</text>
      </box>
      <text fg={colors.muted} marginBottom={1}>
        {`${report.count} ${report.count === 1 ? "hand" : "hands"} · ${report.players.length} players · ${narrow() ? "" : "Blinds "}${report.blinds.small}/${report.blinds.big} · ${duration(report.durationMs)}`}
      </text>
      <box height={1} flexDirection="row" gap={1} marginBottom={1}>
        <For each={tabs}>{(label, index) =>
          <text fg={tab() === index() ? colors.blackSuit : colors.muted} bg={tab() === index() ? colors.gold : colors.panel}>
            {narrow() ? `${index() + 1} ${["Main", "Seats", "Graph", "AI", "Play"][index()]}` : ` ${index() + 1} ${label} `}
          </text>
        }</For>
      </box>
      <scrollbox ref={node => { scroll = node }} flexBasis={0} flexGrow={1} minHeight={0} scrollY scrollX={false}>
        <Switch>
          <Match when={tab() === 0}>
            <Show when={wide()}>
              <box flexDirection="row" justifyContent="space-between" height={1}>
                <text fg={colors.dim}>#  Player</text>
                <text fg={colors.dim}>{"Stack".padStart(11) + "Net".padStart(12) + "BB/100".padStart(11) + "VPIP".padStart(9) + "PFR".padStart(9)}</text>
              </box>
            </Show>
            <For each={report.players}>{p => <PlayerLine player={p} wide={wide()} />}</For>
            <box marginTop={1} paddingX={1} backgroundColor={colors.panel} flexShrink={0}>
              <text fg={colors.gold}>{`P  Biggest pot · Hand #${report.biggestPot.handId} · ${chips(report.biggestPot.amount)} chips`}</text>
              <Show when={win}><text fg={colors.mint}>{win && `W  Biggest win · Hand #${win.handId} · ${name(win.seatId)} ${signedChips(win.amount)}`}</text></Show>
              <text fg={colors.ink}>{`Decisions ${report.actions} · Fallbacks ${report.fallbacks}`}</text>
            </box>
            <Show when={wide() && dims().height >= 22 + 2 * report.players.length}>
              <box marginTop={1} flexShrink={0}>
                <ProfitChart players={report.players} selected={-1} chips={false}
                  width={dims().width - 4} height={dims().height - report.players.length - 14} />
              </box>
            </Show>
          </Match>
          <Match when={tab() === 1 || tab() === 3}>
            <Show when={tab() === 3 && !props.live && props.match.metadata.recordingMode === "public"}>
              <text fg={colors.gold} marginBottom={1}>Public · Private decision data unavailable</text>
            </Show>
            <For each={report.players.filter(p => tab() === 1 || p.ai)}>{p => <PlayerDetail player={p} ai={tab() === 3} />}</For>
            <text fg={colors.dim}>— No opportunity or unavailable data</text>
          </Match>
          <Match when={tab() === 2}>
            <ProfitChart players={report.players} selected={solo()} chips={stack()} width={dims().width - 4} height={body()} />
          </Match>
          <Match when={tab() === 4}>
            <text fg={colors.mint}>Hands by pot size</text>
            <For each={report.keyHands.slice(start(), start() + body())}>{(row, i) =>
              <text height={1} fg={start() + i() === cursor() ? colors.gold : colors.ink}>
                {`${start() + i() === cursor() ? "›" : " "} Hand #${row.handId}   ${chips(row.amount)} chips`}
              </text>
            }</For>
          </Match>
        </Switch>
      </scrollbox>
      <Show when={message()}><text fg={colors.gold} wrapMode="char">{message()}</text></Show>
      <text height={1} flexShrink={0} fg={colors.mint}>{hints[tab()]}</text>
      <text height={1} flexShrink={0} fg={colors.muted}>1–5 / Tab · X CSV · Esc Back</text>
    </box>
  }>{hand => <ReplayScreen match={props.match} initialHand={hand} speed={props.speed} cycleSpeed={props.cycleSpeed}
    effects={props.effects} onBack={() => queueMicrotask(() => setReplay(undefined))} />}</Show>
}

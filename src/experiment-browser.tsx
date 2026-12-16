import { TextAttributes } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { GameConfig } from "./config"
import { ExperimentSetup, type Setup } from "./experiment-setup"
import { localExperiment, resumeSetup } from "./benchmark/session"
import { compareStrategies } from "./benchmark/lab"
import { benchmarkDirectory, browseExperiment, listExperiments, type ExperimentInfo } from "./benchmark/saved"
import { colors } from "./table-theme"

type Snapshot = Awaited<ReturnType<typeof browseExperiment>>
type Comparison = ReturnType<typeof compareStrategies>
type Line = { text: string, color?: string, active?: boolean }
const fmt = (n: number | null) => n === null ? "—" : n.toFixed(2)
const fit = (s: string, width: number) => s.length > width ? s.slice(0, width - 1) + "…" : s.padEnd(width)

function comparisonRows(r: Comparison): Line[] {
  const note = r.uncertainty === "insufficient-groups" ? "Uncertain · fewer than 10 groups"
    : r.uncertainty === "includes-zero" ? "Uncertain · interval includes zero" : "Interval excludes zero"
  return [
    { text: "A  " + r.aliasA, color: colors.mint },
    { text: "   " + r.handsA + " hands · " + fmt(r.bb100A) + " BB/100" },
    { text: "B  " + r.aliasB, color: colors.sky },
    { text: "   " + r.handsB + " hands · " + fmt(r.bb100B) + " BB/100" },
    { text: "" },
    { text: "A − B   " + fmt(r.deltaBB100) + " BB/100", color: colors.gold },
    { text: r.resamples ? "95% CI  [" + fmt(r.low95) + ", " + fmt(r.high95) + "]" : "95% CI  unavailable" },
    { text: note, color: colors.gold },
    { text: "" },
    { text: "Groups   " + r.completeGroups + " complete · " + r.excludedGroups + " partial" },
    { text: "Matches  " + r.includedMatches + " used · " + r.excludedMatches + " excluded" },
  ]
}

export function ExperimentBrowser(props: { config: GameConfig, onBack: () => void }) {
  const root = benchmarkDirectory()
  const [setup, setSetup] = createSignal<Setup>()
  const dimensions = useTerminalDimensions()
  const fits = () => dimensions().width >= 42 && dimensions().height >= 18
  const width = () => Math.min(82, dimensions().width - 6)
  const page = () => Math.max(1, dimensions().height - 7)
  const [list, setList] = createSignal<ExperimentInfo[]>([])
  const [index, setIndex] = createSignal(0)
  const [snapshot, setSnapshot] = createSignal<Snapshot>()
  const [cursor, setCursor] = createSignal(0)
  const [left, setLeft] = createSignal<string>()
  const [report, setReport] = createSignal<Comparison>()
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal("")
  let pending: AbortController | undefined
  const begin = () => {
    pending?.abort()
    pending = new AbortController()
    setBusy(true)
    setNotice("")
    return pending.signal
  }
  onCleanup(() => pending?.abort())

  async function refresh(preferred?: string) {
    const signal = begin()
    const selected = preferred ?? list()[index()]?.id
    setReport()
    setSnapshot()
    setLeft()
    try {
      const rows = await listExperiments(root)
      if (signal.aborted) return
      setList(rows)
      setIndex(Math.max(0, rows.findIndex(row => row.id === selected)))
    } catch {
      if (!signal.aborted) { setList([]); setNotice("Cannot read experiments") }
    } finally { if (!signal.aborted) setBusy(false) }
  }
  void refresh()

  async function open(id: string, pair?: [string, string]) {
    const signal = begin()
    try {
      const data = await browseExperiment(root, id, signal)
      if (signal.aborted) return
      const result = pair && compareStrategies(data.matches, data.roster, pair[0], pair[1])
      setSnapshot(data)
      setCursor(0)
      setLeft()
      setReport(result)
    } catch (error) {
      if (signal.aborted) return
      setSnapshot()
      setReport()
      setLeft()
      const reason = error instanceof Error ? error.message : ""
      if (reason.includes("budget")) return setNotice("Budget conflict · cannot compare")
      setNotice(reason === "Running" ? "Running · refresh after it stops"
        : reason === "Changed" ? "Results changed · R Refresh" : "Damaged experiment · cannot compare")
    } finally { if (!signal.aborted) setBusy(false) }
  }

  async function closeSetup(id?: string, status?: string) {
    setSetup()
    if (!status) return
    await refresh(id)
    if (id && status === "complete") await open(id)
    else if (id && list()[index()]?.status === "Partial") setNotice(status + " · U Resume")
    else setNotice(status)
  }

  useKeyboard(key => {
    if (setup() || key.ctrl || key.meta || key.repeated && !["up", "down"].includes(key.name)) return
    key.preventDefault()
    if (key.name === "escape") {
      if (busy()) { pending?.abort(); setBusy(false) }
      else if (report()) setReport()
      else if (left()) setLeft()
      else if (snapshot()) void refresh()
      else props.onBack()
      return
    }
    if (!fits() || busy()) return
    const data = snapshot(), result = report()
    if (!data && key.name === "n") {
      setNotice("")
      setSetup({ spec: localExperiment(), resume: false, tokens: 0, requests: 0 })
      return
    }
    if (!data && key.name === "u") {
      const item = list()[index()]
      if (!item) return
      if (item.status === "Complete") return setNotice("Already complete · Enter Open")
      try {
        setNotice("")
        setSetup({ ...resumeSetup(root, item.id), resume: true })
      } catch (error) {
        setNotice(error instanceof Error && error.constructor === Error ? error.message : "Cannot load setup")
      }
      return
    }
    if (key.name === "r") {
      if (data) void open(data.id, result ? [result.aliasA, result.aliasB] : undefined)
      else void refresh()
      return
    }
    if (result) return
    const step = { up: -1, down: 1, pageup: -page(), pagedown: page() }[key.name]
    if (step) {
      setNotice("")
      const move = (i: number, n: number) => Math.max(0, Math.min(n - 1, i + step))
      if (data) setCursor(i => move(i, data.players.length))
      else setIndex(i => move(i, list().length))
    }
    if (key.name !== "return") return
    if (!data) {
      const item = list()[index()]
      if (item) void open(item.id)
      return
    }
    const current = data.players[cursor()]?.alias
    if (!current) return
    const a = left()
    if (!a) { setLeft(current); setCursor(i => (i + 1) % data.players.length) }
    else if (a !== current) void open(data.id, [a, current])
    else setNotice("Choose a different alias for B")
  })

  const rows = createMemo<Line[]>(() => {
    const data = snapshot(), result = report()
    if (busy()) return [{ text: "Reading experiments…" }]
    if (result) return comparisonRows(result)
    if (!data) {
      if (!list().length) return [{ text: "No experiments yet" }, { text: "Press N to configure a local run.", color: colors.muted }]
      const start = Math.max(0, index() - page() + 1)
      return list().slice(start, start + page()).map((item, i) => ({
        text: fit(item.id, width() - 21) + " " + item.status.padEnd(9) + item.progress,
        active: start + i === index(), color: item.status === "Damaged" || item.status === "Failed" ? colors.error : colors.ink,
      }))
    }
    if (!data.players.length) return [{ text: "No completed matches" }]
    const wide = width() >= 64
    const nameWidth = width() - (wide ? 50 : 24)
    const pct = (x: number | null) => (x === null ? "—" : (100 * x).toFixed(1) + "%").padStart(8)
    const selected = data.players[cursor()]
    return [
      { text: "  # " + fit("Alias", nameWidth) + "  Hands    BB/100" + (wide ? "    Net BB    VPIP     PFR" : ""), color: colors.muted },
      ...data.players.map((p, i) => ({
        text: "  " + p.rank + " " + fit(p.alias, nameWidth) + String(p.hands).padStart(7) + fmt(p.bb100).padStart(10)
          + (wide ? fmt(p.netBB).padStart(10) + pct(p.vpip) + pct(p.pfr) : ""),
        active: i === cursor(), color: p.alias === left() ? colors.mint : colors.ink,
      })),
      { text: "A · " + (left() ?? selected?.alias ?? "—"), color: colors.mint },
      ...(left() ? [{ text: "B · " + selected?.alias, color: colors.sky }] : []),
      { text: "Version · " + selected?.strategyVersion, color: colors.muted },
    ]
  })
  const help = () => {
    if (busy()) return "Esc Cancel"
    if (report()) return "R Recalculate · Esc Rankings"
    if (left()) return "↑↓ B · Enter Compare · Esc Cancel"
    if (snapshot()) return snapshot()!.players.length ? "↑↓ Select · Enter Pick A · R Refresh" : "R Refresh"
    return list().length ? "N New · U Resume · Enter Open · R" : "N New · R Refresh"
  }
  return <Show when={setup()} keyed fallback={<box width="100%" height="100%" backgroundColor={colors.background} alignItems="center" paddingX={1}>
    <Show when={fits()} fallback={<text fg={colors.gold}>Lab · Resize to 42×18 · Esc Back</text>}>
      <box width="100%" maxWidth={86} height="100%" border borderStyle="rounded" borderColor={colors.border}
        paddingX={1} backgroundColor={colors.panel}>
        <text fg={colors.gold} attributes={TextAttributes.BOLD}>{report() ? "♠ Strategy Lab · A/B" : snapshot() ? "♠ Lab · Leaderboard" : "♠ Lab · Experiments"}</text>
        <text fg={colors.muted} height={1} truncate wrapMode="none">{snapshot()
          ? snapshot()!.id + " · " + snapshot()!.matches.length + "/" + snapshot()!.planned
          : "↑↓ Select · R Refresh · " + list().length + " runs"}</text>
        <box flexGrow={1} minHeight={0}>
          <For each={rows()}>{row => <text height={1} truncate wrapMode="none"
            bg={row.active ? colors.felt : undefined} fg={row.active ? colors.gold : row.color ?? colors.ink}>
            {(row.active ? "› " : "  ") + row.text}
          </text>}</For>
        </box>
        <text height={1} fg={notice() ? colors.error : colors.muted} wrapMode="none" truncate>
          {notice() || (!snapshot() && list()[index()] ? list()[index()].id + " · Esc Back" : "Esc Back")}
        </text>
        <text height={1} fg={colors.ink}>{help()}</text>
      </box>
    </Show>
  </box>}>
    {draft => <ExperimentSetup root={root} setup={draft} config={props.config} close={closeSetup} />}
  </Show>
}

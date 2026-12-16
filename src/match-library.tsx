import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { EffectsConfig } from "./effects-config"
import { listMatches, matchOutcome, type LibraryEntry } from "./game/match-library"
import { readMatch, type ReadMatch } from "./game/match-reader"
import type { MatchMetadata } from "./game/recording-types"
import { terminalText } from "./game/trace"
import { avatarGlyph, playerIdentity } from "./player-identity"
import { matchReport, type MatchReport } from "./analytics/match-report"
import { ReportScreen } from "./match-report"
import { ReplayScreen } from "./replay-screen"
import type { AnimationSpeed } from "./table-animation"
import { chips, colors, signedChips } from "./table-theme"

const issueLabel = { unavailable: "Metadata unavailable", invalid: "Damaged metadata", unsupported: "Unsupported schema" } as const

function sourceStatus(metadata: MatchMetadata): string {
  if (metadata.status === "running") return "Unfinalized · May be active"
  if (metadata.status === "interrupted") return "Incomplete · Interrupted"
  if (metadata.integrity !== "complete") return "Incomplete"
  return "Complete"
}

function Detail(props: { entry: LibraryEntry; match?: ReadMatch; note: string; refScroll: (scroll: ScrollBoxRenderable) => void }) {
  const data = () => props.match?.metadata ?? props.entry.metadata
  const result = () => props.match?.complete ? props.match.metadata.finalResult : null
  const lastRecord = () => props.match?.records.at(-1)
  const lastSettlement = () => props.match?.records.findLast(row => row.type === "hand-settled")
  const lastBalances = () => {
    const ending = lastRecord()
    return ending?.type === "match-interrupted" ? ending.stacks : lastSettlement()?.stacks
  }
  const lastPot = () => {
    const ending = lastRecord()
    return result()?.pot ?? (ending?.type === "match-interrupted" ? ending.pot : undefined)
  }
  return <scrollbox ref={props.refScroll} flexGrow={1} minHeight={0} scrollY scrollX={false}>
    <text fg={colors.gold} attributes={TextAttributes.BOLD}>Match details</text>
    <text fg={colors.muted} wrapMode="word">{props.entry.id}</text>
    <text fg={colors.muted} wrapMode="word">{terminalText(props.entry.path)}</text>
    <text fg={props.match?.complete ? colors.gold : colors.muted} wrapMode="word">
      {props.match?.complete ? "Validation passed" : props.note || (props.entry.issue ? issueLabel[props.entry.issue] : "Validation pending")}
    </text>
    <Show when={data()}>
      {meta => <>
        <text fg={colors.ink} marginTop={1} wrapMode="word">
          {`V${meta().schemaVersion} · ${meta().config.seats.length} seats · ${meta().config.mode === "human" ? "Play" : "Watch"} · ${meta().recordingMode === "full" ? "Full · Contains private data" : "Public · Private traces unavailable"}`}
        </text>
        <text fg={colors.ink} wrapMode="word">{`Started ${new Date(meta().startedAt).toLocaleString()}`}</text>
        <text fg={colors.ink} wrapMode="word">
          {`${props.match ? props.match.records.filter(event => event.type === "hand-settled").length : meta().completedHands} hands · ${matchOutcome(result(), meta().config.seats)}`}
        </text>
        <Show when={lastPot()}>
          {pot => <text fg={colors.muted} wrapMode="word">{`Last recorded pot ${chips(pot())}`}</text>}
        </Show>
        <For each={meta().config.seats}>
          {seat => {
            const start = () => meta().config.startingStacks.find(player => player.seatId === seat.seatId)?.stack
            const finish = () => (result()?.players ?? lastBalances())?.find(player => player.seatId === seat.seatId)?.stack
            const eliminated = () => lastSettlement()?.result.players?.some(player => player.seatId === seat.seatId && player.status === "eliminated")
              ?? (rank() !== undefined && finish() === 0)
            const rank = () => result()?.rankings?.find(row => row.seatId === seat.seatId)?.rank
            return <box marginTop={1}>
              <text fg={colors.gold} wrapMode="word">{`${avatarGlyph(playerIdentity(seat, seat.type).avatarId)} ${seat.name} · Seat ${seat.seatId}${rank() ? ` · Rank ${rank()}` : ""}${eliminated() ? " · OUT" : ""}`}</text>
              <text fg={colors.ink} wrapMode="word">{`Start ${chips(start()!)}${finish() === undefined ? "" : ` · ${result() ? "Final" : "Last recorded"} ${chips(finish()!)} (${signedChips(finish()! - start()!)})`}`}</text>
              <Show when={seat.provider || seat.modelId}>
                <text fg={colors.muted} wrapMode="word">
                  {`Model ${seat.modelId ?? seat.provider}${seat.provider === "codex" ? " · Codex Experimental" : seat.provider && seat.modelId ? ` · ${seat.provider}` : ""}${seat.timeoutMs === undefined ? "" : ` · ${seat.timeoutMs} ms`}`}
                </text>
              </Show>
              <Show when={seat.profileId || seat.connectionId || seat.strategy}>
                <text fg={colors.muted} wrapMode="word">{[seat.profileId && `Profile ${seat.profileId}`, seat.connectionId && `Connection ${seat.connectionId}`, seat.strategy && "Initial strategy v1"].filter(Boolean).join(" · ")}</text>
              </Show>
              <Show when={seat.requestOptions && Object.keys(seat.requestOptions).length}>
                <text fg={colors.muted} wrapMode="word">{`Options ${JSON.stringify(seat.requestOptions)}`}</text>
              </Show>
            </box>
          }}
        </For>
      </>}
    </Show>
    <For each={props.match?.issues ?? []}>{issue => <text fg={colors.error} wrapMode="word">{issue}</text>}</For>
  </scrollbox>
}

export function MatchLibrary(props: { speed: AnimationSpeed; effects: EffectsConfig; cycleSpeed: () => void; onBack: () => void }) {
  const dims = useTerminalDimensions()
  const [entries, setEntries] = createSignal<LibraryEntry[]>([])
  const [cursor, setCursor] = createSignal(0)
  const [selected, setSelected] = createSignal<LibraryEntry>()
  const [match, setMatch] = createSignal<ReadMatch>()
  const [report, setReport] = createSignal<MatchReport>()
  const [replay, setReplay] = createSignal<ReadMatch>()
  const [note, setNote] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const tight = () => dims().width < 82
  const rows = () => Math.max(1, Math.floor((dims().height - 5) / (tight() ? 3 : 1)))
  const start = () => Math.max(0, cursor() - rows() + 1)
  let generation = 0
  let details: ScrollBoxRenderable | undefined
  onCleanup(() => { generation++ })

  async function refresh() {
    const ticket = ++generation
    const previous = entries()[cursor()]?.id
    setBusy(true)
    setNote("")
    try {
      const list = await listMatches()
      if (ticket !== generation) return
      setCursor(Math.max(0, list.findIndex(item => item.id === previous)))
      setEntries(list)
    } catch { if (ticket === generation) setNote("Match directory could not be read.") }
    finally { if (ticket === generation) setBusy(false) }
  }

  async function openDetails(entry: LibraryEntry) {
    const ticket = ++generation
    setSelected(entry)
    setMatch(undefined)
    setBusy(true)
    setNote("Validating events…")
    try {
      const data = await readMatch(entry.path)
      if (ticket !== generation) return
      setMatch(data)
      setNote(data.complete ? "" : data.status === "running" ? "Unfinalized · May be active" : "Incomplete · Validated prefix only")
    } catch (error) {
      if (ticket === generation) setNote(error instanceof Error ? error.message : "Match could not be read.")
    } finally { if (ticket === generation) setBusy(false) }
  }

  onMount(() => { void refresh() })
  useKeyboard(key => {
    if (report() || replay() || key.ctrl || key.meta) return
    key.preventDefault()
    if (key.name === "escape" && !key.repeated) {
      if (!selected()) { props.onBack(); return }
      generation++
      setSelected(undefined); setMatch(undefined); setBusy(false); setNote("")
      return
    }
    if (busy()) return
    const delta = key.name === "up" ? -1 : key.name === "down" ? 1 : key.name === "pageup" ? -rows() : key.name === "pagedown" ? rows() : 0
    if (delta) {
      if (selected()) details?.scrollBy(delta)
      else setCursor(index => Math.min(Math.max(0, entries().length - 1), Math.max(0, index + delta)))
      return
    }
    if (key.repeated) return
    if (key.name === "t" && match()) {
      setReport(matchReport(match()!))
      return
    }
    if (key.name === "r") {
      const entry = selected()
      if (entry) void openDetails(entry)
      else void refresh()
    }
    if (key.name === "return") {
      const loaded = match()
      if (selected()) {
        if (loaded?.records.some(record => record.type === "hand-started")) setReplay(loaded)
      } else if (entries()[cursor()]) void openDetails(entries()[cursor()])
    }
  })

  return <Show when={report()} keyed fallback={<Show when={replay()} keyed fallback={<box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
    <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce · Match History</text>
    <Show when={selected()} keyed fallback={<box flexGrow={1} minHeight={0} overflow="hidden">
      <Show when={entries().length} fallback={
        <text fg={colors.muted}>{busy() ? "Loading matches…" : note() || "No saved matches"}</text>
      }>
        <For each={entries().slice(start(), start() + rows())}>
          {(entry, index) => {
            const active = () => start() + index() === cursor()
            const displayDate = () => entry.metadata ? new Date(entry.startedAt).toLocaleString() : "Start unknown"
            const meta = entry.metadata
            const summary = meta ? `${meta.config.seats.length} seats · ${meta.config.mode === "human" ? "Play" : "Watch"} · ${meta.completedHands} hands · ${meta.recordingMode === "public" ? "Public" : "Full"} · ${sourceStatus(meta)}`
              : issueLabel[entry.issue]
            const names = meta ? meta.config.seats.slice(0, 2).map(seat => seat.name).join(" vs ")
              + (meta.config.seats.length > 2 ? ` +${meta.config.seats.length - 2}` : "") : entry.id
            const outcome = meta?.integrity === "complete" && meta.status !== "running" && matchOutcome(meta.finalResult, meta.config.seats)
            return <box height={tight() ? 3 : 1} backgroundColor={active() ? colors.felt : colors.background}>
              <text height={1} fg={active() ? colors.gold : colors.ink} wrapMode="none" truncate>
                {`${active() ? "›" : " "} ${tight() ? names : `${displayDate()} · ${summary}${outcome ? ` · ${outcome}` : ""} · ${names}`}`}
              </text>
              <Show when={tight()}>
                <text height={1} fg={colors.muted} wrapMode="none" truncate>
                  {`  ${displayDate()}${meta ? ` · ${meta.config.seats.length} seats · ${meta.config.mode === "human" ? "Play" : "Watch"} · ${meta.completedHands}h · ${meta.recordingMode === "public" ? "Public" : "Full"}` : ""}`}
                </text>
                <text height={1} fg={colors.muted} wrapMode="none" truncate>
                  {`  ${meta ? sourceStatus(meta) : summary}${outcome ? ` · ${outcome}` : ""}`}
                </text>
              </Show>
            </box>
          }}
        </For>
      </Show>
    </box>}>
      {entry => <Detail entry={entry} match={match()} note={note()} refScroll={node => { details = node }} />}
    </Show>
    <text fg={colors.muted} height={1} wrapMode="none" truncate>
      {selected() ? `${match()?.records.some(row => row.type === "hand-settled") ? "T Report · " : ""}${match()?.records.some(record => record.type === "hand-started") ? "Enter Replay · " : ""}R Recheck · Esc List`
        : "↑↓/Pg Browse · Enter Details · R Refresh · Esc Lobby"}
    </text>
  </box>}>
    {saved => <ReplayScreen match={saved} speed={props.speed} effects={props.effects} cycleSpeed={props.cycleSpeed} onBack={() => queueMicrotask(() => { setReplay(undefined); setSelected(undefined); setMatch(undefined) })} />}
  </Show>}>
    {data => <ReportScreen match={match()!} report={data} speed={props.speed} effects={props.effects}
      cycleSpeed={props.cycleSpeed} onBack={() => queueMicrotask(() => setReport(undefined))} />}
  </Show>
}

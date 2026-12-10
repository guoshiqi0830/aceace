import { avatarGlyph } from "./player-identity"
import { TextAttributes, type ScrollBoxRenderable, type TextareaRenderable } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, type JSX } from "solid-js"
import type { GameController, SeatLabel } from "./game/controller"
import type { DecisionAttempt } from "./game/match-history"
import type { SeatMemory } from "./game/memory"
import { object } from "./game/model-config"
import { terminalText, type RecordedText } from "./game/trace"
import type { PlayerObservation } from "./game/views"
import type { Action } from "./holdem/engine"
import { chips, colors, title, visibleActionLabel } from "./table-theme"

const tabs = ["Analysis", "Context", "History", "Prompt"] as const
type Tab = typeof tabs[number]

function actionText(action?: Action | null) {
  if (!action) return "—"
  return "to" in action ? `${title(action.type)} to ${chips(action.to)}` : title(action.type)
}

function statusText(status?: string) {
  return status ? title(status.replaceAll("-", " ")) : "Pending"
}

function Section(props: { label: string; children: JSX.Element }) {
  return <box marginBottom={1} flexShrink={0} minWidth={0}>
    <text fg={colors.gold} attributes={TextAttributes.BOLD}>{props.label}</text>
    {props.children}
  </box>
}

function Content(props: { text: string; muted?: boolean }) {
  return <text fg={props.muted ? colors.muted : colors.ink} wrapMode="word" flexShrink={0}>{terminalText(props.text)}</text>
}

function Explanation(props: { label: string; value?: RecordedText }) {
  return <Section label={props.label}>
    <Content text={props.value?.text.trim() || "Not available"} muted={!props.value?.text.trim()} />
    <Show when={props.value?.redacted || props.value?.truncated}>
      <Content text={[props.value?.redacted && "Redacted", props.value?.truncated && "Truncated"].filter(Boolean).join(" · ")} muted />
    </Show>
  </Section>
}

function Analysis(props: { decision: DecisionAttempt }) {
  const sent = () => props.decision.sent
  const result = () => props.decision.finished
  const model = () => sent()?.request.model ?? props.decision.started.modelId ?? "Local Bot"
  const provider = () => sent()?.request.provider ?? props.decision.started.provider
  const tokens = () => {
    const usage = result()?.usage
    const labels = [usage?.promptTokens, usage?.completionTokens, usage?.reasoningTokens, usage?.totalTokens]
    return labels.every(value => value === undefined) ? "Not available" : labels.map((value, index) =>
      `${["In", "Out", "Reasoning", "Total"][index]} ${value === undefined ? "—" : chips(value)}`).join(" · ")
  }
  return <>
    <Section label="Decision">
      <Content text={model() + (provider() === "codex" ? " · Codex Experimental" : provider() ? " · OpenAI-compatible" : "")} />
      <Content text={`Candidate  ${actionText(result()?.candidate)}\nCommitted  ${actionText(result()?.submitted)}`} />
      <Content text={`${statusText(result()?.failure ?? (result() ? "completed" : undefined))}${result()?.fallback ? " · Fallback" : ""}${result() ? ` · ${result()!.elapsedMs} ms` : ""}`} />
      <Show when={result()}>
        {entry => {
          const verdict = () => [statusText(entry().parseStatus), entry().legality, entry().providerIssue]
            .flatMap(value => value === undefined ? [] : [statusText(value)]).join(" · ")
          return <Content text={verdict()} muted />
        }}
      </Show>
    </Section>
    <Section label="Token usage"><Content text={tokens()} /></Section>
    <Explanation label="Decision rationale" value={result()?.response?.rationale} />
    <Explanation label={provider() === "codex" ? "Provider reasoning summary · Codex CLI" : "Provider reasoning summary"}
      value={result()?.response?.reasoningSummary} />
    <Explanation label="Provider reasoning information" value={result()?.response?.reasoningInformation} />
    <Show when={result()?.parseStatus === "invalid" && result()?.response?.text}>
      <Explanation label="Unparsed response" value={result()?.response?.text} />
    </Show>
  </>
}

// The parsed view is derived from the stored request. Some callers send a bare observation.
function decodeInput(input: string) {
  try {
    const value = JSON.parse(input)
    if (!object(value)) return
    const observation = (value.observation ?? value) as PlayerObservation
    if (!Array.isArray(observation.holeCards) || !Array.isArray(observation.board) || !Array.isArray(observation.players)
      || !Array.isArray(observation.legalActions) || !Array.isArray(observation.history)
      || ![...observation.holeCards, ...observation.board].every(card => typeof card === "string")
      || !observation.players.every(player => object(player) && typeof player.seatId === "string" && typeof player.stack === "number"
        && typeof player.contribution === "number" && typeof player.streetContribution === "number")
      || !observation.legalActions.every(move => object(move) && typeof move.type === "string" && move.type.length > 0
        && (!("minTo" in move) || typeof move.minTo === "number" && typeof move.maxTo === "number")
        && (!("amount" in move) || typeof move.amount === "number"))
      || !observation.history.every(move => object(move) && typeof move.street === "string" && move.street.length > 0
        && typeof move.seatId === "string" && typeof move.amount === "number" && typeof move.stack === "number"
        && object(move.action) && typeof move.action.type === "string" && move.action.type.length > 0
        && (!("to" in move.action) || typeof move.action.to === "number"))
      || typeof observation.pot !== "number" || typeof observation.toCall !== "number" || typeof observation.dealerSeat !== "string"
      || !object(observation.blinds) || typeof observation.blinds.small !== "number" || typeof observation.blinds.big !== "number") return
    const memory = value.observation ? value.memory as SeatMemory | undefined : undefined
    return { observation, memory, strategy: typeof value.strategyPrompt === "string" ? value.strategyPrompt : undefined }
  } catch { return }
}

function Context(props: { decision: DecisionAttempt; raw: boolean }) {
  const sent = () => props.decision.sent
  const parsed = createMemo(() => sent() && decodeInput(sent()!.request.input))
  return <Show when={sent()} fallback={<Content text="No model request was captured for this attempt." muted />}>
    {entry => <>
      <Show when={entry().redacted}><Content text="Recorded request contains redactions." muted /></Show>
      <Show when={entry().truncated}><Content text="Recorded request is truncated." muted /></Show>
      <Show when={!props.raw && parsed()} fallback={<Section label="Actual user input"><Content text={entry().request.input} /></Section>}>
        {input => {
          const view = () => input().observation
          return <>
            <Section label="Observation">
              <Content text={`Hole cards  ${view().holeCards.join(" ")}   ·   Board  ${view().board.join(" ") || "—"}`} />
              <Content text={`Pot ${view().pot} · To call ${view().toCall} · Blinds ${view().blinds?.small}/${view().blinds?.big} · Button ${view().dealerSeat}`} />
              <Content text={view().players.map(player => `${player.seatId}  ${player.stack} chips · ${player.streetContribution} in street · ${player.contribution} in hand`).join("\n")} />
            </Section>
            <Show when={view().pots}>
              {pots => <>
                <Section label="Current contribution layers"><Content text={JSON.stringify(pots().current, null, 2) ?? "Unavailable"} /></Section>
                <Show when={pots().ifCall}>
                  <Section label="If called"><Content text={JSON.stringify(pots().ifCall, null, 2)} /></Section>
                </Show>
              </>}
            </Show>
            <Section label="Legal actions">
              <Content text={view().legalActions.map(action => "minTo" in action ? `${title(action.type)} to ${action.minTo}–${action.maxTo}`
                : "amount" in action ? `${title(action.type)} ${action.amount}` : title(action.type)).join(" · ")} />
            </Section>
            <Section label="This hand">
              <Content text={view().history.map(action => `${title(action.street)} · ${action.seatId} · ${visibleActionLabel(action)}`).join("\n") || "No actions yet."} />
            </Section>
            <Section label="Memory">
              <Show when={input().memory?.omittedOpponentStats}>
                {count => <Content text={`Opponent statistics omitted for ${count()} seats to fit the history budget.`} muted />}
              </Show>
              <Content text={input().memory ? JSON.stringify(input().memory, null, 2) : "No memory was included."} />
            </Section>
            <Section label={`Strategy · v${entry().request.promptVersion}`}><Content text={input().strategy ?? "Default strategy"} /></Section>
          </>
        }}
      </Show>
      <Section label="System protocol"><Content text={entry().request.protocol} /></Section>
      <Section label="Request parameters"><Content text={JSON.stringify(entry().request.parameters, null, 2)} /></Section>
    </>}
  </Show>
}

type InspectorSource = Pick<GameController, "inspectionHistory" | "inspectDecision" | "inspectStrategies">
type StrategyEditing = Pick<GameController, "canEditStrategy" | "updateStrategy" | "restoreStrategy">

export function Inspector(props: {
  source: InspectorSource; editor?: StrategyEditing; seats: readonly SeatLabel[]; onClose: () => void
  status: string; activeSeat?: string; outSeats?: readonly string[]; requestId?: number; replayPosition?: string; publicRecord?: boolean
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const agents = () => props.seats.filter(seat => seat.type === "agent")
  const attempts = props.source.inspectionHistory()
  const focusedSeat = agents().find(item => item.seatId === props.activeSeat)?.seatId
  const scopedAttempts = focusedSeat ? attempts.filter(item => item.seatId === focusedSeat) : attempts
  const latest = attempts.find(item => item.requestId === props.requestId)
    ?? scopedAttempts.findLast(item => item.status !== "cancelled" && item.status !== "pending") ?? scopedAttempts.at(-1)
  const [seatId, setSeat] = createSignal(latest?.seatId ?? focusedSeat ?? agents()[0]?.seatId ?? props.seats[0].seatId)
  const seat = () => props.seats.find(item => item.seatId === seatId())!
  const [selection, select] = createSignal(latest?.requestId)
  const [tab, setTab] = createSignal<Tab>("Analysis")
  const [raw, setRaw] = createSignal(false)
  const [versions, setVersions] = createSignal(props.source.inspectStrategies(seatId()))
  const [version, setVersion] = createSignal(versions().at(-1)?.version)
  const [draft, setDraft] = createSignal<{ seatId: string; prompt: string; replace: boolean }>()
  const [restore, setRestore] = createSignal<number>()
  const [notice, setNotice] = createSignal("")
  let scroll: ScrollBoxRenderable | undefined
  let textarea: TextareaRenderable | undefined

  const short = () => dimensions().height < 19
  const tight = () => dimensions().width < 52
  const history = createMemo(() => attempts.filter(entry => entry.seatId === seatId()))
  const current = createMemo(() => {
    const id = selection()
    return id === undefined ? undefined : props.source.inspectDecision(id)
  })
  const focusedVersion = () => versions().find(entry => entry.version === version())
  const canEdit = () => !!props.editor?.canEditStrategy(seatId())
  const canRestore = () => canEdit() && version() !== undefined && version() !== versions().at(-1)?.version
  const page = () => Math.max(1, dimensions().height - (short() ? 8 : 11))
  const start = () => {
    const index = history().findIndex(item => item.requestId === selection())
    return Math.max(0, index - page() + 1)
  }

  createEffect(() => {
    tab(); selection(); version(); raw(); seatId()
    scroll?.scrollTo(0)
    setNotice("")
  })

  function swapSeat(step: number) {
    const seats = agents()
    if (!seats.length) return
    const next = seats[(seats.findIndex(item => item.seatId === seatId()) + step + seats.length) % seats.length]
    const rows = attempts.filter(item => item.seatId === next.seatId)
    const last = rows.findLast(item => item.status !== "cancelled" && item.status !== "pending") ?? rows.at(-1)
    setSeat(next.seatId)
    select(last?.requestId)
    const list = props.source.inspectStrategies(next.seatId)
    setVersions(list)
    setVersion(list.at(-1)?.version)
  }

  function refreshVersions(applied?: number) {
    setVersions(props.source.inspectStrategies(seatId()))
    setVersion(applied ?? versions().at(-1)?.version)
  }

  useKeyboard(key => {
    const edit = draft()
    if (edit) {
      if (key.name === "escape" || key.name === "f2" || key.name === "tab") {
        key.preventDefault()
        if (key.repeated) return
        if (key.name === "escape") { setDraft(undefined); textarea = undefined; setNotice("") }
        if (key.name === "f2") {
          const prompt = textarea?.plainText ?? edit.prompt
          if (edit.replace && !prompt) { setNotice("Enter a replacement strategy before applying."); return }
          try {
            const updated = props.editor?.updateStrategy(edit.seatId, prompt)
            if (updated) { setDraft(undefined); textarea = undefined; refreshVersions(updated.version) }
          } catch (error) { setNotice(error instanceof Error ? error.message : "Could not apply the strategy.") }
        }
      }
      return
    }
    if (key.ctrl || key.meta) return
    key.preventDefault()
    if (restore() !== undefined) {
      if (key.repeated) return
      if (key.name === "escape") setRestore(undefined)
      if (key.name === "return") {
        try {
          const updated = props.editor?.restoreStrategy(seatId(), restore()!)
          if (updated) refreshVersions(updated.version)
        } catch (error) { setNotice(error instanceof Error ? error.message : "Could not restore the strategy.") }
        setRestore(undefined)
      }
      return
    }
    const step = key.name === "up" || key.name === "pageup" ? -1 : 1
    const scrollKey = ["up", "down", "pageup", "pagedown"].includes(key.name)
    if (scrollKey || key.name === "home" || key.name === "end") {
      if (tab() !== "History") {
        if (key.name === "home" || key.name === "end") scroll?.scrollTo(key.name === "home" ? 0 : scroll.scrollHeight)
        else scroll?.scrollBy(step * (key.name.startsWith("page") ? page() : 1))
      } else {
        const rows = history()
        const index = rows.findIndex(item => item.requestId === selection())
        const offset = step * (key.name.startsWith("page") ? page() : 1)
        const target = key.name === "home" ? 0 : key.name === "end" ? rows.length - 1
          : Math.max(0, Math.min(rows.length - 1, index + offset))
        select(rows[target]?.requestId)
      }
      return
    }
    if (key.repeated) return
    if (key.name === "escape" || key.name === "i") props.onClose()
    else if (key.name === "tab") setTab(tabs[(tabs.indexOf(tab()) + (key.shift ? -1 : 1) + tabs.length) % tabs.length])
    else if (key.name === "left" || key.name === "right") swapSeat(key.name === "left" ? -1 : 1)
    else if (tab() === "History" && key.name === "return" && selection() !== undefined) setTab("Analysis")
    else if (tab() === "Context" && key.name === "v" && current()?.sent) setRaw(!raw())
    else if (tab() === "Prompt" && (key.name === "[" || key.name === "]")) {
      const list = versions()
      const index = list.findIndex(entry => entry.version === version())
      setVersion(list[Math.max(0, Math.min(list.length - 1, index + (key.name === "[" ? -1 : 1)))]?.version)
    } else if (tab() === "Prompt" && key.name === "e" && canEdit()) {
      const current = versions().at(-1)
      if (current) setDraft({ seatId: seatId(), prompt: current.redacted ? "" : current.prompt, replace: current.redacted === true })
    } else if (tab() === "Prompt" && key.name === "r" && canRestore()) setRestore(version())
    else if (key.name === "c") {
      const request = current()?.sent?.request
      const value = tab() === "Context" && request ? `${request.protocol}\n\n${request.input}`
        : tab() === "Prompt" ? focusedVersion()?.prompt : undefined
      if (value !== undefined) setNotice(renderer.copyToClipboardOSC52(value) ? "Copy sent to terminal" : "Terminal clipboard unavailable")
    }
  })

  return <box width="100%" height="100%" paddingX={tight() ? 0 : 2} paddingY={short() ? 0 : 1} backgroundColor={colors.background}>
    <box flexGrow={1} minHeight={0} paddingX={1} border borderStyle="rounded" borderColor={colors.border} backgroundColor={colors.panel}>
      <box flexDirection="row" justifyContent="space-between" gap={1} height={1} flexShrink={0}>
        <text fg={colors.gold} attributes={TextAttributes.BOLD} flexShrink={0}>♠ AI Inspector</text>
        <text fg={colors.muted} flexShrink={1} minWidth={0} wrapMode="none" truncate>{`${seat().avatarId ? avatarGlyph(seat().avatarId!) + " " : ""}${terminalText(seat().name)} [${seatId()}]${props.outSeats?.includes(seatId()) ? " · OUT" : ""} · ${props.status}`}</text>
      </box>
      <text height={1} flexShrink={0} fg={colors.muted} wrapMode="none" truncate>
        {props.replayPosition ?? (tight() ? "Observer view · Private AI data" : "Observer view · Private decisions and hole cards visible to you")}
      </text>
      <box flexDirection="row" gap={1} height={1} flexShrink={0}>
        <For each={tabs}>{name => <text fg={name === tab() ? colors.blackSuit : colors.muted}
          bg={name === tab() ? colors.gold : colors.felt}>{tight() ? name : ` ${name} `}</text>}</For>
      </box>
      <Show when={current()}>
        {attempt => <text height={1} flexShrink={0} fg={colors.muted} wrapMode="none" truncate>
          {`Hand ${attempt().started.handId} · ${title(attempt().started.street)} · #${attempt().started.requestId} · Turn ${attempt().started.actionVersion}`}
        </text>}
      </Show>
      <Show when={!props.publicRecord} fallback={<box flexGrow={1}><Content text="Public recording · Private AI requests and strategies are unavailable." muted /></box>}>
      <Show when={draft()} keyed fallback={
        <Show when={restore() === undefined} fallback={<box flexGrow={1} minHeight={0}>
          <Content text={`Restore v${restore()} as a new version for ${seat().name}?`} />
        </box>}>
          <Show when={tab() !== "History"} fallback={
            <box flexGrow={1} minHeight={0} overflow="hidden">
              <Show when={history().length > 0} fallback={<Content text="No decisions for this seat yet." muted />}>
                <For each={history().slice(start(), start() + page())}>
                  {attempt => <text height={1} fg={attempt.requestId === selection() ? colors.blackSuit : colors.ink}
                    bg={attempt.requestId === selection() ? colors.gold : colors.panel} wrapMode="none" truncate>
                    {` ${attempt.handId} ${title(attempt.street)} · #${attempt.requestId} · ${actionText(attempt.action)} · ${statusText(attempt.status)}${attempt.fallback ? " ↪" : ""}${attempt.elapsedMs === undefined ? "" : ` · ${attempt.elapsedMs}ms`}`}
                  </text>}
                </For>
              </Show>
            </box>
          }>
            <scrollbox ref={node => { scroll = node }} flexGrow={1} minHeight={0} scrollY scrollX={false}>
              <Switch>
                <Match when={tab() === "Prompt"}>
                  <Show when={focusedVersion()} fallback={<Content text={props.editor ? "This seat uses the fixed Local Bot strategy." : "No strategy version was saved for this seat."} muted />}>
                    {entry => <>
                      <Section label={`Current v${versions().at(-1)?.version} · Selected decision v${current()?.sent?.request.promptVersion ?? current()?.started.promptVersion ?? "—"}`}>
                        <Content text={`Viewing v${entry().version} of ${versions().length} · ${new Date(entry().createdAt).toLocaleString()}`} />
                      </Section>
                      <Section label={`Strategy v${entry().version}${entry().redacted ? " · Redacted copy" : ""}`}><Content text={entry().prompt || "Default strategy"} /></Section>
                    </>}
                  </Show>
                </Match>
                <Match when={current()} keyed>
                  {attempt => <Show when={tab() === "Analysis"} fallback={<Context decision={attempt} raw={raw()} />}>
                    <Analysis decision={attempt} />
                  </Show>}
                </Match>
                <Match when={true}><Content text="No decisions for this seat yet." muted /></Match>
              </Switch>
            </scrollbox>
          </Show>
        </Show>
      }>
        {edit => <>
          <Show when={edit.replace}><Content text="Current copy is redacted. Enter a complete replacement strategy." muted /></Show>
          <textarea ref={node => { textarea = node }} focused initialValue={edit.prompt} flexGrow={1} minHeight={1}
          backgroundColor={colors.empty} focusedBackgroundColor={colors.empty} textColor={colors.ink} focusedTextColor={colors.ink}
          wrapMode="word" keyBindings={[{ name: "return", action: "newline" }]} />
        </>}
      </Show>
      </Show>
      <Show when={notice() && draft()}><Content text={notice()} /></Show>
      <text height={1} flexShrink={0} fg={colors.gold} wrapMode="none" truncate>
        {restore() !== undefined ? "Enter Apply · Esc Cancel" : draft() ? "F2 Apply · Esc Discard draft"
          : notice() || (tab() === "Context" && current()?.sent ? `↑↓/Pg Scroll · V ${raw() ? "Structured" : "Raw"} · C Copy`
            : tab() === "History" ? "↑↓/Pg Browse · Enter Analysis"
            : tab() === "Prompt" && focusedVersion() ? `${versions().length > 1 ? "[ ] Versions · " : ""}${canEdit() ? "E Edit · " : ""}${canRestore() ? "R Restore · " : ""}C Copy` : "↑↓/Pg Scroll")}
      </text>
      <Show when={!draft() && restore() === undefined}>
        <text height={1} flexShrink={0} fg={colors.muted} wrapMode="none" truncate>{tight() ? "Tab Tabs · ←→ Seat · Esc Back" : "Tab Sections · ←→ Seat · Esc Back"}</text>
      </Show>
    </box>
  </box>
}

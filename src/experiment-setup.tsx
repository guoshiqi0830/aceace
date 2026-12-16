import { wasCancelled } from "./benchmark/outcome"
import { TextAttributes } from "@opentui/core"
import { onResize, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { localProfile, type GameConfig } from "./config"
import { label, validate, type Experiment } from "./benchmark/experiment"
import { launchLab } from "./benchmark/session"
import type { Progress } from "./benchmark/runner"
import { afterRender } from "./after-render"
import { wrapDetailRows } from "./arena-details"
import { CredentialStore } from "./game/credentials"
import { RecordRedactor } from "./game/trace"
import { colors } from "./table-theme"

export interface Setup {
  spec: Experiment
  resume: boolean
  requests: number
  tokens: number
}

interface Field {
  title: string
  value: string | number
  cycle?: (direction: number) => void
  edit?: (value: string) => void
}

export function ExperimentSetup(props: {
  root: string, setup: Setup, config: GameConfig, close: (id?: string, message?: string) => void
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const redactor = new RecordRedactor(new CredentialStore().recordingSecrets(props.config.models))
  const safe = (value: string) => redactor.text(value).text
  const fits = () => dimensions().width >= 42 && dimensions().height >= 18
  const { resume, requests, tokens } = props.setup
  const profiles = [localProfile, ...props.config.players.filter(p => p.modelId === null ||
    props.config.models.some(m => m.id === p.modelId && m.provider === "openai-compatible"))]
  const [spec, setSpec] = createSignal(props.setup.spec)
  const [phase, setPhase] = createSignal<"edit" | "review" | "run" | "stopping">("edit")
  const [progress, setProgress] = createSignal<Progress>()
  const [index, setIndex] = createSignal(0)
  const [input, setInput] = createSignal<string>()
  const [error, setError] = createSignal("")
  const selected = () => spec().players.map(p => profiles.find(profile => profile.id === p.profileId))
  const http = () => selected().some(p => p?.modelId != null)
  let stop: AbortController | undefined
  let disposed = false
  onCleanup(() => { disposed = true; stop?.abort() })

  const fields = createMemo(() => {
    const e = spec()
    const rows: Field[] = []
    const patch = (change: Partial<Experiment>) => setSpec({ ...e, ...change })
    const number = (title: string, key: "matches" | "maxHands" | "stack" | "concurrency" | "maxRequests" | "maxTokens" | "maxOutputTokens") =>
      rows.push({ title, value: e[key], edit: v => patch({ [key]: Number(v) }) })
    const player = (i: number, update: Partial<Experiment["players"][number]>) =>
      patch({ players: e.players.map((p, j) => i === j ? { ...p, ...update } : p) })
    if (!resume) {
      rows.push({ title: "Experiment", value: e.id, edit: id => patch({ id }) })
      number("Matches", "matches")
      number("Hand limit", "maxHands")
      rows.push({ title: "Seats", value: e.players.length, cycle: d => {
        const n = e.players.length
        if (d < 0 && n > 2) patch({ players: e.players.slice(0, -1) })
        if (d > 0 && n < 6) patch({ players: [...e.players, { alias: "Bot" + (n + 1), profileId: localProfile.id, strategyVersion: "v1" }] })
      } })
      selected().forEach((profile, i) => rows.push({
        title: "Player " + (i + 1), value: safe(profile?.name ?? "Unavailable"),
        cycle: d => player(i, { profileId: profiles[(profiles.indexOf(profile!) + d + profiles.length) % profiles.length].id }),
      }))
    }
    if (http()) {
      number("Requests", "maxRequests")
      number("Tokens", "maxTokens")
      if (!resume) number("Output cap", "maxOutputTokens")
    }
    number("Parallel", "concurrency")
    if (!resume) {
      number("Stack", "stack")
      for (const key of ["small", "big"] as const) rows.push({ title: key === "small" ? "Small blind" : "Big blind",
        value: e.blinds[key], edit: v => patch({ blinds: { ...e.blinds, [key]: Number(v) } }) })
      e.players.forEach((p, i) => {
        rows.push({ title: "Alias " + (i + 1), value: p.alias, edit: alias => player(i, { alias }) })
        rows.push({ title: "Version " + (i + 1), value: p.strategyVersion, edit: strategyVersion => player(i, { strategyVersion }) })
      })
    }
    return rows
  })
  const page = () => Math.max(1, dimensions().height - 8)
  const first = () => Math.max(0, index() - page() + 1)
  const running = () => phase() === "run" || phase() === "stopping"

  const [reviewPage, setReviewPage] = createSignal(0)
  const preview = createMemo(() => {
    if (phase() !== "review" || !fits()) return
    const e = spec()
    const rows = [
      e.matches + " × " + e.maxHands + " hands · " + e.concurrency + " parallel",
      "Stack " + e.stack + " · " + e.blinds.small + "/" + e.blinds.big,
    ]
    selected().forEach((profile, i) => {
      if (!profile) return
      const player = e.players[i]
      rows.push((i + 1) + " " + safe(player.alias) + " · " + safe(profile.name) + " · " + safe(player.strategyVersion))
      const model = props.config.models.find(m => m.id === profile.modelId)
      if (model?.provider === "openai-compatible") {
        const origin = new URL(model.baseUrl).origin
        rows.push("  HTTP " + safe(model.name) + " · " + safe(model.model), "  " + safe(origin))
      }
    })
    const size = dimensions().height - 6
    const lines = wrapDetailRows(rows, Math.min(66, dimensions().width - 6))
    const limits = http() ? ["HTTP · charges possible", "Request limit  " + e.maxRequests,
      "Token limit    " + e.maxTokens, "Output cap     " + e.maxOutputTokens,
      "Requests used  " + requests, "Used + held    " + tokens] : ["Local Bot only · no HTTP"]
    // Keep every limit on the page where the user can authorize requests.
    if (lines.length % size + limits.length > size) {
      while (lines.length % size) lines.push("")
    }
    lines.push(...limits)
    const start = reviewPage() * size
    return { lines: lines.slice(start, start + size), more: start + size < lines.length }
  })
  let shown: ReturnType<typeof preview>
  createEffect(() => {
    const current = preview()
    shown = undefined
    if (current) afterRender(renderer, () => { shown = current })
  })
  onResize(() => {
    shown = undefined
    setReviewPage(0)
  })

  function review() {
    shown = undefined
    setReviewPage(0)
    try { validate(spec()) } catch { return setError("Check values and unique aliases") }
    if (selected().some(p => !p)) return setError("Unavailable profile")
    if (!resume && existsSync(join(props.root, spec().id))) return setError("ID exists · choose another ID")
    if (http() && (spec().maxRequests <= requests || spec().maxTokens <= tokens))
      return setError("Increase request and token limits")
    setPhase("review")
  }

  async function start(authorized: boolean) {
    if (phase() !== "review" || authorized !== http() || !shown || shown !== preview() || shown.more) return
    shown = undefined
    const run = new AbortController()
    stop = run
    setPhase("run")
    setProgress()
    try {
      const result = await launchLab(props.root, spec(), props.config, resume, authorized, run, p => {
        if (!disposed) setProgress(p)
      })
      if (!disposed) props.close(result.id, result.status)
    } catch (err) {
      if (disposed) return
      if (wasCancelled(err, run.signal)) return props.close(undefined, "Cancelled before play")
      setPhase("edit")
      setError(err instanceof Error && /changed|conflicts/.test(err.message)
        ? "Experiment or profile changed" : "Check ID, profiles, keys and lock")
    }
  }

  useKeyboard(key => {
    if (key.ctrl || key.meta || key.repeated && !["up", "down"].includes(key.name)) return
    if (input() !== undefined) {
      if (key.name === "escape") { key.preventDefault(); setInput(); setError("") }
      if (key.name === "return" && fits()) {
        key.preventDefault()
        const v = input()!.trim(), field = fields()[index()]
        if (typeof field.value === "number" ? !/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) : !label(v))
          return setError("Invalid value")
        field.edit?.(v)
        setInput()
        setError("")
      }
      return
    }
    key.preventDefault()
    if (running()) {
      if (key.name === "escape" || key.name === "x") { setPhase("stopping"); stop?.abort() }
      return
    }
    setError("")
    if (key.name === "escape") {
      if (phase() === "review") setPhase("edit")
      else props.close()
      return
    }
    if (!fits()) return
    if (phase() === "review") {
      if (!shown || shown !== preview()) return
      if (key.name === "up" || key.name === "pageup") setReviewPage(i => Math.max(0, i - 1))
      if (shown?.more && (key.name === "down" || key.name === "pagedown")) setReviewPage(i => i + 1)
      if (key.name === "return") void start(false)
      if (key.name === "y") void start(true)
      return
    }
    if (key.name === "s") return review()
    const field = fields()[index()]
    if (key.name === "return" && field.edit) setInput("")
    if (key.name === "left" || key.name === "right") field.cycle?.(key.name === "left" ? -1 : 1)
    const step = { up: -1, down: 1, pageup: -page(), pagedown: page() }[key.name]
    if (step) setIndex(i => Math.max(0, Math.min(fields().length - 1, i + step)))
  })

  const info = () => {
    const e = spec(), p = progress()
    if (running()) return [
      phase() === "stopping" ? "Stopping · saving journals…" : p ? "Running" : "Verifying saved results…",
      (p?.completed ?? "—") + "/" + e.matches + " matches",
      "Requests   " + (p?.requests ?? requests) + " / " + e.maxRequests,
      "Tokens     " + (p?.tokens ?? "—") + " / " + e.maxTokens,
      "Reserved   " + (p?.reserved ?? "—"),
    ]
    return preview()?.lines ?? []
  }
  return <box width="100%" height="100%" backgroundColor={colors.background} paddingX={1} alignItems="center">
    <Show when={fits()} fallback={<text fg={colors.gold}>{running() ? "Lab · X Stop" : "Lab · Resize to 42×18 · Esc Back"}</text>}>
      <box width="100%" maxWidth={72} height="100%" border borderStyle="rounded" borderColor={colors.border} paddingX={1} backgroundColor={colors.panel}>
        <text fg={colors.gold} attributes={TextAttributes.BOLD}>{resume ? "♠ Lab · Resume" : "♠ Lab · New experiment"}</text>
        <text fg={colors.muted}>{safe(spec().id)}</text>
        <box flexGrow={1} minHeight={0}>
          <Show when={phase() === "edit"} fallback={<For each={info()}>{line => <text fg={colors.ink}>{line}</text>}</For>}>
            <For each={fields().slice(first(), first() + page())}>{(field, i) =>
              <text height={1} wrapMode="none" truncate fg={first() + i() === index() ? colors.gold : colors.ink}>
                {(first() + i() === index() ? "› " : "  ") + field.title.padEnd(13) + (field.cycle ? "‹ " : "") + field.value + (field.cycle ? " ›" : "")}
              </text>}
            </For>
          </Show>
        </box>
        <text height={1} fg={colors.error}>{error()}</text>
        <Show when={input() !== undefined} fallback={<text height={1} fg={colors.mint}>{running() ? "X / Esc Stop and save" :
          phase() === "review" ? preview()?.more ? "↓ Review next page · Esc Back" : http() ? "Y Authorize HTTP · Esc Back" : "Enter Start offline · Esc Back"
            : "↑↓ Move · ←→ Pick · Enter Edit"}</text>}>
          <input focused width="100%" value={input() ?? ""} onInput={setInput} placeholder="New value · Enter Apply"
            focusedBackgroundColor={colors.face} focusedTextColor={colors.blackSuit} placeholderColor={colors.back} />
        </Show>
        <Show when={phase() === "edit"}><text fg={colors.muted}>{input() !== undefined ? "Esc Cancel" : "S Review · Esc Back"}</text></Show>
      </box>
    </Show>
  </box>
}

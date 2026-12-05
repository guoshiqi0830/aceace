import { TextAttributes } from "@opentui/core"
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal, onCleanup } from "solid-js"
import type { ModelConnection } from "./config"
import { ModelConnectionTest, type ConnectionResult } from "./game/connection-test"
import type { CredentialStore } from "./game/credentials"
import { chips, colors, title } from "./table-theme"

export function SettingsModel(props: {
  model: ModelConnection
  mode: "credential" | "test"
  draft: boolean
  credentials: CredentialStore
  status: () => string
  setKey: (key: string) => void
  clearKey: () => void
  onBack: () => void
}) {
  const dims = useTerminalDimensions()
  const test = new ModelConnectionTest()
  const [result, setResult] = createSignal<ConnectionResult>()
  const [running, setRunning] = createSignal(false)
  const [scroll, setScroll] = createSignal(0)
  const [editing, setEditing] = createSignal(false)
  const [clear, setClear] = createSignal(false)
  const [notice, setNotice] = createSignal("")
  let buffer = ""
  let mounted = true
  const session = () => props.model.provider === "openai-compatible" && props.model.credentialSource === "session"
  const source = () => props.model.provider === "codex" ? "CLI sign-in" : session() ? "Session"
    : props.model.apiKeyEnv ? "Environment" : "None"
  const windowRows = () => Math.max(1, Math.min(18, dims().height) - 8)
  const help = () => {
    if (editing()) return "Enter Set key · Esc Cancel"
    if (clear()) return "D Clear key · Esc Cancel"
    if (props.mode === "credential") return !session() ? "Esc Back" : props.status() === "Configured"
      ? "K Replace · D Clear · Esc Back" : "K Set key · Esc Back"
    if (running()) return "Esc Cancel test"
    return result() ? "R Retest · ↑/↓ Scroll · Esc Back" : "Enter Run test · Esc Back"
  }

  function append(text: string) {
    if (!/^[!-~]{1,8192}$/.test(text) || buffer.length + text.length > 8192) {
      buffer = ""
      setNotice("Enter or paste a single valid key")
      return
    }
    buffer += text
    setNotice("")
  }

  function finishInput() {
    buffer = ""
    setEditing(false)
    setNotice("")
  }

  usePaste(event => {
    if (!editing()) return
    event.preventDefault()
    append(new TextDecoder().decode(event.bytes).trim())
  })

  useKeyboard(key => {
    if (editing()) {
      if (key.ctrl && key.name === "c") return
      key.preventDefault()
      if (key.name === "escape") finishInput()
      else if (key.name === "return" && !key.repeated) {
        if (!buffer) { setNotice("Enter or paste a key"); return }
        try {
          props.setKey(buffer)
          finishInput()
          setNotice("Session key configured")
        } catch { setNotice("Could not set session key") }
      } else if (key.name === "backspace") buffer = buffer.slice(0, -1)
      else if (key.ctrl && key.name === "u") { buffer = ""; setNotice("") }
      else if (!key.ctrl && !key.meta && !key.super && /^[!-~]$/.test(key.sequence)) append(key.sequence)
      return
    }
    if (key.ctrl || key.meta || key.repeated) return
    if (key.name === "escape") {
      key.preventDefault()
      if (clear()) setClear(false)
      else if (running()) test.cancel()
      else props.onBack()
      return
    }
    if (props.mode === "credential" && session()) {
      if (key.name === "k" && !clear()) { setEditing(true); setNotice("") }
      if (key.name === "d" && props.status() === "Configured") {
        if (!clear()) setClear(true)
        else { props.clearKey(); setClear(false); setNotice("Session key cleared") }
      }
      return
    }
    if (props.mode !== "test") return
    if (result() && key.name === "r") {
      setResult(undefined)
      setScroll(0)
      return
    }
    if (key.name === "return" && !running() && !result()) {
      const pending = test.start(props.model, props.credentials)
      if (!pending) return
      setRunning(true)
      void pending.then(next => {
        if (!mounted) return
        setResult(next)
        setRunning(false)
      })
    }
    if (result() && (key.name === "up" || key.name === "down")) {
      const max = Math.max(0, details().length - windowRows())
      setScroll(index => Math.max(0, Math.min(max, index + (key.name === "up" ? -1 : 1))))
    }
  })

  onCleanup(() => {
    mounted = false
    buffer = ""
    test.cancel()
  })

  const details = () => {
    const report = result()
    if (!report) return []
    const usage = report.usage
    const timing = report.timing
    const action = report.action
    const lines = [
      `${report.status} · ${report.elapsedMs} ms`,
      report.detail,
      action ? `Action · ${title(action.type)}${"to" in action ? ` ${chips(action.to)}` : ""} · ${report.legal ? "Legal" : "Illegal"}` : undefined,
      usage?.promptTokens !== undefined ? `Input · ${chips(usage.promptTokens)} tokens` : undefined,
      usage?.completionTokens !== undefined ? `Output · ${chips(usage.completionTokens)} tokens` : undefined,
      usage?.reasoningTokens !== undefined ? `Reasoning · ${chips(usage.reasoningTokens)} tokens` : undefined,
      usage?.totalTokens !== undefined ? `Total · ${chips(usage.totalTokens)} tokens` : undefined,
      timing && `Spawn to first event · ${Math.round(timing.spawnToFirstEventMs)} ms`,
      timing && `First event to decision · ${Math.round(timing.firstEventToDecisionMs)} ms`,
      timing && `Codex decision total · ${Math.round(timing.totalMs)} ms`,
    ]
    return lines.filter((line): line is string => Boolean(line))
  }
  const shownLines = () => {
    const lines = details()
    const start = Math.min(scroll(), Math.max(0, lines.length - windowRows()))
    return lines.slice(start, start + windowRows())
  }

  return <box width="100%" height="100%" alignItems="center" justifyContent="center" backgroundColor={colors.background}>
    <box width="98%" maxWidth={76} height="100%" maxHeight={18} border borderStyle="rounded" borderColor={colors.border}
      backgroundColor={colors.felt} paddingX={1}>
      <text fg={colors.gold} attributes={TextAttributes.BOLD} flexShrink={0} wrapMode="none" truncate>
        {props.mode === "test" ? "♠ AceAce · Test Connection" : "♠ AceAce · Credential"}
      </text>
      <text fg={colors.ink} flexShrink={0} wrapMode="none" truncate>
        {`${props.model.provider === "codex" ? "Codex (experimental)" : "HTTP"} · ${props.model.model}`}
      </text>
      <text fg={colors.muted} flexShrink={0}>{props.draft ? "Configuration draft" : "Saved configuration"}</text>
      <box flexGrow={1} minHeight={0} overflow="hidden">
        <Show when={props.mode === "test"} fallback={
          <Show when={editing()} fallback={
            <>
              <text fg={colors.ink}>{`Source · ${source()}`}</text>
              <Show when={props.model.provider === "openai-compatible" && props.model.apiKeyEnv}>
                <text fg={colors.muted} wrapMode="none" truncate>
                  {`Reference · ${props.model.provider === "openai-compatible" ? props.model.apiKeyEnv : ""}`}
                </text>
              </Show>
              <text fg={clear() ? colors.gold : colors.ink}>{clear() ? "Clear the session key?" : `Status · ${props.status()}`}</text>
              <Show when={session() && !clear()}>
                <text fg={colors.muted} wrapMode="none" truncate>{props.draft
                  ? "Draft key is used for matches after Save"
                  : props.status() === "Configured" ? "Active now · Expires when AceAce quits" : "Enter the key for this session"}</text>
              </Show>
            </>
          }>
            <text fg={colors.ink}>Enter or paste the session key</text>
            <text fg={colors.gold} bg={colors.panel}> •••••••• </text>
          </Show>
        }>
          <Show when={!running()} fallback={<text fg={colors.gold}>Testing…</text>}>
            <Show when={result()} fallback={
              <>
                <text fg={colors.ink}>Runs one fictional poker decision.</text>
                <text fg={colors.muted}>May incur API charges.</text>
              </>
            }>
              <For each={shownLines()}>{line =>
                <text fg={line.startsWith("Failed") ? colors.error : colors.ink} wrapMode="none" truncate>{line}</text>
              }</For>
            </Show>
          </Show>
        </Show>
      </box>
      <Show when={notice()}><text fg={colors.muted} flexShrink={0} wrapMode="none" truncate>{notice()}</text></Show>
      <text fg={colors.gold} flexShrink={0} wrapMode="word">{help()}</text>
    </box>
  </box>
}

import { TextAttributes, type TextareaRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import { deleteModel, localProfile, saveConfig, validateConfig, type LoadedConfig, type ModelConnection, type SaveIntent } from "./config"
import { sessionBinding, type CredentialStore } from "./game/credentials"
import type { RecordingMode } from "./game/recording-types"
import { applyForm, formFields, modelForm, playerForm, type FormField, type SettingsForm } from "./settings-forms"
import { SettingsModel } from "./settings-model"
import { animationLabel, nextAnimationSpeed } from "./table-animation"
import { accentChoices, accents, avatarChoices, parseIdentity } from "./player-identity"
import { colors } from "./table-theme"

const tabs = ["General", "Models", "Players", "Configuration"] as const
const effectFields = [
  { key: "motion", name: "Motion" },
  { key: "actionFeedback", name: "Action feedback" },
  { key: "celebration", name: "Celebration" },
] as const
const preview = (text: string) => text.replace(/[\x00-\x20\x7f-\x9f]+/g, " ").trim()
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type FieldEdit = { name: string; value: string; multiline?: boolean; accept: (value: string) => void }
type Confirmation = { question: string; detail?: string; apply: () => void; applyKey: "s" | "a" | "d" | "r" | "f"; applyLabel: string; discard?: () => void }
const recordingModes = ["off", "public", "full"] as const

export function Settings(props: {
  saved: LoadedConfig
  credentials: CredentialStore
  onUpdate: (config: LoadedConfig) => void
  reload: () => Promise<LoadedConfig>
  onBack: () => void
}) {
  const dims = useTerminalDimensions()
  const [tab, setTab] = createSignal<typeof tabs[number]>("General")
  const [row, setRow] = createSignal(0)
  const [draft, setDraft] = createSignal(props.saved.data)
  const [form, setForm] = createSignal<SettingsForm>()
  const [initialForm, setInitialForm] = createSignal<SettingsForm>()
  const [edit, setEdit] = createSignal<FieldEdit>()
  const [editText, setEditText] = createSignal("")
  const [confirm, setConfirm] = createSignal<Confirmation>()
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<{ text: string; error: boolean }>()
  const [issueOffset, setIssueOffset] = createSignal(0)
  const [modelPanel, setModelPanel] = createSignal<{ entry: ModelConnection; mode: "credential" | "test" }>()
  const [credentialRevision, refreshCredentials] = createSignal(0)
  let draftCredentials = props.credentials.fork()
  let textarea: TextareaRenderable | undefined

  const dirty = () => !same(draft(), props.saved.data)
  const fits = () => dims().width >= 34 && dims().height >= 12
  const tight = () => dims().width < 52
  const short = () => dims().height <= 14
  const models = () => draft().models
  const players = () => draft().players
  const model = () => models()[row() - 1]
  const player = () => row() === 0 ? localProfile : players()[row() - 1]
  const fields = () => form() ? formFields(form()!, draft()) : []
  const panelHeight = () => {
    if (confirm()) return 13
    if (edit()) return edit()!.multiline ? 23 : 14
    if (form()) return Math.min(26, fields().length + 12)
    if (tab() === "General") return 18
    if (tab() === "Configuration") return Math.min(24, props.saved.issues.length + 17)
    return Math.max(17, Math.min(25, (tab() === "Models" ? models().length : players().length) + 14))
  }
  const bodyRows = () => Math.max(2, Math.min(dims().height, panelHeight()) - (dims().height > 17 ? 11 : 9) - (message() ? 1 : 0))
  const listRows = () => Math.max(1, Math.min(8, bodyRows() - (tight() ? 1 : 0)))
  const say = (text: string, error = false) => setMessage({ text, error })
  const fail = (error: unknown) => say(error instanceof Error ? error.message : "Unable to update settings", true)
  const beginField = (field: FieldEdit) => { setEditText(field.value); setEdit(field); setMessage(undefined) }
  const beginForm = (entry: SettingsForm) => {
    setForm(entry); setInitialForm(entry); setRow(0); setMessage(undefined)
  }
  const closeForm = () => { setForm(undefined); setInitialForm(undefined); setRow(0) }
  const setField = (key: string, value: string) => setForm(current => current && { ...current, values: { ...current.values, [key]: value } })
  const selectTab = (index: number) => {
    setTab(tabs[(index + tabs.length) % tabs.length])
    setRow(0)
    setMessage(undefined)
  }

  function applyEntry() {
    const entry = form()
    if (!entry) return
    try {
      const next = applyForm(draft(), entry)
      draftCredentials.retainConnections(next.models)
      refreshCredentials(version => version + 1)
      setDraft(next)
      closeForm()
      const list = entry.kind === "model" ? next.models : next.players
      setRow(list.findIndex(item => item.id === entry.values.id.trim()) + 1)
      const connection = entry.kind === "model" ? next.models.find(item => item.id === entry.values.id.trim()) : undefined
      say(connection?.provider === "openai-compatible" && entry.values.credentialSource === "environment" && !connection.apiKeyEnv
        ? "Address changed · Environment reference cleared" : "Applied to draft")
    } catch (error) { fail(error) }
  }

  function changeField(field: FormField, step = 1) {
    const current = form()?.values[field.key] ?? ""
    if (field.choices) {
      const index = field.choices.findIndex(choice => choice.value === current)
      const next = field.choices[(index + field.choices.length + step) % field.choices.length]
      setField(field.key, next.value)
    } else {
      beginField({
        name: field.label, value: current, multiline: field.multiline,
        accept: value => setField(field.key, value),
      })
    }
  }

  function changeGeneral(step = 1) {
    const current = draft()
    const effects = current.game.effects
    const field = effectFields[row()]
    if (field) setDraft({ ...current, game: { ...current.game, effects: { ...effects, [field.key]: !effects[field.key] } } })
    else if (row() === 3) {
      const speed = nextAnimationSpeed(effects.speed)
      setDraft({ ...current, game: { ...current.game, effects: { ...effects, speed: step < 0 ? nextAnimationSpeed(speed) : speed } } })
    } else if (row() === 5) {
      const mode = current.game.recording ?? "public"
      const next = recordingModes[(recordingModes.indexOf(mode) + recordingModes.length + step) % recordingModes.length]
      const apply = (recording: RecordingMode) => setDraft({ ...current, game: { ...current.game, recording } })
      if (next === "full") setConfirm({
        question: "Enable private match recording?",
        detail: "Full saves hidden cards and model prompts at match end or normal exit. A crash can lose the record. Codex uses Public.",
        applyKey: "f", applyLabel: "Enable Full", apply: () => { apply("full") },
      })
      else apply(next)
    } else if (row() >= 6) {
      const key = row() === 6 ? "avatarId" : "accentColor"
      const choices = key === "avatarId" ? avatarChoices : accentChoices
      const index = choices.findIndex(choice => choice.value === (current.human[key] ?? ""))
      const value = choices[(index + choices.length + step) % choices.length].value || undefined
      const { avatarId, accentColor, name } = current.human
      setDraft({ ...current, human: { name, ...parseIdentity({ avatarId, accentColor, [key]: value }) } })
    } else beginField({
      name: "Human name", value: current.human.name,
      accept: value => {
        const validated = validateConfig({ ...draft(), human: { ...draft().human, name: value } })
        if (validated.issues.length) throw new Error(validated.issues[0])
        setDraft(validated.data)
      },
    })
  }

  async function persist(close: boolean, intent?: SaveIntent) {
    setBusy(true)
    try {
      const next = await saveConfig(props.saved, draft(), intent)
      props.credentials.replaceFrom(draftCredentials, next.data.models)
      props.onUpdate(next)
      setDraft(next.data)
      setIssueOffset(0)
      say("Saved")
      if (close) props.onBack()
    } catch (error) { fail(error) }
    finally { setBusy(false) }
  }

  function save(close = false) {
    if (props.saved.status === "incompatible" || props.saved.status === "unreadable") {
      say(props.saved.issues[0], true)
    } else if (props.saved.status === "damaged") {
      setConfirm({
        question: "Back up and rebuild configuration?",
        detail: "The original bytes will be saved to a private .bak file.",
        applyKey: "s", applyLabel: "Rebuild", apply: () => { void persist(close, "rebuild-damaged") },
      })
    } else if (props.saved.status === "invalid") {
      setConfirm({
        question: "Save the valid configuration?",
        detail: "The new file will omit invalid entries shown in Configuration.",
        applyKey: "s", applyLabel: "Save", apply: () => { void persist(close, "confirm-invalid") },
      })
    } else void persist(close)
  }

  async function reload() {
    setBusy(true)
    try {
      const next = await props.reload()
      props.onUpdate(next)
      draftCredentials = props.credentials.fork()
      refreshCredentials(version => version + 1)
      setDraft(next.data)
      setRow(0)
      setIssueOffset(0)
      say(next.issues.length ? "Reloaded with issues" : "Reloaded")
    } catch (error) { fail(error) }
    finally { setBusy(false) }
  }

  function removeEntry() {
    const selected = tab() === "Models" ? model() : player()
    if (!selected || row() === 0) return
    setConfirm({
      question: `Delete ${selected.name}?`, applyKey: "d", applyLabel: "Delete",
      apply: () => {
        try {
          if (tab() === "Models") {
            const next = deleteModel(draft(), selected.id)
            draftCredentials.retainConnections(next.models)
            refreshCredentials(version => version + 1)
            setDraft(next)
          }
          else setDraft({ ...draft(), players: players().filter(entry => entry.id !== selected.id) })
          setRow(Math.max(0, row() - 1))
          say("Removed from draft")
        } catch (error) { fail(error) }
      },
    })
  }

  function back() {
    if (edit()) { setEdit(undefined); return }
    const entry = form()
    if (entry) {
      if (same(entry, initialForm())) closeForm()
      else setConfirm({ question: "Keep edits to this entry?", applyKey: "a", applyLabel: "Apply", apply: applyEntry, discard: closeForm })
      return
    }
    if (!dirty()) props.onBack()
    else setConfirm({ question: "Save changes before returning?", applyKey: "s", applyLabel: "Save",
      apply: () => save(true), discard: props.onBack })
  }

  useKeyboard(key => {
    if (modelPanel() || key.ctrl || key.meta || busy()) return
    const ask = confirm()
    if (ask) {
      key.preventDefault()
      if (key.repeated) return
      if (key.name === "escape") setConfirm(undefined)
      else if (key.name === ask.applyKey) { setConfirm(undefined); ask.apply() }
      else if (key.name === "d" && ask.discard) { setConfirm(undefined); ask.discard() }
      return
    }
    if (key.name === "escape") { key.preventDefault(); if (!key.repeated) back(); return }
    const fieldEdit = edit()
    if (fieldEdit) {
      if (key.name === "f2" || (!fieldEdit.multiline && key.name === "return")) {
        key.preventDefault()
        if (key.repeated) return
        try { fieldEdit.accept(editText()); setEdit(undefined) }
        catch (error) { fail(error) }
      } else if (key.name === "tab") key.preventDefault()
      return
    }
    if (!fits()) return
    const entry = form()
    const section = tab()
    if (key.name === "up" || key.name === "down") {
      key.preventDefault()
      const size = entry ? fields().length + 1 : section === "General" ? globalRows().length : section === "Models" ? models().length + 1
        : section === "Players" ? players().length + 1 : 2
      setRow((row() + size + (key.name === "up" ? -1 : 1)) % size)
      return
    }
    if (key.repeated) return
    if (entry) {
      const field = fields()[row()]
      if (key.name === "f2" || (key.name === "return" && !field)) { key.preventDefault(); applyEntry() }
      else if (key.name === "r" && entry.kind === "player" && entry.values.modelId) {
        key.preventDefault(); setField("strategyPrompt", ""); say("Default strategy selected")
      } else if (field && (key.name === "return" || field.choices && (key.name === "left" || key.name === "right"))) {
        key.preventDefault(); changeField(field, key.name === "left" ? -1 : 1)
      }
      return
    }
    if (key.name === "tab") {
      key.preventDefault()
      selectTab(tabs.indexOf(section) + (key.shift ? -1 : 1))
      return
    }
    if (key.name === "f2") { key.preventDefault(); save(); return }
    if (section === "General" && (key.name === "return" || row() !== 4 && (key.name === "left" || key.name === "right"))) {
      key.preventDefault(); changeGeneral(key.name === "left" ? -1 : 1); return
    }
    if (section === "Configuration") {
      if (key.name === "pageup" || key.name === "pagedown") {
        key.preventDefault()
        setIssueOffset(index => Math.max(0, Math.min(props.saved.issues.length - 1, index + (key.name === "pageup" ? -1 : 1))))
      } else if (key.name === "return") {
        key.preventDefault()
        if (row() === 0) save()
        else if (dirty()) setConfirm({ question: "Discard draft and reload?", applyKey: "r", applyLabel: "Reload", apply: () => { void reload() } })
        else void reload()
      }
      return
    }
    const selectedModel = section === "Models" ? model() : undefined
    if (selectedModel && (key.name === "t" || key.name === "k" && selectedModel.provider === "openai-compatible")) {
      key.preventDefault()
      setModelPanel({ entry: selectedModel, mode: key.name === "t" ? "test" : "credential" })
      return
    }
    if (section !== "Models" && section !== "Players" || !["n", "c", "d", "return"].includes(key.name)) return
    key.preventDefault()
    const selected = section === "Models" ? model() : player()
    if (key.name === "d") removeEntry()
    else if (key.name === "n" || selected && (key.name === "c" || row() !== 0)) {
      if (section === "Models") beginForm(modelForm(draft(), key.name === "n" ? undefined : model(), key.name === "c"))
      else beginForm(playerForm(draft(), key.name === "n" ? undefined : player(), key.name === "c"))
    }
  })

  const globalRows = () => [
    ...effectFields.map(field => ({ name: field.name, value: draft().game.effects[field.key] ? "On" : "Off" })),
    { name: "Animation speed", value: animationLabel[draft().game.effects.speed] },
    { name: "Human name", value: draft().human.name },
    { name: "Recording", value: { off: "Off", public: "Public", full: "Full" }[draft().game.recording ?? "public"] },
    { name: "Human avatar", value: avatarChoices.find(choice => choice.value === (draft().human.avatarId ?? ""))?.label },
    { name: "Human accent", value: accentChoices.find(choice => choice.value === (draft().human.accentColor ?? ""))?.label,
      color: draft().human.accentColor && accents[draft().human.accentColor!].hex },
  ]
  const credential = (entry: ModelConnection | undefined) => {
    credentialRevision()
    if (entry?.provider === "codex") return "CLI sign-in"
    return entry ? draftCredentials.status(entry) : "Not required"
  }
  function savedBinding(entry: ModelConnection) {
    const binding = sessionBinding(entry)
    return binding !== undefined && props.saved.data.models.some(item => sessionBinding(item) === binding)
  }
  const statusText = () => ({
    ready: "Configuration loaded", missing: "No file yet · Using defaults", migrated: "Legacy files loaded · Save to migrate",
    invalid: "Invalid fields · Confirmation needed", damaged: "Damaged JSON · Backup required",
    incompatible: "Unsupported version · Save blocked", unreadable: "Unreadable file · Save blocked",
  })[props.saved.status]
  const visibleGeneral = () => {
    const start = Math.max(0, row() - bodyRows() + 1)
    return globalRows().slice(start, start + bodyRows()).map((entry, index) => ({ ...entry, index: start + index }))
  }
  const visibleItems = () => {
    const entries = tab() === "Models"
      ? [{ name: localProfile.name, suffix: "Built-in" }, ...models().map(entry => {
        const provider = entry.provider === "codex" ? "Codex (experimental)" : "HTTP"
        return { name: entry.name, suffix: tight() ? provider : `${provider} · ${entry.model} · ${credential(entry)}` }
      })]
      : [localProfile, ...players()].map(entry => ({
        name: entry.name, suffix: `${models().find(model => model.id === entry.modelId)?.name ?? "Local Bot · Fixed strategy"}${entry.modelId && entry.strategyPrompt ? " · Custom strategy" : ""}`,
      }))
    const start = Math.max(0, row() - listRows() + 1)
    return entries.slice(start, start + listRows()).map((entry, index) => ({ ...entry, index: start + index }))
  }
  const shownFields = () => {
    const entry = form()
    if (!entry) return []
    const items = fields().map(field => {
      const stored = entry.values[field.key]
      const value = field.choices?.find(option => option.value === stored)?.label ?? (preview(stored) || "—")
      return { label: field.label, value }
    })
    items.push({ label: "Apply to draft", value: "" })
    const count = Math.max(2, Math.min(14, bodyRows()))
    const start = Math.max(0, row() - count + 1)
    return items.slice(start, start + count).map((item, index) => ({ ...item, index: start + index }))
  }
  const footer = () => {
    if (confirm()) return `${confirm()!.applyKey.toUpperCase()} ${confirm()!.applyLabel}${confirm()!.discard ? " · D Discard" : ""} · Esc Continue`
    if (edit()) return edit()!.multiline ? "↵ New line · F2 Apply · Esc Cancel" : "Enter Apply · Esc Cancel"
    if (form()) {
      const entry = form()!
      if (entry.kind === "player" && !entry.values.modelId) return "Enter Edit · F2 Apply entry\nLocal Bot: fixed strategy"
      return `Enter Edit · F2 Apply entry · Esc Back${entry.kind === "player" ? " · R Default" : ""}`
    }
    if (tab() === "Models") {
      if (!model()) return "↑/↓ Select · N New"
      if (tight()) return `N New · T Test${model()?.provider === "openai-compatible" ? " · K Credential" : ""}\nEnter Edit · C Copy · D Delete`
      return `Enter Edit · N New · C Copy · D Delete${model()?.provider === "openai-compatible" ? " · K Credential" : ""} · T Test`
    }
    if (tab() === "Players") return "↑/↓ Select · Enter Edit · N New · C Copy · D Delete"
    if (tab() === "Configuration") return "↑/↓ Select · Enter Confirm · PgUp/PgDn Issues"
    return tight() ? "↑/↓ Select · Enter Edit" : "↑/↓ Select · Enter Edit · ←/→ Change"
  }

  return <Show when={modelPanel()} keyed fallback={<box width="100%" height="100%" backgroundColor={colors.background} alignItems="center" justifyContent="center">
    <Show when={fits() || confirm() || edit()} fallback={<text fg={colors.gold}>AceAce Settings · Esc Back</text>}>
      <box width="98%" maxWidth={86} height="100%" maxHeight={panelHeight()}
        paddingX={tight() ? 1 : 2} paddingY={dims().height > 17 ? 1 : 0}
        border borderStyle="rounded" borderColor={colors.border} backgroundColor={colors.felt}>
        <box flexDirection="row" justifyContent="space-between" flexShrink={0} gap={1}>
          <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce · Settings</text>
          <text fg={dirty() || form() ? colors.gold : colors.muted} wrapMode="none" truncate>
            {form() ? "Entry draft" : dirty() ? "Draft" : props.saved.status === "ready" ? "Saved" : props.saved.source === "legacy" ? "Legacy" : "Defaults"}
          </text>
        </box>
        <box flexDirection="row" gap={tight() ? 0 : 1} marginTop={short() ? 0 : 1} flexShrink={0}>
          <For each={tabs}>{section =>
            <text fg={tab() === section ? colors.blackSuit : colors.muted} bg={tab() === section ? colors.gold : colors.panel}>
              {` ${tight() && section === "Configuration" ? "Config" : section} `}
            </text>
          }</For>
        </box>
        <box flexGrow={1} minHeight={0} marginTop={short() ? 0 : 1} overflow="hidden">
          <Show when={confirm()} fallback={
            <Show when={edit()} keyed fallback={
              <Show when={form()} fallback={
                <Show when={tab() === "General"} fallback={
                  <Show when={tab() === "Configuration"} fallback={
                    <>
                      <For each={visibleItems()}>{item =>
                        <SettingsRow active={row() === item.index} label={item.name} value={item.suffix} wide={!tight()} />
                      }</For>
                      <Show when={tab() === "Models"} fallback={
                        <Show when={player()?.modelId && player()?.strategyPrompt} keyed>
                          {strategy => <text marginTop={1} fg={colors.muted} wrapMode="none" truncate>{preview(strategy)}</text>}
                        </Show>
                      }>
                        <Show when={model() && tight()}>
                          <text fg={colors.muted} wrapMode="none" truncate>{`Credential · ${credential(model())}`}</text>
                        </Show>
                      </Show>
                    </>
                  }>
                    <SettingsRow active={row() === 0} label={props.saved.status === "damaged" ? "Back up and rebuild"
                      : props.saved.status === "incompatible" || props.saved.status === "unreadable" ? "Save blocked" : "Save configuration"} />
                    <SettingsRow active={row() === 1} label="Reload from disk" />
                    <text fg={props.saved.issues.length ? colors.error : colors.muted} wrapMode="none" truncate>
                      {statusText()}
                    </text>
                    <text fg={colors.ink} wrapMode="none" truncate>{props.saved.path}</text>
                    <For each={props.saved.issues.slice(issueOffset(), issueOffset() + Math.max(0, bodyRows() - 4))}>
                      {issue => <text fg={colors.error} wrapMode="none" truncate>{issue}</text>}
                    </For>
                  </Show>
                }>
                  <For each={visibleGeneral()}>{item =>
                    <SettingsRow active={row() === item.index} label={item.name} value={item.value} color={item.color} wide={!tight()} />
                  }</For>
                </Show>
              }>
                <For each={shownFields()}>{item =>
                  <SettingsRow active={row() === item.index} label={item.label} value={item.value} color={item.label === "Accent color" ? accents[form()?.values.accentColor as keyof typeof accents]?.hex : undefined} wide={!tight()} />
                }</For>
              </Show>
            }>
              {active => <>
                <text fg={colors.gold} attributes={TextAttributes.BOLD}>{active.name}</text>
                <Show when={active.multiline} fallback={
                  <input value={active.value} focused backgroundColor={colors.panel}
                    focusedBackgroundColor={colors.empty} textColor={colors.ink} focusedTextColor={colors.ink} onInput={setEditText} />
                }>
                  <textarea ref={area => { textarea = area }} focused initialValue={active.value} flexGrow={1} minHeight={1} backgroundColor={colors.panel}
                    focusedBackgroundColor={colors.panel} textColor={colors.ink} focusedTextColor={colors.ink}
                    wrapMode="word" keyBindings={[{ name: "return", action: "newline" }]}
                    onContentChange={() => { if (textarea) setEditText(textarea.plainText) }} />
                </Show>
              </>}
            </Show>
          }>
            <text fg={colors.gold} attributes={TextAttributes.BOLD} wrapMode="word">{confirm()?.question}</text>
            <Show when={confirm()?.detail}><text fg={colors.muted} wrapMode="word">{confirm()?.detail}</text></Show>
          </Show>
        </box>
        <Show when={message()}><text height={1} flexShrink={0} fg={message()?.error ? colors.error : colors.ink} wrapMode="none" truncate>{message()?.text}</text></Show>
        <text fg={colors.gold} flexShrink={0} wrapMode="word" maxHeight={2}>{footer()}</text>
        <Show when={!edit() && !form() && !confirm()}>
          <text fg={colors.muted} flexShrink={0} wrapMode="none" truncate>
            {tight() ? "Tab Tabs · F2 Save · Esc Back" : "Tab Sections · F2 Save · Esc Back"}
          </text>
        </Show>
      </box>
    </Show>
  </box>}>
    {panel => <SettingsModel model={panel.entry} mode={panel.mode}
      draft={!same(panel.entry, props.saved.data.models.find(model => model.id === panel.entry.id))}
      credentials={draftCredentials} status={() => credential(panel.entry)} onBack={() => setModelPanel(undefined)}
      setKey={key => {
        draftCredentials.set(panel.entry, key)
        if (props.saved.data.models.some(model => same(model, panel.entry))) props.credentials.set(panel.entry, key)
        refreshCredentials(version => version + 1)
      }}
      clearKey={() => {
        draftCredentials.clear(panel.entry)
        if (savedBinding(panel.entry)) props.credentials.clear(panel.entry)
        refreshCredentials(version => version + 1)
      }} />}
  </Show>
}

function SettingsRow(props: { active: boolean; label: string; value?: string; color?: string; wide?: boolean }) {
  return <box flexDirection="row" height={1} gap={1} backgroundColor={props.active ? colors.empty : undefined}>
    <text width={props.value ? (props.wide ? 27 : 17) : undefined} flexShrink={0}
      fg={props.active ? colors.gold : colors.ink} wrapMode="none" truncate>{`${props.active ? "›" : " "} ${props.label}`}</text>
    <Show when={props.value}><text fg={props.color ?? colors.muted} flexShrink={1} wrapMode="none" truncate>{props.value}</text></Show>
  </box>
}

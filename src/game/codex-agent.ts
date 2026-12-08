import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentError, readTokenUsage, type PlayerAgent } from "./agent"
import { buildPokerPrompt, parseDecisionOutput } from "./model-action"
import type { CodexModelConfig } from "./model-config"
import type { PlayerObservation } from "./views"
import type { DecisionTraceSink, StrategyVersion } from "./trace"

const actionSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["fold", "check", "call", "bet", "raise"] },
    to: { type: ["integer", "null"] },
  },
  required: ["action", "to"],
  additionalProperties: false,
}

const cliEnvironmentKeys = [
  "PATH", "HOME", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TMP", "TEMP",
  "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TERM", "USER", "LOGNAME", "SHELL", "CODEX_HOME",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "SSL_CERT_FILE", "SSL_CERT_DIR",
]

function codexEnvironment(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of cliEnvironmentKeys) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

export async function checkCodexLogin(signal: AbortSignal, binary = Bun.which("codex")) {
  signal.throwIfAborted()
  if (process.env.ACEACE_DISABLE_CODEX === "1") throw new AgentError("provider-error", undefined, "cli-disabled")
  if (!binary) throw new AgentError("provider-error", undefined, "cli-missing")
  const child = Bun.spawn([binary, "login", "status"], {
    env: codexEnvironment(), signal, killSignal: "SIGTERM",
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
  })
  let deadline: ReturnType<typeof setTimeout> | undefined
  const kill = () => { deadline = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL") }, 500) }
  signal.addEventListener("abort", kill, { once: true })
  try {
    const code = await child.exited
    signal.throwIfAborted()
    if (code !== 0) throw new AgentError("provider-error", undefined, "cli-login")
  } finally {
    signal.removeEventListener("abort", kill)
    clearTimeout(deadline)
  }
}

export interface CodexTiming {
  readonly spawnToFirstEventMs: number
  readonly firstEventToDecisionMs: number
  readonly totalMs: number
}

async function readDecision(stream: ReadableStream<Uint8Array<ArrayBuffer>>, signal: AbortSignal, onEvent: () => void,
  explain: boolean, trace?: DecisionTraceSink) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  const cancelled = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancelled, { once: true })
  let partial = ""
  let output: unknown
  let reasoningSummary: string | undefined
  let reasoningSummaryTruncated = false
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) return
      const lines = (partial + value).split("\n")
      partial = lines.pop() ?? ""
      for (const line of lines) {
        let event
        try {
          event = JSON.parse(line)
        } catch {
          continue
        }
        if (typeof event?.type !== "string") continue
        onEvent()
        if (event?.type === "item.completed" && event.item?.type === "agent_message") output = event.item.text
        if (trace && event.type === "item.completed" && event.item?.type === "reasoning" && typeof event.item.text === "string") {
          const chunk = (reasoningSummary ? "\n\n" : "") + event.item.text
          const remaining = 2048 - (reasoningSummary?.length ?? 0)
          reasoningSummary = (reasoningSummary ?? "") + chunk.slice(0, remaining)
          reasoningSummaryTruncated ||= chunk.length > remaining
        }
        if (event?.type === "turn.failed") throw new AgentError("provider-error")
        if (event?.type !== "turn.completed") continue

        const usage = readTokenUsage({
          promptTokens: event.usage?.input_tokens, completionTokens: event.usage?.output_tokens,
          reasoningTokens: event.usage?.reasoning_output_tokens, totalTokens: event.usage?.total_tokens,
        })
        const parsed = parseDecisionOutput(output, true, explain)
        trace?.received({ parse: parsed ? "parsed" : "invalid", rationale: parsed?.rationale, reasoningSummary, reasoningSummaryTruncated,
          text: typeof output === "string" ? output : undefined })
        if (!parsed) throw new AgentError("parse-error", usage)
        const { action } = parsed
        return usage ? { ...action, usage } : action
      }
    }
  } finally {
    signal.removeEventListener("abort", cancelled)
    reader.releaseLock()
  }
}

export class CodexAgent implements PlayerAgent {
  private readonly binary: string

  constructor(
    private readonly config: Pick<CodexModelConfig, "model" | "strategyPrompt" | "requestOptions"> & { readonly decisionRationale?: boolean },
    binary = Bun.which("codex"),
    private readonly onTiming?: (timing: CodexTiming) => void,
  ) {
    if (process.env.ACEACE_DISABLE_CODEX === "1") throw new Error("Codex is disabled for this process")
    if (!binary) throw new Error("Install Codex CLI to use this opponent")
    this.binary = binary
  }

  get modelInfo() {
    return { provider: "codex" as const, model: this.config.model, strategyPrompt: this.config.strategyPrompt }
  }

  async decide(observation: PlayerObservation, signal: AbortSignal, trace?: DecisionTraceSink, strategy?: StrategyVersion) {
    signal.throwIfAborted()
    if (process.env.ACEACE_DISABLE_CODEX === "1") throw new AgentError("provider-error", undefined, "cli-disabled")
    const started = performance.now()
    let workspace: string | undefined
    let stop: (() => void) | undefined
    const cleanup = async () => {
      if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {})
    }
    try {
      workspace = await mkdtemp(join(tmpdir(), "aceace-codex-"))
      const schema = join(workspace, "action.schema.json")
      const explain = this.config.decisionRationale === true
      const responseSchema = explain ? { ...actionSchema, properties: { ...actionSchema.properties, reason: { type: ["string", "null"] } },
        required: [...actionSchema.required, "reason"] } : actionSchema
      await writeFile(schema, JSON.stringify(responseSchema))
      signal.throwIfAborted()

      const prompt = buildPokerPrompt(observation, strategy?.prompt ?? this.config.strategyPrompt, true, explain)
      const effort = this.config.requestOptions?.reasoning_effort ?? "low"
      const spawned = performance.now()
      const process = Bun.spawn([
        this.binary, "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
        "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "--enable", "skip_host_skill_discovery",
        "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
        "-c", `model_reasoning_effort=${JSON.stringify(effort)}`, `--model=${this.config.model}`, "--output-schema", schema, "-",
      ], {
        cwd: workspace, stdin: new Blob([`${prompt.protocol}\n\n${prompt.input}`]), stdout: "pipe", stderr: "ignore",
        env: codexEnvironment(), signal, killSignal: "SIGTERM",
      })
      stop = () => {
        if (process.exitCode === null) process.kill("SIGTERM")
        const deadline = setTimeout(() => { if (process.exitCode === null) process.kill("SIGKILL") }, 500)
        void process.exited.then(cleanup, cleanup).finally(() => clearTimeout(deadline))
      }
      let firstEvent: number | undefined
      trace?.sent({ ...prompt, provider: "codex", model: this.config.model, parameters: { reasoning_effort: effort } })
      const decision = await readDecision(process.stdout, signal, () => { firstEvent ??= performance.now() }, explain, trace)
      signal.throwIfAborted()
      // Codex reports the final action and usage before it finishes shutting down.
      if (decision && firstEvent !== undefined) {
        const completed = performance.now()
        this.onTiming?.({
          spawnToFirstEventMs: firstEvent - spawned,
          firstEventToDecisionMs: completed - firstEvent,
          totalMs: completed - started,
        })
        return decision
      }
      throw new AgentError(process.exitCode === 0 ? "parse-error" : "provider-error")
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof AgentError) throw error
      throw new AgentError("provider-error")
    } finally {
      if (stop) stop()
      else await cleanup()
    }
  }
}

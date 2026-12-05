import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentError, readTokenUsage, type PlayerAgent } from "./agent"
import { buildPokerPrompt, parseAction } from "./model-action"
import type { CodexModelConfig } from "./model-config"
import type { PlayerObservation } from "./views"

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
  if (!binary) throw new AgentError("provider-error", undefined, "cli-missing")
  const process = Bun.spawn([binary, "login", "status"], {
    env: codexEnvironment(), signal, killSignal: "SIGTERM",
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
  })
  let deadline: ReturnType<typeof setTimeout> | undefined
  const kill = () => { deadline = setTimeout(() => { if (process.exitCode === null) process.kill("SIGKILL") }, 500) }
  signal.addEventListener("abort", kill, { once: true })
  try {
    const code = await process.exited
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

async function readDecision(stream: ReadableStream<Uint8Array<ArrayBuffer>>, signal: AbortSignal, onEvent: () => void) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader()
  const cancelled = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancelled, { once: true })
  let partial = ""
  let output: unknown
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
        if (event?.type === "turn.failed") throw new AgentError("provider-error")
        if (event?.type !== "turn.completed") continue

        const usage = readTokenUsage({
          promptTokens: event.usage?.input_tokens, completionTokens: event.usage?.output_tokens,
          reasoningTokens: event.usage?.reasoning_output_tokens, totalTokens: event.usage?.total_tokens,
        })
        const action = parseAction(output, true)
        if (!action) throw new AgentError("parse-error", usage)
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
    private readonly config: Pick<CodexModelConfig, "model" | "strategyPrompt" | "requestOptions">,
    binary = Bun.which("codex"),
    private readonly onTiming?: (timing: CodexTiming) => void,
  ) {
    if (!binary) throw new Error("Install Codex CLI to use this opponent")
    this.binary = binary
  }

  async decide(observation: PlayerObservation, signal: AbortSignal) {
    signal.throwIfAborted()
    const started = performance.now()
    let workspace: string | undefined
    let stop: (() => void) | undefined
    const cleanup = async () => {
      if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {})
    }
    try {
      workspace = await mkdtemp(join(tmpdir(), "aceace-codex-"))
      const schema = join(workspace, "action.schema.json")
      await writeFile(schema, JSON.stringify(actionSchema))
      signal.throwIfAborted()

      const prompt = buildPokerPrompt(observation, this.config.strategyPrompt, true)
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
      const decision = await readDecision(process.stdout, signal, () => { firstEvent ??= performance.now() })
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

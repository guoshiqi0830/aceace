import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentError, type PlayerAgent } from "./agent"
import { parseAction, pokerInstructions } from "./model-action"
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

export class CodexAgent implements PlayerAgent {
  private readonly binary: string

  constructor(private readonly model: string, binary = Bun.which("codex")) {
    if (!binary) throw new Error("Install Codex CLI to use this opponent")
    this.binary = binary
  }

  async decide(observation: PlayerObservation, signal: AbortSignal) {
    signal.throwIfAborted()
    let workspace: string | undefined
    try {
      workspace = await mkdtemp(join(tmpdir(), "aceace-codex-"))
      const schema = join(workspace, "action.schema.json")
      const result = join(workspace, "action.json")
      await writeFile(schema, JSON.stringify(actionSchema))
      signal.throwIfAborted()

      const prompt = `${pokerInstructions} Return one JSON action with to set to null for fold, check or call. Do not use tools.\n\n${JSON.stringify(observation)}`
      const process = Bun.spawn([
        this.binary, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
        "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "--enable", "skip_host_skill_discovery",
        "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
        "-c", 'model_reasoning_effort="low"', `--model=${this.model}`,
        "--output-schema", schema, "--output-last-message", result, "-",
      ], {
        cwd: workspace, stdin: new Blob([prompt]), stdout: "ignore", stderr: "ignore", signal, killSignal: "SIGKILL",
      })
      const status = await process.exited
      signal.throwIfAborted()
      if (status !== 0) throw new AgentError("provider-error")

      const output = await readFile(result, "utf8").catch(() => undefined)
      signal.throwIfAborted()
      const action = parseAction(output, true)
      if (!action) throw new AgentError("parse-error")
      return action
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof AgentError) throw error
      throw new AgentError("provider-error")
    } finally {
      if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {})
    }
  }
}

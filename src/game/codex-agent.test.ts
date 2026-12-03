import { expect, test } from "bun:test"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HoldemEngine } from "../holdem/engine"
import { CodexAgent } from "./codex-agent"
import { parseModelCatalog } from "./model-config"
import { observePlayer } from "./views"

function observation() {
  const engine = new HoldemEngine({ players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }] })
  engine.startHand()
  return observePlayer(engine.getSnapshot(), "one", [])!
}

async function withFakeCli(run: (binary: string, marker: string) => Promise<void>, body: string) {
  const work = await mkdtemp(join(tmpdir(), "aceace-test-codex-"))
  try {
    const binary = join(work, "codex")
    const marker = join(work, "started")
    await writeFile(binary, `#!/usr/bin/env bun
      const args = process.argv.slice(2)
      const prompt = await Bun.stdin.text()
      await Bun.write(${JSON.stringify(marker)}, process.cwd())
      ${body}
    `)
    await chmod(binary, 0o700)
    await run(binary, marker)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

test("loads a Codex entry without HTTP credentials and preserves default HTTP entries", () => {
  const catalog = parseModelCatalog(JSON.stringify({ models: [
    { id: "codex", name: "Codex", model: "example", provider: "codex", timeoutMs: 30000 },
    { id: "http", name: "HTTP", model: "example", baseUrl: "http://localhost/v1" },
    { id: "mixed", name: "Mixed", model: "example", provider: "codex", apiKeyEnv: "TEST_KEY" },
  ] }))
  expect(catalog.models.map(model => [model.id, model.provider])).toEqual([["codex", "codex"], ["http", "openai-compatible"]])
  expect(catalog.issues).toHaveLength(1)
})

test("passes only the observation to an isolated CLI and parses the structured action", async () => {
  const player = observation()
  await withFakeCli(async (binary, marker) => {
    const agent = new CodexAgent("fixture", binary)
    expect(await agent.decide(player, new AbortController().signal)).toEqual({ type: "call" })
    const workspace = await Bun.file(marker).text()
    expect(await Bun.file(join(workspace, "action.json")).exists()).toBe(false)
  }, `
    const data = JSON.parse(prompt.split("\\n\\n")[1])
    if (JSON.stringify(data) !== ${JSON.stringify(JSON.stringify(player))}) process.exit(1)
    if (!args.includes("--model=fixture") || !args.includes("--ephemeral") || !args.includes("--ignore-user-config")
      || args[args.indexOf("--sandbox") + 1] !== "read-only") process.exit(2)
    const schema = await Bun.file(args[args.indexOf("--output-schema") + 1]).json()
    if (schema.additionalProperties !== false) process.exit(3)
    await Bun.write(args[args.indexOf("--output-last-message") + 1], JSON.stringify({ action:"call", to:null }))
  `)
})

test("rejects malformed Codex output and kills a cancelled process", async () => {
  await withFakeCli(async (binary) => {
    const agent = new CodexAgent("fixture", binary)
    await expect(agent.decide(observation(), new AbortController().signal)).rejects.toThrow("parse-error")
  }, `await Bun.write(args[args.indexOf("--output-last-message") + 1], JSON.stringify({action:"raise", to:null}))`)

  await withFakeCli(async (binary, marker) => {
    const abort = new AbortController()
    const agent = new CodexAgent("fixture", binary)
    const result = agent.decide(observation(), abort.signal).catch(error => error)
    try {
      for (let attempt = 0; attempt < 150 && !(await Bun.file(marker).exists()); attempt++) await Bun.sleep(10)
      expect(await Bun.file(marker).exists()).toBe(true)
    } finally {
      abort.abort()
    }
    expect(await result).toBe(abort.signal.reason)
    const workspace = await Bun.file(marker).text()
    expect(await Bun.file(join(workspace, "action.schema.json")).exists()).toBe(false)
  }, `await Bun.sleep(10000)`)
})

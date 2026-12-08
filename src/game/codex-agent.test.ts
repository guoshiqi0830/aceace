import { expect, test } from "bun:test"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HoldemEngine } from "../holdem/engine"
import { checkCodexLogin, CodexAgent, type CodexTiming } from "./codex-agent"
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
      const emit = event => console.log(JSON.stringify(event))
      const answer = content => emit({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(content)}})
      ${body}
    `)
    await chmod(binary, 0o700)
    await run(binary, marker)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

async function expectWorkspaceCleaned(marker: string) {
  const path = join(await Bun.file(marker).text(), "action.schema.json")
  for (let attempt = 0; attempt < 100 && await Bun.file(path).exists(); attempt++) await Bun.sleep(10)
  expect(await Bun.file(path).exists()).toBe(false)
}

test("loads a Codex entry without HTTP credentials and preserves default HTTP entries", () => {
  const catalog = parseModelCatalog(JSON.stringify({ models: [
    { id: "codex", name: "Codex", model: "example", provider: "codex", timeoutMs: 30000, requestOptions: { reasoning_effort: "none" } },
    { id: "http", name: "HTTP", model: "example", baseUrl: "http://localhost/v1" },
    { id: "mixed", name: "Mixed", model: "example", provider: "codex", apiKeyEnv: "TEST_KEY" },
    { id: "wrong-options", name: "Mixed", model: "example", provider: "codex", requestOptions: { temperature: 0.7 } },
  ] }))
  expect(catalog.models.map(model => [model.id, model.provider])).toEqual([["codex", "codex"], ["http", "openai-compatible"]])
  expect(catalog.models[0]).toMatchObject({ requestOptions: { reasoning_effort: "none" } })
  expect(catalog.issues).toHaveLength(2)
})

test("checks Codex login by exit status and hides CLI output", async () => {
  await withFakeCli(async binary => {
    await expect(checkCodexLogin(new AbortController().signal, binary)).resolves.toBeUndefined()
  }, `if (args.join(" ") !== "login status") process.exit(2); console.log("fixture login output")`)
  await withFakeCli(async binary => {
    await expect(checkCodexLogin(new AbortController().signal, binary)).rejects.toMatchObject({
      message: "provider-error", providerIssue: "cli-login",
    })
  }, `console.error("fixture login output"); process.exit(1)`)
})

test("passes only the observation to an isolated CLI and parses the structured action", async () => {
  const player = observation()
  await withFakeCli(async (binary, marker) => {
    const previous = process.env.ACEACE_FAKE_PROVIDER_SECRET
    process.env.ACEACE_FAKE_PROVIDER_SECRET = "parent-process-only"
    const timings: CodexTiming[] = []
    const agent = new CodexAgent({ model: "fixture", strategyPrompt: "Call more often.", requestOptions: { reasoning_effort: "none" } },
      binary, timing => timings.push(timing))
    try {
      expect(await agent.decide(player, AbortSignal.timeout(4000))).toEqual({
        type: "call", usage: { promptTokens: 18, completionTokens: 10, reasoningTokens: 0 },
      })
    } finally {
      if (previous === undefined) delete process.env.ACEACE_FAKE_PROVIDER_SECRET
      else process.env.ACEACE_FAKE_PROVIDER_SECRET = previous
    }
    expect(timings).toHaveLength(1)
    const { spawnToFirstEventMs, firstEventToDecisionMs, totalMs } = timings[0]
    expect(spawnToFirstEventMs).toBeGreaterThan(0)
    expect(firstEventToDecisionMs).toBeGreaterThanOrEqual(0)
    expect(totalMs).toBeGreaterThanOrEqual(spawnToFirstEventMs + firstEventToDecisionMs)
    await expectWorkspaceCleaned(marker)
  }, `
    if (!process.env.PATH || !process.env.HOME || process.env.ACEACE_FAKE_PROVIDER_SECRET !== undefined) process.exit(4)
    const data = JSON.parse(prompt.split("\\n\\n")[1])
    if (data.strategyPrompt !== "Call more often." || JSON.stringify(data.observation) !== ${JSON.stringify(JSON.stringify(player))}) process.exit(1)
    if (!args.includes("--model=fixture") || !args.includes("--ephemeral") || !args.includes("--ignore-user-config")
      || !args.includes('model_reasoning_effort="none"') || !args.includes("--json")
      || args[args.indexOf("--sandbox") + 1] !== "read-only") process.exit(2)
    const schema = await Bun.file(args[args.indexOf("--output-schema") + 1]).json()
    if (schema.additionalProperties !== false) process.exit(3)
    emit({type:"item.completed", item:{type:"reasoning",text:'{"action":"fold","to":null}'}})
    answer({ action:"call", to:null })
    emit({type:"turn.completed",usage:{input_tokens:18,output_tokens:10,reasoning_output_tokens:0}})
    await Bun.sleep(15000)
  `)
})

test("rejects malformed Codex output and kills a cancelled process", async () => {
  await withFakeCli(async (binary) => {
    const agent = new CodexAgent({ model: "fixture" }, binary)
    await expect(agent.decide(observation(), new AbortController().signal)).rejects.toThrow("parse-error")
  }, `answer({action:"raise", to:null}); emit({type:"turn.completed"})`)

  await withFakeCli(async (binary, marker) => {
    const abort = new AbortController()
    const agent = new CodexAgent({ model: "fixture" }, binary)
    const result = agent.decide(observation(), abort.signal).catch(error => error)
    try {
      for (let attempt = 0; attempt < 150 && !(await Bun.file(marker).exists()); attempt++) await Bun.sleep(10)
      expect(await Bun.file(marker).exists()).toBe(true)
    } finally {
      abort.abort()
    }
    expect(await result).toBe(abort.signal.reason)
    await expectWorkspaceCleaned(marker)
  }, `await Bun.sleep(10000)`)
})

test("the Codex trace separates the opt-in rationale from the CLI's documented reasoning summary", async () => {
  const received: import("./trace").ProviderReply[] = []
  for (const reason of ["A short decision explanation.", null]) {
    await withFakeCli(async binary => {
      const agent = new CodexAgent({ model: "fixture", decisionRationale: true }, binary)
      expect(await agent.decide(observation(), AbortSignal.timeout(4000), {
        sent: () => {}, received: reply => { received.push(reply) },
      })).toEqual({ type: "call" })
    }, `
      const schema = await Bun.file(args[args.indexOf("--output-schema") + 1]).json()
      if (!schema.required.includes("reason") || !schema.properties.reason.type.includes("null")) process.exit(3)
      if (!prompt.split("\\n\\n")[0].includes("reason field")) process.exit(4)
      emit({type:"item.completed", item:{type:"reasoning",text:"summary supplied by the CLI"}})
      emit({type:"item.completed", item:{type:"reasoning",text:${reason ? '"another summary"' : '"x".repeat(4000)'}}})
      answer({ action:"call", to:null, reason:${JSON.stringify(reason)} })
      emit({type:"turn.completed"})
    `)
  }
  expect(received[0]).toMatchObject({ parse: "parsed", rationale: "A short decision explanation.",
    reasoningSummary: "summary supplied by the CLI\n\nanother summary", reasoningSummaryTruncated: false })
  expect(received[1]).toMatchObject({ parse: "parsed", rationale: undefined, reasoningSummaryTruncated: true })
  expect(received[1].reasoningSummary).toHaveLength(2048)
  expect(received[1].reasoningSummary?.startsWith("summary supplied by the CLI\n\nx")).toBe(true)
})

test("Codex sends the same separate memory and current observation as the HTTP prompt", async () => {
  const current = observation()
  const memory = { completedHands: 1, omittedHands: 1, recentHands: [] }
  await withFakeCli(async binary => {
    const agent = new CodexAgent({ model: "fixture" }, binary)
    expect(await agent.decide({ ...current, memory }, AbortSignal.timeout(4000))).toEqual({ type: "fold" })
  }, `
    const [instructions, input] = prompt.split("\\n\\n")
    if (!instructions.includes("Memory summarizes completed hands")) process.exit(2)
    const expected = ${JSON.stringify({ memory, observation: current })}
    const received = JSON.parse(input)
    if (JSON.stringify(received) !== JSON.stringify(expected)) process.exit(3)
    answer({ action:"fold", to:null })
    emit({type:"turn.completed"})
  `)
})

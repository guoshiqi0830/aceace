import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import example from "../examples/benchmark.json"
import { App } from "./app"
import { runLab } from "./benchmark/lab"
import { runBenchmark } from "./benchmark/runner"
import { stopLabRuns } from "./benchmark/session"
import { defaultConfig } from "./config"

function snapshot(dir: string) {
  return [...new Bun.Glob("**/*").scanSync({ cwd: dir, onlyFiles: true, dot: true })].sort().map(name => {
    const path = join(dir, name)
    return [name, statSync(path).mtimeMs, Bun.hash(readFileSync(path))]
  })
}

async function withBrowser(run: (root: string, ui: Awaited<ReturnType<typeof testRender>>) => Promise<void>, config = defaultConfig) {
  const root = mkdtempSync(join(tmpdir(), "aceace-browser-"))
  const previous = process.env.ACEACE_BENCHMARKS_DIR
  process.env.ACEACE_BENCHMARKS_DIR = root
  try {
    await using ui = await testRender(() => <App initialConfig={{
      path: "", source: "defaults", status: "missing", issues: [], revisions: [], data: config,
    }} />, { width: 42, height: 18, kittyKeyboard: true })
    await ui.renderOnce()
    for (let i = 0; i < 4; i++) ui.mockInput.pressArrow("right")
    await ui.waitForFrame(frame => frame.includes("Enter  Lab"))
    await run(root, ui)
  } finally {
    await stopLabRuns()
    if (previous === undefined) delete process.env.ACEACE_BENCHMARKS_DIR
    else process.env.ACEACE_BENCHMARKS_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
}

test("Lab uses refreshed results after resume, ignores stale exports and never writes", () => withBrowser(async (root, ui) => {
  const spec = { ...example, version: 1 as const, matches: 7, maxHands: 1, concurrency: 1 }
  const dir = join(root, spec.id)
  const stop = new AbortController()
  await runBenchmark(spec, dir, { signal: stop.signal, onComplete: n => { if (n === 4) stop.abort() } })
  const stale = await runLab(dir, "Amber", "Blue")
  expect(stale.completeGroups).toBe(1)
  const keys = ui.mockInput
  // Journal reads need real event-loop turns in addition to renderer frames.
  const wait = async (s: string) => {
    for (let i = 0; i < 100; i++) {
      await Bun.sleep(5)
      await ui.renderOnce()
      const frame = ui.captureCharFrame()
      if (frame.includes(s)) return frame
    }
    throw Error("Missing " + s + "\n" + ui.captureCharFrame())
  }
  keys.pressEnter()
  expect(await wait("Partial")).toContain("4/7")
  keys.pressEnter()
  const board = await wait("Pick A")
  ui.resize(96, 28)
  expect(await wait("VPIP")).toContain("Net BB")
  ui.resize(42, 18)
  await wait("Pick A")
  expect(board).toContain("BB/100")
  expect(board).toContain("Amber")
  keys.pressEnter()
  await wait("Enter Compare")
  keys.pressArrow("down")
  await runBenchmark(spec, dir, { resume: true })
  const before = snapshot(root)
  const dirTime = statSync(dir).mtimeMs
  keys.pressEnter()
  const report = await wait("2 complete")
  expect(report).toContain("1 partial")
  expect(report).toContain("1 excluded")
  expect(report).toContain("A − B")
  expect(report).toContain("95% CI")
  expect(report).toContain("Uncertain")
  expect(report).toContain("7/7")
  keys.pressKey("r")
  await ui.renderOnce()
  await wait("2 complete")
  keys.pressEscape()
  await wait("Pick A")
  keys.pressEscape()
  await wait("Complete")
  keys.pressEscape()
  await wait("Enter  Lab")
  expect(snapshot(root)).toEqual(before)
  expect(statSync(dir).mtimeMs).toBe(dirTime)
}))

test("Lab handles missing directories, locks, damage, resize and return", () => withBrowser(async (root, ui) => {
  const keys = ui.mockInput
  const wait = (s: string) => ui.waitForFrame(frame => frame.includes(s), { maxPasses: 100 })
  rmSync(root, { recursive: true })
  keys.pressEnter()
  await wait("No experiments yet")
  for (const id of ["busy", "corrupt"]) mkdirSync(join(root, id), { recursive: true })
  writeFileSync(join(root, "busy", "run.lock"), "0")
  writeFileSync(join(root, "corrupt", "summary.json"), "{")
  keys.pressKey("r")
  expect(await wait("Running")).toContain("Damaged")
  keys.pressEnter()
  await wait("refresh after it stops")
  keys.pressArrow("down")
  keys.pressEnter()
  await wait("cannot compare")
  ui.resize(38, 15)
  await wait("Resize to 42×18")
  ui.resize(42, 18)
  await wait("Experiments")
  keys.pressEscape()
  await wait("Enter  Lab")
}))

async function frameWith(ui: Awaited<ReturnType<typeof testRender>>, text: string) {
  for (let i = 0; i < 250; i++) {
    await Bun.sleep(8)
    await ui.renderOnce()
    const frame = ui.captureCharFrame()
    if (frame.includes(text)) return frame
  }
  throw Error("Missing " + text + "\n" + ui.captureCharFrame())
}

test("42×18 Lab creates one offline experiment, saves on stop, resumes and opens rankings", () => withBrowser(async (root, ui) => {
  const keys = ui.mockInput
  const wait = (s: string) => frameWith(ui, s)
  keys.pressEnter()
  await wait("N New")
  keys.pressKey("n")
  await wait("New experiment")
  keys.pressEnter()
  await wait("New value")
  await keys.typeText("mytest")
  keys.pressEnter()
  await wait("mytest")
  keys.pressKey("s")
  await wait("Start offline")
  expect(readdirSync(root)).toHaveLength(0)
  keys.pressEnter()
  keys.pressEnter()
  await wait("Running")
  keys.pressKey("x")
  await wait("interrupted")
  expect(readdirSync(root)).toEqual(["mytest"])
  const dir = join(root, "mytest")
  expect(readdirSync(dir)).not.toContain("run.lock")
  const spec = JSON.parse(readFileSync(join(dir, "experiment.json"), "utf8"))
  expect(spec).toMatchObject({ id: "mytest", maxRequests: 0, maxTokens: 0 })
  keys.pressKey("u")
  await wait("Lab · Resume")
  keys.pressKey("s")
  await wait("Start offline")
  keys.pressEnter()
  const board = await wait("Leaderboard")
  expect(board).toContain("6/6")
  expect(board).toContain("Amber")
  expect(readdirSync(join(dir, "results"))).toHaveLength(6)
  keys.pressEscape()
  await wait("Complete")
  const before = snapshot(dir)
  keys.pressKey("n")
  await wait("New experiment")
  keys.pressEnter()
  await wait("New value")
  await keys.typeText("mytest")
  keys.pressEnter()
  keys.pressKey("s")
  await wait("ID exists")
  expect(snapshot(dir)).toEqual(before)
}))

test("HTTP review shows limits, Enter cannot authorize and only Y dispatches to loopback", async () => {
  let calls = 0
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    calls++
    return Response.json({ choices: [{ message: { content: '{"action":"fold"}' } }], usage: { total_tokens: 15 } })
  } })
  try {
    await withBrowser(async (root, ui) => {
      const keys = ui.mockInput
      const wait = (s: string) => frameWith(ui, s)
      keys.pressEnter()
      await wait("N New")
      keys.pressKey("n")
      await wait("New experiment")
      for (let i = 0; i < 4; i++) keys.pressArrow("down")
      keys.pressArrow("right")
      await wait("Mock Bot")
      keys.pressKey("s")
      await wait("Increase request")
      keys.pressArrow("down")
      for (const value of ["1", "100000"]) {
        keys.pressArrow("down")
        keys.pressEnter()
        await wait("New value")
        await keys.typeText(value)
        keys.pressEnter()
        await wait("S Review")
      }
      keys.pressKey("s")
      keys.pressKey("y")
      await Bun.sleep(50)
      expect(calls).toBe(0)
      expect(readdirSync(root)).toHaveLength(0)
      const review = await wait("Authorize HTTP")
      expect(review).toContain("Mock Bot")
      expect(review).toContain("Local Bot")
      expect(review).toContain(server.url.host)
      expect(review).not.toContain("private-prompt")
      expect(review).toContain("Request limit  1")
      expect(review).toContain("Token limit    100000")
      keys.pressEscape()
      await wait("S Review")
      keys.pressKey("s")
      keys.pressKey("y")
      await wait("Authorize HTTP")
      ui.resize(38, 16)
      await wait("Resize to 42×18")
      ui.resize(42, 18)
      keys.pressKey("y")
      await wait("Authorize HTTP")
      keys.pressEnter()
      await wait("Authorize HTTP")
      expect(calls).toBe(0)
      expect(readdirSync(root)).toHaveLength(0)
      keys.pressKey("y")
      await wait("request-limit")
      expect(calls).toBe(1)
      const dir = join(root, readdirSync(root)[0])
      expect(readFileSync(join(dir, "experiment.json"), "utf8")).not.toMatch(/private|127\.0\.0\.1/)
      keys.pressKey("u")
      await wait("Lab · Resume")
      keys.pressKey("s")
      await wait("Increase request")
      keys.pressEnter()
      await wait("New value")
      await keys.typeText("2")
      keys.pressEnter()
      await wait("S Review")
      keys.pressKey("s")
      keys.pressKey("y")
      const retry = await wait("Authorize HTTP")
      expect(retry).toContain("Requests used  1")
      expect(retry).toContain("Request limit  2")
      expect(calls).toBe(1)
      keys.pressKey("y")
      await wait("request-limit")
      expect(calls).toBe(2)
      const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"))
      expect(summary).toMatchObject({ requests: 2, reportedTokens: 30, reservedTokens: 0 })
    }, { ...defaultConfig,
      models: [{ id: "mock", name: "Mock", model: "private-model", provider: "openai-compatible",
        baseUrl: server.url.origin, timeoutMs: 2000 }],
      players: [{ id: "p", name: "Mock Bot", modelId: "mock", strategyPrompt: "private-prompt" }],
    })
  } finally { server.stop(true) }
})

test("repeated Lab navigation releases frame, resize and key listeners", () => withBrowser(async (root, ui) => {
  const keys = ui.mockInput
  const wait = (text: string) => frameWith(ui, text)
  const listeners = () => [ui.renderer, ui.renderer.keyInput].map(emitter =>
    emitter.eventNames().map(name => [String(name), emitter.listenerCount(name)]).sort())
  const baseline = listeners()
  for (let i = 0; i < 20; i++) {
    keys.pressEnter()
    await wait("N New")
    keys.pressKey("n")
    await wait("S Review")
    keys.pressKey("s")
    if (i % 2) await wait("Start offline")
    keys.pressEscape()
    await wait("S Review")
    keys.pressEscape()
    await wait("N New")
    keys.pressEscape()
    await wait("Enter  Lab")
    expect(listeners()).toEqual(baseline)
  }
  expect(readdirSync(root)).toEqual([])
}))

test("a long HTTP review needs a rendered budget page and hides credential fields", async () => {
  const { ExperimentSetup } = await import("./experiment-setup")
  const secret = "sk-test-private-000000000"
  const variable = "ACEACE_REVIEW_TEST_KEY"
  const old = process.env[variable]
  process.env[variable] = secret
  let calls = 0
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    calls++
    return Response.json({})
  } })
  const root = mkdtempSync(join(tmpdir(), "aceace-review-"))
  try {
    const spec = { ...example, version: 1 as const, maxRequests: 5, maxTokens: 150000,
      players: example.players.map(p => ({ ...p, profileId: "test" })) }
    await using ui = await testRender(() => <ExperimentSetup root={root}
      setup={{ spec, resume: false, requests: 0, tokens: 0 }} close={() => {}}
      config={{ ...defaultConfig, models: [{ id: "mock", name: "Fixture", model: secret, provider: "openai-compatible",
        baseUrl: server.url.origin + "/secret-path", apiKeyEnv: variable, timeoutMs: 2000 }],
      players: [{ id: "test", name: "Fixture player", modelId: "mock", strategyPrompt: "sensitive" }] }} />,
      { width: 42, height: 18, kittyKeyboard: true })
    await ui.renderOnce()
    const keys = ui.mockInput
    keys.pressKey("s")
    const first = await frameWith(ui, "Review next page")
    expect(first).toContain("Fixture player")
    expect(first).toContain("[redacted]")
    expect(first).not.toContain(secret)
    expect(first).not.toContain("secret-path")
    expect(first).not.toContain("sensitive")
    keys.pressKey("y")
    keys.pressArrow("down")
    keys.pressKey("y")
    const next = await frameWith(ui, "Authorize HTTP")
    expect(next).toContain("Request limit  5")
    expect(next).toContain("Token limit    150000")
    expect(next).toContain("Output cap     512")
    expect(calls).toBe(0)
    expect(readdirSync(root)).toHaveLength(0)
  } finally {
    if (old === undefined) delete process.env[variable]
    else process.env[variable] = old
    server.stop(true)
    rmSync(root, { recursive: true, force: true })
  }
})

import { test, expect } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, type GameConfig } from "../config"
import { readMatch } from "../game/match-reader"
import { decisionRates } from "../analytics/decision-stats"
import { emptySeatStats } from "../analytics/player-stats"
import { emptyUsage } from "./budget"
import { leaderboard } from "./summary"
import { runLab } from "./lab"
import { runBenchmark } from "./runner"
import { digest, type Experiment, validate } from "./experiment"
import example from "../../examples/benchmark.json"

const sample: Experiment = { ...example, version: 1, maxHands: 2 }
async function temporary(fn: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "aceace-bench-"))
  try { await fn(root) } finally { rmSync(root, { recursive: true, force: true }) }
}

test("local schedules reproduce across concurrency, rotate seats and resume only missing matches", () => temporary(async root => {
  const a = join(root, "a"), b = join(root, "b")
  const stop = new AbortController()
  const partial = await runBenchmark({ ...sample, concurrency: 1 }, a, {
    signal: stop.signal, onComplete: n => { if (n === 2) stop.abort() },
  })
  expect(partial).toMatchObject({ status: "interrupted", completed: 2, requests: 0 })
  await expect(runBenchmark({ ...sample, seed: "changed" }, a, { resume: true })).rejects.toThrow("changed")
  const resumed = await runBenchmark(sample, a, { resume: true })
  expect(resumed.matches.slice(0, 2)).toEqual(partial.matches)
  expect(await runBenchmark(sample, a, { resume: true })).toEqual(resumed)
  expect(readdirSync(join(a, "matches"))).toHaveLength(6)
  const serial = await runBenchmark({ ...sample, concurrency: 1 }, b)
  expect(serial.actions).toBeGreaterThan(0)
  expect(serial.actions).toBe(resumed.actions)
  for (const { index, matchId } of serial.matches) {
    const x = await readMatch(join(b, "matches", matchId))
    const y = await readMatch(join(a, "matches", resumed.matches[index].matchId))
    expect(x.complete && y.complete).toBe(true)
    expect(x.metadata.config.seats[0].name).toBe(sample.players[index % 3].alias)
    const game = (m: typeof x) => m.records.map(({ at, matchId, ...rest }) => rest)
    expect(game(x)).toEqual(game(y))
  }
  expect(readFileSync(join(a, "leaderboard.csv"), "utf8").trim().split("\n")).toHaveLength(4)
}))

test("resume rebuilds a lagging or missing summary from verified results", () => temporary(async root => {
  const full = await runBenchmark(sample, root)
  const path = join(root, "summary.json")
  writeFileSync(path, JSON.stringify({ ...full, completed: 1, matches: full.matches.slice(0, 1) }))
  expect(await runBenchmark(sample, root, { resume: true })).toEqual(full)
  rmSync(path)
  expect(await runBenchmark(sample, root, { resume: true })).toEqual(full)
}))

test("leaderboard pools opportunities, hands and decision samples without averaging rates", () => {
  const counts = { ...emptySeatStats(), flops: 0, wins: 0, aggression: 0, calls: 0, threeBets: 0, chances: 0 }
  const ai = decisionRates([], 0).counts
  const [row] = leaderboard([1, 9].map((hands, index) => ({
    index, hands, matchId: String(index), players: [{
      entry: 0, seatId: "s1", netBB: 1,
      counts: { ...counts, handsPlayed: hands, vpip: 1, facingRaises: hands, foldsToRaise: index },
      ai: { ...ai, actions: hands, times: Array(hands).fill(index ? 100 : 1), errors: index },
    }],
  })), [{ profile: "P1", alias: "A", strategyVersion: "v1" }], [emptyUsage()])
  expect(row).toMatchObject({ vpip: 0.2, foldToRaise: 0.1, bb100: 20, errorRate: 0.1, p50Ms: 100, wsd: null, tokens: null })
})

test("experiment rejects duplicate aliases, unbounded concurrency and fractional budgets", () => {
  for (const patch of [{ players: [sample.players[0], sample.players[0]] }, { concurrency: 33 }, { maxTokens: 1.5 }])
    expect(() => validate({ ...sample, ...patch })).toThrow()
})

test("loopback HTTP gates dispatch, keeps spent budget on resume and hides private fields", () => temporary(async root => {
  let calls = 0, active = 0, peak = 0
  let usage: Record<string, number> | undefined = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    calls++
    peak = Math.max(peak, ++active)
    const body = await req.json() as { max_tokens: number }
    expect(body.max_tokens).toBe(512)
    await Bun.sleep(10)
    active--
    return Response.json({ choices: [{ message: { content: '{"action":"fold"}' } }],
      usage })
  } })
  try {
    const config: GameConfig = { ...defaultConfig,
      models: [{ provider: "openai-compatible", id: "connection-private", model: "model-private", name: "Model",
        baseUrl: server.url.origin, timeoutMs: 2000 }],
      players: [{ id: "profile-private", modelId: "connection-private", name: "name-private", strategyPrompt: "strategy-private" }],
    }
    const spec = { ...sample, maxHands: 1, maxRequests: 1, maxTokens: 100000,
      players: sample.players.slice(0, 2).map((p, i) => ({ ...p, profileId: "profile-private", strategyVersion: "v" + i })) }
    const options = { config, allowHttp: true }
    await expect(runBenchmark(spec, root, { config })).rejects.toThrow("allow-http")
    const cancel = new AbortController()
    await expect(runBenchmark(spec, join(root, "checkpoint-failure"), {
      ...options, signal: cancel.signal, onProgress(p) {
        if (!p.requests) return
        cancel.abort()
        throw Error("Failed checkpoint callback")
      },
    })).rejects.toThrow("Failed to persist request budget")
    expect(calls).toBe(0)
    const denied = await runBenchmark({ ...spec, maxTokens: 1 }, join(root, "denied"), options)
    expect(denied).toMatchObject({ status: "token-limit", completed: 0, requests: 0, actions: 0 })
    expect(calls).toBe(0)
    const path = join(root, "main")
    const first = await runBenchmark({ ...spec, concurrency: 1, maxHands: 2 }, path, options)
    expect(first).toMatchObject({ status: "request-limit", completed: 0, requests: 1, actions: 0 })
    expect(calls).toBe(1)
    const resumed = await runBenchmark({ ...spec, maxRequests: 13, maxHands: 2 }, path, { ...options, resume: true })
    expect(resumed).toMatchObject({ status: "complete", completed: 6, requests: 13, actions: 12 })
    expect(resumed.players.map(p => p.profile)).toEqual(["P1", "P1"])
    expect(resumed.players.every(p => p.tokens === 72 && !p.fallbacks)).toBe(true)
    expect(resumed.usage.reduce((n, u) => n + u.tokens, 0)).toBe(156)
    const modified = { ...spec, maxHands: 2, players: spec.players.map(p => ({ ...p, strategyVersion: "v9" })) }
    await expect(runBenchmark(modified, path, { ...options, resume: true })).rejects.toThrow("changed")
    const comparison = await runLab(path, "Amber", "Blue")
    expect(comparison.completeGroups).toBe(3)
    expect(JSON.stringify(comparison)).not.toMatch(/-private|127\.0\.0\.1|aceace-12/)
    expect(calls).toBe(13)
    expect(peak).toBe(2)
    for (const file of new Bun.Glob("**/*").scanSync({ cwd: root, onlyFiles: true })) {
      const text = readFileSync(join(root, file), "utf8")
      expect(text).not.toMatch(/-private|127\.0\.0\.1|aceace-12/)
    }
    rmSync(join(path, "results/0.json"))
    const resume = () => runBenchmark({ ...spec, maxRequests: 30, maxHands: 2 }, path, { ...options, resume: true })
    await expect(resume()).rejects.toThrow("missing or conflicting result")
    expect(JSON.parse(readFileSync(join(path, "summary.json"), "utf8"))).toEqual(resumed)
    rmSync(join(path, "summary.json"))
    await expect(resume()).rejects.toThrow("completed recording without a result")
    expect(calls).toBe(13)

    for (const field of ["prompt_tokens", "completion_tokens", "reasoning_tokens"]) {
      usage = { [field]: 10000, total_tokens: 1 }
      const before = calls
      const result = await runBenchmark({ ...spec, concurrency: 1, matches: 4, maxTokens: 8000, maxRequests: 4 },
        join(root, field), options)
      expect(result).toMatchObject({ status: "unknown-usage", requests: 1, completed: 0, reportedTokens: 0, unconfirmedRequests: 1 })
      expect(result.reservedTokens).toBeGreaterThan(512)
      expect(calls).toBe(before + 1)
    }
    usage = undefined
    const unknown = await runBenchmark({ ...spec, concurrency: 1 }, join(root, "unknown"), options)
    expect(unknown).toMatchObject({ status: "unknown-usage", requests: 1, completed: 0 })
    expect(unknown.usage[0].reservedTokens).toBeGreaterThan(512)
  } finally { server.stop(true) }
}))

test("resume rejects an older budget with a valid checksum before dispatch but allows a lagging summary", () => temporary(async root => {
  let calls = 0
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    calls++
    return Response.json({ choices: [{ message: { content: '{"action":"fold"}' } }], usage: { total_tokens: 12 } })
  } })
  try {
    const config: GameConfig = { ...defaultConfig,
      models: [{ provider: "openai-compatible", id: "m", model: "mock", name: "Model",
        baseUrl: server.url.origin, timeoutMs: 2000 }],
      players: [{ id: "p", modelId: "m", name: "Test" }],
    }
    const spec = { ...sample, maxHands: 1, matches: 4, concurrency: 1, maxTokens: 100000,
      players: sample.players.slice(0, 2).map(p => ({ ...p, profileId: "p" })) }
    const run = (maxRequests: number) => runBenchmark({ ...spec, maxRequests }, root,
      { config, allowHttp: true, resume: maxRequests > 1 })
    const state = join(root, "state.json"), summary = join(root, "summary.json")
    const first = await run(1)
    const backup = readFileSync(state, "utf8")
    const marker = join(root, "budget.sha256")
    const oldMarker = readFileSync(marker, "utf8")
    const second = await run(2)
    expect(second).toMatchObject({ completed: 2, requests: 2, reportedTokens: 24 })
    const current = readFileSync(state, "utf8")
    writeFileSync(state, backup)
    await expect(run(3)).rejects.toThrow("budget checkpoint")
    expect(readFileSync(state, "utf8")).toBe(backup)
    expect(JSON.parse(readFileSync(summary, "utf8"))).toEqual(second)
    for (const key of ["tokens", "requests"] as const) {
      const { checksum, ...data } = JSON.parse(current)
      data.usage[0][key]--
      data.usage[1][key]++
      writeFileSync(state, JSON.stringify({ ...data, checksum: digest(data) }))
      await expect(run(3)).rejects.toThrow("budget checkpoint")
    }
    // Roll back both user-facing files or remove the summary entirely.
    writeFileSync(state, backup)
    writeFileSync(summary, JSON.stringify(first))
    await expect(run(3)).rejects.toThrow("budget checkpoint")
    rmSync(summary)
    await expect(run(3)).rejects.toThrow("budget checkpoint")
    const latestMarker = readFileSync(marker, "utf8")
    writeFileSync(marker, oldMarker)
    await expect(run(3)).rejects.toThrow("Saved matches exceed")
    // Simulate a pre-marker experiment with the same rollback.
    const { previousBudget, checksum, ...legacy } = JSON.parse(backup)
    rmSync(marker)
    await expect(run(3)).rejects.toThrow("Missing budget checkpoint")
    writeFileSync(state, JSON.stringify({ ...legacy, checksum: digest(legacy) }))
    await expect(run(3)).rejects.toThrow("Saved matches exceed")
    expect(calls).toBe(2)
    writeFileSync(marker, latestMarker)
    writeFileSync(state, current)
    writeFileSync(summary, JSON.stringify(first))
    expect(await run(3)).toMatchObject({ status: "request-limit", completed: 3, requests: 3, reportedTokens: 36 })
    expect(calls).toBe(3)
    // A crash after writing state but before advancing the marker is recoverable.
    const latest = JSON.parse(readFileSync(state, "utf8"))
    writeFileSync(marker, latest.previousBudget)
    rmSync(summary)
    expect(await run(3)).toMatchObject({ completed: 3, reportedTokens: 36 })
    expect(calls).toBe(3)
  } finally { server.stop(true) }
}))

test("interrupt during HTTP keeps reservation, flushes a partial journal and releases the lock", () => temporary(async root => {
  const stop = new AbortController()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
    stop.abort()
    await Bun.sleep(20)
    return Response.json({})
  } })
  try {
    const config: GameConfig = { ...defaultConfig,
      models: [{ provider: "openai-compatible", id: "m", model: "mock", name: "Model",
        baseUrl: server.url.origin, timeoutMs: 2000 }],
      players: [{ id: "p", modelId: "m", name: "Test" }],
    }
    const spec = { ...sample, concurrency: 1, maxTokens: 100000, maxRequests: 1,
      players: sample.players.map(p => ({ ...p, profileId: "p" })) }
    const state = join(root, "state.json")
    let initial = ""
    const result = await runBenchmark(spec, root, { config, allowHttp: true, signal: stop.signal,
      onProgress: p => { if (!p.requests) initial = readFileSync(state, "utf8") },
    })
    expect(result).toMatchObject({ status: "interrupted", requests: 1, completed: 0, actions: 0, unconfirmedRequests: 1 })
    const dir = join(root, "matches")
    const partial = await readMatch(join(dir, readdirSync(dir)[0]))
    expect(partial.metadata.status).toBe("interrupted")
    expect(partial.records.some(r => r.type === "action-taken")).toBe(false)
    const charged = readFileSync(state, "utf8")
    rmSync(join(root, "summary.json"))
    writeFileSync(state, initial)
    await expect(runBenchmark(spec, root, { config, allowHttp: true, resume: true })).rejects.toThrow("budget checkpoint")
    writeFileSync(state, charged)
    const retry = await runBenchmark(spec, root, { config, allowHttp: true, resume: true })
    expect(retry).toMatchObject({ status: "request-limit", requests: 1, reservedTokens: result.reservedTokens })
  } finally { server.stop(true) }
}))

test("redacted seat IDs keep their rotation and invalid legacy entries fail before aggregation", () => temporary(async root => {
  const config: GameConfig = { ...defaultConfig,
    models: [{ provider: "openai-compatible", id: "m", model: "mock", name: "Model",
      baseUrl: "http://127.0.0.1:1", apiKeyEnv: "ACEACE_TEST_SEAT_KEY", timeoutMs: 2000 }],
    players: [{ id: "redacted", modelId: "m", name: "Test" }],
  }
  const spec = { ...sample, matches: 2, maxHands: 1, stack: 1,
    players: sample.players.slice(0, 2).map(p => ({ ...p, profileId: "redacted" })) }
  const options = { config, allowHttp: true }
  const previous = process.env.ACEACE_TEST_SEAT_KEY
  process.env.ACEACE_TEST_SEAT_KEY = "s1"
  try {
    const result = await runBenchmark(spec, root, options)
    expect(result).toMatchObject({ completed: 2, requests: 0, actions: 0 })
    expect(result.players.map(p => p.hands)).toEqual([2, 2])
    for (const m of result.matches) {
      const match = await readMatch(join(root, "matches", m.matchId))
      expect(match.metadata.config.seats[0].seatId).not.toBe("s1")
      const file = readFileSync(join(root, "results", m.index + ".json"), "utf8")
      expect(file).not.toContain('"s1"')
      expect(JSON.parse(file).result.players).toContainEqual(expect.objectContaining({
        entry: m.index, seatId: match.metadata.config.seats[0].seatId,
      }))
    }
    const resume = () => runBenchmark(spec, root, { ...options, resume: true })
    expect(await resume()).toEqual(result)
    expect((await runLab(root, "Amber", "Blue")).completeGroups).toBe(1)
    const file = join(root, "results/0.json")
    const broken = JSON.parse(readFileSync(file, "utf8"))
    delete broken.result.players[0].entry
    broken.checksum = digest([JSON.parse(readFileSync(join(root, "state.json"), "utf8")).fingerprint, broken.result])
    writeFileSync(file, JSON.stringify(broken))
    await expect(resume()).rejects.toThrow("Invalid seat mapping")
  } finally {
    if (previous === undefined) delete process.env.ACEACE_TEST_SEAT_KEY
    else process.env.ACEACE_TEST_SEAT_KEY = previous
  }
}))

test("resume ignores nested object key order but preserves player order and stakes", () => temporary(async root => {
  const spec = { ...sample, matches: 1 }
  const first = await runBenchmark(spec, root)
  const reversed = { ...spec, blinds: { big: 10, small: 5 },
    players: spec.players.map(({ alias, profileId, strategyVersion }) => ({ strategyVersion, profileId, alias })) }
  expect(await runBenchmark(reversed, root, { resume: true })).toEqual(first)
  for (const patch of [{ players: spec.players.slice().reverse() }, { blinds: { big: 12, small: 5 } }])
    await expect(runBenchmark({ ...spec, ...patch }, root, { resume: true })).rejects.toThrow("changed")
}))

test("legacy fingerprint and result checksums survive swapped blind keys", () => temporary(async root => {
  const spec = { ...sample, matches: 1 }
  const first = await runBenchmark(spec, root)
  const { maxRequests, maxTokens, concurrency, ...fixed } = spec
  const fingerprint = digest([fixed, spec.players.map(() => [{ id: "local-bot", name: "Local Bot", modelId: null }, undefined])])
  const path = join(root, "state.json")
  const state = { fingerprint, usage: JSON.parse(readFileSync(path, "utf8")).usage }
  writeFileSync(path, JSON.stringify({ ...state, checksum: digest(state) }))
  const file = join(root, "results/0.json")
  const { result } = JSON.parse(readFileSync(file, "utf8"))
  writeFileSync(file, JSON.stringify({ result, checksum: digest([fingerprint, result]) }))
  const legacyLab = await runLab(root, "Amber", "Blue")
  expect(legacyLab.completed).toBe(1)
  expect(await runBenchmark({ ...spec, blinds: { big: 10, small: 5 } }, root, { resume: true })).toEqual(first)
  expect(await runLab(root, "Amber", "Blue")).toEqual(legacyLab)
  const players = spec.players.map(({ alias, profileId, strategyVersion }) => ({ profileId, strategyVersion, alias }))
  expect(await runBenchmark({ ...spec, players }, root, { resume: true })).toEqual(first)
}))

test("cancel before or during resume validation preserves completed files and releases only the acquired lock", () => temporary(async root => {
  const spec = { ...sample, matches: 31, maxHands: 1 }
  await runBenchmark(spec, root)
  const files = () => ["state.json", "summary.json", "leaderboard.csv"].map(name => readFileSync(join(root, name), "utf8"))
  const before = files()
  for (const early of [true, false]) {
    const stop = new AbortController()
    if (early) stop.abort()
    const task = runBenchmark(spec, root, { signal: stop.signal, resume: true })
    if (!early) {
      expect(readdirSync(root)).toContain("run.lock")
      queueMicrotask(() => stop.abort())
    }
    await expect(task).rejects.toMatchObject({ name: "AbortError" })
    expect(files()).toEqual(before)
    expect(readdirSync(root)).not.toContain("run.lock")
  }
  writeFileSync(join(root, "run.lock"), "other")
  await expect(runBenchmark(spec, root, { resume: true })).rejects.toThrow("run.lock")
  expect(readFileSync(join(root, "run.lock"), "utf8")).toBe("other")
}))

test("saved identities exclude usage and forged budget fields cannot reach the browser", () => temporary(async root => {
  const { loadExperiment } = await import("./saved")
  const summary = await runBenchmark({ ...sample, matches: 1 }, root)
  expect(Object.keys((await loadExperiment(root)).roster[0]).sort()).toEqual(["alias", "profile", "strategyVersion"])
  summary.usage[0].reservedTokens = 12345
  writeFileSync(join(root, "summary.json"), JSON.stringify(summary))
  await expect(loadExperiment(root)).rejects.toThrow("budget")
}))

test("replacing a validation lock cannot make the cancelled owner unlink someone else's lock", () => temporary(async root => {
  await runBenchmark(sample, root)
  const stop = new AbortController()
  const task = runBenchmark(sample, root, { resume: true, signal: stop.signal })
  const lock = join(root, "run.lock")
  rmSync(lock)
  writeFileSync(lock, "replacement")
  stop.abort()
  await expect(task).rejects.toMatchObject({ name: "AbortError" })
  expect(readFileSync(lock, "utf8")).toBe("replacement")
}))

test("Lab shutdown waits for durable results and its private setup can resume with the standard runner", () => temporary(async root => {
  const { launchLab, stopLabRuns, resumeSetup } = await import("./session")
  const spec = { ...sample, maxHands: 1, concurrency: 1, strategyPrompt: "private-prompt", apiKey: "private-key" }
  const first = Promise.withResolvers<void>()
  const run = launchLab(root, spec, defaultConfig, false, false, new AbortController(), p => {
    if (p.completed === 1) first.resolve()
  })
  await first.promise
  await expect(launchLab(root, spec, defaultConfig, false, false, new AbortController(), () => {})).rejects.toThrow("active")
  await stopLabRuns()
  expect((await run).status).toBe("interrupted")
  const dir = join(root, spec.id)
  expect(readdirSync(dir)).not.toContain("run.lock")
  const partial = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"))
  expect(partial.completed).toBe(1)
  const setup = resumeSetup(root, spec.id)
  expect(JSON.stringify(setup)).not.toContain("private-")
  expect(setup.spec).toMatchObject({ id: spec.id, matches: spec.matches })
  const finished = await runBenchmark(setup.spec, dir, { resume: true })
  expect(finished.matches[0]).toEqual(partial.matches[0])
  expect(finished.completed).toBe(spec.matches)
}))

test("a stop on the final durable progress callback cannot downgrade completion", () => temporary(async root => {
  const stop = new AbortController()
  const result = await runBenchmark(sample, root, { signal: stop.signal, onProgress(p) {
    if (p.completed === sample.matches) stop.abort()
  } })
  expect(stop.signal.aborted).toBe(true)
  expect(result.status).toBe("complete")
  expect(JSON.parse(readFileSync(join(root, "summary.json"), "utf8")).status).toBe("complete")
  const resumed = await runBenchmark(sample, root, { resume: true })
  expect(result).toEqual(resumed)
}))

test("completion takes priority over cancellation only, not a real error", () => temporary(async root => {
  const { outcome } = await import("./outcome")
  expect(outcome(6, 6, "interrupted")).toEqual({ status: "complete", label: "Complete", exitCode: 0 })
  expect(outcome(5, 6, "interrupted")).toEqual({ status: "interrupted", label: "Partial", exitCode: 2 })
  expect(outcome(6, 6, "checkpoint-error")).toEqual({ status: "checkpoint-error", label: "Failed", exitCode: 1 })
  const stop = new AbortController()
  await expect(runBenchmark(sample, root, { signal: stop.signal, onProgress(p) {
    if (p.completed === sample.matches) {
      stop.abort()
      throw Error("Failure on final callback")
    }
  } })).rejects.toThrow("Failure on final callback")
  expect(readdirSync(root)).not.toContain("run.lock")
}))

import { test, expect } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, type GameConfig } from "../config"
import { readMatch } from "../game/match-reader"
import { decisionRates } from "../analytics/decision-stats"
import { emptySeatStats } from "../analytics/player-stats"
import { emptyUsage } from "./budget"
import { leaderboard } from "./summary"
import { runBenchmark } from "./runner"
import { type Experiment, validate } from "./experiment"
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
  let calls = 0, active = 0, peak = 0, missing = false
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    calls++
    peak = Math.max(peak, ++active)
    const body = await req.json() as { max_tokens: number }
    expect(body.max_tokens).toBe(512)
    await Bun.sleep(10)
    active--
    return Response.json({ choices: [{ message: { content: '{"action":"fold"}' } }],
      usage: missing ? undefined : { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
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
    expect(calls).toBe(13)
    expect(peak).toBe(2)
    for (const file of new Bun.Glob("**/*").scanSync({ cwd: root, onlyFiles: true })) {
      const text = readFileSync(join(root, file), "utf8")
      expect(text).not.toMatch(/-private|127\.0\.0\.1|aceace-12/)
    }
    missing = true
    const unknown = await runBenchmark({ ...spec, concurrency: 1 }, join(root, "unknown"), options)
    expect(unknown).toMatchObject({ status: "unknown-usage", requests: 1, completed: 0 })
    expect(unknown.usage[0].reservedTokens).toBeGreaterThan(512)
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
    const result = await runBenchmark(spec, root, { config, allowHttp: true, signal: stop.signal })
    expect(result).toMatchObject({ status: "interrupted", requests: 1, completed: 0, actions: 0, unconfirmedRequests: 1 })
    const dir = join(root, "matches")
    const partial = await readMatch(join(dir, readdirSync(dir)[0]))
    expect(partial.metadata.status).toBe("interrupted")
    expect(partial.records.some(r => r.type === "action-taken")).toBe(false)
    const retry = await runBenchmark(spec, root, { config, allowHttp: true, resume: true })
    expect(retry).toMatchObject({ status: "request-limit", requests: 1, reservedTokens: result.reservedTokens })
  } finally { server.stop(true) }
}))

// Local-only acceptance run. Never load the user's experiment or model configuration.
import { strict as assert } from "node:assert"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { heapStats } from "bun:jsc"
import example from "../../examples/benchmark.json"
import { defaultConfig, type GameConfig } from "../config"
import type { Experiment } from "./experiment"
import { launchLab, stopLabRuns } from "./session"
import { loadExperiment } from "./saved"

const root = mkdtempSync(join(tmpdir(), "aceace-stability-"))
const spec: Experiment = { ...example, version: 1, matches: 12, maxHands: 3, concurrency: 4 }
const files = existsSync("/proc/self/fd") ? "/proc/self/fd" : "/dev/fd"
function memory() {
  Bun.gc(true)
  const mib = (n: number) => +(n / 1048576).toFixed(2)
  return { heapMiB: mib(heapStats().heapSize), rssMiB: mib(process.memoryUsage().rss),
    descriptors: existsSync(files) ? readdirSync(files).length : undefined }
}

let requests = 0
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
  requests++
  return Response.json({ choices: [{ message: { content: '{"action":"fold"}' } }], usage: { total_tokens: 15 } })
} })
const mock: GameConfig = { ...defaultConfig,
  models: [{ id: "loopback", name: "Loopback", model: "mock", provider: "openai-compatible",
    baseUrl: server.url.origin, timeoutMs: 3000 }],
  players: [{ id: "test", name: "Fixture", modelId: "loopback" }],
}

async function cycle(round: number, http: boolean) {
  const id = (http ? "mock-" : "local-") + round
  const setup = http ? { ...spec, id, maxHands: 2, concurrency: 1, maxRequests: 1, maxTokens: 500000,
    players: spec.players.slice(0, 2).map(p => ({ ...p, profileId: "test" })) } : { ...spec, id }
  const config = http ? mock : defaultConfig
  const dir = join(root, id)
  const lock = join(dir, "run.lock")
  const before = requests
  const stop = new AbortController()
  let exit: Promise<void> | undefined
  const partial = await launchLab(root, setup, config, false, http, stop, p => {
    if (!http && p.completed >= 4 && !stop.signal.aborted) {
      if (round % 2) stop.abort()
      else exit = stopLabRuns()
    }
  })
  await exit
  assert(!existsSync(lock))
  assert.equal(partial.status, http ? "request-limit" : "interrupted")
  assert.equal(requests - before, http ? 1 : 0)
  const expected = http ? 1 + setup.matches * setup.maxHands : 0
  const final = await launchLab(root, { ...setup, maxRequests: expected, concurrency: spec.concurrency },
    config, true, http, new AbortController(), () => {})
  assert.equal(final.status, "complete")
  assert(!existsSync(lock))
  assert.equal(final.requests, expected)
  assert.equal(requests - before, expected)
  assert.equal(final.reportedTokens, expected * 15)
  assert.equal(final.reservedTokens, 0)
  const { matches } = await loadExperiment(dir)
  assert.deepEqual(matches.map(m => m.index), Array.from({ length: setup.matches }, (_, i) => i))
  assert.equal(new Set(matches.map(m => m.matchId)).size, setup.matches)
  for (const row of partial.matches) assert.equal(matches[row.index].matchId, row.matchId)
  assert.equal(readdirSync(join(dir, "results")).length, setup.matches)
  rmSync(dir, { recursive: true })
  return final.players.map(p => [p.alias, p.hands, p.netBB, p.actions])
}

try {
  const reference = await cycle(0, false)
  await cycle(0, true)
  const baseline = memory()
  const warmupRequests = requests
  const started = performance.now()
  const samples = []
  const rounds = Bun.argv.includes("--long") ? 50 : 10
  for (let round = 1; round <= rounds; round++) {
    assert.deepEqual(await cycle(round, false), reference)
    await cycle(round, true)
    samples.push(memory())
  }
  console.log(JSON.stringify({ bun: Bun.version, platform: process.platform, arch: process.arch,
    elapsedMs: Math.round(performance.now() - started), completed: rounds * spec.matches * 2, measuredRequests: requests - warmupRequests,
    peakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2), baseline, samples }, null, 2))
} finally {
  await stopLabRuns()
  server.stop(true)
  rmSync(root, { recursive: true, force: true })
}

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { localProfile, type GameConfig } from "../config"
import { label, validate, type Experiment } from "./experiment"
import { runBenchmark, type Progress } from "./runner"
import { readState } from "./checkpoint"
import type { Usage } from "./budget"

export function localExperiment(): Experiment {
  return {
    version: 1, id: "run-" + crypto.randomUUID().slice(0, 8), seed: crypto.randomUUID(),
    matches: 6, maxHands: 10, stack: 1000, blinds: { small: 5, big: 10 }, concurrency: 1,
    maxRequests: 0, maxTokens: 0, maxOutputTokens: 512,
    players: ["Amber", "Blue"].map(alias => ({ alias, profileId: localProfile.id, strategyVersion: "v1" })),
  }
}

export function resumeSetup(root: string, id: string) {
  if (!label(id)) throw Error("Invalid experiment")
  const dir = join(root, id)
  if (existsSync(join(dir, "run.lock"))) throw Error("Running · refresh after it stops")
  const file = join(dir, "experiment.json")
  if (!existsSync(file)) throw Error("Use CLI with original JSON")
  const spec: unknown = JSON.parse(readFileSync(file, "utf8"))
  validate(spec)
  if (spec.id !== id) throw Error("Experiment ID mismatch")
  const usage: Usage[] = readState(join(dir, "state.json")).usage
  return { spec, requests: usage.reduce((n, u) => n + u.requests, 0),
    tokens: usage.reduce((n, u) => n + u.tokens + u.reservedTokens, 0) }
}

const runs = new Map<AbortController, ReturnType<typeof runBenchmark>>()

export async function launchLab(root: string, spec: Experiment, config: GameConfig, resume: boolean, allowHttp: boolean,
  stop: AbortController, onProgress: (progress: Progress) => void) {
  if (runs.size) throw Error("A Lab run is already active")
  validate(spec)
  const task = runBenchmark(structuredClone(spec), join(root, spec.id), {
    config, resume, allowHttp, signal: stop.signal, persistSetup: true, onProgress,
  })
  runs.set(stop, task)
  try { return await task }
  finally { runs.delete(stop) }
}

// Renderer teardown is synchronous. Keep the process alive through final journal and summary writes.
export async function stopLabRuns() {
  for (const stop of runs.keys()) stop.abort()
  await Promise.allSettled(runs.values())
}

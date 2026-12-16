import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import example from "../../examples/strategy-lab.json"
import { runBenchmark } from "./runner"
import { compareStrategies, runLab } from "./lab"
import type { Experiment } from "./experiment"

const roster = example.players
const compare = (indices: number[]) => compareStrategies(indices.map(index => {
  const large = index >= 6
  const row = (entry: number, netBB: number, handsPlayed: number) => ({ entry, netBB, counts: { handsPlayed } })
  return { index, players: [
    row(1, large ? -1 : 1, large ? 4 : 2),
    row(2, 0, 5),
    row(0, large ? 3 : -1, large ? 5 : 1),
  ] }
}), roster, "Amber", "Blue")

test("pair original seat rotations despite gaps, concurrent completion order and residual matches", () => {
  const indices = [9, 4, 0, 3, 5, 6, 8, 2, 7]
  const report = compare(indices)
  expect(report).toEqual(compare(indices.reverse()))
  expect(report).toMatchObject({
    completeGroups: 2, excludedGroups: 2, includedMatches: 6, excludedMatches: 3,
    netA: 6, handsA: 18, netB: 0, handsB: 18,
    resamples: 5000, low95: -150, high95: 85, uncertainty: "insufficient-groups",
  })
  expect(report.deltaBB100).toBeCloseTo(100 / 3)
  expect(() => compare([0, 1, 1])).toThrow("Duplicate")
})

test("incomplete or single rotations never report false precision", () => {
  expect(compare([1, 2, 3])).toMatchObject({
    completeGroups: 0, excludedMatches: 3, bb100A: null, bb100B: null, deltaBB100: null,
    resamples: 0, low95: null, high95: null, uncertainty: "insufficient-groups",
  })
  expect(compare([2, 1, 0])).toMatchObject({ deltaBB100: -150, resamples: 0, low95: null, high95: null })
  expect(() => compareStrategies([], roster, "Amber", "Amber")).toThrow("different")
  expect(() => compareStrategies([], roster, "Amber", "unknown")).toThrow("different")
})

test("paired bootstrap keeps shared group effects together", () => {
  const data = Array.from({ length: 30 }, (_, index) => ({
    index, players: [0, 1, 2].map(entry => ({
      entry, netBB: Math.floor(index / 3) * 20 + (entry ? 0 : 1), counts: { handsPlayed: 2 },
    })),
  }))
  expect(compareStrategies(data, roster, "Amber", "Blue")).toMatchObject({
    completeGroups: 10, low95: 50, high95: 50, deltaBB100: 50, uncertainty: "excludes-zero",
  })
})

test("offline lab preserves the leaderboard and budget across interrupted, resumed and parallel runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "aceace-lab-"))
  const spec: Experiment = { ...example, seed: "secret-deck-seed", version: 1, maxHands: 1, matches: 10, concurrency: 1 }
  const path = join(root, "resumed")
  const stop = new AbortController()
  const file = (name: string) => readFileSync(join(path, name), "utf8")
  try {
    await runBenchmark(spec, path, { signal: stop.signal, onComplete: n => { if (n === 5) stop.abort() } })
    const partial = await runLab(path, "Amber", "Blue")
    expect(partial).toMatchObject({ completed: 5, includedMatches: 3, excludedMatches: 2 })
    const oldCsv = file("lab.csv")
    const full = await runBenchmark(spec, path, { resume: true })
    expect(JSON.parse(file("lab.stale.json"))).toEqual(partial)
    expect(file("lab.stale.csv")).toBe(oldCsv)
    for (const name of ["lab.json", "lab.csv"]) expect(() => file(name)).toThrow()
    expect(full.completed).toBe(10)
    const original = ["state.json", "summary.json", "leaderboard.csv"].map(file)
    const report = await runLab(path, "Amber", "Blue")
    expect(["state.json", "summary.json", "leaderboard.csv"].map(file)).toEqual(original)
    expect(report).toMatchObject({ completed: 10, includedMatches: 9, excludedMatches: 1 })
    await runBenchmark(spec, path, { resume: true })
    expect(JSON.parse(file("lab.json"))).toEqual(report)
    expect(file("lab.csv").trim().split("\n")).toHaveLength(2)
    expect(file("lab.json") + file("lab.csv")).not.toMatch(/secret-deck-seed|local-bot|Coral|profileId|matchId|fingerprint/)
    const parallel = join(root, "parallel")
    await runBenchmark({ ...spec, concurrency: 3 }, parallel)
    expect(await runLab(parallel, "Amber", "Blue")).toEqual(report)
    expect(await runLab(path, "Amber", "Blue")).toEqual(report)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("a failed Lab archive retries even when the final match is already committed", async () => {
  const root = mkdtempSync(join(tmpdir(), "aceace-archive-"))
  const spec: Experiment = { ...example, version: 1, maxHands: 1, matches: 2, concurrency: 1 }
  const stop = new AbortController()
  const file = (name: string) => readFileSync(join(root, name), "utf8")
  try {
    await runBenchmark(spec, root, { signal: stop.signal, onComplete: () => stop.abort() })
    const report = await runLab(root, "Amber", "Blue")
    const csv = file("lab.csv")
    const blocked = join(root, "lab.stale.csv")
    mkdirSync(blocked)
    const resume = () => runBenchmark(spec, root, { resume: true })
    await expect(resume()).rejects.toThrow("Lab")
    const committed = file("results/1.json")
    expect(JSON.parse(file("summary.json")).completed).toBe(1)
    rmSync(blocked, { recursive: true })
    const full = await resume()
    expect(full.completed).toBe(2)
    expect(full.matches[1].matchId).toBe(JSON.parse(committed).result.matchId)
    expect(file("results/1.json")).toBe(committed)
    expect(JSON.parse(file("lab.stale.json"))).toEqual(report)
    expect(file("lab.stale.csv")).toBe(csv)
    expect(() => file("lab.csv")).toThrow()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("swapping aliases mirrors bootstrap bounds and preserves uncertainty at zero", () => {
  const data = Array.from({ length: 20 }, (_, index) => ({
    index, players: [0, 1].map(entry => ({
      entry, netBB: (entry ? -1 : 1) * (Math.floor(index / 2) ** 4 - 400.5), counts: { handsPlayed: 100 },
    })),
  }))
  const ab = compareStrategies(data, roster.slice(0, 2), "Amber", "Blue")
  const ba = compareStrategies(data, roster.slice(0, 2), "Blue", "Amber")
  expect(ab.uncertainty).toBe(ba.uncertainty)
  expect(ab.low95).toBe(-ba.high95!)
  expect(ab.high95).toBe(-ba.low95!)
  expect(ab.deltaBB100).toBe(-ba.deltaBB100!)
})

test("lab rejects reordered usage and strategy conflicts even with legacy checkpoints", async () => {
  const root = mkdtempSync(join(tmpdir(), "aceace-identity-"))
  try {
    const summary = await runBenchmark({ ...example, version: 1, matches: 3, maxHands: 1 }, root)
    const save = (value: unknown) => writeFileSync(join(root, "summary.json"), JSON.stringify(value))
    const [a, b, c] = summary.usage
    for (const legacy of [false, true]) {
      if (legacy) {
        const path = join(root, "state.json")
        const { checksum, manifest, ...state } = JSON.parse(readFileSync(path, "utf8"))
        const { digest } = await import("./experiment")
        writeFileSync(path, JSON.stringify({ ...state, checksum: digest(state) }))
      }
      save(summary)
      expect((await runLab(root, "Amber", "Blue")).completeGroups).toBe(1)
      for (const usage of [[b, a, c], [{ ...a, strategyVersion: "changed" }, b, c]]) {
        save({ ...summary, usage })
        await expect(runLab(root, "Amber", "Blue")).rejects.toThrow("identity")
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

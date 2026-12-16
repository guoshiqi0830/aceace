import { lstatSync, renameSync } from "node:fs"
import { join } from "node:path"
import { cell } from "../analytics/export"
import { random } from "../random"
import { acquireLock, atomic } from "./checkpoint"
import { loadExperiment } from "./saved"
import type { Result } from "./summary"

type Identity = { alias: string, strategyVersion: string }
type Observation = Pick<Result, "index"> & {
  players: { entry: number, netBB: number, counts: { handsPlayed: number } }[]
}
const seed = "paired-rotation-v1"
const empty = () => ({ netA: 0, handsA: 0, netB: 0, handsB: 0 })
type Pair = ReturnType<typeof empty>
function add(sum: Pair, pair: Pair) {
  sum.netA += pair.netA
  sum.handsA += pair.handsA
  sum.netB += pair.netB
  sum.handsB += pair.handsB
  return sum
}
const rate = (net: number, hands: number) => net * 100 / hands

// Draw whole rotations together. Each replicate has its own two hand denominators.
function bootstrap(groups: Pair[]) {
  if (groups.length < 2) return { resamples: 0, low95: null, high95: null }
  const draw = random(seed)
  const deltas = Array.from({ length: 5000 }, () => {
    const sum = empty()
    for (let i = 0; i < groups.length; i++) add(sum, groups[Math.floor(draw() * groups.length)])
    return rate(sum.netA, sum.handsA) - rate(sum.netB, sum.handsB)
  }).sort((a, b) => a - b)
  // Interpolate 2.5% from either end with identical weights, even at zero.
  const last = deltas.length - 1
  const position = last / 40
  const i = Math.floor(position), weight = position - i
  const blend = (x: number, y: number) => x * (1 - weight) + y * weight
  return { resamples: deltas.length, low95: blend(deltas[i], deltas[i + 1]),
    high95: blend(deltas[last - i], deltas[last - i - 1]) }
}

export function compareStrategies(matches: readonly Observation[], roster: Identity[], a: string, b: string) {
  const size = roster.length
  const left = roster.findIndex(p => p.alias === a), right = roster.findIndex(p => p.alias === b)
  if (left < 0 || right < 0 || left === right) throw Error("Choose two different public aliases from the benchmark")
  const blocks = new Map<number, { count: number, pair: Pair }>()
  const seen = new Set<number>()
  for (const match of [...matches].sort((x, y) => x.index - y.index)) {
    if (seen.has(match.index)) throw Error("Duplicate match index")
    seen.add(match.index)
    const index = Math.floor(match.index / size)
    const group = blocks.get(index) ?? { count: 0, pair: empty() }
    const x = match.players.find(p => p.entry === left)
    const y = match.players.find(p => p.entry === right)
    if (!x || !y || [x, y].some(p => !Number.isFinite(p.netBB) || !Number.isSafeInteger(p.counts.handsPlayed) || p.counts.handsPlayed <= 0))
      throw Error("Invalid player result")
    add(group.pair, { netA: x.netBB, handsA: x.counts.handsPlayed, netB: y.netBB, handsB: y.counts.handsPlayed })
    group.count++
    blocks.set(index, group)
  }
  const groups = [...blocks.values()].filter(g => g.count === size).map(g => g.pair)
  const totals = groups.reduce(add, empty())
  const bb100A = totals.handsA ? rate(totals.netA, totals.handsA) : null
  const bb100B = totals.handsB ? rate(totals.netB, totals.handsB) : null
  const interval = bootstrap(groups)
  return {
    aliasA: a, versionA: roster[left].strategyVersion, aliasB: b, versionB: roster[right].strategyVersion,
    seats: size, completeGroups: groups.length, excludedGroups: blocks.size - groups.length,
    includedMatches: groups.length * size, excludedMatches: matches.length - groups.length * size,
    ...totals, bb100A, bb100B, deltaBB100: bb100A === null || bb100B === null ? null : bb100A - bb100B,
    bootstrapSeed: seed, ...interval,
    uncertainty: groups.length < 10 ? "insufficient-groups"
      : interval.low95! <= 0 && interval.high95! >= 0 ? "includes-zero" : "excludes-zero",
  }
}

// Retry each file independently under run.lock after committing the result.
export function invalidateLab(root: string) {
  for (const ext of ["json", "csv"]) {
    const path = join(root, "lab." + ext)
    try {
      if (lstatSync(path, { throwIfNoEntry: false })) renameSync(path, join(root, "lab.stale." + ext))
    } catch (cause) {
      throw Error("Cannot archive lab." + ext + ". Results are saved. Fix the Lab archive and retry --resume.", { cause })
    }
  }
}

// Read only persisted benchmark artifacts. No experiment file, credentials or agents required.
export async function runLab(root: string, a: string, b: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const release = acquireLock(root)
  try {
    const { id, planned, matches, roster } = await loadExperiment(root, signal)
    const report = { experiment: id, planned, completed: matches.length,
      ...compareStrategies(matches, roster, a, b) }
    const csv = [Object.keys(report).join(","), Object.values(report).map(cell).join(","), ""].join("\r\n")
    atomic(join(root, "lab.json"), JSON.stringify(report, null, 2))
    atomic(join(root, "lab.csv"), csv)
    return report
  } finally { release() }
}

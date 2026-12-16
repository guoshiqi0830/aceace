import { closeSync, fsyncSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readMatch } from "../game/match-reader"
import { isMatchId } from "../game/record-validation"
import { digest } from "./experiment"
import type { Usage } from "./budget"
import type { Result } from "./summary"

export interface PublicEntry {
  alias: string
  profile: string
  strategyVersion: string
}

export function manifestHash(id: string, planned: number, roster: PublicEntry[]) {
  return digest([id, planned, roster.map(p => [p.alias, p.profile, p.strategyVersion])])
}

export function acquireLock(root: string) {
  const lock = join(root, "run.lock")
  let fd: number
  try { fd = openSync(lock, "wx", 0o600) }
  catch { throw Error("Cannot acquire run.lock. Check for an active benchmark before removing a stale lock.") }
  const owned = fstatSync(fd)
  const release = () => {
    try {
      const current = lstatSync(lock, { throwIfNoEntry: false })
      if (current?.dev === owned.dev && current.ino === owned.ino) unlinkSync(lock)
    } finally { closeSync(fd) }
  }
  try { writeFileSync(fd, String(process.pid)) }
  catch (error) { release(); throw error }
  return release
}

export function atomic(path: string, data: string) {
  const tmp = path + "." + crypto.randomUUID()
  const fd = openSync(tmp, "wx", 0o600)
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally { closeSync(fd) }
  renameSync(tmp, path)
}

export function validateSeats(result: Result, seats: readonly { seatId: string }[], count: number) {
  const rows = result.players
  if (seats.length !== count || !Array.isArray(rows) || rows.length !== count ||
    seats.some(({ seatId }, seat) => !rows.some(row =>
      row?.seatId === seatId && row.entry === (seat + result.index) % count && row.counts && row.ai))) {
    throw Error("Invalid seat mapping in match " + result.index + ". Keep the original files and use a new experiment ID.")
  }
}

export function readState(path: string) {
  const { checksum, ...state } = JSON.parse(readFileSync(path, "utf8"))
  if (checksum !== digest(state) || !Array.isArray(state.usage)) throw Error("Damaged budget checkpoint")
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0
  if (state.usage.some((u: Usage) => !u || ![u.requests, u.tokens, u.reservedTokens, u.unconfirmed].every(valid)
    || u.unconfirmed > u.requests)) throw Error("Invalid budget checkpoint")
  return state
}

export async function readResults(root: string, planned: number, roster: PublicEntry[], resultKey: string, signal?: AbortSignal) {
  const directory = join(root, "matches")
  const results = join(root, "results")
  const matches: Result[] = []
  const ids = new Set<string>()
  for (const name of readdirSync(results)) {
    signal?.throwIfAborted()
    if (!name.endsWith(".json")) continue
    const { result, checksum } = JSON.parse(readFileSync(join(results, name), "utf8"))
    if (!Number.isSafeInteger(result?.index) || result.index < 0 || result.index >= planned
      || !isMatchId(result.matchId) || name !== result.index + ".json" || checksum !== digest([resultKey, result]) || ids.has(result.matchId))
      throw Error("Invalid match checkpoint")
    const recording = await readMatch(join(directory, result.matchId), signal)
    signal?.throwIfAborted()
    if (recording.status !== "completed" || recording.metadata.completedHands !== result.hands)
      throw Error("Damaged recording for saved result")
    const seats = recording.metadata.config.seats
    validateSeats(result, seats, roster.length)
    for (const [seat, { name }] of seats.entries()) {
      const expected = roster[(seat + result.index) % roster.length].alias
      if (name !== expected && !name.includes("[redacted]")) throw Error("Experiment identity conflicts with recording")
    }
    ids.add(result.matchId)
    matches.push(result)
  }
  return matches
}

import { closeSync, fsyncSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { readMatch, readMatchMetadata } from "../game/match-reader"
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

function validUsage(u: Usage) {
  return u && [u.requests, u.tokens, u.reservedTokens, u.unconfirmed].every(n => Number.isSafeInteger(n) && n >= 0)
    && u.unconfirmed <= u.requests
}

// Keep the last committed HTTP budget independent of the replaceable summary.
// Write state first, then advance the marker before dispatch. If the process
// stops between renames, only the immediate successor can finish the write.
function budgetDigest(key: string, usage: Usage[]) {
  return digest([key, usage])
}

export function budgetWriter(root: string, key: string, usage: Usage[]) {
  const marker = join(root, "budget.sha256")
  let previous = budgetDigest(key, usage)
  // Initialize only after recovery checks, including legacy result checks.
  atomic(marker, previous)
  return (state: object) => {
    const next = budgetDigest(key, usage)
    const checkpoint = { ...state, previousBudget: previous }
    atomic(join(root, "state.json"), JSON.stringify({ ...checkpoint, checksum: digest(checkpoint) }))
    if (next !== previous) atomic(marker, next)
    previous = next
  }
}

export function readState(path: string) {
  const { checksum, ...state } = JSON.parse(readFileSync(path, "utf8"))
  if (checksum !== digest(state) || !Array.isArray(state.usage)) throw Error("Damaged budget checkpoint")
  if (!state.usage.every(validUsage)) throw Error("Invalid budget checkpoint")
  const marker = join(dirname(path), "budget.sha256")
  if (lstatSync(marker, { throwIfNoEntry: false })) {
    const saved = readFileSync(marker, "utf8")
    if (saved !== budgetDigest(state.resultKey ?? state.fingerprint, state.usage) && saved !== state.previousBudget)
      throw Error("Stale budget checkpoint. Restore state.json and budget.sha256 from the same run.")
  } else if (state.previousBudget !== undefined) {
    throw Error("Missing budget checkpoint marker budget.sha256")
  }
  return state
}

// Legacy runs lack a marker. Even if state and summary were both rolled back,
// every successful HTTP action in a verified result required a paid attempt.
export function verifyResultUsage(matches: Result[], usage: Usage[], http: boolean[]) {
  const minimum = usage.map(() => ({ requests: 0, tokens: 0 }))
  for (const match of matches) {
    for (const { entry, ai } of match.players) {
      if (!http[entry]) continue
      minimum[entry].requests += ai.actions - ai.fallbacks
      minimum[entry].tokens += ai.tokens ?? 0
    }
  }
  if (minimum.some((m, i) => m.requests > usage[i].requests || m.tokens > usage[i].tokens))
    throw Error("Stale budget checkpoint. Saved matches exceed the recorded usage.")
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

// A crash can leave the summary behind the results, never ahead of them.
export async function verifyResume(root: string, id: string, planned: number, matches: Result[],
  roster: PublicEntry[], usage: Usage[], signal?: AbortSignal) {
  let summarized = 0
  const path = join(root, "summary.json")
  if (lstatSync(path, { throwIfNoEntry: false })) {
    const summary = JSON.parse(readFileSync(path, "utf8"))
    if (summary?.id !== id || summary.planned !== planned || !Array.isArray(summary.matches)
      || summary.completed !== summary.matches.length)
      throw Error("Damaged benchmark summary")
    summarized = summary.completed
    const rows: (PublicEntry & Usage)[] = summary.usage
    if (!Array.isArray(rows) || rows.length !== roster.length || !rows.every(validUsage)
      || manifestHash(id, planned, rows) !== manifestHash(id, planned, roster))
      throw Error("Invalid benchmark usage in summary.json")
    const total = (key: keyof Usage) => rows.reduce((sum, row) => sum + row[key], 0)
    if (summary.requests !== total("requests") || summary.reportedTokens !== total("tokens")
      || summary.unconfirmedRequests !== total("unconfirmed") || summary.reservedTokens !== total("reservedTokens"))
      throw Error("Inconsistent benchmark budget in summary.json")
    // Summaries are written after pending requests settle. Outstanding reservations
    // from earlier runs stay charged and cannot be released by later requests.
    for (const [i, prior] of rows.entries()) {
      const current = usage[i]
      if (current.requests < prior.requests || current.tokens < prior.tokens
        || current.unconfirmed < prior.unconfirmed || current.reservedTokens < prior.reservedTokens
        || current.requests - current.unconfirmed < prior.requests - prior.unconfirmed)
        throw Error("Stale budget checkpoint. Restore state.json matching or newer than summary.json before resuming.")
    }
    const saved = new Map(matches.map(m => [m.index, m]))
    for (const row of summary.matches) {
      const result = saved.get(row?.index)
      if (!result || result.matchId !== row.matchId || result.hands !== row.hands)
        throw Error("Damaged benchmark: missing or conflicting result for a match in summary.json")
      saved.delete(row.index)
    }
  }

  const directory = join(root, "matches")
  if (!lstatSync(directory, { throwIfNoEntry: false })) return summarized
  const ids = new Set(matches.map(m => m.matchId))
  for (const name of readdirSync(directory)) {
    signal?.throwIfAborted()
    if (!isMatchId(name) || ids.has(name)) continue
    const metadata = await readMatchMetadata(join(directory, name))
    if (metadata.status === "completed")
      throw Error("Damaged benchmark: completed recording without a result. Restore the missing result before resuming.")
  }
  return summarized
}

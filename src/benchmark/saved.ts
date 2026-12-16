import { outcome } from "./outcome"
import { existsSync, readFileSync, statSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { manifestHash, readResults, readState, type PublicEntry } from "./checkpoint"
import { label } from "./experiment"
import { leaderboard, type Result } from "./summary"
import type { Usage } from "./budget"

export async function loadExperiment(root: string, signal?: AbortSignal) {
  const summary = JSON.parse(readFileSync(join(root, "summary.json"), "utf8"))
  const state = readState(join(root, "state.json"))
  const { id, planned }: { id: string, planned: number } = summary
  const rows: (PublicEntry & Usage)[] = summary.usage
  if (!label(id) || !Number.isSafeInteger(planned) || planned < 1 ||
    !Array.isArray(rows) || rows.length !== state.usage.length || rows.length < 2 || rows.length > 6 ||
    rows.some(p => !label(p?.alias) || !label(p.strategyVersion) || !label(p.profile)) ||
    new Set(rows.map(p => p.alias)).size !== rows.length)
    throw Error("Invalid benchmark summary")
  const roster = rows.map(({ alias, profile, strategyVersion }) => ({ alias, profile, strategyVersion }))
  if (state.manifest !== undefined && state.manifest !== manifestHash(id, planned, roster))
    throw Error("Experiment identity conflicts with checkpoint")
  const usage: Usage[] = state.usage.map(({ requests, tokens, unconfirmed, reservedTokens }: Usage) =>
    ({ requests, tokens, unconfirmed, reservedTokens }))
  const total = (key: keyof Usage) => usage.reduce((n, u) => n + u[key], 0)
  if (usage.some((u, i) => (Object.keys(u) as (keyof Usage)[]).some(k => rows[i][k] !== u[k]))
    || summary.requests !== total("requests") || summary.reportedTokens !== total("tokens")
    || summary.unconfirmedRequests !== total("unconfirmed") || summary.reservedTokens !== total("reservedTokens"))
    throw Error("Experiment budget conflicts with checkpoint")
  const matches = await readResults(root, planned, roster, state.resultKey ?? state.fingerprint, signal)
  signal?.throwIfAborted()
  const saved = new Map<number, string>(summary.matches.map((m: Result) => [m.index, m.matchId]))
  if (summary.matches.length !== matches.length || summary.completed !== matches.length || saved.size !== matches.length || matches.some(m => saved.get(m.index) !== m.matchId))
    throw Error("Summary and saved matches disagree. Verify the benchmark before comparing.")
  matches.sort((a, b) => a.index - b.index)
  const players = leaderboard(matches, roster, usage)
  // Older runs have no manifest. The replay names anchor seat order, and
  // the independently ranked rows bind versions and disambiguate redactions.
  const ranked: typeof players = summary.players
  if (!Array.isArray(ranked) || ranked.length !== players.length || players.some((p, i) => {
    const row = ranked[i]
    return row?.alias !== p.alias || row.strategyVersion !== p.strategyVersion || row.profile !== p.profile
      || row.hands !== p.hands || row.netBB !== p.netBB
  })) throw Error("Experiment identity conflicts with leaderboard")
  return { id, planned, matches, roster, players, usage }
}

export const benchmarkDirectory = () => process.env.ACEACE_BENCHMARKS_DIR || join(".aceace", "benchmarks")

export interface ExperimentInfo {
  id: string
  status: "Running" | "Damaged" | "Complete" | "Partial" | "Failed"
  progress: string
}

async function describe(root: string, id: string): Promise<ExperimentInfo> {
  const directory = join(root, id)
  if (existsSync(join(directory, "run.lock"))) {
    let progress = ""
    try {
      const state = readState(join(directory, "state.json"))
      const files = await readdir(join(directory, "results"))
      const count = files.filter(name => /^\d+\.json$/.test(name)).length
      progress = count + "/" + (Number.isSafeInteger(state.planned) ? state.planned : "?")
    } catch { /* The writer may still be initializing the run. */ }
    return { id, status: "Running", progress }
  }
  try {
    const s = JSON.parse(await readFile(join(directory, "summary.json"), "utf8"))
    if (s.id === id && Number.isSafeInteger(s.completed) && Number.isSafeInteger(s.planned)
      && s.planned > 0 && s.completed >= 0 && s.completed <= s.planned) {
      return { id, status: outcome(s.completed, s.planned, s.status).label, progress: s.completed + "/" + s.planned }
    }
  } catch { /* Do not expose internal paths or file contents. */ }
  return { id, status: "Damaged", progress: "" }
}

export async function listExperiments(root: string) {
  const dirs = await readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const entries: ExperimentInfo[] = []
  for (const dir of dirs) if (dir.isDirectory() && label(dir.name)) entries.push(await describe(root, dir.name))
  return entries.sort((a, b) => a.id.localeCompare(b.id))
}

// The browser must never take the writer lock. Detect a concurrent resume
// even if it finished between the two lock checks (files are atomically replaced).
export async function browseExperiment(root: string, id: string, signal: AbortSignal) {
  if (!label(id)) throw Error("Invalid experiment ID")
  const path = join(root, id)
  const revision = () => {
    if (existsSync(join(path, "run.lock"))) throw Error("Running")
    return ["summary.json", "state.json", "results"].map(name => {
      const info = statSync(join(path, name), { bigint: true })
      return info.ino + "-" + info.mtimeNs
    }).join("/")
  }
  const before = revision()
  const data = await loadExperiment(path, signal)
  if (data.id !== id || revision() !== before) throw Error("Changed")
  return data
}

import { outcome, wasCancelled } from "./outcome"
import { benchmarkDirectory } from "./saved"
import { join } from "node:path"
import { loadConfig } from "../config"
import { validate } from "./experiment"
import { runBenchmark } from "./runner"

const [path, ...flags] = Bun.argv.slice(2)
const stop = new AbortController()
process.on("SIGINT", () => stop.abort())
process.on("SIGTERM", () => stop.abort())
try {
  if (!path || flags.some(f => !["--resume", "--allow-http"].includes(f)))
    throw Error("Usage: bun run benchmark experiment.json [--resume] [--allow-http]")
  const experiment: unknown = await Bun.file(path).json()
  validate(experiment)
  const root = join(benchmarkDirectory(), experiment.id)
  const result = await runBenchmark(experiment, root, {
    config: (await loadConfig()).data, allowHttp: flags.includes("--allow-http"),
    resume: flags.includes("--resume"), signal: stop.signal,
  })
  console.log(root, result.status, result.completed + "/" + result.planned, "matches,", result.requests, "requests,", result.actions, "actions")
  const percent = (n: number | null) => n === null ? "—" : (n * 100).toFixed(1) + "%"
  console.table(result.players.map(p => ({
    rank: p.rank, alias: p.alias, version: p.strategyVersion, hands: p.hands, netBB: p.netBB.toFixed(2),
    "BB/100": p.bb100?.toFixed(2) ?? "—", VPIP: percent(p.vpip), PFR: percent(p.pfr), fallbacks: p.fallbacks,
  })))
  console.log(result.reportedTokens, "reported tokens,", result.reservedTokens, "reserved for", result.unconfirmedRequests, "unconfirmed requests")
  process.exitCode = outcome(result.completed, result.planned, result.status).exitCode
} catch (error) {
  const cancelled = wasCancelled(error, stop.signal)
  console.error(cancelled ? "Cancelled before play" : error instanceof Error && error.constructor === Error ? error.message : "Check experiment JSON, credentials and output directory")
  process.exitCode = cancelled ? 2 : 1
}

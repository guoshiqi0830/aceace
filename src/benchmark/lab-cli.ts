import { wasCancelled } from "./outcome"
import { benchmarkDirectory } from "./saved"
import { join } from "node:path"
import { label } from "./experiment"
import { runLab } from "./lab"

const [id, a, b, ...extra] = Bun.argv.slice(2)
const stop = new AbortController()
process.on("SIGINT", () => stop.abort())
process.on("SIGTERM", () => stop.abort())
try {
  if (!label(id) || !label(a) || !label(b) || extra.length)
    throw Error("Usage: bun run lab <experiment-id> <alias-A> <alias-B>")
  const root = join(benchmarkDirectory(), id)
  const r = await runLab(root, a, b, stop.signal)
  const fmt = (n: number | null) => n === null ? "—" : n.toFixed(2)
  console.log("Strategy Lab ·", id, "·", r.completeGroups, "complete groups · excluded matches", r.excludedMatches)
  console.table([
    { alias: a, hands: r.handsA, netBB: fmt(r.netA), "BB/100": fmt(r.bb100A) },
    { alias: b, hands: r.handsB, netBB: fmt(r.netB), "BB/100": fmt(r.bb100B) },
  ])
  const ci = r.resamples ? fmt(r.low95) + " to " + fmt(r.high95) : "unavailable"
  console.log("A − B", fmt(r.deltaBB100), "BB/100 · 95% CI", ci)
  if (r.uncertainty === "insufficient-groups") console.log("Uncertain · fewer than 10 complete groups")
  else if (r.uncertainty === "includes-zero") console.log("Uncertain · interval includes zero")
  console.log(root + "/lab.json · " + root + "/lab.csv")
} catch (error) {
  const cancelled = wasCancelled(error, stop.signal)
  console.error(cancelled ? "Analysis interrupted" : error instanceof Error && error.constructor === Error ? error.message : "Check saved benchmark files and aliases")
  process.exitCode = cancelled ? 2 : 1
}

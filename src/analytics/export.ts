import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { MatchReport } from "./match-report"

export function cell(value: string | number | null | undefined) {
  if (value == null) return ""
  if (typeof value === "number") return String(value)
  const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function reportCsv(report: MatchReport) {
  const header = "matchId,completed,handCount,durationMs,smallBlind,bigBlind,seatId,player,type,rank,opening,stack,net,hands,netBB,bb100,vpip,pfr,foldToRaise,wtsd,wsd,threeBet,af,allIns,drawdownBB,drawdownChips,aiActions,fallbacks,fallbackRate,avgMs,p50Ms,p95Ms,errorRate,timeoutRate,illegalRate,inputTokens,outputTokens,tokens,tokens100"
  const rows = report.players.map(p => {
    const ai = p.ai
    return [
      report.matchId, Number(report.completed), report.count, report.durationMs, report.blinds.small, report.blinds.big,
      p.seatId, p.name, p.type, p.rank, p.opening, p.stack, p.net, p.hands, p.netBB, p.bb100, p.vpip, p.pfr, p.foldToRaise,
      p.wtsd, p.wsd, p.threeBet, p.af, p.allIns, p.drawdownBB, p.drawdown,
      ai?.actions, ai?.fallbacks, ai?.fallbackRate, ai?.avgMs, ai?.p50Ms, ai?.p95Ms, ai?.errorRate, ai?.timeoutRate,
      ai?.illegalRate, ai?.inputTokens, ai?.outputTokens, ai?.tokens, ai?.tokens100,
    ].map(cell).join(",")
  })
  return [header, ...rows, ""].join("\r\n")
}

export async function exportReport(report: MatchReport, directory = join(homedir(), ".aceace", "reports")) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, `match-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.csv`)
  await writeFile(path, "\uFEFF" + reportCsv(report), { flag: "wx", mode: 0o600 })
  return path
}

import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readMatch } from "../game/match-reader"
import { ReplayController } from "../game/replay"
import { matchReport } from "./match-report"
import { settledHands } from "./hand-summary"
import { decisionStats } from "./decision-stats"
import { playerStats } from "./player-stats"
import { exportReport, reportCsv } from "./export"
import { chartRows } from "./chart"

const fixture = (id: string) => readMatch(join(import.meta.dir, "../game/fixtures/v1", id))
const pub = await fixture("42f7db64-3f29-4cca-91cf-d72d6545aaa5")
const full = await fixture("c12d2287-4f4a-4651-8385-acee1fbc6079")

test("V1 full and public agree on profit, opportunity counts, fallback and hand checkpoints", () => {
  const a = matchReport(pub)!, b = matchReport(full)!
  const withoutAI = ({ ai, ...row }: typeof a.players[number]) => row
  expect(a.players.map(withoutAI)).toEqual(b.players.map(withoutAI))
  expect(a).toMatchObject({ count: 3, actions: 18, fallbacks: 1, biggestPot: { amount: 20, handId: 1 } })
  expect(a.players[0]).toMatchObject({ net: 10, netBB: 1, vpip: 2 / 3, pfr: 1 / 3, wtsd: 1, wsd: 0.5,
    foldToRaise: null, profit: [0, 1, 0, 1], drawdownBB: 1, bb100: 100 / 3 })
  expect(a.players[1].ai).toMatchObject({ avgMs: null, timeoutRate: null, tokens: null, fallbacks: 1, fallbackRate: 1 / 9 })
  expect(b.players[1].ai).toMatchObject({ inputTokens: 720, outputTokens: 45, tokens100: 25500, illegalRate: 1 / 9 })
  const replay = new ReplayController(pub)
  try {
    replay.seekHand(3)
    expect(replay.getState().table.hand?.id).toBe(3)
    expect(replay.getState().playing).toBe(false)
  } finally { replay.dispose() }
})

test("a verified prefix ends at the last settlement, excluding later moves and chips in play", () => {
  const end = full.records.findIndex(row => row.type === "hand-settled")
  const prefix = { ...full, complete: false, records: full.records.slice(0, end + 7) }
  const report = matchReport(prefix)!
  expect(report.completed).toBe(false)
  expect(report.count).toBe(1)
  expect(report.players.map(p => p.stack)).toEqual([1010, 990])
  expect(report.actions).toBe(full.records.slice(0, end).filter(row => row.type === "action-taken").length)
  expect(matchReport({ ...prefix, records: prefix.records.slice(0, end) })).toBeUndefined()
})

test("blind-only all-ins and split payouts count once, eliminated players have no later opportunities", () => {
  const base = settledHands(pub.records, pub.metadata.config.startingStacks, 10).find(hand => hand.showdown.length === 2)!
  const forced = { ...base, actions: { preflop: [], flop: [], turn: [], river: [] },
    paid: new Set(["one", "two"]), allInSeats: ["one"] }
  const later = { ...base, participatingSeats: ["two", "three"] }
  expect(playerStats([forced, later], "one")).toMatchObject({
    hands: 1, allIns: 1, vpip: 0, pfr: 0, wtsd: 1, wsd: 1, threeBet: null, af: null, foldToRaise: null,
  })
  expect(playerStats([forced], "two").wsd).toBe(1)
  expect(playerStats([later], "one")).toMatchObject({ hands: 0, vpip: null, wtsd: null, pfr: null })
})

test("AI timing uses nearest ranks, excludes cancellations and refuses partial token totals", () => {
  let elapsed = 0
  const events = full.records.map(r => r.type === "decision-finished" && r.seatId === "one"
    ? { ...r, elapsedMs: ++elapsed, ...(elapsed === 1 ? { usage: undefined, failure: "timeout" as const } : {}) } : r)
  const first = events.find(r => r.type === "decision-finished")!
  expect(decisionStats([...events, { ...first, requestId: 9999, elapsedMs: 9000, failure: "cancelled" }], "one", 3))
    .toMatchObject({ avgMs: 5, p50Ms: 5, p95Ms: 9, actions: 9, timeoutRate: 1 / 9, tokens: null, tokens100: null })
})

test("chart plots a flat series and preserves spikes compressed into the same column", () => {
  const values = Array<number>(500).fill(0)
  expect(chartRows([values], 12, 4)).toHaveLength(4)
  values[1] = 12
  values[2] = -30
  const rows = chartRows([values], 12, 4)
  expect(rows[0].label).toBe(12)
  expect(rows.at(-1)!.label).toBe(-30)
  expect(rows.every(row => row.segments.some(s => s.owner === 0))).toBe(true)
})

test("CSV exports aggregate fields only, escapes formulas and leaves unknown metrics empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aceace-csv-"))
  try {
    const report = matchReport(pub)!
    const csv = await readFile(await exportReport(report, dir), "utf8")
    const [header, first] = csv.trim().split("\r\n").map(line => line.split(","))
    expect(first.length).toBe(header.length)
    expect(first[header.indexOf("tokens")]).toBe("")
    expect(first[header.indexOf("fallbacks")]).toBe("0")
    expect(reportCsv(matchReport(full)!)).not.toMatch(/strategy|prompt|modelId|holeCards|rationale/i)
    report.players[0].name = '=SUM(1,2)"'
    expect(reportCsv(report)).toContain('"\'=SUM(1,2)"""')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("3Bet requires a legal re-raise and postflop AF counts bets and raises per call", () => {
  const base = settledHands(pub.records, pub.metadata.config.startingStacks, 10)[0]
  const action = base.actions.preflop[0]
  const raise = (seatId: string, to: number) => ({ ...action, seatId, amount: to, action: { type: "raise" as const, to } })
  const call = { ...action, seatId: "two", amount: 10, action: { type: "call" as const } }
  const hand = { ...base, actions: { ...base.actions, preflop: [raise("one", 30), raise("two", 90)],
    flop: [{ ...raise("two", 20), street: "flop" as const, action: { type: "bet" as const, to: 20 } },
      { ...raise("one", 60), street: "flop" as const }, { ...call, street: "flop" as const }] } }
  expect(playerStats([hand], "two")).toMatchObject({ threeBet: 1, af: 1, foldToRaise: 0, pfr: 1 })
  expect(playerStats([hand], "one")).toMatchObject({ threeBet: null, af: Infinity })
  const short = { ...base, participatingSeats: ["one", "two", "three"],
    startingStacks: [...base.startingStacks, { seatId: "three", stack: 15 }],
    actions: { ...base.actions, preflop: [call, raise("three", 15), { ...call, seatId: "one" }, call] } }
  expect(playerStats([short], "two").threeBet).toBeNull()
  expect(playerStats([short], "one").threeBet).toBe(0)
})

import { expect, test } from "bun:test"
import { join } from "node:path"
import { readMatch } from "../game/match-reader"
import { ReplayController } from "../game/replay"
import type { TableView } from "../game/views"
import { analyzeEquity } from "./equity"

const fixture = (id: string) => readMatch(join(import.meta.dir, "../game/fixtures/v1", id))
const full = await fixture("c12d2287-4f4a-4651-8385-acee1fbc6079")
const pub = await fixture("42f7db64-3f29-4cca-91cf-d72d6545aaa5")
const evaluate = (view: TableView) => analyzeEquity(view, new AbortController().signal)

function opening() {
  const replay = new ReplayController(full)
  replay.seekHand(1)
  replay.toggleOmniscient()
  const view = replay.getState().table
  replay.dispose()
  return view
}

test("public and normal Full frames cannot use hidden aces, kings or future cards", async () => {
  for (const match of [full, pub]) {
    const replay = new ReplayController(match)
    replay.seekHand(1)
    expect(replay.getState().analysis).toBeUndefined()
    await replay.showEquity()
    expect(replay.getState().analysis).toMatchObject({
      method: "uniform", samples: 0, shares: [{ share: 0.5 }, { share: 0.5 }],
      odds: { seatId: "one", call: 5, pot: 15, required: 0.25 },
    })
    replay.dispose()
  }
})

test("seeded visible AA vs KK is repeatable, and changing hands or hiding cards cancels analysis", async () => {
  const replay = new ReplayController(full)
  replay.seekHand(1)
  replay.toggleOmniscient()
  await replay.showEquity()
  const analysis = replay.getState().analysis
  if (!analysis || analysis === "loading" || "unavailable" in analysis) throw Error("Expected equity")
  expect(analysis.samples).toBe(1000)
  expect(analysis.shares[0].share).toBeGreaterThan(0.75)
  expect(analysis.shares[0].share).toBeLessThan(0.9)
  expect(analysis.shares[0].share + analysis.shares[1].share).toBeCloseTo(1)
  expect(await evaluate(opening())).toEqual(analysis)
  replay.closeEquity()
  const pending = replay.showEquity()
  expect(replay.getState().analysis).toBe("loading")
  replay.nextHand()
  await pending
  expect(replay.getState().analysis).toBeUndefined()
  const next = replay.showEquity()
  replay.toggleOmniscient()
  await next
  expect(replay.getState().analysis).toBeUndefined()
  replay.dispose()
})

test("board plays for all three live players, excluding folded seats and splitting ties", async () => {
  const view = opening()
  const result = await evaluate({
    ...view,
    hand: { ...view.hand!, street: "river", board: ["Tc", "Jc", "Qc", "Kc", "Ac"], actingSeat: null },
    players: [...view.players, { ...view.players[0], seatId: "three", cards: ["3d", "2s"] },
      { ...view.players[0], seatId: "four", cards: ["3s", "4h"], status: "folded" }],
  })
  expect(result).toMatchObject({ method: "exact", samples: 1,
    shares: [{ share: 1 / 3 }, { share: 1 / 3 }, { share: 1 / 3 }] })
})

test("short all-ins and projected side pots do not advertise simple pot odds", async () => {
  const view = opening()
  const result = await evaluate({ ...view, players: [
    ...view.players, { ...view.players[0], cards: [null, null], seatId: "short", status: "all-in", stack: 0 },
  ] })
  expect(result).toEqual({ unavailable: "Side pots or unmatched chips" })
  expect(await evaluate({ ...view, players: [{ ...view.players[0], stack: 3 }, view.players[1]] }))
    .toEqual(result)
})

test("unknown opponent cards are drawn without replacement and V2 projected calls set the price", async () => {
  const view = opening()
  const result = await evaluate({
    ...view,
    hand: { ...view.hand!, street: "river", board: ["Ts", "Js", "Qs", "Ks", "3c"],
      ifCall: { seatId: "one", amount: 5, layers: { matched: [], unmatched: [] } } },
    players: [view.players[0], { ...view.players[1], cards: [null, null] }],
  })
  expect(result).toMatchObject({ method: "simulation", samples: 1000, shares: [{ share: 1 }, { share: 0 }],
    odds: { call: 5, required: 0.25 } })
})

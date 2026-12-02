import { expect, test } from "bun:test"
import { HoldemEngine } from "./holdem/engine"
import { projectTable } from "./game/views"
import { matchResult } from "./match-result"
import { cardWidth, seatIsFeatured } from "./table-layout"

test("a hand winner can trail at the hand limit and match deltas use opening stacks", () => {
  const engine = new HoldemEngine({ players: [{ seatId: "one", stack: 200 }, { seatId: "two", stack: 1000 }] })
  engine.startHand()
  const first = engine.getSnapshot().hand!
  const hand = engine.submit({ handId: first.id, actionVersion: first.actionVersion, seatId: "one", action: { type: "raise", to: 20 } })
  if (!hand.ok) throw new Error(hand.reason)
  const settled = engine.submit({ handId: first.id, actionVersion: hand.snapshot.hand!.actionVersion, seatId: "two", action: { type: "fold" } })
  if (!settled.ok) throw new Error(settled.reason)
  const view = projectTable(settled.snapshot, { kind: "spectator" }, [])
  expect(view.hand?.result?.winners).toEqual(["one"])
  expect(matchResult(view, "hand-limit", new Map([["one", 200], ["two", 1000]]))).toEqual({
    seatId: "two",
    players: [{ seatId: "one", stack: 210, net: 10 }, { seatId: "two", stack: 990, net: -10 }],
  })
})

test("an even match at the hand limit has no leader", () => {
  const engine = new HoldemEngine({ players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }] })
  const view = projectTable(engine.getSnapshot(), { kind: "spectator" }, [])
  expect(matchResult(view, "hand-limit", new Map()).seatId).toBeNull()
})

test("both spectator seats use the same card dimensions and a human seat keeps the emphasis", () => {
  const watch = { kind: "spectator" } as const
  expect(cardWidth(false, seatIsFeatured(watch, "one"))).toBe(cardWidth(false, seatIsFeatured(watch, "two")))
  const player = { kind: "player", seatId: "one" } as const
  expect(cardWidth(false, seatIsFeatured(player, "one"))).toBeGreaterThan(cardWidth(false, seatIsFeatured(player, "two")))
})

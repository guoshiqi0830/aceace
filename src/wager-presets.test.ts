import { expect, test } from "bun:test"
import { HoldemEngine } from "./holdem/engine"
import { actionShortcut, isAmountEditKey, needsAllInConfirmation } from "./player-input"
import { wagerPresets } from "./wager-presets"

const raise = { type: "raise", minTo: 20, maxTo: 1000 } as const

test("raise presets add the call to the pot and deduct previously invested chips", () => {
  expect(wagerPresets(raise, 15, 5, 5, 995)).toEqual([
    { key: "1", label: "Min", to: 20, add: 15 },
    { key: "2", label: "½ Pot", to: 20, add: 15 },
    { key: "3", label: "Pot", to: 30, add: 25 },
    { key: "4", label: "All-in", to: 1000, add: 995 },
    { key: "5", label: "Custom", to: null, add: null },
  ])
  const amounts = wagerPresets({ ...raise, minTo: 60 }, 65, 15, 25, 975).map(({ to, add }) => [to, add])
  expect(amounts).toEqual([[60, 35], [80, 55], [120, 95], [1000, 975], [null, null]])
})

test("pot sizes round down and disappear if they fall outside the range or become a shove", () => {
  const bet = { type: "bet", minTo: 10, maxTo: 35 } as const
  expect(wagerPresets(bet, 31, 0, 0, 35).map(({ to }) => to)).toEqual([10, 15, 31, 35, null])
  expect(wagerPresets(bet, 35, 0, 0, 35).map(({ key }) => key)).toEqual(["1", "2", "4", "5"])
  expect(wagerPresets(bet, 9, 0, 0).map(({ key }) => key)).toEqual(["1", "5"])
  expect(wagerPresets({ ...raise, minTo: 12, maxTo: 12 }, 15, 5, 5, 7).map(({ key }) => key)).toEqual(["4", "5"])
})

test("all numeric presets meet the engine's legal raise bounds", () => {
  const engine = new HoldemEngine({ players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }] })
  const initial = engine.startHand()
  expect(initial.ok).toBe(true)
  const hand = engine.getSnapshot().hand!
  const wager = hand.legalActions.find(option => "minTo" in option)!
  const from = engine.getSnapshot().players[0]
  for (const { to } of wagerPresets(wager, hand.pot, 5, from.streetContribution, from.stack)) {
    if (to === null) continue
    const trial = new HoldemEngine({ players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }] })
    trial.startHand()
    expect(trial.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId: from.seatId, action: { type: wager.type, to } }).ok).toBe(true)
  }
})

test("short all-in calls require confirmation and amount editing consumes letter shortcuts", () => {
  const call = { type: "call", amount: 3 } as const
  const actions = [{ type: "fold" }, call, { type: "all-in", amount: 3 }] as const
  expect(actionShortcut("c", actions)).toEqual(call)
  expect(actionShortcut("r", actions)).toBeUndefined()
  expect(actionShortcut("a", [call])).toBeUndefined()
  expect(needsAllInConfirmation(call, 3, 3)).toBe(true)
  expect(needsAllInConfirmation(call, 13, 3)).toBe(false)
  for (const key of ["f", "c", "r", "a", "b", "m", "escape"]) expect(isAmountEditKey(key)).toBe(false)
  for (const key of ["4", "left", "backspace", "home"]) expect(isAmountEditKey(key)).toBe(true)
})

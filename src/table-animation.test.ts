import { expect, test } from "bun:test"
import { dealPosition, chipCount, chipPosition, winLevel } from "./chip-effects"
import { defaultEffects, parseEffectsConfig } from "./effects-config"
import type { PresentationBatch } from "./game/controller"
import { applyVisibleEvent, TablePresentation } from "./game/presentation"
import { projectEvents, projectTable, type Viewpoint } from "./game/views"
import { standardDeck, type Card } from "./holdem/cards"
import { HoldemEngine, type ActionInput } from "./holdem/engine"
import { actionFeedback, animatedBoardCard, animatedHoleCard, animatedPot, animatedStack, animationFor, isAllIn, movingHoleCard, nextAnimationSpeed } from "./table-animation"
import { seatAction, visibleActionLabel } from "./table-theme"

function setup(viewpoint: Viewpoint) {
  const top: Card[] = ["Kh", "As", "Kd", "Ad", "8c", "2h", "3d", "7s", "8d", "9s", "9h", "Tc"]
  const engine = new HoldemEngine({
    players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }],
    deck: [...top, ...standardDeck().filter(card => !top.includes(card))],
  })
  const before = projectTable(engine.getSnapshot(), viewpoint, [])
  const start = engine.startHand()
  if (!start.ok) throw new Error(start.reason)
  const events = projectEvents(start.events, viewpoint, "preflop")
  const submit = (action: ActionInput) => {
    const hand = engine.getSnapshot().hand!
    const transition = engine.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat!, action })
    if (!transition.ok) throw new Error(transition.reason)
    return transition
  }
  return { engine, before, events, submit }
}

test("deal animation follows big blind then button per round and flips only after arrival", () => {
  const { before, events } = setup({ kind: "player", seatId: "one" })
  const dealt = events.findIndex(event => event.type === "hole-cards-dealt")
  const view = events.slice(0, dealt).reduce(applyVisibleEvent, before)
  const { effect } = animationFor(events[dealt], view, "normal")!
  expect(effect).toEqual({ kind: "deal", cards: [
    { seatId: "two", slot: 0, card: null }, { seatId: "one", slot: 0, card: "As" },
    { seatId: "two", slot: 1, card: null }, { seatId: "one", slot: 1, card: "Ad" },
  ] })
  expect(movingHoleCard({ effect, progress: 0.26 })).toMatchObject({ seatId: "one", slot: 0 })
  expect(animatedHoleCard({ effect, progress: 0.28 }, "one", 0, undefined).card).toBeUndefined()
  expect(animatedHoleCard({ effect, progress: 0.43 }, "one", 0, undefined)).toMatchObject({ card: "As" })
  expect(animatedHoleCard({ effect, progress: 0.43 }, "two", 0, undefined).card).toBeNull()
  expect(animatedHoleCard({ effect, progress: 0.43 }, "one", 1, undefined).card).toBeUndefined()
})

test("flop animation keeps future slots empty and retains the face in completed slots", () => {
  const frame = { effect: { kind: "board", offset: 0, cards: ["As", "Kh", "2d"] as const }, progress: 0.42 } as const
  expect(animatedBoardCard(frame, 0, undefined).flip).toBeGreaterThan(1)
  expect(animatedBoardCard(frame, 1, undefined)).toMatchObject({ card: "Kh" })
  expect(animatedBoardCard(frame, 2, undefined).card).toBeUndefined()
  expect(animatedBoardCard(frame, 4, undefined).card).toBeUndefined()
})

test("all playback speeds converge to the same spectator view after an all-in runout", () => {
  const viewpoint = { kind: "spectator" } as const
  const { before, events, submit } = setup(viewpoint)
  const raise = submit({ type: "all-in" })
  const call = submit({ type: "call" })
  const allEvents = [...events, ...projectEvents([...raise.events, ...call.events], viewpoint, "preflop")]
  expect(allEvents.filter(event => event.type !== "match-ended").map(({ type }) => type).slice(-5)).toEqual([
    "hole-cards-revealed", "board-revealed", "board-revealed", "board-revealed", "hand-settled",
  ])
  const after = projectTable(call.snapshot, viewpoint, allEvents.filter(event => event.type === "action-taken"))
  const batch: PresentationBatch = { matchId: 1, batchId: 1, before, after, events: allEvents }
  const visualEffects = (speed: "normal" | "fast" | "off") => {
    const effects: NonNullable<ReturnType<typeof animationFor>>[] = []
    const frames = [before]
    let completed = 0
    const presentation = new TablePresentation(view => frames.push(view), () => completed++)
    presentation.play(batch, speed === "off" ? undefined : (event, view) => {
      const motion = animationFor(event, view, speed)
      if (motion) effects.push(motion)
    })
    expect(frames.at(-1)).toEqual(after)
    expect(completed).toBe(1)
    return effects
  }
  const normal = visualEffects("normal")
  const fast = visualEffects("fast")
  expect(fast.map(motion => motion.effect)).toEqual(normal.map(motion => motion.effect))
  expect(fast.every((motion, index) => motion.duration < normal[index].duration)).toBe(true)
  expect(visualEffects("off")).toEqual([])
})

test("skipping and changing speed abort the animation once and keep unrevealed cards hidden", async () => {
  const { before, events } = setup({ kind: "spectator" })
  const after = events.reduce(applyVisibleEvent, before)
  const frames = [before]
  const completed: number[] = []
  let cancelled = 0
  const presentation = new TablePresentation(view => frames.push(view), identity => completed.push(identity.batchId))
  const batch = { matchId: 1, batchId: 1, before, after, events }
  presentation.play(batch, (event, view, signal) => {
    const effect = animationFor(event, view, "normal")?.effect
    if (effect?.kind !== "deal") return
    expect(effect.cards.every(card => card.card === null)).toBe(true)
    return new Promise<void>(resolve => signal.addEventListener("abort", () => { cancelled++; resolve() }, { once: true }))
  })
  presentation.skip()
  presentation.play({ ...batch, batchId: 2 }, undefined)
  await Promise.resolve()
  expect(cancelled).toBe(1)
  expect(completed).toEqual([1, 2])
  expect(frames.at(-1)?.players.map(player => player.cards)).toEqual([[null, null], [null, null]])
  expect((["normal", "fast", "off"] as const).map(nextAnimationSpeed)).toEqual(["fast", "off", "normal"])
})

test("chip particles start and finish on their anchors with bounded, staggered straight paths", () => {
  const from = { x: 10, y: 8 }
  const to = { x: 22, y: 20 }
  const count = chipCount(100_000, 10, "Huge Win")
  expect(count).toBe(10)
  expect(chipPosition(from, to, 0, 0, count)).toEqual(from)
  expect(chipPosition(from, to, 0, 1, count)).toBeUndefined()
  expect(chipPosition(from, to, 0.48, count - 1, count)).toEqual(from)
  expect(chipPosition(from, to, 1, count - 1, count)).toEqual(to)
  const middle = chipPosition(from, to, 0.4, 1, count)!
  expect(middle.x - from.x).toBe(middle.y - from.y)
  expect(chipPosition(to, from, 0, 0, count)).toEqual(to)
  expect(chipPosition(to, from, 1, count - 1, count)).toEqual(from)
})

test("refund rolls chips without celebration and awards classify settled net chips", () => {
  expect([0, -5, 49, 50, 149, 150, 399, 400].map(net => winLevel(net, 10))).toEqual([
    undefined, undefined, "Small Win", "Win", "Win", "Big Win", "Big Win", "Huge Win",
  ])
  const viewpoint = { kind: "spectator" } as const
  const { before, events, submit } = setup(viewpoint)
  const opening = new Map(before.players.map(player => [player.seatId, player.stack]))
  let view = events.reduce(applyVisibleEvent, before)
  const raise = submit({ type: "raise", to: 600 })
  const fold = submit({ type: "fold" })
  for (const event of projectEvents([...raise.events, ...fold.events], viewpoint, "preflop")) {
    const effect = animationFor(event, view, "normal", defaultEffects, opening)?.effect
    if (event.type === "uncalled-returned") {
      expect(effect?.kind).toBe("chips")
      const snapshot = structuredClone(view)
      const frame = { effect: effect!, progress: 0.5 }
      expect(animatedStack(frame, view.players[0])).toBe(695)
      expect(animatedPot(frame, view.hand!.pot)).toBe(315)
      expect(view).toEqual(snapshot)
    }
    if (event.type === "hand-settled") {
      expect(effect).toMatchObject({ kind: "award", wins: [{ seatId: "one", net: 10, level: "Small Win" }] })
      const split = { ...event, result: { ...event.result, winners: ["one", "two"] },
        stacks: [{ seatId: "one", stack: 1600 }, { seatId: "two", stack: 400 }] }
      expect(animationFor(split, view, "normal", defaultEffects, opening)?.effect).toMatchObject({ kind: "award", wins: [] })
      const noGain = { ...event, stacks: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }] }
      expect(animationFor(noGain, view, "normal", defaultEffects, opening)?.effect).toMatchObject({ kind: "award", wins: [] })
    }
    view = applyVisibleEvent(view, event)
  }
  expect(view).toEqual(projectTable(fold.snapshot, viewpoint, view.history))
  expect(view.players.flatMap(player => player.cards)).toEqual([null, null, null, null])
})

test("only committed events trigger effects and shove feedback retains each action type", () => {
  const viewpoint = { kind: "spectator" } as const
  const { engine, before, events, submit } = setup(viewpoint)
  let view = events.reduce(applyVisibleEvent, before)
  const rejected = engine.submit({ seatId: "one", handId: view.hand!.id, actionVersion: -1, action: { type: "all-in" } })
  expect(rejected.events).toEqual([])
  const raise = submit({ type: "all-in" })
  const call = submit({ type: "call" })
  const effects = { ...defaultEffects, motion: false }
  const opening = new Map(before.players.map(player => [player.seatId, player.stack]))
  for (const event of projectEvents([...raise.events, ...call.events], viewpoint, "preflop")) {
    const effect = animationFor(event, view, "normal", effects, opening)?.effect
    if (event.type === "action-taken") {
      expect(isAllIn(event)).toBe(true)
      expect(effect).toMatchObject({ kind: "chips", motion: false, feedback: true })
      expect(actionFeedback({ effect: effect!, progress: 0.5 }, event.seatId)?.action).toEqual(event.action)
      expect(animationFor(event, view, "normal", { ...effects, actionFeedback: false }, opening)).toBeUndefined()
    }
    if (event.type === "hand-settled") expect(effect).toMatchObject({ kind: "award", motion: false, wins: [{ level: "Huge Win" }] })
    view = applyVisibleEvent(view, event)
  }
  expect(view).toEqual(projectTable(call.snapshot, viewpoint, view.history))
})

test("effects file accepts independent switches and defaults omitted values", () => {
  expect(parseEffectsConfig("{}")).toEqual(defaultEffects)
  expect(parseEffectsConfig('{"effects":{"motion":false,"speed":"fast"}}')).toEqual({
    motion: false, actionFeedback: true, celebration: true, speed: "fast",
  })
  expect(() => parseEffectsConfig('{"effects":{"actionFeedback":"off"}}')).toThrow("Invalid effects settings")
})

test("seat actions expire when the street changes while all-in and fold retain their actual types", () => {
  const viewpoint = { kind: "spectator" } as const
  const game = setup(viewpoint)
  const call = game.submit({ type: "call" })
  const check = game.submit({ type: "check" })
  const history = projectEvents([...call.events, ...check.events], viewpoint, "preflop")
    .filter(event => event.type === "action-taken")
  expect(seatAction(history, "one", "preflop")?.action.type).toBe("call")
  expect(seatAction(history, "one", "flop")).toBeUndefined()
  const fold = game.submit({ type: "fold" })
  const folded = projectEvents(fold.events, viewpoint, "flop").filter(event => event.type === "action-taken")
  expect(seatAction(folded, "two", "river")?.action.type).toBe("fold")

  const shove = setup(viewpoint)
  const raise = shove.submit({ type: "all-in" })
  const called = shove.submit({ type: "call" })
  const allIns = projectEvents([...raise.events, ...called.events], viewpoint, "preflop").filter(event => event.type === "action-taken")
  expect(seatAction(allIns, "one", "river")?.action).toEqual({ type: "raise", to: 1000 })
  expect(seatAction(allIns, "two", "river")?.action).toEqual({ type: "call" })
  expect(allIns.map(visibleActionLabel)).toEqual(["All-in Raise to 1,000", "All-in Call 990"])
})

test("dealt cards curve apart and land exactly on the seat anchors", () => {
  const from = { x: 25, y: 12 }
  const to = { x: 25, y: 3 }
  for (const slot of [0, 1]) {
    expect(dealPosition(from, to, 0, slot)).toEqual(from)
    expect(dealPosition(from, to, 1, slot)).toEqual(to)
  }
  expect(dealPosition(from, to, 0.3, 0).x).toBeLessThan(dealPosition(from, to, 0.3, 1).x)
})

test("flop turns overlap without starting the last slot early", () => {
  const frame = { effect: { kind: "board", offset: 0, cards: ["As", "Kh", "2d"] }, progress: 0.35 } as const
  expect(animatedBoardCard(frame, 0, undefined).flip).toBeLessThan(1)
  expect(animatedBoardCard(frame, 1, undefined).flip).toBeLessThan(0.5)
  expect(animatedBoardCard(frame, 2, undefined).card).toBeUndefined()
})

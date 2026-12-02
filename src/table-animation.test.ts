import { expect, test } from "bun:test"
import type { PresentationBatch } from "./game/controller"
import { applyVisibleEvent, TablePresentation } from "./game/presentation"
import { projectEvents, projectTable, type Viewpoint } from "./game/views"
import { standardDeck, type Card } from "./holdem/cards"
import { HoldemEngine, type ActionInput } from "./holdem/engine"
import { animatedBoardCard, animatedHoleCard, animationFor, movingHoleCard, nextAnimationSpeed } from "./table-animation"

function setup(viewpoint: Viewpoint) {
  const top: Card[] = ["Kh", "As", "Kd", "Ad"]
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
  return { before, events, submit }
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

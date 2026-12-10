import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { arenaRankingRows, potDetailRows } from "./arena-details"
import { defaultConfig, loadConfig, saveConfig, validateConfig } from "./config"
import { CredentialStore } from "./game/credentials"
import { captureMatchSetup, createMatchSeats } from "./game/match-setup"
import { applyVisibleEvent, TablePresentation } from "./game/presentation"
import { projectEvents, projectTable, type TableView, type VisibleGameEvent } from "./game/views"
import { standardDeck, type Card } from "./holdem/cards"
import { HoldemEngine, type ActionInput, type Transition } from "./holdem/engine"
import { availableProfile, fillSeats, initialSeats, randomProfiles } from "./lobby-seats"
import { avatarGlyph } from "./player-identity"
import { applyForm, formFields, playerForm } from "./settings-forms"
import { animatedPot, animatedStack, animationFor, awardWave } from "./table-animation"
import { arenaSeating, tableLayout } from "./table-layout"

const spectator = { kind: "spectator" } as const
const ids = ["one", "two", "three", "four", "five", "six"]
function game(stacks: number[], front: readonly Card[] = [], maxHands = 1) {
  return new HoldemEngine({ players: stacks.map((stack, index) => ({ seatId: ids[index], stack })),
    deck: [...front, ...standardDeck().filter(card => !front.includes(card))], maxHands })
}
function accept(transition: Transition) {
  if (!transition.ok) throw Error(transition.reason)
  return transition
}
function act(engine: HoldemEngine, action: ActionInput) {
  const { actingSeat, id, actionVersion } = engine.getSnapshot().hand!
  return accept(engine.submit({ seatId: actingSeat!, handId: id, actionVersion, action }))
}
function go(view: TableView, transition: Extract<Transition, { ok: true }>, inspect?: (event: VisibleGameEvent, intermediate: TableView) => void) {
  for (const event of projectEvents(transition.events, spectator, view.hand?.street ?? "preflop", transition.snapshot)) {
    view = applyVisibleEvent(view, event)
    inspect?.(event, view)
  }
  expect(view).toEqual(projectTable(transition.snapshot, spectator, view.history))
  return view
}

test("arena events update short blind, fold, exact call projection, refund, and showdown status at the correct frame", () => {
  const engine = game([100, 100, 7])
  let view = projectTable(engine.getSnapshot(), spectator, [])
  view = go(view, accept(engine.startHand()), (event, frame) => {
    if (event.type === "blind-posted" && event.blind === "big") {
      expect(frame.players[2]).toMatchObject({ seatId: "three", status: "all-in", stack: 0, streetContribution: 7 })
      expect(frame.hand?.layers?.unmatched[0]).toMatchObject({ amount: 2, contributors: ["three"] })
    }
    if (event.type === "hole-cards-dealt") {
      expect(event.dealOrder).toEqual(["two", "three", "one"])
      expect(frame.players.every(player => player.cards.every(card => card === null))).toBe(true)
    }
  })
  expect(view.hand?.positions).toEqual({ smallBlindSeat: "two", bigBlindSeat: "three", participatingSeats: ids.slice(0, 3) })
  view = go(view, act(engine, { type: "fold" }))
  expect(view.players[0].status).toBe("folded")
  expect(view.hand?.ifCall?.amount).toBe(2)
  go(view, act(engine, { type: "call" }), (event, frame) => {
    if (event.type === "board-revealed") expect(frame.players.every(seat => seat.streetContribution === 0)).toBe(true)
    expect(frame.players[0].cards).toEqual([null, null])
  })

  const deep = game([60, 120, 250, 450], ["Ks", "Qs", "Js", "As", "Kd", "Qd", "Jd", "Ad"])
  view = go(projectTable(deep.getSnapshot(), spectator, []), accept(deep.startHand()))
  for (let i = 0; i < 3; i++) view = go(view, act(deep, { type: "all-in" }))
  expect(view.players[3].status).toBe("all-in")
  const settled = go(view, act(deep, { type: "all-in" }), (event, frame) => {
    if (event.type === "uncalled-returned") {
      expect(frame.players[3]).toMatchObject({ status: "active", stack: 200 })
      expect(frame.hand?.pot).toBe(680)
      expect(frame.hand?.layers?.unmatched).toEqual([])
    }
  })
  expect(settled.matchResult).toEqual(deep.getSnapshot().result!)
  expect(potDetailRows(settled).filter(row => /pot ·|Side pot/.test(row))).toHaveLength(3)
})

test("award animation preserves separate pot payouts and only celebrates net winners", async () => {
  const engine = game([11, 11, 22, 22, 22], [
    "6h", "6c", "6d", "Kh", "6s", "7h", "Kc", "Qc", "Qh", "7s",
    "Ac", "2d", "3d", "4h", "Ad", "5s", "Ah", "9c",
  ], 2)
  const initial = projectTable(engine.getSnapshot(), spectator, [])
  let view = go(initial, accept(engine.startHand()))
  for (let i = 0; i < 4; i++) view = go(view, act(engine, i === 0 ? { type: "raise", to: 22 } : { type: "call" }))
  const before = view
  const transition = act(engine, { type: "call" })
  const after = go(before, transition)
  const events = projectEvents(transition.events, spectator, "preflop", transition.snapshot)
  const award = events.find(event => event.type === "hand-settled")!
  const awardStart = events.slice(0, -1).reduce(applyVisibleEvent, before)
  const normal = animationFor(award, awardStart, "normal")!
  expect(normal.effect).toMatchObject({ kind: "award", wins: [
    { seatId: "one", net: 16 }, { seatId: "two", net: 17 },
  ] })
  expect(awardWave({ effect: normal.effect, progress: 0.681 })?.awards.map(row => row.seatId)).toEqual(["three", "four"])
  const end = { effect: normal.effect, progress: 1 }
  expect(animatedPot(end, awardStart.hand!.pot)).toBe(0)
  expect(awardStart.players.map(seat => animatedStack(end, seat))).toEqual(after.players.map(seat => seat.stack))
  expect(animationFor(award, awardStart, "fast")?.duration).toBe(Math.round(normal.duration / 2))
  expect(animationFor(award, awardStart, "off")).toBeUndefined()

  let shown = before
  let acknowledged = 0
  const presentation = new TablePresentation(view => { shown = view }, () => { acknowledged++ })
  const batch = { before, after, events, matchId: 1, batchId: 1 }
  let cancelled = false
  presentation.play(batch, (_, __, signal) => {
    signal.addEventListener("abort", () => { cancelled = true })
    return new Promise<void>(() => {})
  })
  presentation.skip()
  expect(cancelled).toBe(true)
  expect(acknowledged).toBe(1)
  expect(shown).toEqual(after)
  expect(after.players[4].status).toBe("eliminated")
  const next = go(after, accept(engine.startHand()))
  expect(next.players[4]).toMatchObject({ seatId: "five", status: "eliminated", cards: [] })
  expect(next.hand?.positions?.participatingSeats).not.toContain("five")
})

test("lobby remembers seat choices and random fill excludes unavailable connections", () => {
  const { data } = validateConfig({ ...defaultConfig,
    models: [
      { id: "session", name: "HTTP", provider: "openai-compatible", baseUrl: "http://127.0.0.1:4000", model: "example", credentialSource: "session" },
      { id: "codex", name: "Codex", provider: "codex", model: "example" },
    ],
    players: [{ id: "a", name: "AI A", modelId: "session" }, { id: "b", name: "AI B", modelId: "codex" }],
  })
  const credentials = new CredentialStore()
  expect(randomProfiles(data, credentials, false)).toEqual(["local-bot"])
  const session = data.models.find(row => row.id === "session")!
  credentials.set(session, "unit-test-session-key")
  expect(randomProfiles(data, credentials, false)).toEqual(["local-bot", "a"])
  expect(randomProfiles(data, credentials, true)).toEqual(["local-bot", "a", "b"])
  const full = fillSeats({ ...initialSeats("5"), count: 6 }, 1, ["a"], () => 0)
  const reduced = fillSeats({ ...full, count: 3 }, 1, ["local-bot"], () => 0)
  expect(reduced.profiles).toEqual(["local-bot", "local-bot", "local-bot", "a", "a", "a"])
  expect(availableProfile({ ...data, players: [] }, "a").id).toBe("local-bot")
  const setup = captureMatchSetup(data, { mode: "human", playerIds: full.profiles.slice(1), maxHands: 5 })
  const seats = createMatchSeats(setup, credentials)
  expect(seats.map(seat => seat.seatId)).toEqual(ids)
  expect(seats[0].type).toBe("human")
  expect(new Set(seats.flatMap(seat => seat.type === "agent" ? [seat.agent] : [])).size).toBe(5)
})

test("identity presets round trip through settings, reject control text, and stay snapped at launch", async () => {
  const folder = await mkdtemp(join(tmpdir(), "aceace-arena-settings-"))
  try {
    const path = join(folder, "aceace.json")
    const paths = { config: path, models: join(folder, "models.json"), effects: join(folder, "effects.json") }
    await writeFile(path, JSON.stringify(defaultConfig))
    const saved = await loadConfig(paths)
    expect(saved.data.human.avatarId).toBeUndefined()
    expect(validateConfig({ ...saved.data, human: { name: "\x1b[31m", avatarId: "\x1b[32m" } }).issues.length).toBeGreaterThan(0)
    const base = { ...saved.data, human: { name: "Pilot", avatarId: "heart" as const, accentColor: "rose" as const } }
    const form = playerForm(base)
    const draft = { ...form, values: { ...form.values, name: "青岚 Scout", avatarId: "scout", accentColor: "jade" } }
    expect(formFields(draft, base).find(field => field.key === "avatarId")?.choices?.length).toBeGreaterThan(1)
    expect(() => applyForm(base, { ...draft, values: { ...draft.values, accentColor: "red\x1b" } })).toThrow("Unknown accent")
    const next = applyForm(base, draft)
    await saveConfig(saved, next)
    const loaded = await loadConfig(paths)
    const setup = captureMatchSetup(loaded.data, { mode: "human", playerIds: ["new-player", "new-player"], maxHands: null })
    expect(createMatchSeats(setup).map(seat => [seat.avatarId, seat.accentColor])).toEqual([
      ["heart", "rose"], ["scout", "jade"], ["scout", "jade"],
    ])
    expect(avatarGlyph("heart", true)).toBe("H")
  } finally { await rm(folder, { force: true, recursive: true }) }
})

test("arena sizing preserves the original heads-up threshold and renders engine ranks including ties", () => {
  expect(tableLayout(120, 40, 6)).toBe("standard")
  expect(tableLayout(100, 32, 6)).toBe("standard")
  expect(tableLayout(80, 24, 6)).toBe("compact")
  expect(tableLayout(64, 22, 6)).toBe("compact")
  expect(tableLayout(42, 18, 6)).toBe("too-small")
  expect(tableLayout(42, 18, 2)).toBe("compact")
  for (const count of [3, 4, 5, 6]) {
    const [above, below] = arenaSeating(count)
    expect([below[1], below[0], ...above, below[2]].filter(id => id !== null)).toEqual(ids.slice(0, count).map((_, index) => index))
  }
  const engine = game([100, 100, 100, 100])
  let view = go(projectTable(engine.getSnapshot(), spectator, []), accept(engine.startHand()))
  for (let i = 0; i < 3; i++) view = go(view, act(engine, { type: "fold" }))
  expect(arenaRankingRows(view, [], new Map(ids.map(seatId => [seatId, 100]))).map(row => row.slice(0, 2)))
    .toEqual(["#1", "#2", "#2", "#4"])
})

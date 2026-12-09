import { expect, test } from "bun:test"
import { HoldemEngine, type ActionInput } from "../holdem/engine"
import { standardDeck, type Card } from "../holdem/cards"
import { defaultConfig } from "../config"
import { MatchHistory } from "./match-history"
import { captureMatchSetup, recordingSeats, type MatchSelection } from "./match-setup"
import { publicRecord, publicSeat, safeRecordingMode, versionOneRecord } from "./record-projection"

const selection: MatchSelection = { mode: "human", firstPlayer: "local-bot", secondPlayer: "profile", maxHands: 1 }
const seats = [
  { type: "human", seatId: "one", name: "Human" },
  { type: "agent", seatId: "two", name: "Model", timeoutMs: 500, agent: { async decide() { return { type: "fold" as const } } } },
] as const

test("recording seats are detached and Public excludes strategy and connection details", () => {
  const profile = { id: "profile", name: "Model", modelId: "connect", strategyPrompt: "PRIVATE_STRATEGY" }
  const config = { ...defaultConfig, players: [profile], models: [{ id: "connect", name: "Example", provider: "openai-compatible" as const,
    baseUrl: "https://example.test", model: "provider-model", timeoutMs: 500, apiKeyEnv: "TEST_API_KEY", thinking: "disabled" as const }] }
  const setup = captureMatchSetup(config, selection)
  profile.strategyPrompt = "Changed"
  const snapshot = recordingSeats(setup, seats, 100)
  expect(snapshot[1]).toMatchObject({ provider: "openai-compatible", modelId: "provider-model", strategy: { version: 1, prompt: "PRIVATE_STRATEGY" },
    requestOptions: { thinking: { type: "disabled" } }, memory: { enabled: true } })
  expect(JSON.stringify(snapshot)).not.toMatch(/TEST_API_KEY|example.test|Changed/)
  expect(snapshot.map(publicSeat)).toEqual([{ seatId: "one", name: "Human", type: "human" }, { seatId: "two", name: "Model", type: "agent" }])
  expect(safeRecordingMode("full", [{ ...snapshot[1], provider: "codex" }])).toBe("public")
})

test("Public projection hides deals even after a hand ends and preserves committed source only", () => {
  const game = new HoldemEngine({ maxHands: 1, players: [{ seatId: "one", stack: 100 }, { seatId: "two", stack: 100 }] })
  const history = new MatchHistory(game.getSnapshot(), seats, 1)
  const start = game.startHand()
  if (!start.ok) throw Error(start.reason)
  history.accept(start)
  const hand = game.getSnapshot().hand!
  const command = { handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat! }
  history.decisionRequested({ ...command, requestId: 2 }, "private model")
  const done = game.submit({ ...command, action: { type: "fold" } })
  if (!done.ok) throw Error(done.reason)
  history.accept(done, 2, "fallback")
  const publicEvents = history.snapshot().records.flatMap(record => publicRecord(versionOneRecord(record)) ?? [])
  expect(publicEvents.find(record => record.type === "hole-cards-dealt")).toMatchObject({ hands: [{ cards: [null, null] }, { cards: [null, null] }] })
  expect(publicEvents.find(record => record.type === "action-taken")).toMatchObject({ source: "fallback", action: { type: "fold" } })
  expect(JSON.stringify(publicEvents)).not.toMatch(/requestId|private model|hole-cards-revealed/)
  expect(publicEvents.at(-1)).toMatchObject({ result: { kind: "hand-limit", leader: "two" } })
  expect(history.snapshot().records.find(record => record.type === "hole-cards-dealt")?.hands[0].cards[0]).not.toBeNull()
})

test("recorder outcome uses the engine stacks for tie, bust and abandon", () => {
  function run(stacks: [number, number], actions: ActionInput[], reason: "hand-limit" | "bust" | null) {
    const front: Card[] = ["As", "Kh", "Ad", "Kd", "6c", "2s", "3d", "4h", "8c", "9s", "Tc", "Jd"]
    const game = new HoldemEngine({ maxHands: reason === "hand-limit" ? 1 : null, players: [{ seatId: "one", stack: stacks[0] }, { seatId: "two", stack: stacks[1] }],
      deck: [...front, ...standardDeck().filter(card => !front.includes(card))] })
    const history = new MatchHistory(game.getSnapshot(), seats, null)
    const start = game.startHand()
    if (!start.ok) throw Error(start.reason)
    history.accept(start)
    actions.forEach(action => {
      const hand = game.getSnapshot().hand!
      const accepted = game.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat!, action })
      if (!accepted.ok) throw Error(accepted.reason)
      history.accept(accepted)
    })
    if (!reason) history.abandon(game.getSnapshot())
    return history.snapshot().records.at(-1)
  }
  expect(run([105, 95], [{ type: "fold" }], "hand-limit")).toMatchObject({ result: { kind: "tie" } })
  expect(run([7, 100], [{ type: "call" }], "bust")).toMatchObject({ result: { kind: "bust", winner: "two" } })
  expect(run([100, 100], [], null)).toMatchObject({ result: { kind: "abandoned", pot: 15 } })
})

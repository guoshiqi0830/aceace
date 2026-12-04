import { expect, test } from "bun:test"
import { defaultConfig, localProfile, type GameConfig } from "../config"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine } from "../holdem/engine"
import { captureMatchSetup, createMatchSeats } from "./match-setup"
import { observePlayer } from "./views"

const watch = { mode: "spectator", firstPlayer: "shark", secondPlayer: "rock", maxHands: 1 } as const

test("snapshot clones model options and player strategies while duplicate profiles create distinct seat agents", async () => {
  const heard: { strategyPrompt: string; observation: { holeCards: Card[]; seatId: string } }[] = []
  const temperatures: unknown[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, async fetch(request) {
      const body = await request.json() as { temperature: unknown; messages: { content: string }[] }
      temperatures.push(body.temperature)
      heard.push(JSON.parse(body.messages[1].content))
      return Response.json({ choices: [{ message: { content: '{"action":"call"}' } }] })
    },
  })
  const requestOptions = { temperature: 0.6 }
  const shark = { id: "shark", name: "The Shark", modelId: "shared", strategyPrompt: "Play aggressively." }
  const rock = { id: "rock", name: "The Rock", modelId: "shared", strategyPrompt: "Play conservatively." }
  const config: GameConfig = {
    ...defaultConfig, players: [shark, rock],
    models: [{ id: "shared", name: "Shared", provider: "openai-compatible", model: "fixture",
      baseUrl: server.url.href, timeoutMs: 2300, requestOptions }],
  }
  try {
    const different = captureMatchSetup(config, watch)
    const same = captureMatchSetup(config, { ...watch, secondPlayer: "shark" })
    shark.strategyPrompt = "A global edit."
    requestOptions.temperature = 0.1
    const deck: Card[] = ["Kh", "As", "Kd", "Ad"]
    const game = new HoldemEngine({
      players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }],
      deck: [...deck, ...standardDeck().filter(card => !deck.includes(card))],
    })
    game.startHand()
    const preflop = game.getSnapshot()
    const call = game.submit({ handId: preflop.hand!.id, actionVersion: preflop.hand!.actionVersion, seatId: "one", action: { type: "call" } })
    if (!call.ok) throw new Error(call.reason)
    const observations = [observePlayer(preflop, "one", [])!, observePlayer(call.snapshot, "two", [])!]
    const signal = new AbortController().signal
    const [first, second] = createMatchSeats(same)
    if (first.type !== "agent" || second.type !== "agent") throw new Error("Expected two agent seats")
    expect(first.agent).not.toBe(second.agent)
    expect([first.name, second.name]).toEqual(["The Shark #1", "The Shark #2"])
    await first.agent.decide(observations[0], signal)
    await second.agent.decide(observations[1], signal)
    const other = createMatchSeats(different)[1]
    if (other.type !== "agent") throw new Error("Expected an agent seat")
    await other.agent.decide(observations[1], signal)
    expect(heard.map(({ strategyPrompt, observation }) => [strategyPrompt, observation.seatId, observation.holeCards])).toEqual([
      ["Play aggressively.", "one", ["As", "Ad"]], ["Play aggressively.", "two", ["Kh", "Kd"]],
      ["Play conservatively.", "two", ["Kh", "Kd"]],
    ])
    expect(temperatures).toEqual([0.6, 0.6, 0.6])
  } finally {
    server.stop(true)
  }
})

test("Local Bot can start a match even with a stored model that has missing credentials", () => {
  const config: GameConfig = {
    ...defaultConfig, human: { name: "Avery" },
    models: [{ id: "http", name: "HTTP", provider: "openai-compatible", model: "fixture", baseUrl: "https://example.test",
      timeoutMs: 3000, apiKeyEnv: "ACEACE_TEST_MISSING_ENV" }],
  }
  const setup = captureMatchSetup(config, { mode: "human", firstPlayer: localProfile.id, secondPlayer: localProfile.id, maxHands: null })
  const [first, second] = createMatchSeats(setup)
  expect(first).toMatchObject({ type: "human", name: "Avery" })
  expect(second).toMatchObject({ type: "agent", name: "Local Bot" })
  expect(JSON.stringify(setup)).not.toContain("ACEACE_TEST_MISSING_ENV")
})

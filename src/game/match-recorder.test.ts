import { expect, test } from "bun:test"
import { appendFile, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, type GameConfig } from "../config"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine } from "../holdem/engine"
import type { AgentDecision } from "./agent"
import { CodexAgent } from "./codex-agent"
import { GameController, type SeatController } from "./controller"
import { CredentialStore } from "./credentials"
import { readMatch } from "./match-reader"
import { captureMatchSetup, createMatchSeats, recordingSeats } from "./match-setup"
import { defaultMemory } from "./memory-settings"
import type { DecisionTraceSink } from "./trace"
import type { PlayerObservation } from "./views"

const deckFront: Card[] = ["Kh", "As", "Kd", "Ad", "6c", "2s", "3d", "4h", "8c", "9s", "Tc", "Jd"]

function engine() {
  return new HoldemEngine({
    players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }],
    deck: [...deckFront, ...standardDeck().filter(card => !deckFront.includes(card))],
  })
}

async function inTemp(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "aceace-record-test-"))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

async function finish(game: GameController) {
  const ending = Promise.withResolvers<void>()
  const stop = game.subscribe(state => {
    if (state.batch) game.completePresentation(state.batch)
    if (state.phase === "match-ended") ending.resolve()
  })
  try {
    expect(game.startMatch()).toBe(true)
    await ending.promise
    await game.flushRecording()
    return game.getState().recording
  } finally {
    stop()
    game.exit()
    await game.flushRecording()
  }
}

type ChatRequest = { model: string; stream: boolean; temperature: number; messages: { content: string }[] }
type Prompt = { strategyPrompt: string; observation: PlayerObservation; memory?: PlayerObservation["memory"] }

test("serializes the actual mock requests, legal and fallback replies, and a separate public projection", async () => {
  await inTemp(async root => {
    const mockKey = "private-fixture-credential-8135"
    const sent: ChatRequest[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0, async fetch(request) {
        if (request.headers.get("authorization") !== `Bearer ${mockKey}`) return new Response(mockKey, { status: 401 })
        const body = await request.json() as ChatRequest
        sent.push(body)
        const { observation } = JSON.parse(body.messages[1].content) as Prompt
        const { handId, history, legalActions } = observation
        const malformed = handId === 3 && history.length === 1
        const candidate = handId === 1 ? { action: "raise", to: history.length ? 2 : 20 }
          : { action: legalActions.some(action => action.type === "call") ? "call" : "check" }
        const content = malformed ? `\u001b[31mBearer ${mockKey} ` + "x".repeat(5000) : JSON.stringify({
          ...candidate, ...(history.length === 0 && handId === 1 ? { reason: "fixture rationale" } : {}),
        })
        return Response.json({ choices: [{ message: { content,
          reasoning_summary: [{ type: "summary_text", text: "fixture summary" }],
          reasoning_content: `private analysis \u001b[31m${mockKey}`,
        } }], usage: { prompt_tokens: 80, completion_tokens: 5 } })
      },
    })
    try {
      const credentials = new CredentialStore()
      const model = { id: "fixture", name: "Fixture", model: "mock-poker", provider: "openai-compatible" as const,
        baseUrl: server.url.href, timeoutMs: 2000, credentialSource: "session" as const, requestOptions: { temperature: 0.1 } }
      credentials.set(model, mockKey)
      const profile = { id: "shared", name: "Shared", modelId: model.id, statsId: crypto.randomUUID(),
        strategyPrompt: "Observe only public actions.", decisionRationale: true, memory: { ...defaultMemory } }
      const config: GameConfig = { ...defaultConfig, players: [profile], models: [model] }
      const selection = { mode: "spectator", firstPlayer: "shared", secondPlayer: "shared", maxHands: 3 } as const
      const withMemory = captureMatchSetup(config, selection)
      const withoutMemory = captureMatchSetup({ ...config, players: [{ ...profile, memory: { ...defaultMemory, enabled: false } }] }, selection)
      profile.strategyPrompt = "changed after capture"

      async function run(mode: "public" | "full", memoryEnabled: boolean) {
        sent.length = 0
        const setup = memoryEnabled ? withMemory : withoutMemory
        const seats = createMatchSeats(setup, credentials)
        const game = new GameController({ createEngine: engine, seats, maxHands: 3,
          recording: { mode, directory: root, seats: time => recordingSeats(setup, seats, time) }, actionDelayMs: 0, handDelayMs: 0 })
        const recording = await finish(game)
        expect(recording).toMatchObject({ mode, status: "saved" })
        const path = recording!.path!
        const match = await readMatch(path)
        expect(match.issues).toEqual([])
        expect(match.metadata).toMatchObject({ schemaVersion: 2, status: "completed", completedHands: 3 })
        expect((await stat(path)).mode & 0o777).toBe(0o700)
        for (const name of ["metadata.json", "events.jsonl"]) {
          expect((await stat(join(path, name))).mode & 0o777).toBe(0o600)
          expect(await readFile(join(path, name), "utf8")).not.toContain(mockKey)
        }
        return { match, requests: [...sent] }
      }

      const full = await run("full", true)
      const off = await run("full", false)
      const pub = await run("public", true)
      expect(new Set([full, off, pub].map(run => run.match.metadata.matchId)).size).toBe(3)
      expect(full.match.metadata.config.seats[0]).toMatchObject({
        profileId: "shared", modelId: "mock-poker", strategy: { version: 1, prompt: "Observe only public actions." },
        requestOptions: { temperature: 0.1 }, decisionRationale: true,
      })
      const fullTrace = full.match.records.filter(record => record.type === "decision-sent")
      const actions = full.match.records.filter(record => record.type === "action-taken")
      const attempts = full.match.records.filter(record => record.type === "decision-finished")
      expect(actions).toHaveLength(full.requests.length)
      expect(fullTrace).toHaveLength(full.requests.length)
      expect(full.match.records.map(record => record.sequence)).toEqual(full.match.records.map((_, index) => index + 1))
      for (const [index, record] of fullTrace.entries()) {
        const { model: expectedModel, messages, ...parameters } = full.requests[index]
        expect(record.request).toMatchObject({
          model: expectedModel, parameters, promptVersion: 1, protocol: messages[0].content, input: messages[1].content,
        })
        const finish = attempts.find(result => result.requestId === record.requestId)!
        const action = actions.find(result => result.requestId === record.requestId)!
        expect(action.sequence).toBeGreaterThan(finish.sequence)
        expect(finish.submitted).toEqual(action.action)
        expect(finish.usage).toEqual({ promptTokens: 80, completionTokens: 5 })
      }

      const next = fullTrace.filter(record => record.handId === 2 && JSON.parse(record.request.input).observation.street === "preflop")
      expect(next.map(record => JSON.parse(record.request.input).memory.recentHands[0].ownHoleCards)).toEqual([["Kh", "Kd"], ["As", "Ad"]])
      const secondHandMemories = next.map(record => JSON.stringify(JSON.parse(record.request.input).memory))
      expect(secondHandMemories[0]).not.toMatch(/As|Ad|fixture summary/)
      expect(secondHandMemories[1]).not.toMatch(/Kh|Kd|fixture summary/)
      expect(off.match.records.filter(record => record.type === "decision-sent").every(record => !JSON.parse(record.request.input).memory)).toBe(true)

      const invalid = attempts.find(record => record.failure === "illegal-action")!
      expect(invalid).toMatchObject({ candidate: { type: "raise", to: 2 }, submitted: { type: "fold" },
        parseStatus: "parsed", legality: "illegal", fallback: true })
      const malformed = attempts.find(record => record.failure === "parse-error")!
      expect(malformed).toMatchObject({ candidate: null, parseStatus: "invalid", fallback: true,
        response: { text: { truncated: true, redacted: true } } })
      expect(malformed.response!.text!.text).toHaveLength(4096)
      expect(malformed.response!.text!.text).not.toContain("\u001b")
      expect(attempts[0].response).toMatchObject({ rationale: { text: "fixture rationale" }, reasoningSummary: { text: "fixture summary" },
        reasoningInformation: { text: "private analysis [redacted]", redacted: true } })
      expect(invalid.response!.rationale).toBeUndefined()
      expect(pub.match.records.some(event => event.type === "hole-cards-revealed")).toBe(true)
      for (const record of pub.match.records.filter(record => record.type === "hole-cards-dealt")) {
        expect(record.hands.every(hand => hand.cards.every(card => card === null))).toBe(true)
      }
      for (const { match, requests } of [full, off, pub]) {
        expect(match.metadata.config.seats.map(seat => seat.statsId)).toEqual([profile.statsId, profile.statsId])
        expect(match.records[0]).toMatchObject({ type: "match-started", seats: [{ statsId: profile.statsId }, { statsId: profile.statsId }] })
        expect(JSON.stringify(requests)).not.toContain(profile.statsId)
      }
      const publicData = JSON.stringify(pub.match)
      expect(publicData).not.toMatch(/"profileId"|"modelId"|"connectionId"/)
      expect(publicData).not.toMatch(/fixture rationale|private analysis|fixture summary|Observe only|decision-sent|"requestId"/)
      expect(pub.match.records.filter(event => event.type === "action-taken")).toHaveLength(pub.requests.length)
      expect(pub.match.metadata.lastSequence).toBeGreaterThan(pub.match.metadata.recordCount)
    } finally { server.stop(true) }
  })
})

test("cancellation is immutable, a replayed turn gets a new request ID, and Full stays in memory until exit", async () => {
  await inTemp(async root => {
    const pending = Promise.withResolvers<AgentDecision>()
    const called = Promise.withResolvers<DecisionTraceSink>()
    const retried = Promise.withResolvers<void>()
    let attempts = 0
    const seats: [SeatController, SeatController] = [
      { seatId: "one", name: "One", type: "agent", timeoutMs: 1000, agent: { async decide(_player, _signal, trace) {
        trace!.sent({ provider: "openai-compatible", model: "fixture", protocol: "rules", input: "{}", parameters: {} })
        if (++attempts === 1) { called.resolve(trace!); return pending.promise }
        retried.resolve()
        return { type: "fold" }
      } } },
      { seatId: "two", name: "Two", type: "agent", timeoutMs: 1000, agent: { async decide() { return { type: "fold" } } } },
    ]
    const game = new GameController({ createEngine: engine, seats, actionDelayMs: 0, handDelayMs: 1000,
      recording: { mode: "full", directory: root } })
    const done = Promise.withResolvers<void>()
    const stop = game.subscribe(state => {
      if (state.batch) game.completePresentation(state.batch)
      if (state.phase === "between-hands") done.resolve()
    })
    try {
      game.startMatch()
      const trace = await called.promise
      await game.flushRecording()
      expect(await readdir(root)).toEqual([])
      expect(game.pause()).toBe(true)
      trace.received({ parse: "parsed", text: "late payload" })
      pending.resolve({ type: "call" })
      expect(game.resume()).toBe(true)
      await retried.promise
      await done.promise
    } finally {
      stop()
      game.exit()
      await game.flushRecording()
    }
    const match = await readMatch(join(root, (await readdir(root))[0]))
    expect(match.issues).toEqual([])
    expect(match.metadata.finalResult?.kind).toBe("abandoned")
    const results = match.records.filter(record => record.type === "decision-finished")
    expect(results.map(item => [item.requestId, item.failure, item.submitted])).toEqual([
      [1, "cancelled", null], [2, undefined, { type: "fold" }],
    ])
    expect(match.records.filter(record => record.type === "action-taken").map(action => action.requestId)).toEqual([2])
    expect(JSON.stringify(match)).not.toContain("late payload")
  })
})

test("reader preserves a valid prefix and rejects incompatible metadata, and write failures leave the game playable", async () => {
  await inTemp(async root => {
    const seats: [SeatController, SeatController] = [
      { seatId: "one", name: "One", type: "human" },
      { seatId: "two", name: "Two", type: "agent", timeoutMs: 1000, agent: { async decide() { return { type: "fold" } } } },
    ]
    const game = new GameController({ createEngine: engine, seats, recording: { mode: "public", directory: root } })
    game.startMatch()
    await game.flushRecording()
    const directory = join(root, (await readdir(root))[0])
    const unfinished = await readMatch(directory)
    expect(unfinished.status).toBe("running")
    expect(unfinished.records.length).toBeGreaterThan(1)
    game.exit()
    await game.flushRecording()
    const complete = await readMatch(directory)
    expect(complete.complete).toBe(true)

    await appendFile(join(directory, "events.jsonl"), '{"type":')
    const interrupted = await readMatch(directory)
    expect(interrupted.status).toBe("interrupted")
    expect(interrupted.records).toEqual(complete.records)
    expect(interrupted.issues).toContain("Unterminated JSONL tail")
    const [start, second] = complete.records
    const eventsPath = join(directory, "events.jsonl")
    await writeFile(eventsPath, JSON.stringify(start) + "\n" + JSON.stringify({ ...second, sequence: start.sequence }) + "\n")
    const duplicate = await readMatch(directory)
    expect(duplicate.records).toEqual([start])
    expect(duplicate.issues).toContain("Invalid event at line 2")
    const metadataPath = join(directory, "metadata.json")
    await writeFile(metadataPath, JSON.stringify({ ...complete.metadata, recordCount: 0 }))
    expect((await readMatch(directory)).issues).toContain("Metadata counts disagree with events")
    await writeFile(metadataPath, JSON.stringify({ ...complete.metadata, schemaVersion: 42 }))
    await expect(readMatch(directory)).rejects.toThrow("Unsupported match record schema version")

    const broken = new GameController({ createEngine: engine, seats, maxHands: 1,
      recording: { mode: "public", directory: metadataPath } })
    broken.startMatch()
    await broken.flushRecording()
    expect(broken.getState().recording?.status).toBe("error")
    const state = broken.getState()
    broken.completePresentation(state.batch!)
    const hand = state.table!.hand!
    expect(broken.submitPlayer({ matchId: state.matchId, handId: hand.id, actionVersion: hand.actionVersion, seatId: "one" }, { type: "fold" })).toBe(true)
    expect(broken.getState().completedHands).toBe(1)
    broken.exit()
  })
})

test("an interrupted renderer session retains its valid events but marks the recording incomplete", async () => {
  await inTemp(async root => {
    const seats: [SeatController, SeatController] = [
      { seatId: "one", name: "One", type: "human" },
      { seatId: "two", name: "Two", type: "agent", timeoutMs: 1000, agent: { async decide() { return { type: "fold" } } } },
    ]
    const game = new GameController({ createEngine: engine, seats, recording: { mode: "public", directory: root } })
    expect(game.startMatch()).toBe(true)
    game.interrupt()
    await game.flushRecording()
    const recording = game.getState().recording!
    expect(recording.status).toBe("error")
    const match = await readMatch(recording.path!)
    expect(match.complete).toBe(false)
    expect(match.metadata).toMatchObject({ status: "interrupted", integrity: "incomplete", finalResult: { kind: "interrupted" } })
    expect(match.records.at(-1)?.type).toBe("match-interrupted")
    expect(match.issues).toEqual(["Recording integrity is incomplete"])
  })
})

test("Off leaves no files, and an actual Codex seat overrides a requested Full recording", async () => {
  await inTemp(async root => {
    const seats: [SeatController, SeatController] = [
      { seatId: "one", name: "One", type: "human" },
      { seatId: "two", name: "Two", type: "agent", timeoutMs: 1000, agent: new CodexAgent({ model: "fixture" }, "/not/launched") },
    ]
    const off = new GameController({ createEngine: engine, seats, recording: { mode: "off", directory: root } })
    off.startMatch()
    off.exit()
    await off.flushRecording()
    expect(await readdir(root)).toEqual([])
    const downgraded = new GameController({ createEngine: engine, seats, recording: { mode: "full", directory: root } })
    downgraded.startMatch()
    expect(downgraded.getState().recording?.mode).toBe("public")
    downgraded.exit()
    await downgraded.flushRecording()
    const match = await readMatch(join(root, (await readdir(root))[0]))
    expect(match.issues).toEqual([])
    expect(match.metadata.recordingMode).toBe("public")
  })
})

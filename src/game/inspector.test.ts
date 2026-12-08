import { expect, test } from "bun:test"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, type GameConfig } from "../config"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine } from "../holdem/engine"
import { CodexAgent } from "./codex-agent"
import { GameController } from "./controller"
import { readMatch } from "./match-reader"
import { captureMatchSetup, createMatchSeats, recordingSeats } from "./match-setup"
import type { RecordingMode } from "./recording-types"
import type { PlayerObservation } from "./views"

const top: Card[] = ["Kh", "As", "Kd", "Ad"]
const makeEngine = () => new HoldemEngine({ players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }],
  deck: [...top, ...standardDeck().filter(card => !top.includes(card))] })

async function until<T>(check: () => T, label: string): Promise<NonNullable<T>> {
  const deadline = performance.now() + 4000
  do {
    const result = check()
    if (result) return result
    await Bun.sleep(1)
  } while (performance.now() < deadline)
  throw new Error(`Fixture did not reach ${label}`)
}

async function withTemp(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "aceace-inspect-"))
  try { await run(directory) } finally { await rm(directory, { recursive: true, force: true }) }
}

function acknowledge(game: GameController) {
  return game.subscribe(state => { if (state.batch) game.completePresentation(state.batch) })
}

const secret = "fixture-secret-that-must-not-appear"
function reply(content = '{"action":"fold","reason":"A short public-card rationale."}') {
  return Response.json({ choices: [{ message: { content, reasoning_summary: "Provider summary",
    reasoning_content: `\u001b]52;c;unsafe\u0007Provider information ${secret}` } }], usage: { prompt_tokens: 53, completion_tokens: 9 } })
}

for (const mode of ["off", "public", "full", "error"] as const) {
  test(`Inspector keeps actual traces with recording ${mode}, and only Full writes them`, async () => {
    await withTemp(async directory => {
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => reply() })
      try {
        const model = { id: "fixture", name: "Shared endpoint", model: "fixture-model", provider: "openai-compatible" as const,
          baseUrl: server.url.href, timeoutMs: 2000 }
        const config: GameConfig = { ...defaultConfig, models: [model],
          players: [{ name: "Shared", id: "shared", modelId: model.id, strategyPrompt: "Observe the board.", decisionRationale: true }] }
        const setup = captureMatchSetup(config, { mode: "spectator", firstPlayer: "shared", secondPlayer: "shared", maxHands: 1 })
        const seats = createMatchSeats(setup)
        const blocked = join(directory, "unwritable")
        if (mode === "error") await writeFile(blocked, "regular file")
        const game = new GameController({ seats, maxHands: 1, createEngine: makeEngine, actionDelayMs: 0, traceSecrets: [secret],
          recording: { mode: mode === "error" ? "public" : mode, directory: mode === "error" ? blocked : directory,
            seats: time => recordingSeats(setup, seats, time) } })
        const stop = acknowledge(game)
        try {
          expect(game.startMatch()).toBe(true)
          await until(() => game.getState().phase === "match-ended", "match end")
          expect(game.openInspector()).toBe(true)
          const rows = game.inspectionHistory()
          expect(rows).toMatchObject([{ requestId: 1, handId: 1, street: "preflop", seatId: "one", status: "completed" }])
          expect(game.inspectDecision(1)).toMatchObject({
            started: { provider: "openai-compatible", modelId: "fixture-model", actionVersion: 1 },
            sent: { request: { promptVersion: 1, model: "fixture-model" } },
            finished: { submitted: { type: "fold" }, legality: "legal", usage: { promptTokens: 53, completionTokens: 9 },
              response: { rationale: { text: "A short public-card rationale." }, reasoningSummary: { text: "Provider summary" },
                reasoningInformation: { text: "Provider information [redacted]", redacted: true } },
            },
          })
          expect(JSON.stringify(game.getState())).not.toContain("Provider summary")
          await game.flushRecording()
          const status = game.getState().recording
          if (mode === "off") expect(await readdir(directory)).toEqual([])
          else if (mode === "error") expect(status?.status).toBe("error")
          else {
            const saved = await readMatch(status!.path!)
            expect(saved.complete).toBe(true)
            expect(saved.records.some(record => record.type === "decision-sent")).toBe(mode === "full")
            expect(JSON.stringify(saved)).not.toContain(secret)
          }
        } finally { stop(); game.exit(); await game.flushRecording() }
      } finally { server.stop(true) }
    })
  })
}

type Input = { strategyPrompt: string; observation: PlayerObservation; memory?: PlayerObservation["memory"] }
type RequestBody = { model: string; messages: { content: string }[]; temperature: number }

for (const mode of ["public", "full"] as const satisfies readonly RecordingMode[]) {
  test(`editing while paused pins the next request and keeps the same-profile seats isolated with ${mode} recording`, async () => {
    await withTemp(async directory => {
      const bodyLog: RequestBody[] = []
      const inputs: Input[] = []
      const held = Promise.withResolvers<void>()
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(incoming) {
        const body = await incoming.json() as RequestBody
        const input = JSON.parse(body.messages[1].content) as Input
        inputs.push(input)
        bodyLog.push(body)
        if (inputs.length === 3) await held.promise
        return reply(input.observation.history.length ? undefined : '{"action":"call"}')
      } })
      try {
        const model = { id: "fixture", name: "Shared endpoint", model: "fixture-model", provider: "openai-compatible" as const,
          baseUrl: server.url.href, timeoutMs: 2000, requestOptions: { temperature: 0.1 } }
        const v1 = "Keep the original strategy."
        const v2 = "Study previous calls.\nAdjust on the turn."
        const config: GameConfig = { ...defaultConfig, models: [model],
          players: [{ name: "Shared", id: "shared", modelId: model.id, strategyPrompt: v1, decisionRationale: true }] }
        const selection = { mode: "spectator", firstPlayer: "shared", secondPlayer: "shared", maxHands: 3 } as const
        const setup = captureMatchSetup(config, selection)
        const seats = createMatchSeats(setup)
        const game = new GameController({ seats, maxHands: 3, createEngine: makeEngine, actionDelayMs: 0, handDelayMs: 0,
          recording: { mode, directory, seats: time => recordingSeats(setup, seats, time) } })
        const stop = acknowledge(game)
        try {
          expect(game.startMatch()).toBe(true)
          await until(() => inputs[2], "seat two's next-hand request")
          expect(game.updateStrategy("two", "Not while playing")).toBeUndefined()
          expect(game.openInspector()).toBe(true)
          expect(game.getState().playback).toBe("paused")
          expect(game.inspectStrategies("two").map(entry => [entry.version, entry.prompt])).toEqual([[1, v1]])
          expect(game.inspectDecision(3)).toMatchObject({ started: { handId: 2, seatId: "two", promptVersion: 1 },
            sent: { request: { promptVersion: 1 } }, finished: { failure: "cancelled", submitted: null } })
          expect(game.updateStrategy("two", v2)).toMatchObject({ version: 2, effectiveFrom: { handId: 2, actionVersion: 1 } })
          held.resolve()
          expect(game.step()).toBe(true)
          await until(() => game.inspectDecision(4)?.finished, "updated call")
          const before = game.inspectDecision(3)!
          const after = game.inspectDecision(4)!
          expect(after.sent!.request).toMatchObject({ promptVersion: 2, input: bodyLog[3].messages[1].content, protocol: bodyLog[3].messages[0].content,
            parameters: { temperature: bodyLog[3].temperature, stream: false } })
          expect(before.sent!.request.input).toBe(bodyLog[2].messages[1].content)
          expect(before.started.actionVersion).toBe(after.started.actionVersion)
          expect(before.finished).toMatchObject({ failure: "cancelled", submitted: null })
          expect(before.finished?.response).toBeUndefined()
          expect(inputs[3].strategyPrompt).toBe(v2)
          expect(inputs[3].memory).toEqual(inputs[2].memory)
          expect(inputs[3].memory?.completedHands).toBe(1)
          expect(inputs[3].observation).toEqual(inputs[2].observation)
          expect(game.getState().playback).toBe("paused")
          expect(game.step()).toBe(true)
          await until(() => game.inspectDecision(5)?.finished, "other seat's decision")
          expect(inputs[4].strategyPrompt).toBe(v1)
          expect(inputs[4].observation.seatId).toBe("one")
          expect(inputs[4].memory?.recentHands[0].ownHoleCards).not.toEqual(inputs[3].memory?.recentHands[0].ownHoleCards)
          expect(JSON.stringify(inputs)).not.toContain("Provider summary")
          expect(game.inspectDecision(2)?.sent?.request.promptVersion).toBe(1)
          expect(game.restoreStrategy("two", 1)).toMatchObject({ version: 3, prompt: v1 })
          expect(game.inspectStrategies("two").map(entry => entry.prompt)).toEqual([v1, v2, v1])
          expect(game.inspectStrategies("one")).toHaveLength(1)
          expect(game.resume()).toBe(true)
          await until(() => game.getState().phase === "match-ended", "third hand end")
          expect(inputs[6].strategyPrompt).toBe(v1)
          expect(game.inspectDecision(7)?.sent?.request.promptVersion).toBe(3)
          expect(game.updateStrategy("two", "Match already ended")).toBeUndefined()
          await game.flushRecording()
          const saved = await readMatch(game.getState().recording!.path!)
          expect(saved.complete).toBe(true)
          const revisions = saved.records.filter(record => record.type === "strategy-updated")
          if (mode === "full") {
            expect(revisions).toMatchObject([{ seatId: "two", previousVersion: 1, version: 2, prompt: v2 },
              { seatId: "two", previousVersion: 2, version: 3, prompt: v1 }])
            expect(saved.metadata.config.seats[1].strategy).toMatchObject({ version: 1, prompt: v1 })
          } else {
            expect(revisions).toEqual([])
            expect(JSON.stringify(saved)).not.toContain(v2)
          }
          game.leaveMatch()
          game.startMatch()
          expect(game.inspectStrategies("two").map(entry => [entry.version, entry.prompt])).toEqual([[1, v1]])
          expect(config.players[0].strategyPrompt).toBe(v1)
        } finally { held.resolve(); stop(); game.exit(); await game.flushRecording() }
      } finally { server.stop(true) }
    })
  })
}

test("Play cannot query or modify opponent inspection data, including after the table ends", async () => {
  const game = new GameController({ maxHands: 1, createEngine: makeEngine,
    seats: [{ seatId: "one", name: "Local human", type: "human" },
      { seatId: "two", name: "Opponent", type: "agent", timeoutMs: 1000, agent: {
        modelInfo: { model: "fixture", provider: "openai-compatible", strategyPrompt: "Private." },
        async decide(_observation, _signal, trace) {
          trace?.sent({ provider: "openai-compatible", model: "fixture", protocol: "rules", input: "private", parameters: {} })
          return { type: "fold" }
        },
      } }],
  })
  const stop = acknowledge(game)
  try {
    expect(game.startMatch()).toBe(true)
    const state = game.getState()
    const hand = state.table!.hand!
    expect(game.submitPlayer({ matchId: state.matchId, handId: hand.id, actionVersion: hand.actionVersion, seatId: "one" }, { type: "call" })).toBe(true)
    await until(() => game.getState().phase === "match-ended", "Play match end")
    expect(game.openInspector()).toBe(false)
    expect(game.inspectionHistory()).toEqual([])
    expect(game.inspectDecision(1)).toBeUndefined()
    expect(game.inspectStrategies("two")).toEqual([])
    expect(game.updateStrategy("two", "Change")).toBeUndefined()
  } finally { stop(); game.exit() }
})

test("a Codex seat can inspect CLI-provided fields while requested Full stays Public on disk", async () => {
  await withTemp(async directory => {
    const binary = join(directory, "cli")
    await writeFile(binary, `#!/usr/bin/env bun
      await Bun.stdin.text()
      console.log(JSON.stringify({type:"item.completed",item:{type:"reasoning",text:"CLI-supplied summary"}}))
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({action:"fold",to:null,reason:"Decision rationale"})}}))
      console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:121,output_tokens:37}}))
    `, { mode: 0o700 })
    const game = new GameController({ createEngine: makeEngine, maxHands: 1, actionDelayMs: 0, recording: { mode: "full", directory },
      seats: [{ seatId: "one", name: "Codex fixture", type: "agent", agent: new CodexAgent({ model: "codex-fixture", decisionRationale: true }, binary), timeoutMs: 2500 },
        { seatId: "two", name: "Second seat", type: "agent", agent: { async decide() { return { type: "fold" } } }, timeoutMs: 1000 }] })
    const stop = acknowledge(game)
    try {
      game.startMatch()
      await until(() => game.getState().phase === "match-ended", "Codex match end")
      expect(game.inspectDecision(1)).toMatchObject({ sent: { request: { provider: "codex", model: "codex-fixture", promptVersion: 1 } },
        finished: { response: { reasoningSummary: { text: "CLI-supplied summary" }, rationale: { text: "Decision rationale" } },
          usage: { promptTokens: 121, completionTokens: 37 } },
      })
      await game.flushRecording()
      const status = game.getState().recording!
      expect(status.mode).toBe("public")
      const saved = await readMatch(status.path!)
      expect(saved.complete).toBe(true)
      expect(JSON.stringify(saved)).not.toMatch(/CLI-supplied summary|Decision rationale|codex-fixture|decision-sent/)
    } finally { stop(); game.exit(); await game.flushRecording() }
  })
})

test("strategy text is sent verbatim, display is redacted, known credentials are refused, and restore keeps the original", async () => {
  await withTemp(async directory => {
    const inputs: Input[] = []
    const initial = "  Use the Bearer Momentum tactic.\nThen check the bet.  "
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(incoming) {
      const body = await incoming.json() as RequestBody
      inputs.push(JSON.parse(body.messages[1].content))
      return reply(inputs.at(-1)!.observation.history.length ? undefined : '{"action":"call"}')
    } })
    const model = { id: "fixture", name: "Fixture", model: "fixture-model", provider: "openai-compatible" as const,
      baseUrl: server.url.href, timeoutMs: 2000 }
    const config: GameConfig = { ...defaultConfig, models: [model],
      players: [{ id: "shared", name: "Shared", modelId: model.id, strategyPrompt: initial, decisionRationale: true }] }
    const selection = { mode: "spectator", firstPlayer: "shared", secondPlayer: "shared", maxHands: 2 } as const
    const setup = captureMatchSetup(config, selection)
    const seats = createMatchSeats(setup)
    const create = (players = seats) => new GameController({ seats: players, maxHands: 2, createEngine: makeEngine, traceSecrets: ["bet", secret],
      recording: { mode: "full", directory, seats: time => recordingSeats(setup, players, time) } })
    const game = create()
    const stop = acknowledge(game)
    try {
      const invalidSetup = captureMatchSetup({ ...config, players: [{ ...config.players[0], strategyPrompt: `The credential is ${secret}.` }] }, selection)
      expect(() => create(createMatchSeats(invalidSetup)).startMatch()).toThrow("Remove the authentication credential")
      expect(inputs).toEqual([])
      game.setViewportAvailable(false)
      expect(game.startMatch()).toBe(true)
      game.setViewportAvailable(true)
      expect(game.inspectStrategies("one")[0]).toMatchObject({ redacted: true, prompt: "  Use the Bearer [redacted] tactic.\nThen check the bet.  " })
      expect(() => game.updateStrategy("one", `Paste ${secret}`)).toThrow("Remove the authentication credential")
      expect(() => game.updateStrategy("one", "api key: bet")).toThrow("Remove the authentication credential")
      expect(game.inspectStrategies("one")).toHaveLength(1)
      expect(game.updateStrategy("one", "Use a value bet, then check.")?.version).toBe(2)
      expect(game.restoreStrategy("one", 1)).toMatchObject({ version: 3, redacted: true })
      expect(game.step()).toBe(true)
      await until(() => game.inspectDecision(1)?.finished, "strategy request")
      expect(inputs[0].strategyPrompt).toBe(initial)
      expect(game.inspectDecision(1)?.sent).toMatchObject({ redacted: true, request: { promptVersion: 3 } })
      expect(JSON.parse(game.inspectDecision(1)!.sent!.request.input).strategyPrompt).toContain("Bearer [redacted]")
      game.exit()
      await game.flushRecording()
      const stored = await readMatch(game.getState().recording!.path!)
      expect(stored.complete).toBe(true)
      expect(stored.metadata.config.seats[0].strategy?.redacted).toBe(true)
      expect(stored.records.filter(record => record.type === "strategy-updated").map(record => record.redacted)).toEqual([undefined, true])
      expect(JSON.stringify(stored)).not.toContain("Bearer Momentum")
    } finally { stop(); game.exit(); await game.flushRecording(); server.stop(true) }
  })
})

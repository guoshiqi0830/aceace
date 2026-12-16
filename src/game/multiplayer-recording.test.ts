import { expect, test } from "bun:test"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine, type Action, type ActionInput } from "../holdem/engine"
import { type PlayerAgent } from "./agent"
import { LocalBot } from "./bot"
import { GameController, type GameState, type SeatController } from "./controller"
import { readMatch } from "./match-reader"
import { OpenAICompatibleAgent } from "./openai-agent"
import { applyVisibleEvent } from "./presentation"
import type { RecordingMode } from "./recording-types"
import { matchReport } from "../analytics/match-report"
import { ReplayController } from "./replay"
import type { MatchRecord } from "./match-history"
import type { PlayerObservation, TableView } from "./views"

const ids = ["one", "two", "three", "four", "five", "six"]
const stacks = [15, 34, 80, 210, 210, 210]
const fixture: Card[] = [
  "Kd", "Qd", "Jd", "Td", "9d", "As", "Ks", "Qs", "Js", "Ts", "9s", "Ad",
  "6d", "2c", "3c", "4h", "7d", "8c", "8d", "Jc",
]
const deck = (front = fixture) => [...front, ...standardDeck().filter(card => !front.includes(card))]
const mockKey = "sk-cp4-smoketest-1234567"

const passive = (observation: PlayerObservation): Action => observation.toCall ? { type: "call" } : { type: "check" }
function replayAction(observation: PlayerObservation): Action {
  if (observation.handId === 1) {
    if (observation.seatId === "four") return { type: "raise", to: 100 }
    if (["five", "six"].includes(observation.seatId)) return { type: "fold" }
  }
  if (observation.handId === 2 && observation.street === "preflop") {
    const raise = observation.legalActions.find(option => "maxTo" in option)
    if (observation.seatId === "four" && raise && "maxTo" in raise) return { type: "raise", to: raise.maxTo }
    if (observation.seatId === "five" && observation.toCall > 0) return { type: "fold" }
  }
  return passive(observation)
}

function seat(seatId: string, agent: PlayerAgent): SeatController {
  return { seatId, name: `Arena ${seatId}`, avatarId: "diamond", accentColor: "jade", type: "agent", agent, timeoutMs: 3000 }
}
function game(root: string, mode: RecordingMode, seats: SeatController[], bank: number[], cap = 3, front?: Card[]) {
  return new GameController({
    createEngine: () => new HoldemEngine({ players: seats.map(({ seatId }, index) => ({ seatId, stack: bank[index] })), deck: deck(front), maxHands: cap }),
    seats, recording: { mode, directory: root }, actionDelayMs: 0, handDelayMs: 0,
  })
}
async function inDirectory<T>(run: (root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "aceace-cp4-"))
  try { return await run(root) }
  finally { await rm(root, { force: true, recursive: true }) }
}

async function settled(controller: GameController) {
  const done = Promise.withResolvers<GameState>()
  const batches: NonNullable<GameState["batch"]>[] = []
  const stop = controller.subscribe(state => {
    if (state.batch) {
      batches.push(state.batch)
      controller.completePresentation(state.batch)
    }
    if (state.phase === "match-ended") done.resolve(state)
  })
  const timer = setTimeout(() => done.reject(new Error("Match did not settle")), 3500)
  try {
    expect(controller.startMatch()).toBe(true)
    await done.promise
    await controller.flushRecording()
    return { batches, final: controller.getState() }
  } finally {
    clearTimeout(timer)
    stop()
    controller.exit()
    await controller.flushRecording()
  }
}

for (const count of [2, 3, 4, 5, 6]) {
  test(`${count} LocalBot seats save a valid V2 journal`, async () => {
    await inDirectory(async root => {
      const controller = game(root, count % 2 ? "full" : "public", ids.slice(0, count).map(id => seat(id, new LocalBot(() => 0.99))), Array(count).fill(200), 2)
      const { final } = await settled(controller)
      const saved = await readMatch(final.recording!.path!)
      expect(saved.issues).toEqual([])
      expect(saved.metadata.schemaVersion).toBe(2)
      expect(saved.metadata.config.seats.map(row => row.seatId)).toEqual(ids.slice(0, count))
      expect(saved.metadata.finalResult?.rankings).toEqual(final.result!.rankings)
    })
  })
}

test("seeded tables with unequal starting stacks round-trip through V2 and reproduce their final public state", async () => {
  for (const seed of [10, 11, 12, 13, 14, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39]) await inDirectory(async root => {
    let state = seed
    const random = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return state / 0x1_0000_0000
    }
    const blinds = seed < 30 ? { small: 5, big: 10 } : seed < 35 ? { small: 3, big: 7 } : { small: 500, big: 1000 }
    const scale = seed < 35 ? 1 : 1000
    const players = ids.slice(0, 2 + seed % 5).map(seatId => ({ seatId, stack: scale * (4 + Math.floor(random() * 75)) }))
    const seats = players.map(({ seatId }) => seat(seatId, { async decide(observation) {
      const choice = observation.legalActions[Math.floor(random() * observation.legalActions.length)]
      if (choice.type === "all-in") {
        const wager = observation.legalActions.find(option => "maxTo" in option)
        return wager ? { type: wager.type, to: wager.maxTo } : { type: "call" }
      }
      return "minTo" in choice ? { type: choice.type, to: choice.minTo } : { type: choice.type }
    } }))
    const controller = new GameController({
      createEngine: () => new HoldemEngine({ players, blinds, random, maxHands: 4 }), seats,
      actionDelayMs: 0, handDelayMs: 0, recording: { mode: seed % 2 ? "full" : "public", directory: root },
    })
    const { final, batches } = await settled(controller)
    const totalChips = players.reduce((sum, player) => sum + player.stack, 0)
    for (const { after } of batches) {
      const inPlay = after.hand?.result ? 0 : after.hand?.pot ?? 0
      expect(after.players.reduce((sum, player) => sum + player.stack, inPlay), `seed ${seed}`).toBe(totalChips)
    }
    expect(final.decisions.some(row => row.source === "fallback")).toBe(false)
    const saved = await readMatch(final.recording!.path!)
    expect(saved.issues, `seed ${seed}`).toEqual([])
    const replay = new ReplayController(saved)
    try {
      const total = replay.getState().total
      replay.seek(total)
      expect(replay.getState().table.players.map(({ seatId, stack, status }) => ({ seatId, stack, status })))
        .toEqual(final.table!.players.map(({ seatId, stack, status }) => ({ seatId, stack, status })))
      expect(replay.getState().table.matchResult?.rankings).toEqual(final.result!.rankings)
      const last = replay.getState().table
      replay.stepBackward()
      replay.stepForward()
      expect(replay.getState().table).toEqual(last)
    } finally { replay.dispose() }
  })
})

test("six-seat Public and Full replays match every live transition, including side pots and a switch to heads-up", async () => {
  let calls = 0
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    expect(request.headers.get("authorization")).toBe(`Bearer ${mockKey}`)
    calls++
    const body = await request.json() as { messages: { content: string }[] }
    const { observation } = JSON.parse(body.messages[1].content) as { observation: PlayerObservation }
    const action = replayAction(observation)
    const content = observation.handId === 1 && observation.seatId === "five" ? "not an action"
      : JSON.stringify({ action: action.type, ...("to" in action ? { to: action.to } : {}), reason: `Fixture rationale with ${mockKey}` })
    return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
  } })
  try {
    for (const mode of ["public", "full"] as const) {
      await inDirectory(async root => {
        const seats = ids.map(id => seat(id, new OpenAICompatibleAgent({
          baseUrl: server.url.origin, model: "cp4-fixture", strategyPrompt: "Fixture strategy", decisionRationale: true,
        }, mockKey)))
        const { batches, final } = await settled(game(root, mode, seats, stacks))
        const path = final.recording!.path!
        const records = await readMatch(path)
        expect(records.issues).toEqual([])
        expect(batches.at(-1)!.after.matchResult?.rankings).toEqual(records.metadata.finalResult?.rankings!)
        expect(batches.filter(batch => batch.events.some(event => event.type === "hand-started"))
          .map(batch => batch.after.hand!.positions!.participatingSeats.length)).toEqual([6, 3, 2])
        const report = matchReport(records)!
        expect(report.players.map(p => p.hands).sort()).toEqual([1, 1, 1, 2, 3, 3])
        expect(report.players.reduce((sum, p) => sum + p.net, 0)).toBe(0)
        expect(report.fallbacks).toBe(1)
        for (const player of report.players) {
          expect(player.bb100).toBe(player.net / 10 * 100 / player.hands)
          const showdowns = records.records.filter(row => row.type === "hand-settled"
            && row.result.reason === "showdown" && row.result.hands.some(h => h.seatId === player.seatId))
          const wins = showdowns.filter(row => row.type === "hand-settled"
            && row.result.pots!.some(pot => pot.winners.includes(player.seatId)))
          expect(player.wsd).toBe(showdowns.length ? wins.length / showdowns.length : null)
        }
        const full = mode === "full"
        const journal = await readFile(join(path, "events.jsonl"), "utf8")
        for (const file of [journal, await readFile(join(path, "metadata.json"), "utf8")]) {
          expect(file).not.toContain(mockKey)
          expect(file).not.toContain("Authorization")
          if (!full) expect(file).not.toMatch(/Fixture strategy|decision-sent|reasoningSummary|promptVersion/)
        }
        const firstDeal = records.records.find(row => row.type === "hole-cards-dealt")!
        expect(firstDeal.hands.every(row => row.cards.every(card => full ? card !== null : card === null))).toBe(true)
        if (full) expect(journal).toContain("[redacted]")
        const play = new ReplayController(records, 0)
        const callCount = calls
        const positions: TableView[] = []
        const finish = Promise.withResolvers<void>()
        let autoplay = false
        const track = play.subscribe(state => {
          if (!autoplay) return
          if (state.batch) play.completePresentation(state.batch)
          if (state.position === state.total) finish.resolve()
        })
        try {
          expect(play.getState().total).toBe(batches.length)
          expect(play.inspectionHistory()).toEqual([])
          for (const [index, live] of batches.entries()) {
            play.stepForward()
            const replayed = play.getState()
            const recordedBatch = replayed.batch!
            let actual = recordedBatch.before
            let expected = live.before
            for (const [eventIndex, event] of recordedBatch.events.entries()) {
              actual = applyVisibleEvent(actual, event)
              expected = applyVisibleEvent(expected, live.events[eventIndex])
              expect(actual).toEqual(expected)
            }
            expect(actual).toEqual(live.after)
            expect(replayed.table).toEqual(live.after)
            play.completePresentation(recordedBatch)
            positions.push(replayed.table)
            if (index === 0) {
              expect(play.inspectionHistory()).toEqual([])
              play.toggleOmniscient()
              expect(play.getState().table.players.every(row => row.cards.every(card => full ? card !== null : card === null))).toBe(true)
              expect(play.getState().table.hand?.board).toEqual([])
              if (full) play.toggleOmniscient()
            }
          }
          for (let index = batches.length - 1; index >= 0; index--) {
            play.seek(index + 1)
            expect(play.getState().table).toEqual(positions[index])
          }
          play.seek(3)
          const fallback = play.getState().decisions.find(row => row.source === "fallback")
          expect(fallback?.seatId).toBe("five")
          expect(fallback?.usage?.totalTokens).toBe(full ? 12 : undefined)
          play.restart()
          autoplay = true
          play.play()
          await finish.promise
          expect(play.getState().table).toEqual(positions.at(-1)!)
          expect(calls).toBe(callCount)
        } finally { track(); play.dispose() }
        const deliver = process.env.ACEACE_CP4_SAMPLES
        if (deliver) {
          await mkdir(deliver, { recursive: true, mode: 0o700 })
          await cp(path, join(deliver, records.metadata.matchId), { recursive: true })
        }
        if (!full) {
          const wrongWinner = structuredClone(records.records)
          const at = wrongWinner.findIndex(row => row.type === "hand-settled")
          const settled = wrongWinner[at]!
          if (settled.type !== "hand-settled") throw Error("Missing settlement")
          Object.assign(settled.result.pots![0], { winners: ["five"], awards: [{ seatId: "five", amount: settled.result.pots![0].amount }] })
          await writeFile(join(path, "events.jsonl"), lines(wrongWinner))
          const invalid = await readMatch(path)
          expect(invalid.records).toEqual(records.records.slice(0, at))
          expect(invalid.issues[0]).toContain("Inconsistent hand-settled")
        }
      })
    }
  } finally { server.stop(true) }
})

test("untouched Phase 8 V1 Public and Full journals replay with the old seats and strategies", async () => {
  for (const id of ["42f7db64-3f29-4cca-91cf-d72d6545aaa5", "c12d2287-4f4a-4651-8385-acee1fbc6079"]) {
    const saved = await readMatch(join(import.meta.dir, "fixtures", "v1", id))
    expect(saved.complete).toBe(true)
    expect(saved.metadata.schemaVersion).toBe(1)
    expect(saved.metadata.config.seats.map(row => row.avatarId)).toEqual([undefined, undefined])
    const play = new ReplayController(saved)
    try {
      expect(play.getState().total).toBe(21)
      play.seek(21)
      expect(play.getState().table.players.map(row => row.stack)).toEqual([1010, 990])
      if (saved.metadata.recordingMode === "full") expect(play.inspectStrategies("one")[0]?.version).toBe(1)
      else expect(play.inspectionHistory()).toEqual([])
    } finally { play.dispose() }
  }
})

const lines = (records: readonly MatchRecord[]) => records.map(record => JSON.stringify(record)).join("\n") + "\n"

test("V2 checks recorded call amounts against the wager, affordable stack and short big blind", async () => {
  const scenarios = [
    { bank: [100, 100, 100], expected: [10, 5, 0], foldFirst: false },
    { bank: [7, 100, 100], expected: [7, 5, 0], foldFirst: false },
    { bank: [100, 100, 7], expected: [10, 2], foldFirst: true },
  ]
  for (const { bank, expected, foldFirst } of scenarios) await inDirectory(async root => {
    const seats = ids.slice(0, 3).map(id => seat(id, { async decide(observation) {
      return foldFirst && id === "one" ? { type: "fold" } : passive(observation)
    } }))
    const { final } = await settled(game(root, "public", seats, bank, 1))
    const path = final.recording!.path!
    const original = await readMatch(path)
    expect(original.complete).toBe(true)
    const turns = original.records.flatMap((row, index) => row.type === "acting-seat-changed" ? [{ row, index }] : []).slice(0, expected.length)
    expect(turns.map(({ row }) => row.callAmount)).toEqual(expected)
    for (const { row, index } of turns) {
      const records = [...original.records]
      records[index] = { ...row, callAmount: row.callAmount! === 0 ? 1 : row.callAmount! - 1 }
      await writeFile(join(path, "events.jsonl"), lines(records))
      const opened = await readMatch(path)
      expect(opened.issues[0]).toContain("Inconsistent acting-seat-changed")
      expect(opened.records).toEqual(original.records.slice(0, index))
    }
  })
})

test("a credential matching a schema token or a seat identity cannot corrupt a Full journal", async () => {
  for (const secret of ["name", "call", "diamond", "one", "private-seat-identity"]) await inDirectory(async root => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${secret}`)
      const body = await request.json() as { messages: { content: string }[] }
      const { observation } = JSON.parse(body.messages[1].content) as { observation: PlayerObservation }
      return Response.json({ choices: [{ message: {
        content: JSON.stringify({ action: passive(observation).type, reason: `Bearer ${secret}` }),
      } }] })
    } })
    try {
      const first = secret === "private-seat-identity" ? secret : "one"
      const agent = () => new OpenAICompatibleAgent({
        baseUrl: server.url.origin, model: "fixture", strategyPrompt: "Fixture strategy", decisionRationale: true,
        requestOptions: { thinking: { type: "disabled" }, custom: { description: secret, type: secret } },
      }, secret)
      const seats = [{ ...seat(first, agent()), name: secret }, seat("two", agent()), seat("three", agent())]
      const { final } = await settled(game(root, "full", seats, [100, 100, 100], 2))
      const path = final.recording!.path!
      const original = await readMatch(path)
      expect(original.issues).toEqual([])
      const [opening] = original.metadata.config.seats
      expect(opening.avatarId).toBe("diamond")
      expect(opening.name).toBe("[redacted]")
      if (first === secret) expect(opening.seatId).not.toBe(secret)
      const decisions = original.records.filter(record => record.type === "decision-sent")
      expect(decisions[0].redacted).toBe(true)
      expect(decisions[0].request.parameters).toMatchObject({
        thinking: { type: "disabled" }, custom: { description: "[redacted]", type: "[redacted]" },
      })
      const input = JSON.parse(decisions[0].request.input)
      expect(input.observation.seatId).toBe(opening.seatId)
      expect(input.observation.legalActions.some((action: { type: string }) => action.type === "call")).toBe(true)
      const journal = await readFile(join(path, "events.jsonl"), "utf8")
      expect(journal).not.toContain(`Bearer ${secret}`)
      expect(journal).not.toContain('"authorization"')
      if (first === secret) expect(journal).not.toContain(JSON.stringify(secret))
      const replay = new ReplayController(original)
      try {
        replay.seek(replay.getState().total)
        expect(replay.getState().table.players.map(player => player.stack)).toEqual(final.table!.players.map(player => player.stack))
      } finally { replay.dispose() }
    } finally { server.stop(true) }
  })
})

test("V2 rejects forged pots, cards, odd chips, rankings and eliminated seats while preserving each valid prefix", async () => {
  await inDirectory(async root => {
    const oddDeck: Card[] = [
      "6h", "6c", "6d", "Kh", "6s", "7h", "Kc", "Qc", "Qh", "7s",
      "Ac", "2d", "3d", "4h", "Ad", "5s", "Ah", "9c",
    ]
    const seats = ids.slice(0, 5).map(id => seat(id, { async decide(observation) {
      if (observation.handId === 1 && id === "four") return { type: "raise", to: 22 }
      return passive(observation)
    } }))
    const { final } = await settled(game(root, "public", seats, [11, 11, 22, 22, 22], 2, oddDeck))
    const path = final.recording!.path!
    const journal = join(path, "events.jsonl")
    const original = await readMatch(path)
    expect(original.complete).toBe(true)
    async function tamper(type: MatchRecord["type"], edit: (row: Record<string, any>) => void, handId?: number) {
      const records = structuredClone(original.records)
      const index = records.findIndex(row => row.type === type && (handId === undefined || "handId" in row && row.handId === handId))
      expect(index >= 0).toBe(true)
      edit(records[index])
      await writeFile(journal, lines(records))
      const opened = await readMatch(path)
      expect(opened.complete).toBe(false)
      expect(opened.records).toEqual(original.records.slice(0, index))
    }
    await tamper("hand-settled", row => { row.result.pots[0].amount++ }, 1)
    await tamper("hand-settled", row => { row.result.pots[1].eligibleSeats.push("one") }, 1)
    await tamper("hand-settled", row => { row.result.hands[0].value.category = "straight-flush" }, 1)
    await tamper("hand-settled", row => {
      row.result.pots[0].awards[0].amount++
      row.result.pots[0].awards[1].amount--
    }, 1)
    await tamper("match-ended", row => { row.result.rankings[0].rank = 2 })
    await tamper("hand-started", row => { row.participatingSeats.push("five") }, 2)
    await tamper("hole-cards-dealt", row => { row.hands[0].cards[0] = "As" }, 1)
    await tamper("hand-settled", row => { row.result.pots[0].request = "private" }, 1)
    await writeFile(journal, lines(original.records) + '{"type":')
    const incomplete = await readMatch(path)
    expect(incomplete.issues).toContain("Unterminated JSONL tail")
    expect(incomplete.records).toEqual(original.records)
  })
})

test("multiplayer Off, Codex downgrade, abandonment, interruption and disk failure keep their boundaries", async () => {
  const seats = (codex = false) => ids.slice(0, 3).map((id, i) => seat(id, {
    ...(codex && i === 2 ? { modelInfo: { provider: "codex", model: "local-cli", strategyPrompt: "Private fixture" } } : {}),
    async decide(observation) { return passive(observation) },
  }))
  await inDirectory(async root => {
    const bank = [200, 200, 200]
    await settled(game(root, "off", seats(), bank, 1))
    expect(await readdir(root)).toEqual([])
    const downgrade = await settled(game(root, "full", seats(true), bank, 1))
    expect(downgrade.final.recording?.mode).toBe("public")
    const projected = await readMatch(downgrade.final.recording!.path!)
    expect(projected.complete).toBe(true)
    expect(projected.records.some(row => row.type === "decision-requested")).toBe(false)
    for (const status of ["abandoned", "interrupted"] as const) {
      const controller = game(root, "public", seats(), bank)
      controller.setViewportAvailable(false)
      controller.startMatch()
      if (status === "abandoned") controller.exit()
      else controller.interrupt()
      await controller.flushRecording()
      const match = await readMatch(controller.getState().recording!.path!)
      expect(match.status).toBe(status)
      expect(match.metadata.finalResult).toMatchObject({ kind: status, pot: 15 })
      expect(match.metadata.finalResult?.rankings).toBeUndefined()
    }
    const blocked = join(root, "bad-path")
    await writeFile(blocked, "fixture")
    const final = (await settled(game(blocked, "public", seats(), bank, 1))).final
    expect(final).toMatchObject({ phase: "match-ended", completedHands: 1, recording: { status: "error" } })
  })
})

test("recording keeps the human match identity after elimination and continued observation", async () => {
  await inDirectory(async root => {
    const seats: SeatController[] = [{ name: "River Pilot", seatId: "one", type: "human" }, ...ids.slice(1, 3).map(id => seat(id, {
      async decide(observation) {
        return id === "three" && observation.handId === 1 && observation.street === "flop" ? { type: "fold" } : passive(observation)
      },
    }))]
    const controller = game(root, "public", seats, [7, 150, 150], 2, ["As", "Ks", "Qs", "Ad", "Kd", "Qd", "6d", "2c", "3h", "4s", "7d", "8c", "9d", "Jc"])
    const finish = Promise.withResolvers<void>()
    const stop = controller.subscribe(state => {
      if (state.batch) controller.completePresentation(state.batch)
      if (state.phase === "human-eliminated") queueMicrotask(() => { controller.continueWatching(); controller.resume() })
      if (state.phase === "match-ended") finish.resolve()
    })
    try {
      controller.startMatch()
      const { table, matchId } = controller.getState()
      expect(controller.submitPlayer({ matchId, seatId: "one", handId: 1, actionVersion: table!.hand!.actionVersion }, { type: "call" } as ActionInput)).toBe(true)
      await finish.promise
      await controller.flushRecording()
      const saved = await readMatch(controller.getState().recording!.path!)
      expect(saved.metadata.config.mode).toBe("human")
      expect(saved.complete).toBe(true)
      expect(saved.records.filter(row => row.type === "hand-started").map(row => row.participatingSeats)).toEqual([ids.slice(0, 3), ids.slice(1, 3)])
    } finally { stop(); controller.exit(); await controller.flushRecording() }
  })
})

test("custom lobby stakes survive recording and replay", async () => {
  await inDirectory(async root => {
    const seats = ids.slice(0, 3).map(id => seat(id, new LocalBot(() => 0.99)))
    const players = seats.map(({ seatId }) => ({ seatId, stack: 2500 }))
    const blinds = { small: 10, big: 25 }
    const { final } = await settled(new GameController({
      createEngine: () => new HoldemEngine({ players, blinds, deck: deck(), maxHands: 2 }),
      seats, recording: { mode: "public", directory: root }, actionDelayMs: 0, handDelayMs: 0,
    }))
    const saved = await readMatch(final.recording!.path!)
    expect(saved.issues).toEqual([])
    expect(saved.metadata.config.startingStacks).toEqual(players)
    const replay = new ReplayController(saved)
    try {
      expect(replay.getState().table.blinds).toEqual(blinds)
      replay.seek(replay.getState().total)
      expect(replay.getState().table.matchResult?.rankings).toEqual(final.result!.rankings)
    } finally { replay.dispose() }
  })
})

test("V2 rejects calls relabelled as raises or opening bets, even against a short blind", async () => {
  for (const bigBlindStack of [100, 7]) await inDirectory(async root => {
    const seats = ids.slice(0, 3).map(id => seat(id, { async decide(view) { return passive(view) } }))
    const { final } = await settled(game(root, "public", seats, [100, 100, bigBlindStack], 1))
    const path = final.recording!.path!
    const original = await readMatch(path)
    expect(original.complete).toBe(true)
    const index = original.records.findIndex(row => row.type === "action-taken")
    const call = original.records[index]
    if (call.type !== "action-taken") throw new Error("Missing call")
    expect(call.action.type).toBe("call")
    expect(call.streetContribution).toBe(10)
    for (const type of ["raise", "bet"] as const) {
      const records = [...original.records]
      records[index] = { ...call, action: { type, to: call.streetContribution } }
      await writeFile(join(path, "events.jsonl"), lines(records))
      const opened = await readMatch(path)
      expect(opened.complete).toBe(false)
      expect(opened.issues[0]).toContain("Inconsistent action-taken")
      expect(opened.records).toEqual(original.records.slice(0, index))
    }
  })
})

test("V2 distinguishes a preflop raise from a postflop opening bet", async () => {
  await inDirectory(async root => {
    const seats = ids.slice(0, 3).map(id => seat(id, { async decide(view) {
      const wager = view.legalActions.find(action => "minTo" in action)
      if (wager && (view.street === "preflop" && id === "one" || view.street === "flop" && wager.type === "bet")) {
        return { type: wager.type, to: wager.minTo }
      }
      return passive(view)
    } }))
    const { final } = await settled(game(root, "public", seats, [200, 200, 200], 1))
    const path = final.recording!.path!
    const original = await readMatch(path)
    expect(original.complete).toBe(true)
    for (const type of ["raise", "bet"] as const) {
      const index = original.records.findIndex(row => row.type === "action-taken" && row.action.type === type)
      const row = original.records[index]
      if (row?.type !== "action-taken" || !("to" in row.action)) throw new Error(`Missing ${type}`)
      const records = [...original.records]
      records[index] = { ...row, action: { type: type === "raise" ? "bet" : "raise", to: row.action.to } }
      await writeFile(join(path, "events.jsonl"), lines(records))
      const opened = await readMatch(path)
      expect(opened.issues[0]).toContain("Inconsistent action-taken")
      expect(opened.records).toHaveLength(index)
    }
  })
})

test("V2 stops before repeated, skipped or out-of-order actors and premature street changes", async () => {
  await inDirectory(async root => {
    const seats = ids.slice(0, 3).map(id => seat(id, { async decide(view) { return passive(view) } }))
    const { final } = await settled(game(root, "public", seats, [100, 100, 100], 1))
    const path = final.recording!.path!
    const original = await readMatch(path)
    expect(original.complete).toBe(true)
    const turns = original.records.flatMap((row, index) => row.type === "acting-seat-changed" ? [{ index, row }] : [])
    expect(turns.slice(3, 6).map(({ row }) => row.seatId)).toEqual(["two", "three", "one"])
    for (const [turn, seatId] of [[0, "three"], [3, "three"], [4, "two"], [4, "one"]] as const) {
      const { index, row } = turns[turn]
      const records = [...original.records]
      records[index] = { ...row, seatId }
      const action = records[index + 1]
      if (action.type !== "action-taken") throw new Error("Expected public action")
      records[index + 1] = { ...action, seatId }
      await writeFile(join(path, "events.jsonl"), lines(records))
      const opened = await readMatch(path)
      expect(opened.complete).toBe(false)
      expect(opened.issues[0]).toContain("Inconsistent acting-seat-changed")
      expect(opened.records).toEqual(original.records.slice(0, index))
    }
    const records = [...original.records]
    records.splice(turns[5].index, 2)
    await writeFile(join(path, "events.jsonl"), lines(records))
    expect((await readMatch(path)).issues[0]).toContain("Inconsistent board-revealed")
  })
})

test("V2 enforces full raises and reopens after cumulative short all-ins", async () => {
  // Four opens to 20, dealer shoves 25, SB calls or shoves 30, BB calls.
  for (const small of [100, 30]) await inDirectory(async root => {
    const seats = ids.slice(0, 4).map(id => seat(id, { async decide(view) {
      if (view.street === "preflop") {
        const wager = view.legalActions.find(a => a.type === "raise")
        if (wager && "minTo" in wager && (id === "four" || id === "one" || id === "two" && small === 30))
          return { type: "raise", to: wager.minTo }
      }
      return passive(view)
    } }))
    const { final } = await settled(game(root, "public", seats, [25, small, 100, 100], 1))
    const path = final.recording!.path!
    const original = await readMatch(path)
    expect(original.complete).toBe(true)
    const turns = original.records.filter(r => r.type === "action-taken" && r.seatId === "four")
    for (const [i, to] of [11, 35].entries()) {
      const row = turns[i]
      if (row.type !== "action-taken") throw new Error("Missing turn")
      expect(row.action.type).toBe(i === 0 || small === 30 ? "raise" : "call")
      if (i && small === 30) {
        expect(row.action).toEqual({ type: "raise", to: 40 })
        continue
      }
      const index = original.records.indexOf(row)
      const delta = to - row.streetContribution
      const records = [...original.records]
      records[index] = { ...row, action: { type: "raise", to }, amount: row.amount + delta,
        streetContribution: to, stack: row.stack - delta, pot: row.pot + delta }
      await writeFile(join(path, "events.jsonl"), lines(records))
      const opened = await readMatch(path)
      expect(opened.records).toHaveLength(index)
      expect(opened.issues[0]).toContain("Inconsistent action-taken")
    }
  })
})

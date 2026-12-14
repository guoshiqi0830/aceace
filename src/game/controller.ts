import type { Action, ActionInput, HoldemEngine, MatchResult, SeatId, Submission, Transition } from "../holdem/engine"
import { AgentError, isTimeoutMs, readTokenUsage, type AgentDecision, type DecisionFailure, type PlayerAgent, type ProviderIssue, type TokenUsage } from "./agent"
import { MatchHistory } from "./match-history"
import { MatchRecorder, type RecordingOptions } from "./match-recorder"
import { CodexAgent } from "./codex-agent"
import type { RecordingStatus } from "./recording-types"
import { RecordRedactor, type DecisionTraceSink, type RecordedReply, type StrategyVersion } from "./trace"
import type { PlayerIdentity } from "../player-identity"
import type { MemorySettings } from "./memory-settings"
import { observePlayer, projectEvents, projectTable, type PlayerObservation, type TableView, type Viewpoint, type VisibleGameEvent } from "./views"

export type GamePhase = "ready" | "presenting" | "player" | "agent" | "settling" | "between-hands" | "human-eliminated" | "match-ended" | "exited"
export type Playback = "manual" | "playing" | "paused" | "stepping"
export type EndReason = MatchResult["reason"]

export interface TurnIdentity extends Omit<Submission, "action"> {
  readonly matchId: number
}

export interface BatchIdentity {
  readonly matchId: number
  readonly batchId: number
}

export interface PresentationBatch extends BatchIdentity {
  readonly before: TableView
  readonly after: TableView
  readonly events: readonly VisibleGameEvent[]
}

export interface SeatLabel extends PlayerIdentity {
  readonly seatId: SeatId
  readonly name: string
  readonly type: "human" | "agent"
  readonly modelId?: string
  readonly memoryEnabled?: boolean
}

export type SeatController = Pick<SeatLabel, "seatId" | "name" | "avatarId" | "accentColor"> & (
  | { readonly type: "human" }
  | { readonly type: "agent"; readonly agent: PlayerAgent; readonly timeoutMs: number; readonly modelId?: string; readonly memory?: MemorySettings }
)

type AgentSeat = Extract<SeatController, { type: "agent" }>

export interface DecisionRecord extends TurnIdentity {
  readonly source: "human" | "agent" | "fallback"
  readonly action: Action | null
  readonly requestId?: number
  readonly modelId?: string
  readonly elapsedMs?: number
  readonly rememberedHands?: number
  readonly failure?: DecisionFailure
  readonly usage?: TokenUsage
}

export interface GameState {
  readonly matchId: number
  readonly phase: GamePhase
  readonly table: TableView | null
  readonly batch: PresentationBatch | null
  readonly viewpoint: Viewpoint
  readonly seats: readonly SeatLabel[]
  readonly playback: Playback
  readonly thinking: boolean
  readonly confirmLobby: boolean
  readonly completedHands: number
  readonly maxHands: number | null
  readonly endReason: EndReason | null
  readonly result: MatchResult | null
  readonly decisions: readonly DecisionRecord[]
  readonly recording?: RecordingStatus
}

export interface GameClock {
  now(): number
  after(milliseconds: number, callback: () => void): () => void
}

export interface DecisionWait {
  readonly requestId: number
  readonly seatId: SeatId
  readonly elapsedMs: number
  readonly timeoutMs: number
}

interface GameOptions {
  readonly createEngine: () => HoldemEngine
  readonly seats: readonly SeatController[]
  readonly maxHands?: number | null
  readonly clock?: GameClock
  readonly actionDelayMs?: number
  readonly handDelayMs?: number
  readonly recording?: RecordingOptions
  readonly traceSecrets?: readonly string[]
}

interface PendingDecision {
  readonly id: number
  readonly turn: TurnIdentity
  readonly seat: AgentSeat
  readonly abort: AbortController
  readonly started: number
  readonly rememberedHands?: number
  readonly strategy?: StrategyVersion
  response?: RecordedReply
  clearDeadline: () => void
}

const realClock: GameClock = {
  now: () => performance.now(),
  after: (milliseconds, callback) => {
    const timer = setTimeout(callback, milliseconds)
    return () => clearTimeout(timer)
  },
}

function identifyTurn(table: TableView, matchId: number): TurnIdentity | null {
  const { hand } = table
  if (!hand || hand.actingSeat === null) return null
  return { matchId, handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat }
}

function sameTurn(left: TurnIdentity, right: TurnIdentity | null): boolean {
  return right !== null && left.matchId === right.matchId && left.handId === right.handId
    && left.actionVersion === right.actionVersion && left.seatId === right.seatId
}

function candidateAction(decision?: AgentDecision): Action | null {
  switch (decision?.type) {
    case "fold":
    case "check":
    case "call":
      return { type: decision.type }
    case "bet":
    case "raise":
      return Number.isFinite(decision.to) ? { type: decision.type, to: decision.to } : null
    default: return null
  }
}

let lastMatchId = 0

export class GameController {
  readonly #listeners = new Set<(state: GameState) => void>()
  readonly #clock: GameClock
  #state: GameState
  #engine: HoldemEngine | null = null
  #history: MatchHistory | null = null
  #redactor = new RecordRedactor()
  #recorder?: MatchRecorder
  #pending: PendingDecision | null = null
  #scheduled: { matchId: number; cancel: () => void } | null = null
  #batchId = 0
  #requestId = 0
  #viewportAvailable = true
  readonly #initialViewpoint: Viewpoint
  readonly #seats: readonly SeatController[]

  constructor(private readonly options: GameOptions) {
    this.#seats = options.seats.map(seat => seat.type === "human" ? { ...seat } : { ...seat, memory: seat.memory && { ...seat.memory } })
    const humans = this.#seats.filter(({ type }) => type === "human")
    const ids = this.#seats.map(({ seatId }) => seatId)
    if (ids.length < 2 || ids.length > 6 || ids.some(id => !id.trim()) || new Set(ids).size !== ids.length || humans.length > 1) {
      throw new Error("Configure two to six distinct seats with at most one human")
    }
    const maxHands = options.maxHands ?? null
    if (maxHands !== null && (!Number.isSafeInteger(maxHands) || maxHands < 1)) throw new RangeError("Invalid maximum hands")
    const agents = this.#seats.filter(seat => seat.type === "agent")
    if (new Set(agents.map(seat => seat.agent)).size !== agents.length) throw new Error("Create a separate agent for each seat")
    if (agents.some(seat => !isTimeoutMs(seat.timeoutMs))) throw new RangeError("Invalid agent timeout")
    this.#clock = options.clock ?? realClock
    this.#initialViewpoint = humans.length ? { kind: "player", seatId: humans[0].seatId } : { kind: "spectator" }
    this.#state = {
      matchId: 0, phase: "ready", table: null, batch: null,
      viewpoint: this.#initialViewpoint,
      seats: this.#seats.map(seat => ({ seatId: seat.seatId, name: seat.name, type: seat.type,
        avatarId: seat.avatarId, accentColor: seat.accentColor,
        ...(seat.type === "agent" ? { modelId: seat.modelId, memoryEnabled: seat.memory?.enabled } : {}),
      })),
      playback: humans.length ? "manual" : "playing", thinking: false, confirmLobby: false,
      completedHands: 0, maxHands, endReason: null, result: null, decisions: [],
    }
  }

  getState(): GameState {
    return structuredClone(this.#state)
  }

  getMatchHistory() {
    // Trusted export for internal diagnostics. Player-facing inspection uses the gated queries below.
    return this.#history?.snapshot() ?? null
  }

  canInspect(): boolean {
    const { table, viewpoint, confirmLobby } = this.#state
    return table !== null && viewpoint.kind === "spectator" && !confirmLobby
  }

  openInspector(): boolean {
    if (!this.canInspect()) return false
    this.pause()
    return true
  }

  inspectionHistory(seatId?: SeatId) {
    return this.canInspect() ? this.#history?.decisions(seatId) ?? [] : []
  }

  inspectDecision(requestId: number) {
    return this.canInspect() ? this.#history?.decision(requestId) : undefined
  }

  inspectStrategies(seatId: SeatId) {
    return this.canInspect() ? this.#history?.strategies(seatId) ?? [] : []
  }

  canEditStrategy(seatId: SeatId): boolean {
    return this.canInspect() && this.#state.playback === "paused" && !this.#state.endReason
      && this.#pending === null && this.#history?.strategy(seatId) !== undefined
      && this.#state.table?.players.some(player => player.seatId === seatId && player.status !== "eliminated") === true
  }

  updateStrategy(seatId: SeatId, prompt: string): StrategyVersion | undefined {
    if (!this.canEditStrategy(seatId)) return
    this.#redactor.validateStrategy(prompt)
    const seat = this.#seats.find(entry => entry.seatId === seatId)
    if (seat?.type === "agent") seat.agent.validateStrategy?.(prompt)
    const hand = this.#state.table?.hand
    const effectiveFrom = hand?.actingSeat === seatId ? { handId: hand.id, actionVersion: hand.actionVersion } : undefined
    const strategy = this.#history?.updateStrategy(seatId, prompt, effectiveFrom)
    return strategy && structuredClone(this.#redactor.strategy(strategy))
  }

  restoreStrategy(seatId: SeatId, version: number): StrategyVersion | undefined {
    if (!this.canEditStrategy(seatId)) return
    const source = this.#history?.strategy(seatId, version)
    if (source) return this.updateStrategy(seatId, source.prompt)
  }

  async flushRecording() {
    await this.#recorder?.flush()
  }

  getDecisionWait(): DecisionWait | null {
    const request = this.#pending
    if (!request) return null
    const { timeoutMs, seatId } = request.seat
    const elapsedMs = Math.min(timeoutMs, Math.max(0, this.#clock.now() - request.started))
    return { seatId, requestId: request.id, elapsedMs, timeoutMs }
  }

  subscribe(listener: (state: GameState) => void): () => void {
    this.#listeners.add(listener)
    listener(this.getState())
    return () => this.#listeners.delete(listener)
  }

  startMatch(): boolean {
    if (this.#state.phase !== "ready") return false
    const redactor = new RecordRedactor([...(this.options.traceSecrets ?? []), ...(this.options.recording?.secrets ?? [])])
    for (const seat of this.#seats) if (seat.type === "agent") seat.agent.protectTrace?.(secret => redactor.add(secret))
    for (const seat of this.#seats) {
      if (seat.type === "agent") redactor.validateStrategy(seat.agent.modelInfo?.strategyPrompt ?? "")
    }
    const engine = this.options.createEngine()
    const initial = engine.getSnapshot()
    redactor.bindSeats(initial.players.map(seat => seat.seatId))
    if (initial.players.length !== this.#seats.length || !initial.players.every(({ seatId }) => this.#seats.some((seat) => seat.seatId === seatId))) {
      throw new Error("Configured seats must match engine seats")
    }
    if (this.options.maxHands !== undefined && engine.maxHands !== this.options.maxHands) engine.setHandLimit(this.options.maxHands)
    const first = engine.startHand()
    if (!first.ok) return false
    this.#engine = engine
    this.#state = {
      ...this.#state, matchId: ++lastMatchId, completedHands: 0, endReason: null, result: null, decisions: [], recording: undefined,
      viewpoint: this.#initialViewpoint, maxHands: engine.maxHands,
      seats: initial.players.map(player => this.#state.seats.find(seat => seat.seatId === player.seatId)!),
      playback: this.#initialViewpoint.kind === "player" ? "manual" : this.#viewportAvailable ? "playing" : "paused",
    }
    this.#redactor = redactor
    this.#history = new MatchHistory(initial, this.#state.seats, this.#state.maxHands, strategy => redactor.strategy(strategy))
    for (const seat of this.#seats) {
      const model = seat.type === "agent" ? seat.agent.modelInfo : undefined
      if (model) this.#history.startStrategy(seat.seatId, model.strategyPrompt ?? "")
    }
    this.#startRecording(this.#history)
    return this.#publishTransition(first, projectTable(initial, this.#state.viewpoint, [], true))
  }

  nextHand(): boolean {
    if (this.#state.playback !== "manual" || this.#state.confirmLobby) return false
    return this.#startNextHand()
  }

  submitPlayer(turn: TurnIdentity, action: ActionInput): boolean {
    const { phase, table, matchId, viewpoint, confirmLobby } = this.#state
    if (phase !== "player" || confirmLobby || !table || !this.#engine || viewpoint.kind !== "player"
      || turn.seatId !== viewpoint.seatId || !sameTurn(turn, identifyTurn(table, matchId))) return false
    return this.#publishTransition(this.#engine.submit({ ...turn, action }), table, { ...turn, source: "human" })
  }

  completePresentation(identity: BatchIdentity): boolean {
    const { batch, table, matchId, viewpoint, playback, endReason } = this.#state
    if (!batch || !table || identity.matchId !== matchId || identity.batchId !== batch.batchId) return false
    const turn = identifyTurn(table, matchId)
    const humanEliminated = viewpoint.kind === "player"
      && table.players.some(player => player.seatId === viewpoint.seatId && player.status === "eliminated")
    const phase = endReason !== null ? "match-ended" : humanEliminated ? "human-eliminated" : !turn ? "between-hands"
      : viewpoint.kind === "player" && turn.seatId === viewpoint.seatId ? "player" : "agent"
    this.#publish({ ...this.#state, phase, batch: null, playback: playback === "stepping" ? "paused" : playback })
    this.#queueProgress()
    return true
  }

  continueWatching(): boolean {
    const { phase, table, confirmLobby } = this.#state
    if (phase !== "human-eliminated" || !table || !this.#engine || confirmLobby) return false
    const viewpoint = { kind: "spectator" } as const
    this.#publish({ ...this.#state, phase: "between-hands", viewpoint, playback: "paused",
      table: projectTable(this.#engine.getSnapshot(), viewpoint, table.history, true) })
    return true
  }

  endAfterElimination(): boolean {
    if (this.#state.phase !== "human-eliminated") return false
    this.leaveMatch()
    return true
  }

  pause(): boolean {
    if (!this.#canControlPlayback() || this.#state.playback === "paused") return false
    this.#publish({ ...this.#stopProgress(), playback: "paused" })
    return true
  }

  resume(): boolean {
    if (!this.#viewportAvailable || !this.#canControlPlayback() || this.#state.playback !== "paused") return false
    this.#publish({ ...this.#state, playback: "playing" })
    this.#queueProgress()
    return true
  }

  step(): boolean {
    if (!this.#canControlPlayback() || this.#state.playback !== "paused" || !this.#canProgress()) return false
    this.#publish({ ...this.#state, playback: "stepping" })
    this.#queueProgress()
    return true
  }

  setViewportAvailable(available: boolean): void {
    if (this.#viewportAvailable === available) return
    this.#viewportAvailable = available
    const { playback, phase } = this.#state
    if (!available && this.#state.table && phase !== "match-ended" && (playback === "playing" || playback === "stepping")) {
      this.#publish({ ...this.#stopProgress(), playback: "paused" })
    }
  }

  requestLobby(): void {
    if (this.#state.phase === "match-ended") this.leaveMatch()
    else if (this.#state.table && !this.#state.confirmLobby) {
      this.#publish({ ...this.#stopProgress(), confirmLobby: true })
    }
  }

  dismissLobby(): void {
    if (!this.#state.confirmLobby) return
    this.#publish({ ...this.#state, confirmLobby: false })
    this.#queueProgress()
  }

  leaveMatch(): void {
    if (this.#state.phase !== "exited") this.#close("ready")
  }

  exit(): void {
    this.#close("exited")
  }

  interrupt(): void {
    this.#close("exited", true)
  }

  #startRecording(history: MatchHistory) {
    this.#recorder = undefined
    const options = this.options.recording
    if (!options || options.mode === "off") return
    const codex = this.#seats.some(seat => seat.type === "agent" && (seat.agent instanceof CodexAgent || seat.agent.modelInfo?.provider === "codex"))
    const mode = options.mode === "full" && codex ? "public" : options.mode
    const seats = options.seats ?? (() => this.#seats.map(seat => {
      const { seatId, name, type } = seat
      if (type === "human") return { seatId, name, type }
      const model = seat.agent.modelInfo
      const strategy = history.strategy(seatId)
      return { seatId, name, type, timeoutMs: seat.timeoutMs, memory: seat.memory,
        provider: model?.provider, modelId: model?.model,
        strategy: strategy && { version: 1 as const, prompt: strategy.prompt, createdAt: strategy.createdAt },
      }
    }))
    const recorder = new MatchRecorder(history.started, { ...options, mode, seats }, recording => {
      if (this.#recorder === recorder) this.#publish({ ...this.#state, recording })
    }, this.#redactor)
    this.#recorder = recorder
    this.#state = { ...this.#state, recording: recorder.status }
    history.publishRecords(record => recorder.append(record))
  }

  #canControlPlayback(): boolean {
    const { phase, playback, confirmLobby } = this.#state
    return playback !== "manual" && !confirmLobby && phase !== "ready" && phase !== "exited" && phase !== "match-ended"
  }

  #canProgress(): boolean {
    const { phase, batch, confirmLobby, endReason, playback } = this.#state
    return (this.#viewportAvailable || playback === "manual")
      && !batch && !confirmLobby && !this.#pending && !endReason && (phase === "agent" || phase === "between-hands")
  }

  #startNextHand(): boolean {
    const { phase, table, endReason } = this.#state
    if (phase !== "between-hands" || !table || !this.#engine || endReason) return false
    return this.#publishTransition(this.#engine.startHand(), table)
  }

  #queueProgress(): void {
    if (!this.#canProgress() || this.#scheduled) return
    const { phase, playback } = this.#state
    if (playback === "paused" || (playback === "manual" && phase === "between-hands")) return
    if (playback !== "playing") {
      this.#advance()
      return
    }
    const delay = phase === "between-hands" ? this.options.handDelayMs ?? 1200 : this.options.actionDelayMs ?? 280
    const task = { matchId: this.#state.matchId, cancel: () => {} }
    this.#scheduled = task
    task.cancel = this.#clock.after(delay, () => {
      if (this.#scheduled !== task || task.matchId !== this.#state.matchId) return
      this.#scheduled = null
      this.#advance()
    })
  }

  #advance(): void {
    if (!this.#canProgress() || this.#state.playback === "paused" || !this.#engine || !this.#state.table) return
    const { phase, table, matchId } = this.#state
    if (phase === "between-hands") {
      this.#startNextHand()
      return
    }
    const turn = identifyTurn(table, matchId)
    const seat = this.#seats.find((seat) => seat.seatId === turn?.seatId)
    if (!turn || seat?.type !== "agent") return
    const observation = observePlayer(this.#engine.getSnapshot(), turn.seatId, table.history)
    if (!observation) return
    const memory = seat.memory && this.#history?.memoryFor(seat.seatId, seat.memory)
    const request: PendingDecision = {
      id: ++this.#requestId, turn, seat, abort: new AbortController(), started: this.#clock.now(), clearDeadline: () => {},
      rememberedHands: memory?.recentHands.length,
      strategy: this.#history?.strategy(seat.seatId),
    }
    this.#pending = request
    const model = seat.agent.modelInfo
    const modelId = model?.model ?? seat.modelId
    this.#history?.decisionRequested({ ...turn, requestId: request.id },
      modelId === undefined ? undefined : this.#redactor.text(modelId).text, model?.provider, request.strategy?.version)
    request.clearDeadline = this.#clock.after(seat.timeoutMs, () => this.#finishDecision(request, undefined, "timeout"))
    this.#publish({ ...this.#state, thinking: true })
    if (this.#pending === request) void this.#decide(request, memory ? { ...observation, memory } : observation)
  }

  #stopProgress(): GameState {
    const scheduled = this.#scheduled
    this.#scheduled = null
    scheduled?.cancel()
    const pending = this.#pending
    this.#pending = null
    if (!pending) return this.#state
    pending.clearDeadline()
    pending.abort.abort()
    const cancelled = { ...this.#decisionInfo(pending), source: "agent", failure: "cancelled", action: null } as const
    this.#history?.decisionFinished(cancelled, {
      failure: "cancelled", candidate: null, submitted: null, fallback: false, elapsedMs: cancelled.elapsedMs, parseStatus: "not-parsed",
    })
    return { ...this.#state, thinking: false, decisions: [...this.#state.decisions, cancelled] }
  }

  #close(phase: "ready" | "exited", interrupted = false) {
    const stopped = this.#stopProgress()
    if (this.#engine) this.#history?.abandon(this.#engine.getSnapshot(), interrupted)
    this.#engine = null
    this.#publish({ ...stopped, phase, table: null, batch: null, confirmLobby: false })
  }

  #publishTransition(transition: Transition, before: TableView, record?: Omit<DecisionRecord, "action">,
    evidence?: { candidate: Action | null; response?: RecordedReply; providerIssue?: ProviderIssue }): boolean {
    if (!transition.ok) return false
    const { matchId, viewpoint } = this.#state
    const events = projectEvents(transition.events, viewpoint, before.hand?.street ?? "preflop", transition.snapshot)
    const sameHand = transition.snapshot.hand?.id === before.hand?.id
    const history = sameHand ? [...before.history] : []
    const decisions = sameHand ? [...this.#state.decisions] : []
    for (const event of events) {
      if (event.type === "action-taken") {
        history.push(event)
        if (record) decisions.push({ ...record, action: event.action })
      }
    }
    const completedHands = this.#state.completedHands + Number(events.some(({ type }) => type === "hand-settled"))
    const { result } = transition.snapshot
    const endReason = result?.reason ?? null
    const committed = events.find(event => event.type === "action-taken")
    if (record?.requestId !== undefined && committed) {
      const { promptTokens, completionTokens, reasoningTokens, totalTokens } = record.usage ?? {}
      this.#history?.decisionFinished({ ...record, requestId: record.requestId }, {
        failure: record.failure, candidate: evidence?.candidate ?? null, submitted: committed.action, fallback: record.source === "fallback",
        elapsedMs: record.elapsedMs ?? 0, usage: readTokenUsage({ promptTokens, completionTokens, reasoningTokens, totalTokens }),
        response: evidence?.response, providerIssue: evidence?.providerIssue,
        legality: record.source === "agent" ? "legal" : record.failure === "illegal-action" ? "illegal" : undefined,
        parseStatus: evidence?.response?.parse ?? (record.failure === "parse-error" ? "invalid"
          : record.source === "agent" || record.failure === "illegal-action" ? "parsed" : "not-parsed"),
      })
    }
    this.#history?.accept(transition, record?.requestId, record?.source)
    const table = projectTable(transition.snapshot, viewpoint, history, true)
    const batch = { matchId, batchId: ++this.#batchId, before, after: table, events }
    this.#publish({ ...this.#state, table, batch, completedHands, endReason, result, decisions, thinking: false, phase: table.hand?.result ? "settling" : "presenting" })
    return true
  }

  #publish(state: GameState) {
    this.#state = state
    for (const listener of this.#listeners) {
      if (this.#state !== state) break
      listener(this.getState())
    }
  }

  async #decide(request: PendingDecision, observation: PlayerObservation) {
    let decision: AgentDecision
    try {
      decision = await request.seat.agent.decide(observation, request.abort.signal, this.#traceFor(request), request.strategy)
    } catch (error) {
      this.#finishDecision(request, undefined, error instanceof AgentError ? error.kind : "provider-error",
        error instanceof AgentError ? error.usage : undefined, error instanceof AgentError ? error.providerIssue : undefined)
      return
    }
    this.#finishDecision(request, decision)
  }

  #traceFor(request: PendingDecision): DecisionTraceSink | undefined {
    const history = this.#history
    if (!history) return
    const redactor = this.#redactor
    const active = () => this.#pending === request
    let sent = false
    return {
      protect: secret => { if (active()) redactor.add(secret) },
      sent: payload => {
        if (sent || !active()) return
        sent = true
        const model = redactor.text(payload.model)
        const protocol = redactor.text(payload.protocol)
        const input = redactor.input(payload.input)
        const parameters = redactor.parameters(payload.parameters)
        history.decisionSent({ ...request.turn, requestId: request.id }, {
          provider: payload.provider, model: model.text, protocol: protocol.text, input: input.text, parameters,
          promptVersion: request.strategy?.version ?? 1,
        }, model.redacted || protocol.redacted || input.redacted || JSON.stringify(parameters) !== JSON.stringify(payload.parameters), model.truncated || protocol.truncated || input.truncated)
      },
      received: reply => {
        if (sent && active() && !request.response && this.#clock.now() - request.started < request.seat.timeoutMs) {
          request.response = redactor.reply(reply)
        }
      },
    }
  }

  #decisionInfo(request: PendingDecision) {
    return {
      ...request.turn, requestId: request.id, modelId: request.seat.modelId,
      elapsedMs: Math.max(0, Math.round(this.#clock.now() - request.started)),
      rememberedHands: request.rememberedHands,
    }
  }

  #finishDecision(request: PendingDecision, decision?: AgentDecision, failure?: DecisionFailure, usage?: TokenUsage, providerIssue?: ProviderIssue) {
    const { phase, table, matchId, confirmLobby } = this.#state
    if (this.#pending !== request || confirmLobby || phase !== "agent" || !table || !this.#engine
      || !sameTurn(request.turn, identifyTurn(table, matchId))) return
    this.#pending = null
    request.clearDeadline()
    if (failure === "timeout" || this.#clock.now() - request.started >= request.seat.timeoutMs) {
      failure = "timeout"
      decision = undefined
      usage = undefined
      providerIssue = undefined
      request.abort.abort()
    }
    const info = { ...this.#decisionInfo(request), usage: decision?.usage ?? usage }
    const evidence = { candidate: candidateAction(decision), response: failure === "timeout" ? undefined : request.response, providerIssue }
    if (decision && this.#publishTransition(this.#engine.submit({ ...request.turn, action: decision }), table, { ...info, source: "agent" }, evidence)) return

    const legal = this.#engine.getSnapshot().hand?.legalActions ?? []
    const fallback: Action = { type: legal.some(({ type }) => type === "check") ? "check" : "fold" }
    this.#publishTransition(this.#engine.submit({ ...request.turn, action: fallback }), table, { ...info, source: "fallback", failure: failure ?? "illegal-action" }, evidence)
  }
}

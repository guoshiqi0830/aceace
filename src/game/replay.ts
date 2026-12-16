import { analyzeEquity, type Analysis } from "../analytics/equity"
import type { BatchIdentity, DecisionRecord, PresentationBatch } from "./controller"
import type { DecisionAttempt, MatchHistory } from "./match-history"
import { recordedEvent, recordedOpening, type ReadMatch } from "./match-reader"
import { applyVisibleEvent } from "./presentation"
import type { StrategyVersion } from "./trace"
import type { TableView, VisibleGameEvent } from "./views"

type DecisionRow = ReturnType<MatchHistory["decisions"]>[number]
interface Frame {
  readonly handId: number
  readonly events: VisibleGameEvent[]
  lastSequence: number
  requestId?: number
  decision?: DecisionRecord
}

interface HandCheckpoint {
  readonly position: number
  readonly before: TableView
}

export interface ReplayState {
  readonly table: TableView
  readonly total: number
  readonly position: number
  readonly analysis?: Analysis | "loading"
  readonly playing: boolean
  readonly omniscient: boolean
  readonly batch: PresentationBatch | null
  readonly decisionId?: number
  readonly decisions: readonly DecisionRecord[]
  readonly currentAction: TableView["history"][number] | undefined
}

function forSpectator(event: VisibleGameEvent, omniscient: boolean): VisibleGameEvent {
  return event.type === "hole-cards-dealt" && !omniscient
    ? { ...event, hands: event.hands.map(({ seatId, cards }) => ({ seatId, cards: cards.map(() => null) })) } : event
}

export class ReplayController {
  readonly #initial: TableView
  readonly #frames: Frame[] = []
  readonly #hands = new Map<number, HandCheckpoint>()
  readonly #attempts = new Map<number, DecisionAttempt>()
  readonly #committed = new Map<number, number>()
  readonly #strategies = new Map<string, { sequence: number; strategy: StrategyVersion }[]>()
  readonly #listeners = new Set<(state: ReplayState) => void>()
  #state: ReplayState
  #timer?: ReturnType<typeof setTimeout>
  #analysis?: AbortController
  #batch = 0

  constructor(readonly match: ReadMatch, private readonly paceMs = 320) {
    const { config } = match.metadata
    this.#initial = recordedOpening(match.metadata)
    for (const seat of config.seats) {
      if (seat.strategy) this.#strategies.set(seat.seatId, [{ sequence: 0, strategy: { seatId: seat.seatId, ...seat.strategy } }])
    }

    let frame: Frame | undefined
    let street: "preflop" | "flop" | "turn" | "river" = "preflop"
    for (const record of match.records) {
      if (record.type === "hand-started") street = "preflop"
      if (record.type === "board-revealed") street = record.street
      if (record.type === "decision-requested") {
        this.#attempts.set(record.requestId, { started: { ...record, street: record.street ?? street } })
      } else if (record.type === "decision-sent") {
        this.#attempts.get(record.requestId)!.sent = record
      } else if (record.type === "decision-finished") {
        this.#attempts.get(record.requestId)!.finished = record
      } else if (record.type === "strategy-updated") {
        const { seatId, prompt, version, createdAt, effectiveFrom, redacted } = record
        const entries = this.#strategies.get(seatId) ?? []
        entries.push({ sequence: record.sequence, strategy: { seatId, prompt, version, createdAt, effectiveFrom, redacted } })
        this.#strategies.set(seatId, entries)
      }

      if (record.type === "hand-started" || record.type === "action-taken") {
        frame = { handId: record.handId, events: [], lastSequence: record.sequence,
          ...(record.type === "action-taken" ? { requestId: record.requestId } : {}) }
        this.#frames.push(frame)
        if (record.type === "action-taken") {
          if (record.requestId !== undefined) this.#committed.set(record.requestId, record.sequence)
          const finished = record.requestId === undefined ? undefined : this.#attempts.get(record.requestId)?.finished
          frame.decision = { matchId: 0, handId: record.handId, seatId: record.seatId, actionVersion: record.actionVersion,
            action: record.action, source: record.source, requestId: record.requestId,
            ...(finished ? { elapsedMs: finished.elapsedMs, usage: finished.usage, failure: finished.failure } : {}),
          }
        }
      }

      const event = recordedEvent(record)
      if (event && frame) {
        frame.events.push(event)
        frame.lastSequence = record.sequence
      }
    }
    // Pending attempts or edits at the end of an interrupted match are inspectable at its last position.
    if (frame) frame.lastSequence = match.records.at(-1)!.sequence

    let table = this.#initial
    for (const [index, entry] of this.#frames.entries()) {
      if (!this.#hands.has(entry.handId)) this.#hands.set(entry.handId, { position: index + 1, before: table })
      for (const event of entry.events) table = applyVisibleEvent(table, forSpectator(event, false))
    }
    this.#state = { table: this.#initial, total: this.#frames.length, position: 0,
      playing: false, omniscient: false, batch: null, currentAction: undefined, decisions: [] }
  }

  getState(): ReplayState { return structuredClone(this.#state) }

  subscribe(listener: (state: ReplayState) => void) {
    this.#listeners.add(listener)
    listener(this.getState())
    return () => this.#listeners.delete(listener)
  }

  #publish(state: ReplayState) {
    this.#state = state
    for (const listener of this.#listeners) {
      if (this.#state !== state) break
      listener(this.getState())
    }
  }

  #frame(position: number) { return this.#frames[position - 1] }

  #viewAt(position: number, omniscient: boolean): TableView {
    const frame = this.#frame(position)
    if (!frame) return this.#initial
    const checkpoint = this.#hands.get(frame.handId)!
    let view = checkpoint.before
    for (let index = checkpoint.position; index <= position; index++) {
      for (const event of this.#frame(index)!.events) view = applyVisibleEvent(view, forSpectator(event, omniscient))
    }
    return view
  }

  openingStacks(handId: number): ReadonlyMap<string, number> {
    return new Map(this.#hands.get(handId)?.before.players.map(({ seatId, stack }) => [seatId, stack]))
  }

  #goto(position: number, animate: boolean, playing: boolean, omniscient = this.#state.omniscient) {
    this.#analysis?.abort()
    clearTimeout(this.#timer)
    const { total, table: before } = this.#state
    const frame = this.#frame(position)
    const events = frame?.events.map(event => forSpectator(event, omniscient))
    const table = events && position === this.#state.position + 1 && omniscient === this.#state.omniscient
      ? events.reduce(applyVisibleEvent, before) : this.#viewAt(position, omniscient)
    const batch = animate && events?.length ? { matchId: 0, batchId: ++this.#batch, before, after: table, events } : null
    const currentAction = frame?.events.find(event => event.type === "action-taken")
    const start = frame && this.#hands.get(frame.handId)!.position
    const decisions = start === undefined ? [] : this.#frames.slice(start - 1, position).flatMap(row => row.decision ? [row.decision] : [])
    this.#publish({ total, position, table, batch, omniscient, playing: playing && position < total,
      decisionId: frame?.requestId, currentAction, decisions })
    this.#queue()
  }

  seekHand(handId: number) {
    const hand = this.#hands.get(handId)
    if (hand) this.seek(hand.position)
  }

  seek(position: number) {
    if (!Number.isSafeInteger(position)) return
    this.#goto(Math.max(0, Math.min(position, this.#state.total)), false, false)
  }

  stepForward() {
    if (this.#state.position < this.#state.total) this.#goto(this.#state.position + 1, true, false)
  }

  stepBackward() { this.seek(this.#state.position - 1) }
  restart() { this.seek(0) }

  nextHand() {
    const frame = this.#frame(this.#state.position)
    const next = this.#hands.get((frame?.handId ?? 0) + 1)
    if (next) this.seek(next.position)
  }

  previousHand() {
    const hand = this.#frame(this.#state.position)?.handId ?? 0
    this.seek(this.#hands.get(hand - 1)?.position ?? 0)
  }

  toggleOmniscient() {
    if (this.match.metadata.recordingMode === "full") this.#goto(this.#state.position, false, this.#state.playing, !this.#state.omniscient)
  }

  async showEquity() {
    if (this.#state.batch || this.#state.analysis) return
    this.pause()
    const task = new AbortController()
    this.#analysis = task
    const { table } = this.#state
    this.#publish({ ...this.#state, analysis: "loading" })
    let analysis: Analysis
    try { analysis = await analyzeEquity(table, task.signal) }
    catch { analysis = { unavailable: "Cannot evaluate this frame" } }
    if (!task.signal.aborted) this.#publish({ ...this.#state, analysis })
  }

  closeEquity() {
    this.#analysis?.abort()
    if (this.#state.analysis) this.#publish({ ...this.#state, analysis: undefined })
  }

  play() {
    this.closeEquity()
    if (this.#state.playing || this.#state.position >= this.#state.total) return
    this.#publish({ ...this.#state, playing: true })
    this.#queue()
  }

  pause() {
    clearTimeout(this.#timer)
    if (this.#state.playing) this.#publish({ ...this.#state, playing: false })
  }

  completePresentation(identity: BatchIdentity) {
    if (identity.matchId !== 0 || this.#state.batch?.batchId !== identity.batchId) return
    this.#publish({ ...this.#state, batch: null })
    this.#queue()
  }

  #queue() {
    clearTimeout(this.#timer)
    if (!this.#state.playing || this.#state.batch) return
    this.#timer = setTimeout(() => {
      if (this.#state.playing && !this.#state.batch) this.#goto(this.#state.position + 1, true, true)
    }, this.paceMs)
  }

  dispose() {
    this.#analysis?.abort()
    clearTimeout(this.#timer)
    this.#listeners.clear()
  }

  #cutoff() { return this.#frame(this.#state.position)?.lastSequence ?? 0 }

  inspectionHistory(): DecisionRow[] {
    const cutoff = this.#cutoff()
    const rows: DecisionRow[] = []
    for (const { started, finished } of this.#attempts.values()) {
      if (started.sequence > cutoff) break
      const result = finished && finished.sequence <= cutoff ? finished : undefined
      const committed = (this.#committed.get(started.requestId) ?? Infinity) <= cutoff
      rows.push({ requestId: started.requestId, handId: started.handId, seatId: started.seatId, street: started.street,
        action: committed && result?.submitted ? { ...result.submitted } : undefined, elapsedMs: result?.elapsedMs,
        status: result ? result.failure ?? "completed" : "pending", fallback: result?.fallback })
    }
    return rows
  }

  inspectDecision(requestId: number): DecisionAttempt | undefined {
    const entry = this.#attempts.get(requestId)
    const cutoff = this.#cutoff()
    if (entry && entry.started.sequence <= cutoff) {
      const finished = entry.finished && entry.finished.sequence <= cutoff ? entry.finished : undefined
      const committed = (this.#committed.get(requestId) ?? Infinity) <= cutoff
      return structuredClone({ started: entry.started, sent: entry.sent && entry.sent.sequence <= cutoff ? entry.sent : undefined,
        finished: finished && !committed ? { ...finished, submitted: null } : finished })
    }
  }

  inspectStrategies(seatId: string): readonly StrategyVersion[] {
    return (this.#strategies.get(seatId) ?? []).filter(entry => entry.sequence <= this.#cutoff()).map(entry => structuredClone(entry.strategy))
  }
}

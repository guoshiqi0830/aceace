import type { Action, ActionInput, HoldemEngine, SeatId, Submission, Transition } from "../holdem/engine"
import type { PlayerAgent } from "./bot"
import { observePlayer, projectEvents, projectTable, type PlayerObservation, type TableView, type VisibleGameEvent } from "./views"

export type GamePhase = "ready" | "presenting" | "player" | "bot" | "settling" | "between-hands" | "match-ended" | "exited"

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

export interface GameState {
  readonly matchId: number
  readonly phase: GamePhase
  readonly table: TableView | null
  readonly batch: PresentationBatch | null
}

interface GameOptions {
  readonly createEngine: () => HoldemEngine
  readonly humanSeat: SeatId
  readonly bot: PlayerAgent
}

interface PendingDecision {
  readonly id: number
  readonly turn: TurnIdentity
  readonly abort: AbortController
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

export class GameController {
  readonly #listeners = new Set<(state: GameState) => void>()
  #state: GameState = { matchId: 0, phase: "ready", table: null, batch: null }
  #engine: HoldemEngine | null = null
  #pending: PendingDecision | null = null
  #batchId = 0
  #requestId = 0

  constructor(private readonly options: GameOptions) {}

  getState(): GameState {
    return structuredClone(this.#state)
  }

  subscribe(listener: (state: GameState) => void): () => void {
    this.#listeners.add(listener)
    listener(this.getState())
    return () => this.#listeners.delete(listener)
  }

  startMatch(): boolean {
    if (this.#state.phase !== "ready") return false
    const engine = this.options.createEngine()
    const initial = engine.getSnapshot()
    if (!initial.players.some(({ seatId }) => seatId === this.options.humanSeat)) {
      throw new Error("The player's seat must be part of the match")
    }
    const first = engine.startHand()
    if (!first.ok) return false
    this.#engine = engine
    return this.#publishTransition(first, projectTable(initial, this.options.humanSeat, []), this.#state.matchId + 1)
  }

  nextHand(): boolean {
    const { phase, table, matchId } = this.#state
    if (phase !== "between-hands" || !table || !this.#engine) return false
    return this.#publishTransition(this.#engine.startHand(), table, matchId)
  }

  submitPlayer(turn: TurnIdentity, action: ActionInput): boolean {
    const { phase, table, matchId } = this.#state
    if (phase !== "player" || !table || !this.#engine || turn.seatId !== this.options.humanSeat
      || !sameTurn(turn, identifyTurn(table, matchId))) return false
    return this.#publishTransition(this.#engine.submit({ ...turn, action }), table, matchId)
  }

  completePresentation(identity: BatchIdentity): boolean {
    const { batch, table, matchId } = this.#state
    if (!batch || !table || identity.matchId !== matchId || identity.batchId !== batch.batchId) return false
    const turn = identifyTurn(table, matchId)
    const phase = table.winner !== null ? "match-ended"
      : !turn ? "between-hands" : turn.seatId === this.options.humanSeat ? "player" : "bot"
    this.#publish({ matchId, table, batch: null, phase })
    if (phase === "bot" && turn && this.#state.phase === "bot" && this.#state.matchId === matchId) {
      this.#requestBot(turn)
    }
    return true
  }

  leaveMatch(): void {
    if (this.#state.phase !== "exited") this.#close("ready")
  }

  exit(): void {
    this.#close("exited")
  }

  #close(phase: "ready" | "exited") {
    const pending = this.#pending
    this.#pending = null
    this.#engine = null
    this.#publish({ matchId: this.#state.matchId, phase, table: null, batch: null })
    pending?.abort.abort()
  }

  #publishTransition(transition: Transition, before: TableView, matchId: number): boolean {
    if (!transition.ok) return false
    const events = projectEvents(transition.events, this.options.humanSeat, before.hand?.street ?? "preflop")
    const history = transition.snapshot.hand?.id === before.hand?.id ? [...before.history] : []
    for (const event of events) {
      if (event.type === "action-taken") history.push(event)
    }
    const table = projectTable(transition.snapshot, this.options.humanSeat, history)
    const batch = { matchId, batchId: ++this.#batchId, before, after: table, events }
    this.#publish({ matchId, table, batch, phase: table.hand?.result ? "settling" : "presenting" })
    return true
  }

  #publish(state: GameState) {
    this.#state = state
    for (const listener of this.#listeners) {
      if (this.#state !== state) break
      listener(this.getState())
    }
  }

  #requestBot(turn: TurnIdentity) {
    if (this.#pending || !this.#engine || !this.#state.table) return
    const observation = observePlayer(this.#engine.getSnapshot(), turn.seatId, this.#state.table.history)
    if (!observation) return
    const request = { id: ++this.#requestId, turn, abort: new AbortController() }
    this.#pending = request
    void this.#decide(request, observation)
  }

  async #decide(request: PendingDecision, observation: PlayerObservation) {
    let action: Action | undefined
    try {
      action = await this.options.bot.decide(observation, request.abort.signal)
    } catch {
      // A live request with an invalid decision uses a passive legal fallback.
    }

    const { phase, table, matchId } = this.#state
    if (this.#pending?.id !== request.id || request.abort.signal.aborted || phase !== "bot"
      || !table || !this.#engine || !sameTurn(request.turn, identifyTurn(table, matchId))) return

    this.#pending = null
    if (action && this.#publishTransition(this.#engine.submit({ ...request.turn, action }), table, matchId)) return
    const fallback: Action = { type: observation.legalActions.some(({ type }) => type === "check") ? "check" : "fold" }
    this.#publishTransition(this.#engine.submit({ ...request.turn, action: fallback }), table, matchId)
  }
}

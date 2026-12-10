import type { PresentationBatch, BatchIdentity, DecisionRecord } from "./controller"
import { potView, type PublicAction, type TableView, type TablePlayer, type VisibleGameEvent } from "./views"

export function decisionForAction(entry: PublicAction, decisions: readonly DecisionRecord[]): DecisionRecord | undefined {
  return decisions.find(record => record.action !== null && record.handId === entry.handId
    && record.actionVersion === entry.actionVersion && record.seatId === entry.seatId)
}

export function latestVisibleDecision(history: readonly PublicAction[], decisions: readonly DecisionRecord[]): DecisionRecord | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const record = decisionForAction(history[index], decisions)
    if (record && record.source !== "human") return record
  }
}

export function applyVisibleEvent(view: TableView, event: VisibleGameEvent): TableView {
  if (event.type === "hand-started") {
    return {
      ...view, history: [], winner: null,
      players: view.players.map((player) => ({
        ...player, cards: [], contribution: 0, streetContribution: 0,
        ...(event.positions ? { status: event.positions.participatingSeats.includes(player.seatId) ? "active" : "eliminated" } : {}),
      })),
      hand: {
        id: event.handId, dealerSeat: event.dealerSeat, street: "preflop", board: [], pot: 0,
        actingSeat: null, actionVersion: 0, legalActions: [], result: null,
        ...(event.positions ? { positions: event.positions, layers: { matched: [], unmatched: [] } } : {}),
      },
    }
  }

  const { hand } = view
  if (!hand || hand.id !== event.handId) return view

  switch (event.type) {
    case "blind-posted":
    case "uncalled-returned":
    case "action-taken": {
      const updatePlayer = (player: TablePlayer) => player.seatId !== event.seatId ? player : {
        ...player, stack: event.stack, streetContribution: event.streetContribution,
        ...(event.status ? { status: event.status } : {}),
        contribution: player.contribution + (event.type === "uncalled-returned" ? -event.amount : event.amount),
      }
      const players = view.players.map(updatePlayer)
      const { ifCall: _ifCall, ...previous } = hand
      return {
        ...view, players,
        hand: { ...previous, pot: event.pot, actingSeat: null, legalActions: [], ...(hand.layers ? { layers: potView(players) } : {}) },
        history: event.type === "action-taken" ? [...view.history, event] : view.history,
      }
    }
    case "hole-cards-dealt":
    case "hole-cards-revealed":
      return {
        ...view,
        players: view.players.map((player) => ({
          ...player, cards: event.hands.find(({ seatId }) => seatId === player.seatId)?.cards ?? player.cards,
        })),
      }
    case "board-revealed":
      return {
        ...view, hand: { ...hand, board: [...hand.board, ...event.cards], street: event.street, actingSeat: null, legalActions: [] },
        players: view.players.map((player) => ({ ...player, streetContribution: 0 })),
      }
    case "acting-seat-changed": {
      const { ifCall: _previous, ...position } = hand
      const amount = event.callAmount ?? 0
      const ifCall = event.ifCall ?? (amount > 0 ? { seatId: event.seatId, amount, layers: potView(view.players, event.seatId, amount) } : undefined)
      return { ...view, hand: { ...position, actionVersion: event.actionVersion, actingSeat: event.seatId,
        legalActions: event.legalActions ?? [], ...(ifCall ? { ifCall } : {}),
      } }
    }
    case "hand-settled":
      return {
        ...view, hand: { ...hand, result: event.result, pot: 0, actingSeat: null, legalActions: [],
          ...(hand.layers ? { layers: { matched: [], unmatched: [] } } : {}),
        },
        players: view.players.map((player) => ({
          ...player, stack: event.stacks.find(({ seatId }) => seatId === player.seatId)?.stack ?? player.stack,
          contribution: 0, streetContribution: 0,
          ...(event.result.players ? { status: event.result.players.find(row => row.seatId === player.seatId)?.status ?? player.status } : {}),
        })),
      }
    case "match-ended":
      return { ...view, winner: event.winner, ...(event.result ? { matchResult: event.result } : {}) }
  }
}

type AnimateEvent = (event: VisibleGameEvent, view: TableView, signal: AbortSignal) => Promise<void> | void
type PlayingBatch = { batch: PresentationBatch; abort: AbortController }

export class TablePresentation {
  #active: PlayingBatch | null = null

  constructor(
    private readonly show: (view: TableView) => void,
    private readonly complete: (identity: BatchIdentity) => void,
  ) {}

  play(batch: PresentationBatch, animate?: AnimateEvent) {
    this.cancel()
    if (!animate) {
      this.show(batch.after)
      this.complete(batch)
      return
    }
    const active = { batch, abort: new AbortController() }
    this.#active = active
    void this.#play(active, animate)
  }

  skip() {
    const batch = this.#active?.batch
    this.cancel()
    if (batch) {
      this.show(batch.after)
      this.complete(batch)
    }
  }

  cancel() {
    const active = this.#active
    this.#active = null
    active?.abort.abort()
  }

  async #play(active: PlayingBatch, animate: AnimateEvent) {
    const { batch, abort } = active
    let view = batch.before
    this.show(view)
    try {
      for (const event of batch.events) {
        if (this.#active !== active) return
        const motion = animate(event, view, abort.signal)
        if (motion) await motion
        if (this.#active !== active) return
        view = applyVisibleEvent(view, event)
        this.show(view)
      }
    } catch {
      // A failed visual effect can be skipped without affecting the game.
    }
    if (this.#active === active) this.skip()
  }
}

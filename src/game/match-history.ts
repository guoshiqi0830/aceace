import type { Card } from "../holdem/cards"
import type { Action, GameEvent, HandResult, MatchSnapshot, SeatId, Street, Transition } from "../holdem/engine"
import type { DecisionFailure, TokenUsage } from "./agent"
import type { EndReason, SeatLabel } from "./controller"
import { buildMemory, countHand, emptySeatStats, type SeatStats } from "./memory"
import type { MemorySettings } from "./memory-settings"
import type { PublicAction } from "./views"

type Stacks = readonly { readonly seatId: SeatId; readonly stack: number }[]
type Hands = Extract<GameEvent, { type: "hole-cards-dealt" }>["hands"]
type PokerEvent = Exclude<GameEvent, { type: "action-taken" | "match-ended" }>
type AttemptIdentity = { readonly handId: number; readonly actionVersion: number; readonly seatId: SeatId; readonly requestId: number }

export interface HandSummary {
  readonly handId: number
  readonly dealerSeat: SeatId
  readonly startingStacks: Stacks
  readonly blinds: MatchSnapshot["blinds"]
  readonly actions: Readonly<Record<Street, readonly PublicAction[]>>
  readonly board: readonly Card[]
  readonly showdown: Hands
  readonly allInSeats: readonly SeatId[]
  readonly result: Pick<HandResult, "reason" | "pot" | "winners" | "awards">
  readonly finalStacks: Stacks
  readonly net: readonly { readonly seatId: SeatId; readonly amount: number }[]
}

type MatchEvent = PokerEvent
  | (PublicAction & { readonly requestId?: number })
  | { readonly type: "match-started"; readonly seats: readonly SeatLabel[]; readonly blinds: MatchSnapshot["blinds"]; readonly startingStacks: Stacks; readonly maxHands: number | null }
  | { readonly type: "match-ended"; readonly handId: number; readonly reason: EndReason; readonly stacks: Stacks; readonly winner: SeatId | null }
  | { readonly type: "match-abandoned"; readonly handId: number | null; readonly stacks: Stacks; readonly pot: number }
  | (AttemptIdentity & { readonly type: "decision-requested"; readonly modelId?: string })
  | (AttemptIdentity & {
    readonly type: "decision-finished"; readonly failure?: DecisionFailure; readonly candidate: Action | null;
    readonly submitted: Action | null; readonly fallback: boolean; readonly elapsedMs: number; readonly usage?: TokenUsage
  })

export type MatchRecord = MatchEvent & { readonly matchId: string; readonly sequence: number; readonly at: number }

type Accepted = Extract<Transition, { ok: true }>

interface BuildingHand {
  readonly handId: number
  readonly dealerSeat: SeatId
  readonly startingStacks: Stacks
  readonly actions: Record<Street, PublicAction[]>
  readonly board: Card[]
  readonly allInSeats: Set<SeatId>
  dealt: Hands
  showdown: Hands
  street: Street
}

const stacks = (snapshot: MatchSnapshot): Stacks => snapshot.players.map(({ seatId, stack }) => ({ seatId, stack }))

export class MatchHistory {
  readonly matchId = crypto.randomUUID()
  readonly #records: MatchRecord[] = []
  readonly #completed: { readonly summary: HandSummary; readonly dealt: Hands }[] = []
  readonly #stats = new Map<SeatId, SeatStats>()
  #hand?: BuildingHand
  #latestStacks: Stacks
  #finished = false

  constructor(initial: MatchSnapshot, seats: readonly SeatLabel[], maxHands: number | null) {
    this.#latestStacks = stacks(initial)
    for (const { seatId } of seats) this.#stats.set(seatId, emptySeatStats())
    this.#append({ type: "match-started", seats, blinds: initial.blinds, startingStacks: this.#latestStacks, maxHands })
  }

  snapshot() {
    // This trusted in-process view includes hidden deals. Agents only receive memoryFor().
    return structuredClone({ matchId: this.matchId, records: this.#records, hands: this.#completed.map(hand => hand.summary) })
  }

  memoryFor(seatId: SeatId, settings: MemorySettings) {
    if (!settings.enabled || !this.#stats.has(seatId)) return
    const recent = this.#completed.slice(Math.max(0, this.#completed.length - settings.recentHands)).map(({ summary, dealt }) => ({
      hand: summary,
      ownHoleCards: dealt.find(hand => hand.seatId === seatId)?.cards ?? [],
    }))
    const opposingSeat = [...this.#stats].find(([id]) => id !== seatId)
    return buildMemory(settings, this.#completed.length, recent,
      opposingSeat && { seatId: opposingSeat[0], stats: opposingSeat[1] })
  }

  decisionRequested(identity: AttemptIdentity, modelId?: string) {
    const { handId, actionVersion, seatId, requestId } = identity
    this.#append({ type: "decision-requested", handId, actionVersion, seatId, requestId, modelId })
  }

  decisionFinished(identity: AttemptIdentity, result: Pick<Extract<MatchEvent, { type: "decision-finished" }>,
    "failure" | "candidate" | "submitted" | "fallback" | "elapsedMs" | "usage">) {
    const { handId, actionVersion, seatId, requestId } = identity
    this.#append({ type: "decision-finished", handId, actionVersion, seatId, requestId, ...result })
  }

  accept(transition: Accepted, endReason: EndReason | null, requestId?: number) {
    for (const event of transition.events) {
      if (event.type === "match-ended") continue // Both engine and hand-limit endings use the same record.
      if (event.type === "hand-started") {
        this.#hand = {
          handId: event.handId, dealerSeat: event.dealerSeat, startingStacks: this.#latestStacks,
          street: "preflop", actions: { preflop: [], flop: [], turn: [], river: [] },
          board: [], dealt: [], showdown: [], allInSeats: new Set(),
        }
      }
      const hand = this.#hand!
      if (event.type === "action-taken") {
        const action = { ...event, street: hand.street }
        hand.actions[hand.street].push(action)
        this.#append({ ...action, requestId })
      } else this.#append(event)

      if ((event.type === "blind-posted" || event.type === "action-taken") && event.stack === 0 && event.amount > 0) {
        hand.allInSeats.add(event.seatId)
      }
      switch (event.type) {
        case "hole-cards-dealt": hand.dealt = event.hands; break
        case "hole-cards-revealed": hand.showdown = event.hands; break
        case "board-revealed": hand.street = event.street; hand.board.push(...event.cards); break
        case "hand-settled": {
          const { reason, awards, winners, pot } = event.result
          this.#latestStacks = event.stacks
          const summary: HandSummary = {
            handId: hand.handId, dealerSeat: hand.dealerSeat, startingStacks: hand.startingStacks, blinds: transition.snapshot.blinds,
            actions: hand.actions, board: hand.board, showdown: hand.showdown, allInSeats: [...hand.allInSeats],
            result: { reason, awards, winners, pot }, finalStacks: event.stacks,
            net: event.stacks.map(({ seatId, stack }) => ({
              seatId, amount: stack - hand.startingStacks.find(seat => seat.seatId === seatId)!.stack,
            })),
          }
          this.#completed.push({ summary, dealt: hand.dealt })
          for (const [seatId, stats] of this.#stats) countHand(stats, seatId, summary)
          this.#hand = undefined
          break
        }
      }
    }
    if (endReason) {
      this.#finished = true
      this.#append({ type: "match-ended", handId: transition.snapshot.hand!.id, reason: endReason,
        stacks: stacks(transition.snapshot), winner: transition.snapshot.winner })
    }
  }

  abandon(snapshot: MatchSnapshot) {
    if (this.#finished) return
    this.#finished = true
    this.#append({ type: "match-abandoned", handId: snapshot.hand?.id ?? null, stacks: stacks(snapshot), pot: snapshot.hand?.pot ?? 0 })
  }

  #append(event: MatchEvent) {
    this.#records.push({ ...structuredClone(event), matchId: this.matchId, sequence: this.#records.length + 1, at: Date.now() })
  }
}

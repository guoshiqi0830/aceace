import type { Card } from "../holdem/cards"
import type { Action, GameEvent, HandOutcome, MatchSnapshot, SeatId, Street, Transition } from "../holdem/engine"
import type { DecisionFailure, ProviderIssue, TokenUsage } from "./agent"
import type { EndReason, SeatLabel } from "./controller"
import { buildMemory, countHand, emptySeatStats, type SeatStats } from "./memory"
import type { MemorySettings } from "./memory-settings"
import { headsUpOutcome, type PublicAction, type RecordedSettlement } from "./views"
import { matchResult } from "../match-result"
import type { FinalResult, RecordedStack } from "./recording-types"
import type { RecordedReply, SentDecision, StrategyVersion } from "./trace"

type Stacks = readonly RecordedStack[]
type Hands = Extract<GameEvent, { type: "hole-cards-dealt" }>["hands"]
type PokerEvent = Exclude<GameEvent, { type: "action-taken" | "match-ended" | "hole-cards-dealt" | "hand-settled" }>
  | RecordedSettlement
  | { readonly type: "hole-cards-dealt"; readonly handId: number; readonly hands: readonly { readonly seatId: SeatId; readonly cards: readonly (Card | null)[] }[] }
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
  readonly result: Pick<HandOutcome, "reason" | "pot" | "winners" | "awards">
  readonly finalStacks: Stacks
  readonly net: readonly { readonly seatId: SeatId; readonly amount: number }[]
}

type MatchEvent = PokerEvent
  | (PublicAction & { readonly requestId?: number; readonly source: "human" | "agent" | "fallback" })
  | { readonly type: "match-started"; readonly seats: readonly SeatLabel[]; readonly blinds: MatchSnapshot["blinds"]; readonly startingStacks: Stacks; readonly maxHands: number | null }
  | { readonly type: "match-ended"; readonly handId: number; readonly reason: EndReason; readonly stacks: Stacks; readonly result: FinalResult }
  | { readonly type: "match-abandoned" | "match-interrupted"; readonly handId: number | null; readonly stacks: Stacks; readonly pot: number; readonly result: FinalResult }
  | (AttemptIdentity & { readonly type: "decision-requested"; readonly street: Street; readonly modelId?: string;
    readonly provider?: SentDecision["provider"]; readonly promptVersion?: number })
  | (AttemptIdentity & { readonly type: "decision-sent"; readonly request: SentDecision; readonly redacted: boolean })
  | (StrategyVersion & { readonly type: "strategy-updated"; readonly previousVersion: number })
  | (AttemptIdentity & {
    readonly type: "decision-finished"; readonly failure?: DecisionFailure; readonly candidate: Action | null;
    readonly submitted: Action | null; readonly fallback: boolean; readonly elapsedMs: number; readonly usage?: TokenUsage;
    readonly legality?: "legal" | "illegal"; readonly response?: RecordedReply;
    readonly parseStatus: "parsed" | "invalid" | "not-parsed"; readonly providerIssue?: ProviderIssue
  })

type RecordIdentity = { readonly matchId: string; readonly sequence: number; readonly at: number }
export type MatchRecord = MatchEvent & RecordIdentity

export interface DecisionAttempt {
  readonly started: Extract<MatchRecord, { type: "decision-requested" }>
  sent?: Extract<MatchRecord, { type: "decision-sent" }>
  finished?: Extract<MatchRecord, { type: "decision-finished" }>
}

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
  readonly #attempts = new Map<number, DecisionAttempt>()
  readonly #strategies = new Map<SeatId, StrategyVersion[]>()
  #hand?: BuildingHand
  #latestStacks: Stacks
  readonly #opening: ReadonlyMap<SeatId, number>
  #recordListener?: (record: MatchRecord) => void
  readonly started: Extract<MatchRecord, { type: "match-started" }>
  #finished = false

  constructor(initial: MatchSnapshot, seats: readonly SeatLabel[], maxHands: number | null,
    private readonly strategyForDisplay: (strategy: StrategyVersion) => StrategyVersion = strategy => strategy) {
    this.#latestStacks = stacks(initial)
    this.#opening = new Map(this.#latestStacks.map(({ seatId, stack }) => [seatId, stack]))
    for (const { seatId } of seats) this.#stats.set(seatId, emptySeatStats())
    this.#append({ type: "match-started", seats: seats.map(({ seatId, name, type }) => ({ seatId, name, type })),
      blinds: initial.blinds, startingStacks: this.#latestStacks, maxHands })
    this.started = this.#records[0] as typeof this.started
  }

  snapshot() {
    // This trusted in-process view includes hidden deals. Agents only receive memoryFor().
    return structuredClone({ matchId: this.matchId, records: this.#records, hands: this.#completed.map(hand => hand.summary) })
  }

  publishRecords(listener: (record: MatchRecord) => void) {
    for (const record of this.#records) listener(record)
    this.#recordListener = listener
  }

  decision(requestId: number): DecisionAttempt | undefined {
    return structuredClone(this.#attempts.get(requestId))
  }

  decisions() {
    return [...this.#attempts.values()].map(({ started, finished }) => ({
      requestId: started.requestId, handId: started.handId, seatId: started.seatId, street: started.street,
      action: finished?.submitted ? { ...finished.submitted } : undefined, elapsedMs: finished?.elapsedMs,
      status: finished ? finished.failure ?? "completed" : "pending" as const, fallback: finished?.fallback,
    }))
  }

  startStrategy(seatId: SeatId, prompt: string) {
    this.#strategies.set(seatId, [Object.freeze({ seatId, version: 1, prompt, createdAt: this.started.at })])
  }

  strategy(seatId: SeatId, version?: number): StrategyVersion | undefined {
    const versions = this.#strategies.get(seatId)
    return version === undefined ? versions?.at(-1) : versions?.[version - 1]
  }

  strategies(seatId: SeatId): readonly StrategyVersion[] {
    return (this.#strategies.get(seatId) ?? []).map(strategy => structuredClone(this.strategyForDisplay(strategy)))
  }

  updateStrategy(seatId: SeatId, prompt: string, effectiveFrom?: StrategyVersion["effectiveFrom"]) {
    const versions = this.#strategies.get(seatId)
    const previous = versions?.at(-1)
    if (!versions || !previous || this.#finished) return
    const strategy = Object.freeze({ seatId, version: previous.version + 1, prompt, createdAt: Date.now(),
      ...(effectiveFrom ? { effectiveFrom: Object.freeze({ ...effectiveFrom }) } : {}),
    })
    versions.push(strategy)
    this.#append({ ...this.strategyForDisplay(strategy), type: "strategy-updated", previousVersion: previous.version })
    return strategy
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

  decisionRequested(identity: AttemptIdentity, modelId?: string, provider?: SentDecision["provider"], promptVersion?: number) {
    const { handId, actionVersion, seatId, requestId } = identity
    const started = this.#append({ type: "decision-requested", handId, actionVersion, seatId, requestId,
      street: this.#hand?.street ?? "preflop", modelId, provider, promptVersion })
    this.#attempts.set(requestId, { started })
  }

  decisionSent(identity: AttemptIdentity, request: SentDecision, redacted: boolean) {
    const { handId, actionVersion, seatId, requestId } = identity
    const attempt = this.#attempts.get(requestId)
    if (!attempt || attempt.finished || attempt.sent) return
    attempt.sent = this.#append({ type: "decision-sent", handId, actionVersion, seatId, requestId, request, redacted })
  }

  decisionFinished(identity: AttemptIdentity, result: Pick<Extract<MatchEvent, { type: "decision-finished" }>,
    "failure" | "candidate" | "submitted" | "fallback" | "elapsedMs" | "usage" | "legality" | "response" | "parseStatus" | "providerIssue">) {
    const { handId, actionVersion, seatId, requestId } = identity
    const attempt = this.#attempts.get(requestId)
    if (!attempt || attempt.finished) return
    attempt.finished = this.#append({ type: "decision-finished", handId, actionVersion, seatId, requestId, ...result })
  }

  accept(transition: Accepted, endReason: EndReason | null, requestId?: number, source: "human" | "agent" | "fallback" = "human") {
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
        this.#append({ ...action, requestId, source })
      } else if (event.type === "hand-settled") {
        this.#append({ ...event, result: headsUpOutcome(event.result) })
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
      const score = matchResult(transition.snapshot, endReason, this.#opening)
      const outcome = endReason === "bust" && score.seatId !== null ? { kind: "bust", winner: score.seatId } as const
        : score.seatId !== null ? { kind: "hand-limit", leader: score.seatId } as const : { kind: "tie" } as const
      this.#append({ type: "match-ended", handId: transition.snapshot.hand!.id, reason: endReason,
        stacks: stacks(transition.snapshot), result: { ...outcome, players: score.players, pot: 0 } })
    }
  }

  abandon(snapshot: MatchSnapshot, interrupted = false) {
    if (this.#finished) return
    this.#finished = true
    const players = stacks(snapshot)
    const pot = snapshot.hand?.pot ?? 0
    this.#append({ type: interrupted ? "match-interrupted" : "match-abandoned", handId: snapshot.hand?.id ?? null, stacks: players, pot,
      result: { kind: interrupted ? "interrupted" : "abandoned", players, pot } })
  }

  #append<T extends MatchEvent>(event: T): T & RecordIdentity {
    const record = { ...structuredClone(event), matchId: this.matchId, sequence: this.#records.length + 1, at: Date.now() }
    this.#records.push(record)
    this.#recordListener?.(record)
    return record
  }
}

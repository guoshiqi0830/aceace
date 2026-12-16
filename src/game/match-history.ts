import { liveReport } from "../analytics/match-report"
import type { Card } from "../holdem/cards"
import type { Action, GameEvent, HandOutcome, HandResult, MatchResult, MatchSnapshot, SeatId, Street, Transition } from "../holdem/engine"
import type { DecisionFailure, ProviderIssue, TokenUsage } from "./agent"
import type { EndReason, SeatLabel } from "./controller"
import { buildMemory } from "./memory"
import { countHand, emptySeatStats, type SeatStats } from "../analytics/player-stats"
import type { MemorySettings } from "./memory-settings"
import type { PublicAction, RecordedSettlement } from "./views"
import type { FinalResult, RecordedStack } from "./recording-types"
import type { RecordRedactor, RecordedReply, SentDecision, StrategyVersion } from "./trace"

type Stacks = readonly RecordedStack[]
type Hands = Extract<GameEvent, { type: "hole-cards-dealt" }>["hands"]
type HandSeats = Pick<HandSummary, "smallBlindSeat" | "bigBlindSeat" | "participatingSeats">
type PokerEvent = Exclude<GameEvent, { type: "action-taken" | "match-ended" | "hole-cards-dealt" | "hand-settled" | "hand-started" }>
  | (Extract<GameEvent, { type: "hand-started" }> & Partial<HandSeats>)
  | RecordedSettlement
  | { readonly type: "hole-cards-dealt"; readonly handId: number; readonly dealOrder?: readonly SeatId[]; readonly hands: readonly { readonly seatId: SeatId; readonly cards: readonly (Card | null)[] }[] }
type AttemptIdentity = { readonly handId: number; readonly actionVersion: number; readonly seatId: SeatId; readonly requestId: number }

export interface HandSummary {
  readonly participatingSeats: readonly SeatId[]
  readonly smallBlindSeat: SeatId
  readonly bigBlindSeat: SeatId
  readonly eliminatedSeats: readonly SeatId[]
  readonly handId: number
  readonly dealerSeat: SeatId
  readonly startingStacks: Stacks
  readonly blinds: MatchSnapshot["blinds"]
  readonly actions: Readonly<Record<Street, readonly PublicAction[]>>
  readonly board: readonly Card[]
  readonly showdown: Hands
  readonly allInSeats: readonly SeatId[]
  readonly result: Pick<HandOutcome, "reason" | "pot" | "winners" | "awards"> & Pick<HandResult, "pots">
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
  | (AttemptIdentity & { readonly type: "decision-sent"; readonly request: SentDecision; readonly redacted: boolean; readonly truncated?: boolean })
  | (StrategyVersion & { readonly type: "strategy-updated"; readonly previousVersion: number })
  | (AttemptIdentity & {
    readonly type: "decision-finished"; readonly failure?: DecisionFailure; readonly candidate: Action | null;
    readonly submitted: Action | null; readonly fallback: boolean; readonly elapsedMs: number; readonly usage?: TokenUsage;
    readonly legality?: "legal" | "illegal"; readonly response?: RecordedReply;
    readonly parseStatus: "parsed" | "invalid" | "not-parsed"; readonly providerIssue?: ProviderIssue
  })

type RecordIdentity = { readonly matchId: string; readonly sequence: number; readonly at: number }
/** Common read contract. Legacy V1 frames can lack V2 seat and settlement details. */
export type MatchRecord = MatchEvent & RecordIdentity
type HistoryEvent = Exclude<MatchEvent, { type: "hand-started" | "hand-settled" | "match-ended" }>
  | (Extract<MatchEvent, { type: "hand-started" }> & Pick<HandSummary, "smallBlindSeat" | "bigBlindSeat" | "participatingSeats">)
  | (Extract<MatchEvent, { type: "hand-settled" }> & { readonly result: HandResult })
  | (Extract<MatchEvent, { type: "match-ended" }> & { readonly result: FinalResult & { readonly rankings: MatchResult["rankings"] } })
export type HistoryRecord = HistoryEvent & RecordIdentity

export interface DecisionAttempt {
  readonly started: Extract<MatchRecord, { type: "decision-requested" }>
  sent?: Extract<MatchRecord, { type: "decision-sent" }>
  finished?: Extract<MatchRecord, { type: "decision-finished" }>
}

type Accepted = Extract<Transition, { ok: true }>

interface BuildingHand extends Pick<HandSummary, "smallBlindSeat" | "bigBlindSeat" | "participatingSeats"> {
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
  readonly #records: HistoryRecord[] = []
  readonly #completed: { readonly summary: HandSummary; readonly dealt: Hands }[] = []
  readonly #stats = new Map<SeatId, SeatStats>()
  readonly #attempts = new Map<number, DecisionAttempt>()
  readonly #strategies = new Map<SeatId, StrategyVersion[]>()
  #hand?: BuildingHand
  #latestStacks: Stacks
  readonly #opening: ReadonlyMap<SeatId, number>
  #recordListener?: (record: HistoryRecord) => void
  readonly started: Extract<MatchRecord, { type: "match-started" }>
  #finished = false

  constructor(initial: MatchSnapshot, seats: readonly SeatLabel[], maxHands: number | null,
    private readonly strategyForDisplay: (strategy: StrategyVersion) => StrategyVersion = strategy => strategy) {
    this.#latestStacks = stacks(initial)
    this.#opening = new Map(this.#latestStacks.map(({ seatId, stack }) => [seatId, stack]))
    for (const { seatId } of seats) this.#stats.set(seatId, emptySeatStats())
    this.#append({ type: "match-started", seats: seats.map(({ seatId, name, type, avatarId, accentColor }) => ({ seatId, name, type, avatarId, accentColor })),
      blinds: initial.blinds, startingStacks: this.#latestStacks, maxHands })
    this.started = this.#records[0] as typeof this.started
  }

  report(redactor: RecordRedactor) {
    return liveReport(this.#records, redactor)
  }

  snapshot() {
    // This trusted in-process view includes hidden deals. Agents only receive memoryFor().
    return structuredClone({ matchId: this.matchId, records: this.#records, hands: this.#completed.map(hand => hand.summary) })
  }

  publishRecords(listener: (record: HistoryRecord) => void) {
    for (const record of this.#records) listener(record)
    this.#recordListener = listener
  }

  decision(requestId: number): DecisionAttempt | undefined {
    return structuredClone(this.#attempts.get(requestId))
  }

  decisions(seatId?: SeatId) {
    return [...this.#attempts.values()].filter(({ started }) => seatId === undefined || started.seatId === seatId).map(({ started, finished }) => ({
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
    const opponents = this.#latestStacks.filter(row => row.seatId !== seatId).map(row => ({
      seatId: row.seatId, stats: this.#stats.get(row.seatId)!, eliminated: row.stack === 0,
    }))
    return buildMemory(settings, this.#completed.length, recent, opponents)
  }

  decisionRequested(identity: AttemptIdentity, modelId?: string, provider?: SentDecision["provider"], promptVersion?: number) {
    const { handId, actionVersion, seatId, requestId } = identity
    const started = this.#append({ type: "decision-requested", handId, actionVersion, seatId, requestId,
      street: this.#hand?.street ?? "preflop", modelId, provider, promptVersion })
    this.#attempts.set(requestId, { started })
  }

  decisionSent(identity: AttemptIdentity, request: SentDecision, redacted: boolean, truncated: boolean) {
    const { handId, actionVersion, seatId, requestId } = identity
    const attempt = this.#attempts.get(requestId)
    if (!attempt || attempt.finished || attempt.sent) return
    attempt.sent = this.#append({ type: "decision-sent", handId, actionVersion, seatId, requestId, request, redacted, truncated })
  }

  decisionFinished(identity: AttemptIdentity, result: Pick<Extract<MatchEvent, { type: "decision-finished" }>,
    "failure" | "candidate" | "submitted" | "fallback" | "elapsedMs" | "usage" | "legality" | "response" | "parseStatus" | "providerIssue">) {
    const { handId, actionVersion, seatId, requestId } = identity
    const attempt = this.#attempts.get(requestId)
    if (!attempt || attempt.finished) return
    attempt.finished = this.#append({ type: "decision-finished", handId, actionVersion, seatId, requestId, ...result })
  }

  accept(transition: Accepted, requestId?: number, source: "human" | "agent" | "fallback" = "human") {
    for (const event of transition.events) {
      if (event.type === "match-ended") continue // Use the authoritative snapshot rankings below.
      if (event.type === "hand-started") {
        const { smallBlindSeat, bigBlindSeat, participatingSeats } = transition.snapshot.hand!
        this.#hand = {
          smallBlindSeat, bigBlindSeat, participatingSeats,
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
      } else if (event.type === "hand-started") {
        this.#append({ ...event, smallBlindSeat: hand.smallBlindSeat, bigBlindSeat: hand.bigBlindSeat, participatingSeats: hand.participatingSeats })
      } else this.#append(event)

      if ((event.type === "blind-posted" || event.type === "action-taken") && event.stack === 0 && event.amount > 0) {
        hand.allInSeats.add(event.seatId)
      }
      switch (event.type) {
        case "hole-cards-dealt": hand.dealt = event.hands; break
        case "hole-cards-revealed": hand.showdown = event.hands; break
        case "board-revealed": hand.street = event.street; hand.board.push(...event.cards); break
        case "hand-settled": {
          const { reason, awards, winners, pot, pots, eliminatedSeats } = event.result
          this.#latestStacks = event.stacks
          const summary: HandSummary = {
            handId: hand.handId, dealerSeat: hand.dealerSeat, startingStacks: hand.startingStacks, blinds: transition.snapshot.blinds,
            smallBlindSeat: hand.smallBlindSeat, bigBlindSeat: hand.bigBlindSeat, participatingSeats: hand.participatingSeats, eliminatedSeats,
            actions: hand.actions, board: hand.board, showdown: hand.showdown, allInSeats: [...hand.allInSeats],
            result: { reason, awards, winners, pot, pots }, finalStacks: event.stacks,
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
    const { result, winner } = transition.snapshot
    if (result) {
      this.#finished = true
      const leaders = result.rankings.filter(seat => seat.rank === 1)
      const outcome = winner !== null ? { kind: "bust", winner } as const
        : leaders.length === 1 ? { kind: "hand-limit", leader: leaders[0].seatId } as const : { kind: "tie" } as const
      const finalStacks = stacks(transition.snapshot)
      const players = finalStacks.map(({ seatId, stack }) => ({ seatId, stack, net: stack - this.#opening.get(seatId)! }))
      this.#append({ type: "match-ended", handId: transition.snapshot.hand!.id, reason: result.reason,
        stacks: finalStacks, result: { ...outcome, players, pot: 0, rankings: result.rankings } })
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

  #append<T extends HistoryEvent>(event: T): T & RecordIdentity {
    const record = { ...structuredClone(event), matchId: this.matchId, sequence: this.#records.length + 1, at: Date.now() }
    this.#records.push(record)
    this.#recordListener?.(record)
    return record
  }
}

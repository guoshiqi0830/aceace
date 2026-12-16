import { bestFive, compareHands, evaluateFive, standardDeck, type Card } from "../holdem/cards"
import { chipsToCall, nextBettingStep, priceToMatch, rankStacks, wagerRange, wagerType, type Action, type SeatStatus, type Street } from "../holdem/engine"
import { partitionPots, splitPot } from "../holdem/pots"
import { parseIdentity } from "../player-identity"
import { publicSeat } from "./record-projection"
import { isDeepStrictEqual } from "node:util"
import type { MatchRecord, DecisionAttempt } from "./match-history"
import { object, validateRequestOptions } from "./model-config"
import { validStatsId, type MatchMetadata } from "./recording-types"
import { RecordRedactor } from "./trace"

type Row = Record<string, unknown>
const deck = new Set<string>(standardDeck())
const streets = ["preflop", "flop", "turn", "river"] as const
const categories = ["high-card", "one-pair", "two-pair", "three-of-a-kind", "straight", "flush", "full-house", "four-of-a-kind", "straight-flush"]
const providers = ["openai-compatible", "codex"]
const failureTypes = ["timeout", "provider-error", "parse-error", "illegal-action", "cancelled"]
const providerIssues = ["authentication", "request-rejected", "rate-limit", "network", "cli-missing", "cli-login", "cli-disabled"]
const redactor = new RecordRedactor()

export const isMatchId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)

export const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const positive = (value: unknown) => natural(value) && value > 0
const bool = (value: unknown) => typeof value === "boolean"
const safeText = (value: unknown): value is string => typeof value === "string" && !redactor.text(value).redacted
const isOneOf = (value: unknown, values: readonly string[]) => typeof value === "string" && values.includes(value)
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value)
const rows = (value: unknown, check: (entry: unknown) => boolean, length?: number) =>
  Array.isArray(value) && (length === undefined || value.length === length) && value.every(check)

function fields(value: unknown, required: string, extra = ""): value is Row {
  if (!object(value)) return false
  const keys = required.split(" ").filter(Boolean)
  const allowed = keys.concat(extra.split(" ").filter(Boolean))
  return keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.includes(key))
}

function cardList(value: unknown, length: number) {
  return rows(value, card => typeof card === "string" && deck.has(card), length) && new Set(value as string[]).size === length
}

function strategy(value: unknown) {
  return fields(value, "version prompt createdAt", "redacted") && value.version === 1 &&
    safeText(value.prompt) && natural(value.createdAt) && optional(value.redacted, bool)
}

function seat(value: unknown, full: boolean, v2: boolean) {
  return fields(value, "seatId name type", [v2 ? "avatarId accentColor statsId" : "", full ? "profileId provider modelId connectionId requestOptions timeoutMs memory decisionRationale strategy" : ""].join(" "))
    && validIdentity(value) && safeText(value.seatId) && value.seatId.length > 0 && safeText(value.name) && isOneOf(value.type, ["human", "agent"])
    && optional(value.statsId, validStatsId)
    && optional(value.profileId, safeText) && optional(value.provider, provider => isOneOf(provider, ["local", ...providers]))
    && optional(value.modelId, safeText) && optional(value.connectionId, safeText) && optional(value.requestOptions, options)
    && optional(value.timeoutMs, positive) && optional(value.decisionRationale, bool) && optional(value.strategy, strategy)
    && optional(value.memory, memory => fields(memory, "enabled recentHands maxHistoryChars opponentStats")
      && bool(memory.enabled) && natural(memory.recentHands) && natural(memory.maxHistoryChars) && bool(memory.opponentStats))
}

function options(value: unknown) {
  if (!object(value)) return false
  const { stream, ...parameters } = value
  if (stream !== undefined && stream !== false) return false
  try {
    const validated = validateRequestOptions(parameters)!
    return isDeepStrictEqual(redactor.parameters(validated), validated)
  } catch { return false }
}

function stack(value: unknown, net = false) {
  return fields(value, "seatId stack", net ? "net" : "") && safeText(value.seatId) && natural(value.stack)
    && optional(value.net, Number.isSafeInteger)
}

function validIdentity(value: Row) {
  try { parseIdentity(value); return true } catch { return false }
}

const seatStatuses = ["active", "folded", "all-in", "eliminated"]
const seatIds = (value: unknown) => rows(value, item => safeText(item) && item.length > 0)
  && (value as unknown[]).length <= 6 && new Set(value as unknown[]).size === (value as unknown[]).length
const tableRows = (value: unknown, validator: (entry: unknown) => boolean, v2: boolean) =>
  rows(value, validator, v2 ? undefined : 2) && (value as unknown[]).length >= 2 && (value as unknown[]).length <= 6
const movementStatus = (value: unknown) => isOneOf(value, seatStatuses)
const award = (value: unknown) => fields(value, "seatId amount") && safeText(value.seatId) && natural(value.amount)

function blinds(value: unknown) {
  return fields(value, "small big") && positive(value.small) && positive(value.big) && Number(value.big) > Number(value.small)
}

function terminalResult(value: unknown, v2: boolean) {
  if (!fields(value, "kind players pot", v2 ? "winner leader rankings" : "winner leader")
    || !tableRows(value.players, row => stack(row, true), v2) || !natural(value.pot)) return false
  const normal = isOneOf(value.kind, ["bust", "hand-limit", "tie"])
  if (v2 && normal) {
    if (!tableRows(value.rankings, rank => fields(rank, "seatId stack rank") && safeText(rank.seatId)
      && natural(rank.stack) && positive(rank.rank), true)) return false
  } else if (value.rankings !== undefined) return false
  return value.kind === "bust" ? safeText(value.winner) && value.leader === undefined
    : value.kind === "hand-limit" ? safeText(value.leader) && value.winner === undefined
    : isOneOf(value.kind, ["tie", "abandoned", "interrupted"]) && value.winner === undefined && value.leader === undefined
}

export function metadataShape(value: unknown): value is MatchMetadata {
  if (!fields(value, "schemaVersion matchId recordingMode config startedAt endedAt lastSequence recordCount completedHands status integrity finalResult", "gameVersion")
    || (value.schemaVersion !== 1 && value.schemaVersion !== 2) || !isMatchId(value.matchId) || !isOneOf(value.recordingMode, ["full", "public"])
    || !optional(value.gameVersion, safeText) || !natural(value.startedAt) || !(value.endedAt === null || natural(value.endedAt))
    || !natural(value.lastSequence) || !natural(value.recordCount) || !natural(value.completedHands)
    || !isOneOf(value.status, ["running", "completed", "abandoned", "interrupted"]) || !isOneOf(value.integrity, ["pending", "complete", "incomplete"])
    || !(value.finalResult === null || terminalResult(value.finalResult, value.schemaVersion === 2))) return false
  const v2 = value.schemaVersion === 2
  const config = value.config
  if (!fields(config, "mode seats startingStacks blinds maxHands")
    || !tableRows(config.seats, entry => seat(entry, value.recordingMode === "full", v2), v2)
    || !tableRows(config.startingStacks, entry => stack(entry), v2)
    || !blinds(config.blinds) || !(config.maxHands === null || positive(config.maxHands))) return false
  const seats = config.seats as MatchMetadata["config"]["seats"]
  const stacks = config.startingStacks as MatchMetadata["config"]["startingStacks"]
  const humans = seats.filter(item => item.type === "human").length
  return config.mode === (humans === 1 ? "human" : "spectator") && humans <= 1
    && !(v2 && value.recordingMode === "full" && seats.some(seat => seat.provider === "codex"))
    && seats.length === stacks.length && seatIds(seats.map(seat => seat.seatId)) && seatIds(stacks.map(seat => seat.seatId))
    && stacks.every((entry, index) => entry.stack > 0 && (v2 ? seats[index].seatId === entry.seatId : seats.some(item => item.seatId === entry.seatId)))
    && natural(stacks.reduce((sum, entry) => sum + entry.stack, 0))
}

function handValue(value: unknown) {
  return fields(value, "category tieBreak cards") && isOneOf(value.category, categories) && cardList(value.cards, 5)
    && rows(value.tieBreak, rank => natural(rank) && rank >= 2 && rank <= 14)
    && (value.tieBreak as unknown[]).length > 0 && (value.tieBreak as unknown[]).length <= 5
}

function handResult(value: unknown, v2: boolean) {
  const extra = v2 ? " pots players eliminatedSeats" : ""
  if (!fields(value, "pot reason winners awards" + extra, "hands") || !natural(value.pot)
    || !seatIds(value.winners) || !rows(value.awards, award)) return false
  if (v2 && (!rows(value.pots, pot => fields(pot, "id amount contributors eligibleSeats winners awards")
    && natural(pot.id) && positive(pot.amount) && seatIds(pot.contributors) && seatIds(pot.eligibleSeats)
    && seatIds(pot.winners) && rows(pot.awards, award))
    || !seatIds(value.eliminatedSeats) || !tableRows(value.players, player => fields(player, "seatId stack startingStack net status")
      && safeText(player.seatId) && natural(player.stack) && natural(player.startingStack) && Number.isSafeInteger(player.net)
      && movementStatus(player.status), true))) return false
  return value.reason === "fold" ? value.hands === undefined : value.reason === "showdown" &&
    tableRows(value.hands, item => fields(item, "seatId cards value") && safeText(item.seatId) && cardList(item.cards, 2) && handValue(item.value), v2)
}

function action(value: unknown, candidate = false) {
  if (!object(value)) return false
  if (isOneOf(value.type, ["check", "call", "fold"])) return fields(value, "type")
  return isOneOf(value.type, ["raise", "bet"]) && fields(value, "type to")
    && (candidate ? Number.isFinite(value.to) : positive(value.to))
}

function recordedText(value: unknown) {
  return fields(value, "text redacted truncated") && safeText(value.text) && bool(value.redacted) && bool(value.truncated)
}

function response(value: unknown) {
  return fields(value, "receivedAt parse", "text rationale reasoningSummary reasoningInformation")
    && natural(value.receivedAt) && isOneOf(value.parse, ["parsed", "invalid"])
    && [value.text, value.rationale, value.reasoningSummary, value.reasoningInformation].every(entry => optional(entry, recordedText))
}

function request(value: unknown) {
  return fields(value, "provider model protocol input parameters promptVersion") && isOneOf(value.provider, providers)
    && safeText(value.model) && safeText(value.protocol) && requestInput(value.input) && options(value.parameters) && positive(value.promptVersion)
}

function requestInput(value: unknown) {
  if (typeof value !== "string") return false
  try {
    const input = JSON.parse(value)
    return object(input) && !redactor.input(value).redacted
  } catch {
    // Older logs can hold a safely redacted request whose embedded JSON is no longer parseable.
    return safeText(value)
  }
}

const base = "type matchId sequence at"
const movement = "handId seatId amount stack streetContribution pot"
const attempt = "handId seatId actionVersion requestId"

export function recordShape(value: Row, full: boolean, v2: boolean): boolean {
  if (!isMatchId(value.matchId) || !positive(value.sequence) || !natural(value.at)) return false
  const shape = (required: string, extra = "") => fields(value, `${base} ${required}`, extra)
  const status = v2 ? " status" : ""
  const amount = () => [value.amount, value.stack, value.streetContribution, value.pot].every(natural) && safeText(value.seatId)
    && (!v2 || movementStatus(value.status))
  const turn = () => safeText(value.seatId) && positive(value.actionVersion)
  const attempts = () => full && positive(value.requestId) && turn()
  if (value.type !== "match-started" && value.type !== "strategy-updated" &&
    !(positive(value.handId) || (value.type === "match-abandoned" || value.type === "match-interrupted") && value.handId === null)) return false
  switch (value.type) {
    case "match-started":
      return shape("seats blinds startingStacks maxHands") && tableRows(value.seats, entry => seat(entry, false, v2), v2)
        && tableRows(value.startingStacks, entry => stack(entry), v2) && blinds(value.blinds) && (value.maxHands === null || positive(value.maxHands))
    case "hand-started":
      return shape("handId dealerSeat" + (v2 ? " smallBlindSeat bigBlindSeat participatingSeats" : "")) && safeText(value.dealerSeat)
        && (!v2 || safeText(value.smallBlindSeat) && safeText(value.bigBlindSeat) && seatIds(value.participatingSeats))
    case "blind-posted":
      return shape(`${movement} blind${status}`) && amount() && isOneOf(value.blind, ["small", "big"])
    case "uncalled-returned":
      return shape(movement + status) && amount() && positive(value.amount)
    case "action-taken":
      return shape(`${movement} action actionVersion street source${status}`, full ? "requestId" : "")
        && amount() && turn() && optional(value.requestId, positive) && isOneOf(value.street, streets)
        && isOneOf(value.source, ["human", "agent", "fallback"]) && action(value.action)
    case "acting-seat-changed":
      return shape("handId actionVersion seatId" + (v2 ? " callAmount" : "")) && turn() && (!v2 || natural(value.callAmount))
    case "board-revealed":
      return shape("handId street cards") && isOneOf(value.street, streets.slice(1))
        && cardList(value.cards, value.street === "flop" ? 3 : 1)
    case "hole-cards-dealt":
    case "hole-cards-revealed":
      const ordered = v2 && value.type === "hole-cards-dealt"
      return shape(ordered ? "handId hands dealOrder" : "handId hands") && (!ordered || seatIds(value.dealOrder))
        && tableRows(value.hands, hand => fields(hand, "seatId cards") && safeText(hand.seatId)
        && (full || value.type === "hole-cards-revealed" ? cardList(hand.cards, 2) : rows(hand.cards, card => card === null, 2)), v2)
    case "hand-settled":
      return shape("handId result stacks") && handResult(value.result, v2) && tableRows(value.stacks, entry => stack(entry), v2)
    case "match-ended":
      return shape("handId result stacks reason") && terminalResult(value.result, v2) && tableRows(value.stacks, entry => stack(entry), v2)
        && isOneOf(value.reason, ["hand-limit", "bust"])
    case "match-abandoned":
    case "match-interrupted":
      return shape("handId result stacks pot") && terminalResult(value.result, v2) && tableRows(value.stacks, entry => stack(entry), v2) && natural(value.pot)
    case "decision-requested":
      return attempts() && shape(attempt, "modelId street provider promptVersion") && optional(value.modelId, safeText)
        && optional(value.street, street => isOneOf(street, streets)) && optional(value.provider, provider => isOneOf(provider, providers))
        && optional(value.promptVersion, positive)
    case "decision-sent":
      return attempts() && shape(`${attempt} request redacted${v2 ? " truncated" : ""}`) && request(value.request) && bool(value.redacted)
        && (!v2 || bool(value.truncated))
    case "decision-finished":
      return attempts() && shape(`${attempt} candidate submitted fallback elapsedMs parseStatus`, "failure usage response legality providerIssue")
        && (value.candidate === null || action(value.candidate, true)) && (value.submitted === null || action(value.submitted))
        && bool(value.fallback) && natural(value.elapsedMs) && optional(value.failure, failure => isOneOf(failure, failureTypes))
        && optional(value.response, response) && isOneOf(value.parseStatus, ["parsed", "invalid", "not-parsed"])
        && optional(value.legality, legality => isOneOf(legality, ["legal", "illegal"]))
        && optional(value.providerIssue, issue => isOneOf(issue, providerIssues))
        && optional(value.usage, usage => fields(usage, "", "promptTokens completionTokens reasoningTokens totalTokens") && Object.values(usage).every(natural))
    case "strategy-updated":
      return full && shape("seatId version previousVersion prompt createdAt", "effectiveFrom redacted")
        && safeText(value.seatId) && positive(value.version) && positive(value.previousVersion) && safeText(value.prompt) && natural(value.createdAt)
        && optional(value.redacted, bool) && optional(value.effectiveFrom, from => fields(from, "handId actionVersion")
          && positive(from.handId) && positive(from.actionVersion))
    default:
      return false
  }
}

interface HandLedger {
  id: number
  dealer: string
  participants: readonly string[]
  smallBlind?: string
  bigBlind?: string
  starting: ReadonlyMap<string, number>
  statuses: Map<string, SeatStatus>
  lastFullRaise: number
  streetBet: number
  toCall?: number
  refunded?: boolean
  street: Street
  pot: number
  posted: number
  dealt?: ReadonlyMap<string, readonly (Card | null)[]>
  revealed?: ReadonlyMap<string, readonly Card[]>
  board: Card[]
  acting?: string
  lastActor?: string
  actedAt: Map<string, number>
  actionVersion: number
  contributions: Map<string, number>
  invested: Map<string, number>
  folded?: string
  boardSinceAction?: boolean
  settled: boolean
}

export class MatchValidator {
  readonly #v2: boolean
  readonly #balances: Map<string, number>
  readonly #agents: Set<string>
  readonly #versions: Map<string, number>
  readonly #requests = new Map<number, DecisionAttempt>()
  #hand?: HandLedger
  #pending?: number
  #commit?: number
  #completedHands = 0

  constructor(private readonly metadata: MatchMetadata) {
    this.#v2 = metadata.schemaVersion === 2
    this.#balances = new Map(metadata.config.startingStacks.map(item => [item.seatId, item.stack]))
    this.#agents = new Set(metadata.config.seats.filter(item => item.type === "agent").map(item => item.seatId))
    this.#versions = new Map(metadata.config.seats.filter(item => item.strategy).map(item => [item.seatId, 1]))
  }

  // Only validated records are passed here. The ledger checks facts directly on the recorded transitions.
  accept(record: MatchRecord): string | undefined {
    if (this.#check(record)) return
    return `Inconsistent ${record.type}`
  }

  #check(record: MatchRecord): boolean {
    const hand = this.#hand
    const config = this.metadata.config
    if (record.type === "match-started") return record.at === this.metadata.startedAt
      && isDeepStrictEqual(record.seats, config.seats.map(publicSeat))
      && isDeepStrictEqual(record.startingStacks, config.startingStacks) && isDeepStrictEqual(record.blinds, config.blinds) && record.maxHands === config.maxHands
    if (this.#commit !== undefined && record.type !== "action-taken") return false
    if (record.type === "strategy-updated") {
      const current = this.#versions.get(record.seatId)
      if (!this.#agents.has(record.seatId) || this.#v2 && current === undefined || this.#pending !== undefined || record.previousVersion !== (current ?? 1)
        || record.version !== record.previousVersion + 1 || record.effectiveFrom && (!hand || hand.acting !== record.seatId
          || hand.id !== record.effectiveFrom.handId || hand.actionVersion !== record.effectiveFrom.actionVersion)) return false
      this.#versions.set(record.seatId, record.version)
      return true
    }
    if (record.type === "match-abandoned" || record.type === "match-interrupted") {
      return (this.#pending === undefined || this.#v2 && record.type === "match-interrupted") && record.handId === (hand?.id ?? null) && this.#finalStacks(record.stacks)
        && this.#finalStacks(record.result.players) && record.pot === (hand?.pot ?? 0) && record.result.pot === record.pot
        && record.result.kind === (record.type === "match-abandoned" ? "abandoned" : "interrupted")
    }
    if (record.type === "hand-started") {
      const participants = [...this.#balances].flatMap(([id, stack]) => stack > 0 ? [id] : [])
      if (hand && !hand.settled || record.handId !== (hand?.id ?? 0) + 1
        || !participants.includes(record.dealerSeat) || participants.length < 2
        || config.maxHands !== null && this.#completedHands >= config.maxHands) return false
      if (this.#v2) {
        if (!isDeepStrictEqual(record.participatingSeats, participants)) return false
        const after = this.#clockwise(record.dealerSeat).filter(seat => participants.includes(seat))
        const [small, big] = participants.length === 2 ? [record.dealerSeat, after[0]] : after
        if (record.smallBlindSeat !== small || record.bigBlindSeat !== big) return false
        const clockwiseFrom = hand && this.#clockwise(participants.length === 2 ? hand.bigBlind! : hand.dealer)
          .find(seat => participants.includes(seat))
        if (hand ? (participants.length === 2 ? big : record.dealerSeat) !== clockwiseFrom : record.dealerSeat !== participants[0]) return false
      } else if (hand?.dealer === record.dealerSeat || participants.length !== 2) return false
      this.#hand = { id: record.handId, dealer: record.dealerSeat, street: "preflop", streetBet: config.blinds.big, lastFullRaise: config.blinds.big, pot: 0, posted: 0, board: [],
        participants, smallBlind: record.smallBlindSeat, bigBlind: record.bigBlindSeat,
        starting: new Map(this.#balances),
        statuses: new Map([...this.#balances].map(([id, stack]) => [id, stack > 0 ? "active" : "eliminated"])),
        actionVersion: 0, actedAt: new Map(), contributions: new Map(), invested: new Map(), settled: false }
      return true
    }
    if (!hand || record.handId !== hand.id) return false
    if (record.type === "match-ended") {
      if (!hand.settled || !this.#finalStacks(record.stacks) || !this.#finalStacks(record.result.players) || record.result.pot !== 0
        || record.result.players.some(player => player.net !== undefined &&
          player.net !== player.stack - config.startingStacks.find(start => start.seatId === player.seatId)!.stack)) return false
      if (this.#v2) {
        const ranks = rankStacks(record.stacks)
        if (!isDeepStrictEqual(ranks, record.result.rankings)) return false
        const survivors = ranks.filter(row => row.stack > 0)
        if (record.reason === "bust") return survivors.length === 1 && record.result.kind === "bust" && record.result.winner === ranks[0].seatId
        return survivors.length > 1 && this.#completedHands === config.maxHands
          && (ranks[1].rank === 1 ? record.result.kind === "tie" : record.result.kind === "hand-limit" && record.result.leader === ranks[0].seatId)
      }
      const [first, second] = record.stacks
      const leading = first.stack === second.stack ? undefined : first.stack > second.stack ? first.seatId : second.seatId
      return record.reason === "bust" ? Math.min(first.stack, second.stack) === 0 && record.result.kind === "bust" && record.result.winner === leading
        : this.#completedHands === config.maxHands && Math.min(first.stack, second.stack) > 0
          && (leading === undefined ? record.result.kind === "tie" : record.result.kind === "hand-limit" && record.result.leader === leading)
    }
    if (hand.settled) return false
    if (this.#v2 && hand.dealt && !hand.revealed && !hand.refunded) {
      if (record.type === "acting-seat-changed") {
        const next = this.#nextBettingStep(hand)
        if (typeof next !== "number" || hand.participants[next] !== record.seatId) return false
      } else if (record.type === "board-revealed") {
        if (this.#nextBettingStep(hand) !== "next-street") return false
      } else if (record.type === "hole-cards-revealed" || record.type === "uncalled-returned" || record.type === "hand-settled") {
        if (this.#nextBettingStep(hand) !== "finish") return false
      }
    }
    switch (record.type) {
      case "blind-posted": {
        const small = record.blind === "small"
        const balance = this.#balances.get(record.seatId)
        if (balance === undefined || hand.dealt || hand.posted !== (small ? 0 : 1) || (this.#v2 ? record.seatId !== (small ? hand.smallBlind : hand.bigBlind) : small !== (record.seatId === hand.dealer))
          || record.amount !== Math.min(balance, config.blinds[record.blind]) || !this.#movement(hand, record, false)) return false
        hand.posted++
        return true
      }
      case "hole-cards-dealt":
        if (hand.dealt || hand.posted !== 2 || !this.#cards(record.hands, hand.board, hand.participants)
          || this.#v2 && !isDeepStrictEqual(record.dealOrder, this.#clockwise(hand.dealer).filter(seat => hand.participants.includes(seat)))) return false
        hand.dealt = new Map(record.hands.map(entry => [entry.seatId, entry.cards]))
        return true
      case "hole-cards-revealed": {
        const live = this.#live(hand)
        if (!hand.dealt || hand.revealed || hand.acting || live.length < 2 || !this.#cards(record.hands, hand.board, live)) return false
        const known = new Map([...hand.dealt, ...record.hands.map(({ seatId, cards }) => [seatId, cards] as const)])
        if (record.hands.some(({ seatId, cards }) => hand.dealt!.get(seatId)!.some((card, index) => card !== null && cards[index] !== card))
          || !this.#cards([...known].map(([seatId, cards]) => ({ seatId, cards })), hand.board, hand.participants)) return false
        hand.revealed = new Map(record.hands.map(entry => [entry.seatId, entry.cards]))
        return true
      }
      case "board-revealed": {
        if (!hand.dealt || hand.acting || this.#live(hand).length < 2 || streets[streets.indexOf(hand.street) + 1] !== record.street) return false
        if (!hand.revealed && (!hand.actionVersion || hand.boardSinceAction)) return false
        const known = new Set([...hand.board, ...[...hand.dealt.values(), ...hand.revealed?.values() ?? []].flat()])
        if (record.cards.some(card => known.has(card))) return false
        hand.board.push(...record.cards)
        hand.street = record.street
        hand.streetBet = 0
        hand.lastFullRaise = config.blinds.big
        hand.boardSinceAction = true
        hand.invested.clear()
        hand.actedAt.clear()
        hand.lastActor = undefined
        return true
      }
      case "acting-seat-changed":
        if (!hand.dealt || hand.acting || this.#live(hand).length < 2 || hand.revealed || hand.refunded
          || hand.statuses.get(record.seatId) !== "active" || !this.#balances.get(record.seatId)
          || record.actionVersion !== hand.actionVersion + 1
          || this.#v2 && record.callAmount !== this.#callAmount(hand, record.seatId)
          || !this.#v2 && hand.actionVersion === 0 && record.seatId !== hand.dealer) return false
        hand.acting = record.seatId
        hand.toCall = record.callAmount
        hand.actionVersion = record.actionVersion
        return true
      case "action-taken":
        return this.#applyAction(hand, record)
      case "uncalled-returned": {
        if (this.#v2) {
          const { refund } = this.#partition(hand)
          if (!hand.dealt || hand.acting || hand.revealed || hand.refunded || !refund
            || refund.seatId !== record.seatId || refund.amount !== record.amount || !this.#movement(hand, record, true)) return false
          hand.refunded = true
          return true
        }
        const [first, second] = [...this.#balances.keys()]
        const difference = (hand.contributions.get(first) ?? 0) - (hand.contributions.get(second) ?? 0)
        return !!hand.dealt && !hand.acting && record.amount === Math.abs(difference)
          && record.seatId === (difference > 0 ? first : second) && this.#movement(hand, record, true)
      }
      case "hand-settled":
        return this.#v2 ? this.#settleV2(hand, record) : this.#settle(hand, record)
      case "decision-requested":
      case "decision-sent":
      case "decision-finished":
        return this.#decision(hand, record)
      default:
        return false
    }
  }

  #clockwise(seatId: string) {
    const seats = [...this.#balances.keys()]
    const idx = seats.indexOf(seatId)
    return [...seats.slice(idx + 1), ...seats.slice(0, idx + 1)]
  }

  #live(hand: HandLedger) {
    return hand.participants.filter(seatId => {
      const status = hand.statuses.get(seatId)
      return status === "active" || status === "all-in"
    })
  }

  #nextBettingStep(hand: HandLedger) {
    const after = hand.lastActor ?? (hand.street === "preflop" ? hand.bigBlind! : hand.dealer)
    return nextBettingStep(this.#bettingSeats(hand), hand.participants.indexOf(after), hand.streetBet, hand.street)
  }

  #bettingSeats(hand: HandLedger) {
    return hand.participants.map(id => ({
      stack: this.#balances.get(id)!,
      status: hand.statuses.get(id)!,
      streetContribution: hand.invested.get(id) ?? 0,
      actedAt: hand.actedAt.get(id) ?? null,
    }))
  }

  #callAmount(hand: HandLedger, seatId: string): number {
    const opponents = hand.participants.filter(id => id !== seatId).map(id => ({
      status: hand.statuses.get(id)!, streetContribution: hand.invested.get(id) ?? 0,
    }))
    return chipsToCall(this.#balances.get(seatId)!, hand.invested.get(seatId) ?? 0, priceToMatch(opponents, hand.streetBet))
  }

  #partition(hand: HandLedger) {
    const live = new Set(this.#live(hand))
    return partitionPots([...this.#balances.keys()].map(seatId => ({
      seatId, contribution: hand.contributions.get(seatId) ?? 0, eligible: live.has(seatId),
    })))
  }

  #cards(hands: readonly { seatId: string; cards: readonly (Card | null)[] }[], board: readonly Card[], expected: readonly string[]) {
    const ids = new Set(hands.map(entry => entry.seatId))
    const known = [...board, ...hands.flatMap(entry => entry.cards.filter(card => card !== null))]
    return hands.length === expected.length && ids.size === expected.length && expected.every(id => ids.has(id))
      && new Set(known).size === known.length
  }

  #movement(hand: HandLedger, record: { seatId: string; amount: number; stack: number; streetContribution: number; pot: number; status?: SeatStatus }, returning: boolean, folds = false) {
    const balance = this.#balances.get(record.seatId)
    if (balance === undefined) return false
    const delta = returning ? -record.amount : record.amount
    const wager = (hand.invested.get(record.seatId) ?? 0) + delta
    const contribution = (hand.contributions.get(record.seatId) ?? 0) + delta
    const status = folds ? "folded" : record.stack === 0 ? "all-in" : "active"
    if (record.stack !== balance - delta || record.streetContribution !== wager || record.pot !== hand.pot + delta || contribution < 0
      || this.#v2 && record.status !== status) return false
    this.#balances.set(record.seatId, record.stack)
    hand.invested.set(record.seatId, wager)
    hand.contributions.set(record.seatId, contribution)
    hand.statuses.set(record.seatId, status)
    hand.pot = record.pot
    return true
  }

  #applyAction(hand: HandLedger, record: Extract<MatchRecord, { type: "action-taken" }>): boolean {
    if (hand.acting !== record.seatId || hand.actionVersion !== record.actionVersion || hand.street !== record.street || this.#pending !== undefined) return false
    if ((record.source === "human") === this.#agents.has(record.seatId)) return false
    const balance = this.#balances.get(record.seatId)!
    const own = hand.invested.get(record.seatId) ?? 0
    // V1 infers the wager from opposing contributions. V2 tracks the nominal
    // street bet, which can exceed a short big blind's actual contribution.
    const bet = this.#v2 ? hand.streetBet
      : Math.max(0, ...[...hand.invested].filter(([id]) => id !== record.seatId).map(([, amount]) => amount))
    const call = this.#v2 ? hand.toCall! : Math.max(0, bet - own)
    const { action: play } = record
    if (this.#v2 && "to" in play) {
      const range = wagerRange(this.#bettingSeats(hand), hand.participants.indexOf(record.seatId), bet, hand.lastFullRaise)
      if (!range || play.type !== range.type || play.to < range.minTo || play.to > range.maxTo) return false
    }
    const amount = "to" in play ? play.to - own : play.type === "call" ? Math.min(call, balance) : 0
    if (amount !== record.amount || "to" in play && (amount <= 0 || play.to !== record.streetContribution
      || play.type !== wagerType(bet, play.to))
      || play.type === "call" && call <= 0 || play.type === "check" && call > 0) return false
    if (this.metadata.recordingMode === "full") {
      if (record.requestId !== this.#commit) return false
      if (record.requestId !== undefined) {
        const finished = this.#requests.get(record.requestId)?.finished
        if (!finished || finished.seatId !== record.seatId || finished.actionVersion !== record.actionVersion
          || finished.handId !== record.handId || !isDeepStrictEqual(finished.submitted, play)
          || record.source !== (finished.fallback ? "fallback" : "agent")) return false
      } else if (record.source !== "human") return false
    }
    if (this.#v2 && record.source === "fallback" && play.type !== (call > 0 ? "fold" : "check")) return false
    if (!this.#movement(hand, record, false, play.type === "fold")) return false
    if ("to" in play) {
      hand.lastFullRaise = Math.max(hand.lastFullRaise, play.to - bet)
      hand.streetBet = play.to
    }
    hand.lastActor = record.seatId
    hand.actedAt.set(record.seatId, hand.streetBet)
    this.#commit = undefined
    hand.acting = undefined
    hand.boardSinceAction = false
    if (play.type === "fold") hand.folded = record.seatId
    return true
  }

  #settle(hand: HandLedger, { result, stacks }: Extract<MatchRecord, { type: "hand-settled" }>): boolean {
    if (!hand.dealt || hand.acting || result.pot !== hand.pot || hand.contributions.size !== 2
      || new Set(hand.contributions.values()).size !== 1 || result.winners.length === 0
      || new Set(result.winners).size !== result.winners.length || result.awards.length !== result.winners.length
      || new Set(result.awards.map(award => award.seatId)).size !== result.winners.length
      || result.awards.some(award => !result.winners.includes(award.seatId) || award.amount !== hand.pot / result.winners.length)) return false
    if (result.reason === "fold") {
      if (!hand.folded || hand.revealed || result.winners.length !== 1 || result.winners[0] === hand.folded) return false
    } else {
      if (!hand.revealed || hand.board.length !== 5 || hand.folded || !this.#cards(result.hands, hand.board, hand.participants)
        || result.hands.some(item => !isDeepStrictEqual(item.cards, hand.revealed!.get(item.seatId))
          || item.value.cards.some(card => !item.cards.includes(card) && !hand.board.includes(card)))) return false
      const recomputed = this.#values(hand, result.hands)
      if (!recomputed) return false
      const [first, second] = result.hands
      const order = compareHands(recomputed.get(first.seatId)!, recomputed.get(second.seatId)!)
      const winners = order === 0 ? [first.seatId, second.seatId] : [order > 0 ? first.seatId : second.seatId]
      if (!winners.every(winner => result.winners.includes(winner)) || winners.length !== result.winners.length) return false
    }
    const awards = new Map(result.awards.map(award => [award.seatId, award.amount]))
    if (![...awards.keys()].every(id => this.#balances.has(id)) || !this.#finalStacks(stacks, awards)) return false
    return this.#closeHand(hand, stacks)
  }

  #values(hand: HandLedger, hands: Extract<NonNullable<Extract<MatchRecord, { type: "hand-settled" }>["result"]>, { reason: "showdown" }>["hands"]) {
    const values = new Map<string, ReturnType<typeof bestFive>>()
    for (const { seatId, cards, value } of hands) {
      const available = [...cards, ...hand.board]
      if (value.cards.some(card => !available.includes(card))) return
      const best = bestFive(available)
      if (best.category !== value.category || !isDeepStrictEqual(best.tieBreak, value.tieBreak)
        || compareHands(evaluateFive(value.cards), best) !== 0) return
      values.set(seatId, best)
    }
    return values
  }

  #settleV2(hand: HandLedger, { result, stacks }: Extract<MatchRecord, { type: "hand-settled" }>) {
    if (!hand.dealt || hand.acting || result.pot !== hand.pot || !result.pots || !result.players || !result.eliminatedSeats) return false
    const live = this.#live(hand)
    let values: Map<string, ReturnType<typeof bestFive>> | undefined
    if (result.reason === "fold") {
      if (live.length !== 1 || hand.revealed) return false
    } else {
      if (!hand.revealed || hand.board.length !== 5 || live.length < 2 || !this.#cards(result.hands, hand.board, live)
        || result.hands.some(item => !isDeepStrictEqual(item.cards, hand.revealed!.get(item.seatId)))) return false
      values = this.#values(hand, result.hands)
      if (!values) return false
    }
    const { refund, pots } = this.#partition(hand)
    if (refund || pots.length === 0 || pots.length !== result.pots.length) return false
    const awards = new Map<string, number>()
    const clockwise = this.#clockwise(hand.dealer)
    for (const [index, pot] of pots.entries()) {
      if (!pot.eligibleSeats.length) return false
      let winners: string[] = []
      for (const seat of pot.eligibleSeats) {
        const comparison = values && winners.length ? compareHands(values.get(seat)!, values.get(winners[0])!) : 1
        if (comparison > 0) winners = []
        if (comparison >= 0) winners.push(seat)
      }
      const expected = splitPot(pot, winners, clockwise)
      if (!isDeepStrictEqual(result.pots[index], expected)) return false
      for (const award of expected.awards) awards.set(award.seatId, (awards.get(award.seatId) ?? 0) + award.amount)
    }
    if (!this.#finalStacks(stacks, awards)) return false
    const total = stacks.flatMap(({ seatId }) => awards.has(seatId) ? [{ seatId, amount: awards.get(seatId)! }] : [])
    const eliminated = stacks.filter(row => hand.starting.get(row.seatId)! > 0 && row.stack === 0).map(row => row.seatId)
    const players = stacks.map(row => {
      const startingStack = hand.starting.get(row.seatId)!
      const prior = hand.statuses.get(row.seatId)!
      const status = row.stack === 0 ? "eliminated" : prior === "all-in" ? "active" : prior
      return { ...row, startingStack, net: row.stack - startingStack, status }
    })
    if (!isDeepStrictEqual(result.awards, total) || !isDeepStrictEqual(result.winners, total.map(award => award.seatId))
      || !isDeepStrictEqual(result.eliminatedSeats, eliminated) || !isDeepStrictEqual(result.players, players)) return false
    return this.#closeHand(hand, stacks)
  }

  #closeHand(hand: HandLedger, stacks: MatchMetadata["config"]["startingStacks"]) {
    for (const { seatId, stack } of stacks) this.#balances.set(seatId, stack)
    hand.pot = 0
    hand.settled = true
    this.#completedHands++
    return true
  }

  #finalStacks(stacks: MatchMetadata["config"]["startingStacks"], awards = new Map<string, number>()) {
    return stacks.length === this.#balances.size && new Set(stacks.map(player => player.seatId)).size === this.#balances.size
      && (!this.#v2 || isDeepStrictEqual(stacks.map(row => row.seatId), [...this.#balances.keys()]))
      && stacks.every(player => this.#balances.has(player.seatId) && player.stack === this.#balances.get(player.seatId)! + (awards.get(player.seatId) ?? 0))
  }

  #decision(hand: HandLedger, record: Extract<MatchRecord, { type: "decision-requested" | "decision-sent" | "decision-finished" }>): boolean {
    if (record.seatId !== hand.acting || record.actionVersion !== hand.actionVersion || !this.#agents.has(record.seatId)) return false
    const existing = this.#requests.get(record.requestId)
    const version = this.#versions.get(record.seatId) ?? 1
    if (record.type === "decision-requested") {
      if (existing || this.#pending !== undefined || record.street !== undefined && record.street !== hand.street
        || record.promptVersion !== undefined && record.promptVersion !== version) return false
      this.#requests.set(record.requestId, { started: record })
      this.#pending = record.requestId
      return true
    }
    if (!existing || existing.finished || this.#pending !== record.requestId) return false
    if (record.type === "decision-sent") {
      if (existing.sent || this.#v2 && record.request.provider === "codex" || record.request.promptVersion !== version || existing.started.provider && record.request.provider !== existing.started.provider) return false
      existing.sent = record
      return true
    }
    if (record.response && !existing.sent || record.response && record.response.parse !== record.parseStatus) return false
    if (record.failure === "cancelled") {
      if (record.fallback || record.candidate !== null || record.submitted !== null || record.response) return false
    } else {
      if (!record.submitted || record.fallback !== (record.failure !== undefined)
        || !record.fallback && (!sameAction(record.candidate, record.submitted) || record.legality !== "legal")) return false
      this.#commit = record.requestId
    }
    this.#pending = undefined
    existing.finished = record
    return true
  }
}

function sameAction(first: Action | null, second: Action) {
  return first !== null && isDeepStrictEqual(first, second)
}

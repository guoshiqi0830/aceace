import { compareHands, standardDeck, type Card } from "../holdem/cards"
import type { Action, Street } from "../holdem/engine"
import { isDeepStrictEqual } from "node:util"
import type { MatchRecord, DecisionAttempt } from "./match-history"
import { object, validateRequestOptions } from "./model-config"
import type { MatchMetadata } from "./recording-types"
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

function seat(value: unknown, full = false) {
  return fields(value, "seatId name type", full ? "profileId provider modelId connectionId requestOptions timeoutMs memory decisionRationale strategy" : "")
    && safeText(value.seatId) && value.seatId.length > 0 && safeText(value.name) && isOneOf(value.type, ["human", "agent"])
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
    validateRequestOptions(parameters)
    return !redactor.text(JSON.stringify(parameters)).redacted
  } catch { return false }
}

function stack(value: unknown, net = false) {
  return fields(value, "seatId stack", net ? "net" : "") && safeText(value.seatId) && natural(value.stack)
    && optional(value.net, Number.isSafeInteger)
}

function hasTwoSeats(value: unknown) {
  return Array.isArray(value) && value.length === 2 && new Set(value.map(seat => seat.seatId)).size === 2
}

function blinds(value: unknown) {
  return fields(value, "small big") && positive(value.small) && positive(value.big) && Number(value.big) > Number(value.small)
}

function terminalResult(value: unknown) {
  return fields(value, "kind players pot", "winner leader") && rows(value.players, row => stack(row, true), 2) && hasTwoSeats(value.players)
    && natural(value.pot) && (value.kind === "bust" ? safeText(value.winner) && value.leader === undefined
      : value.kind === "hand-limit" ? safeText(value.leader) && value.winner === undefined
      : isOneOf(value.kind, ["tie", "abandoned", "interrupted"]) && value.winner === undefined && value.leader === undefined)
}

export function metadataShape(value: unknown): value is MatchMetadata {
  if (!fields(value, "schemaVersion matchId recordingMode config startedAt endedAt lastSequence recordCount completedHands status integrity finalResult", "gameVersion")
    || value.schemaVersion !== 1 || !isMatchId(value.matchId) || !isOneOf(value.recordingMode, ["full", "public"])
    || !optional(value.gameVersion, safeText) || !natural(value.startedAt) || !(value.endedAt === null || natural(value.endedAt))
    || !natural(value.lastSequence) || !natural(value.recordCount) || !natural(value.completedHands)
    || !isOneOf(value.status, ["running", "completed", "abandoned", "interrupted"]) || !isOneOf(value.integrity, ["pending", "complete", "incomplete"])
    || !(value.finalResult === null || terminalResult(value.finalResult))) return false
  const config = value.config
  if (!fields(config, "mode seats startingStacks blinds maxHands")
    || !rows(config.seats, entry => seat(entry, value.recordingMode === "full"), 2) || !hasTwoSeats(config.seats)
    || !rows(config.startingStacks, entry => stack(entry), 2) || !hasTwoSeats(config.startingStacks)
    || !blinds(config.blinds) || !(config.maxHands === null || positive(config.maxHands))) return false
  const seats = config.seats as MatchMetadata["config"]["seats"]
  const stacks = config.startingStacks as MatchMetadata["config"]["startingStacks"]
  const humans = seats.filter(item => item.type === "human").length
  return config.mode === (humans === 1 ? "human" : "spectator") && humans <= 1
    && stacks.every(entry => entry.stack > 0 && seats.some(item => item.seatId === entry.seatId))
    && natural(stacks[0].stack + stacks[1].stack)
}

function handValue(value: unknown) {
  return fields(value, "category tieBreak cards") && isOneOf(value.category, categories) && cardList(value.cards, 5)
    && rows(value.tieBreak, rank => natural(rank) && rank >= 2 && rank <= 14)
    && (value.tieBreak as unknown[]).length > 0 && (value.tieBreak as unknown[]).length <= 5
}

function handResult(value: unknown) {
  if (!fields(value, "pot reason winners awards", "hands") || !natural(value.pot)
    || !rows(value.winners, safeText) || !rows(value.awards, award => fields(award, "seatId amount") && safeText(award.seatId) && natural(award.amount))) return false
  return value.reason === "fold" ? value.hands === undefined : value.reason === "showdown" &&
    rows(value.hands, item => fields(item, "seatId cards value") && safeText(item.seatId) && cardList(item.cards, 2) && handValue(item.value), 2)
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
    return options(input) && !redactor.input(value).redacted
  } catch {
    // Older logs can hold a safely redacted request whose embedded JSON is no longer parseable.
    return safeText(value)
  }
}

const base = "type matchId sequence at"
const movement = "handId seatId amount stack streetContribution pot"
const attempt = "handId seatId actionVersion requestId"

export function recordShape(value: Row, full: boolean): boolean {
  if (!isMatchId(value.matchId) || !positive(value.sequence) || !natural(value.at)) return false
  const shape = (required: string, extra = "") => fields(value, `${base} ${required}`, extra)
  const amount = () => [value.amount, value.stack, value.streetContribution, value.pot].every(natural) && safeText(value.seatId)
  const turn = () => safeText(value.seatId) && positive(value.actionVersion)
  const attempts = () => full && positive(value.requestId) && turn()
  if (value.type !== "match-started" && value.type !== "strategy-updated" &&
    !(positive(value.handId) || (value.type === "match-abandoned" || value.type === "match-interrupted") && value.handId === null)) return false
  switch (value.type) {
    case "match-started":
      return shape("seats blinds startingStacks maxHands") && rows(value.seats, entry => seat(entry), 2)
        && rows(value.startingStacks, entry => stack(entry), 2) && blinds(value.blinds) && (value.maxHands === null || positive(value.maxHands))
    case "hand-started":
      return shape("handId dealerSeat") && safeText(value.dealerSeat)
    case "blind-posted":
      return shape(`${movement} blind`) && amount() && isOneOf(value.blind, ["small", "big"])
    case "uncalled-returned":
      return shape(movement) && amount() && positive(value.amount)
    case "action-taken":
      return shape(`${movement} action actionVersion street source`, full ? "requestId" : "")
        && amount() && turn() && optional(value.requestId, positive) && isOneOf(value.street, streets)
        && isOneOf(value.source, ["human", "agent", "fallback"]) && action(value.action)
    case "acting-seat-changed":
      return shape("handId actionVersion seatId") && turn()
    case "board-revealed":
      return shape("handId street cards") && isOneOf(value.street, streets.slice(1))
        && cardList(value.cards, value.street === "flop" ? 3 : 1)
    case "hole-cards-dealt":
    case "hole-cards-revealed":
      return shape("handId hands") && rows(value.hands, hand => fields(hand, "seatId cards") && safeText(hand.seatId)
        && (full || value.type === "hole-cards-revealed" ? cardList(hand.cards, 2) : rows(hand.cards, card => card === null, 2)), 2)
    case "hand-settled":
      return shape("handId result stacks") && handResult(value.result) && rows(value.stacks, entry => stack(entry), 2)
    case "match-ended":
      return shape("handId result stacks reason") && terminalResult(value.result) && rows(value.stacks, entry => stack(entry), 2)
        && isOneOf(value.reason, ["hand-limit", "bust"])
    case "match-abandoned":
    case "match-interrupted":
      return shape("handId result stacks pot") && terminalResult(value.result) && rows(value.stacks, entry => stack(entry), 2) && natural(value.pot)
    case "decision-requested":
      return attempts() && shape(attempt, "modelId street provider promptVersion") && optional(value.modelId, safeText)
        && optional(value.street, street => isOneOf(street, streets)) && optional(value.provider, provider => isOneOf(provider, providers))
        && optional(value.promptVersion, positive)
    case "decision-sent":
      return attempts() && shape(`${attempt} request redacted`) && request(value.request) && bool(value.redacted)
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
  street: Street
  pot: number
  posted: number
  dealt?: ReadonlyMap<string, readonly (Card | null)[]>
  revealed?: ReadonlyMap<string, readonly Card[]>
  board: Card[]
  acting?: string
  actionVersion: number
  contributions: Map<string, number>
  invested: Map<string, number>
  folded?: string
  boardSinceAction?: boolean
  settled: boolean
}

export class MatchValidator {
  readonly #balances: Map<string, number>
  readonly #agents: Set<string>
  readonly #versions: Map<string, number>
  readonly #requests = new Map<number, DecisionAttempt>()
  #hand?: HandLedger
  #pending?: number
  #commit?: number
  #completedHands = 0

  constructor(private readonly metadata: MatchMetadata) {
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
      && isDeepStrictEqual(record.seats, config.seats.map(({ seatId, name, type }) => ({ seatId, name, type })))
      && isDeepStrictEqual(record.startingStacks, config.startingStacks) && isDeepStrictEqual(record.blinds, config.blinds) && record.maxHands === config.maxHands
    if (this.#commit !== undefined && record.type !== "action-taken") return false
    if (record.type === "strategy-updated") {
      const current = this.#versions.get(record.seatId)
      if (!this.#agents.has(record.seatId) || this.#pending !== undefined || record.previousVersion !== (current ?? 1)
        || record.version !== record.previousVersion + 1 || record.effectiveFrom && (!hand || hand.acting !== record.seatId
          || hand.id !== record.effectiveFrom.handId || hand.actionVersion !== record.effectiveFrom.actionVersion)) return false
      this.#versions.set(record.seatId, record.version)
      return true
    }
    if (record.type === "match-abandoned" || record.type === "match-interrupted") {
      return this.#pending === undefined && record.handId === (hand?.id ?? null) && this.#finalStacks(record.stacks)
        && this.#finalStacks(record.result.players) && record.pot === (hand?.pot ?? 0) && record.result.pot === record.pot
        && record.result.kind === (record.type === "match-abandoned" ? "abandoned" : "interrupted")
    }
    if (record.type === "hand-started") {
      if (hand && !hand.settled || record.handId !== (hand?.id ?? 0) + 1
        || !this.#balances.has(record.dealerSeat) || hand?.dealer === record.dealerSeat
        || Array.from(this.#balances.values()).some(balance => balance === 0)
        || config.maxHands !== null && this.#completedHands >= config.maxHands) return false
      this.#hand = { id: record.handId, dealer: record.dealerSeat, street: "preflop", pot: 0, posted: 0, board: [],
        actionVersion: 0, contributions: new Map(), invested: new Map(), settled: false }
      return true
    }
    if (!hand || record.handId !== hand.id) return false
    if (record.type === "match-ended") {
      if (!hand.settled || !this.#finalStacks(record.stacks) || !this.#finalStacks(record.result.players) || record.result.pot !== 0
        || record.result.players.some(player => player.net !== undefined &&
          player.net !== player.stack - config.startingStacks.find(start => start.seatId === player.seatId)!.stack)) return false
      const [first, second] = record.stacks
      const leading = first.stack === second.stack ? undefined : first.stack > second.stack ? first.seatId : second.seatId
      return record.reason === "bust" ? Math.min(first.stack, second.stack) === 0 && record.result.kind === "bust" && record.result.winner === leading
        : this.#completedHands === config.maxHands && Math.min(first.stack, second.stack) > 0
          && (leading === undefined ? record.result.kind === "tie" : record.result.kind === "hand-limit" && record.result.leader === leading)
    }
    if (hand.settled) return false
    switch (record.type) {
      case "blind-posted": {
        const small = record.blind === "small"
        const balance = this.#balances.get(record.seatId)
        if (balance === undefined || hand.dealt || hand.posted !== (small ? 0 : 1) || small !== (record.seatId === hand.dealer)
          || record.amount !== Math.min(balance, config.blinds[record.blind]) || !this.#movement(hand, record, false)) return false
        hand.posted++
        return true
      }
      case "hole-cards-dealt":
        if (hand.dealt || hand.posted !== 2 || !this.#cards(record.hands, hand.board)) return false
        hand.dealt = new Map(record.hands.map(entry => [entry.seatId, entry.cards]))
        return true
      case "hole-cards-revealed":
        if (!hand.dealt || hand.revealed || hand.acting || hand.folded || !this.#cards(record.hands, hand.board)) return false
        if (record.hands.some(({ seatId, cards }) => hand.dealt!.get(seatId)!.some((card, index) => card !== null && cards[index] !== card))) return false
        hand.revealed = new Map(record.hands.map(entry => [entry.seatId, entry.cards]))
        return true
      case "board-revealed": {
        if (!hand.dealt || hand.acting || hand.folded || streets[streets.indexOf(hand.street) + 1] !== record.street) return false
        if (!hand.revealed && (!hand.actionVersion || hand.boardSinceAction)) return false
        const known = new Set([...hand.board, ...[...(hand.revealed ?? hand.dealt).values()].flat()])
        if (record.cards.some(card => known.has(card))) return false
        hand.board.push(...record.cards)
        hand.street = record.street
        hand.boardSinceAction = true
        hand.invested.clear()
        return true
      }
      case "acting-seat-changed":
        if (!hand.dealt || hand.acting || hand.folded || hand.revealed || !this.#balances.get(record.seatId)
          || record.actionVersion !== hand.actionVersion + 1 || hand.actionVersion === 0 && record.seatId !== hand.dealer) return false
        hand.acting = record.seatId
        hand.actionVersion = record.actionVersion
        return true
      case "action-taken":
        return this.#applyAction(hand, record)
      case "uncalled-returned": {
        const [first, second] = [...this.#balances.keys()]
        const difference = (hand.contributions.get(first) ?? 0) - (hand.contributions.get(second) ?? 0)
        return !!hand.dealt && !hand.acting && record.amount === Math.abs(difference)
          && record.seatId === (difference > 0 ? first : second) && this.#movement(hand, record, true)
      }
      case "hand-settled":
        return this.#settle(hand, record)
      case "decision-requested":
      case "decision-sent":
      case "decision-finished":
        return this.#decision(hand, record)
      default:
        return false
    }
  }

  #cards(hands: readonly { seatId: string; cards: readonly (Card | null)[] }[], board: readonly Card[]) {
    const ids = new Set(hands.map(entry => entry.seatId))
    const known = [...board, ...hands.flatMap(entry => entry.cards.filter(card => card !== null))]
    return ids.size === 2 && [...ids].every(id => this.#balances.has(id)) && new Set(known).size === known.length
  }

  #movement(hand: HandLedger, record: { seatId: string; amount: number; stack: number; streetContribution: number; pot: number }, returning: boolean) {
    const balance = this.#balances.get(record.seatId)
    if (balance === undefined) return false
    const delta = returning ? -record.amount : record.amount
    const wager = (hand.invested.get(record.seatId) ?? 0) + delta
    const contribution = (hand.contributions.get(record.seatId) ?? 0) + delta
    if (record.stack !== balance - delta || record.streetContribution !== wager || record.pot !== hand.pot + delta || contribution < 0) return false
    this.#balances.set(record.seatId, record.stack)
    hand.invested.set(record.seatId, wager)
    hand.contributions.set(record.seatId, contribution)
    hand.pot = record.pot
    return true
  }

  #applyAction(hand: HandLedger, record: Extract<MatchRecord, { type: "action-taken" }>): boolean {
    if (hand.acting !== record.seatId || hand.actionVersion !== record.actionVersion || hand.street !== record.street || this.#pending !== undefined) return false
    if ((record.source === "human") === this.#agents.has(record.seatId)) return false
    const balance = this.#balances.get(record.seatId)!
    const own = hand.invested.get(record.seatId) ?? 0
    const opposed = Math.max(0, ...[...hand.invested].filter(([id]) => id !== record.seatId).map(([, amount]) => amount))
    const call = Math.max(0, opposed - own)
    const { action: play } = record
    const amount = "to" in play ? play.to - own : play.type === "call" ? Math.min(call, balance) : 0
    if (amount !== record.amount || "to" in play && (amount <= 0 || play.to !== record.streetContribution
      || (play.type === "raise" ? opposed <= 0 || play.to <= opposed : opposed !== 0))
      || play.type === "call" && call <= 0 || play.type === "check" && call > 0) return false
    if (this.metadata.recordingMode === "full") {
      if (record.requestId !== this.#commit) return false
      if (record.requestId !== undefined) {
        const finished = this.#requests.get(record.requestId)?.finished
        if (!finished || finished.seatId !== record.seatId || finished.actionVersion !== record.actionVersion
          || !isDeepStrictEqual(finished.submitted, play) || record.source !== (finished.fallback ? "fallback" : "agent")) return false
      } else if (record.source !== "human") return false
    }
    if (!this.#movement(hand, record, false)) return false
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
      if (!hand.revealed || hand.board.length !== 5 || hand.folded || !this.#cards(result.hands, hand.board)
        || result.hands.some(item => !isDeepStrictEqual(item.cards, hand.revealed!.get(item.seatId))
          || item.value.cards.some(card => !item.cards.includes(card) && !hand.board.includes(card)))) return false
      const [first, second] = result.hands
      const order = compareHands(first.value, second.value)
      const winners = order === 0 ? [first.seatId, second.seatId] : [order > 0 ? first.seatId : second.seatId]
      if (!winners.every(winner => result.winners.includes(winner)) || winners.length !== result.winners.length) return false
    }
    const awards = new Map(result.awards.map(award => [award.seatId, award.amount]))
    if (![...awards.keys()].every(id => this.#balances.has(id)) || !this.#finalStacks(stacks, awards)) return false
    for (const { seatId, stack } of stacks) this.#balances.set(seatId, stack)
    hand.pot = 0
    hand.settled = true
    this.#completedHands++
    return true
  }

  #finalStacks(stacks: MatchMetadata["config"]["startingStacks"], awards = new Map<string, number>()) {
    return new Set(stacks.map(player => player.seatId)).size === 2 && stacks.every(player =>
      this.#balances.has(player.seatId) && player.stack === this.#balances.get(player.seatId)! + (awards.get(player.seatId) ?? 0))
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
      if (existing.sent || record.request.promptVersion !== version || existing.started.provider && record.request.provider !== existing.started.provider) return false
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

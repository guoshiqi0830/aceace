import { bestFive, evaluateFive, type HandValue } from "../holdem/cards"
import type { Action } from "../holdem/engine"
import type { PlayerAgent } from "./agent"
import type { PlayerObservation } from "./views"

export type { PlayerAgent } from "./agent"

const postflopStrength: Record<HandValue["category"], number> = {
  "high-card": 0.16,
  "one-pair": 0.49,
  "two-pair": 0.61,
  "three-of-a-kind": 0.74,
  straight: 0.83,
  flush: 0.88,
  "full-house": 0.94,
  "four-of-a-kind": 0.98,
  "straight-flush": 1,
}

function strength({ holeCards, board }: PlayerObservation): number {
  const [first, second] = holeCards
  const firstRank = "23456789TJQKA".indexOf(first[0]) + 2
  const secondRank = "23456789TJQKA".indexOf(second[0]) + 2
  const high = Math.max(firstRank, secondRank)
  const low = Math.min(firstRank, secondRank)
  const suited = first[1] === second[1] ? 0.06 : 0
  const connected = high - low <= 2 ? 0.04 : 0
  const starting = high === low ? 0.57 + high / 40 : 0.16 + high * 0.023 + low * 0.013 + suited + connected
  if (!board.length) return starting

  const cards = [...holeCards, ...board]
  const value = cards.length === 5 ? evaluateFive(cards) : bestFive(cards)
  return postflopStrength[value.category] + (value.category === "high-card" ? starting * 0.18 : 0)
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, milliseconds)
    signal.addEventListener("abort", abort, { once: true })
  })
}

export class LocalBot implements PlayerAgent {
  constructor(
    private readonly random: () => number = () => crypto.getRandomValues(new Uint32Array(1))[0] / 0x1_0000_0000,
    private readonly delayMs = 0,
  ) {}

  async decide(observation: PlayerObservation, signal: AbortSignal): Promise<Action> {
    signal.throwIfAborted()
    if (this.delayMs > 0) await wait(this.delayMs, signal)
    signal.throwIfAborted()

    const { legalActions, toCall } = observation
    const opponents = observation.contendingSeats.length - 1
    const playablePot = observation.players.length === 2 ? observation.pot :
      (observation.pots.ifCall ?? observation.pots.current).matched
        .filter(layer => layer.eligibleSeats.includes(observation.seatId))
        .reduce((total, layer) => total + layer.amount, 0) - toCall
    const wager = legalActions.find((action) => "minTo" in action)
    const check = legalActions.some(({ type }) => type === "check")
    const power = strength(observation) - Math.max(0, opponents - 1) * 0.035
    const roll = this.random()
    if (wager && power >= (check ? 0.46 : 0.65) && roll < power * 0.65) {
      const invested = observation.players.find(({ seatId }) => seatId === observation.seatId)!.streetContribution
      const target = invested + toCall + Math.round(Math.max(0, playablePot) * (power >= 0.8 ? 0.7 : 0.45))
      return { type: wager.type, to: Math.min(wager.maxTo, Math.max(wager.minTo, target)) }
    }
    if (check) return { type: "check" }
    if (legalActions.some(({ type }) => type === "call") && power + (roll - 0.5) * 0.16 >= toCall / Math.max(toCall, playablePot + toCall) + 0.10) {
      return { type: "call" }
    }
    return { type: "fold" }
  }
}

import { bestFive, compareHands, standardDeck, type Card, type HandValue } from "../holdem/cards"
import type { TableView } from "../game/views"
import { random } from "../random"

export interface Equity {
  method: "uniform" | "exact" | "simulation"
  samples: number
  shares: { seatId: string, share: number }[]
  odds?: { seatId: string, call: number, pot: number, required: number }
}

export type Analysis = Equity | { unavailable: string }

// The projected table is the entire information boundary. Never accept a match,
// a deal seed or a future frame here, even when replaying a Full journal.
export async function analyzeEquity(view: TableView, signal: AbortSignal): Promise<Analysis> {
  signal.throwIfAborted()
  const { hand, players } = view
  if (!hand || hand.result?.reason === "fold") return { unavailable: "No contested hand" }
  const showdown = hand.result?.hands
  const live = players.filter(p => showdown ? showdown.some(row => row.seatId === p.seatId)
    : p.status !== "folded" && p.status !== "eliminated" &&
      !view.history.some(row => row.seatId === p.seatId && row.action.type === "fold"))
  if (live.length < 2 || live.some(p => p.cards.length !== 2)) return { unavailable: "Incomplete deal" }

  const actor = live.find(p => p.seatId === hand.actingSeat)
  // V1 heads-up records have no call projection.
  const price = Math.max(...live.map(p => p.streetContribution))
  const call = actor ? hand.ifCall?.amount ?? Math.min(actor.stack, price - actor.streetContribution) : 0
  const ceiling = Math.max(...players.map(p => p.contribution + (p === actor ? call : 0)))
  if ((hand.result?.pots?.length ?? 0) > 1 || live.some(p => p.contribution + p.stack < ceiling))
    return { unavailable: "Side pots or unmatched chips" }

  const odds = actor && call > 0 ? { seatId: actor.seatId, call, pot: hand.pot, required: call / (hand.pot + call) } : undefined
  const shares = live.map(p => ({ seatId: p.seatId, share: 0 }))
  if (live.every(p => p.cards.every(c => c === null))) {
    for (const row of shares) row.share = 1 / live.length
    return { method: "uniform", samples: 0, shares, odds }
  }

  // Known folded cards are dead. Hidden folded cards can be marginalized out.
  const seen = new Set([...hand.board, ...players.flatMap(p => p.cards)])
  const deck = standardDeck().filter(c => !seen.has(c))
  const next = random("equity-v1")
  const exact = hand.board.length === 5 && live.every(p => !p.cards.includes(null))
  const samples = exact ? 1 : 1000
  for (let trial = 0; trial < samples; trial++) {
    if (trial % 32 === 0) {
      if (trial) await Bun.sleep(1)
      signal.throwIfAborted()
    }
    let remaining = deck.length
    const draw = (): Card => {
      const i = Math.floor(next() * remaining)
      remaining--
      const card = deck[i]
      deck[i] = deck[remaining]
      deck[remaining] = card
      return card
    }
    const board = [...hand.board]
    while (board.length < 5) board.push(draw())
    let best: HandValue | undefined
    const winners: number[] = []
    for (const [i, p] of live.entries()) {
      const value = bestFive([...board, ...p.cards.map(c => c ?? draw())])
      const diff = best ? compareHands(value, best) : 1
      if (diff > 0) { best = value; winners.length = 0 }
      if (diff >= 0) winners.push(i)
    }
    for (const i of winners) shares[i].share += 1 / winners.length
  }
  for (const row of shares) row.share /= samples
  return { method: exact ? "exact" : "simulation", samples, shares, odds }
}

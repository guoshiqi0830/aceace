const ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"] as const
const suits = ["c", "d", "h", "s"] as const

export type Card = `${typeof ranks[number]}${typeof suits[number]}`

const categories = [
  "high-card",
  "one-pair",
  "two-pair",
  "three-of-a-kind",
  "straight",
  "flush",
  "full-house",
  "four-of-a-kind",
  "straight-flush",
] as const

export interface HandValue {
  readonly category: typeof categories[number]
  readonly tieBreak: readonly number[]
  readonly cards: readonly Card[]
}

export function standardDeck(): Card[] {
  return suits.flatMap((suit) => ranks.map((rank): Card => `${rank}${suit}`))
}

const standardCards = new Set(standardDeck())

function validateCards(cards: readonly Card[], count: number) {
  const distinct = new Set(cards)
  if (cards.length !== count || distinct.size !== count || [...distinct].some((card) => !standardCards.has(card))) {
    throw new RangeError(`Expected ${count} distinct cards from a standard deck`)
  }
}

export function validateDeck(deck: readonly Card[]) {
  validateCards(deck, 52)
}

export function shuffleDeck(random: () => number = Math.random): Card[] {
  const deck = standardDeck()
  for (let i = deck.length - 1; i > 0; i--) {
    const sample = random()
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new RangeError("Random source must return a number in [0, 1)")
    }
    const j = Math.floor(sample * (i + 1))
    const last = deck[i]
    deck[i] = deck[j]
    deck[j] = last
  }
  return deck
}

function rankFive(cards: readonly Card[]): HandValue {
  const ordered = cards.map((card) => ranks.indexOf(card[0] as typeof ranks[number]) + 2).sort((a, b) => b - a)
  const counts = new Map<number, number>()
  for (const rank of ordered) counts.set(rank, (counts.get(rank) ?? 0) + 1)
  const groups = [...counts].sort(([rankA, countA], [rankB, countB]) => countB - countA || rankB - rankA)
  const groupRanks = groups.map(([rank]) => rank)
  const flush = cards.every((card) => card[1] === cards[0][1])

  let straightHigh = 0
  if (groups.length === 5) {
    if (ordered[0] - ordered[4] === 4) straightHigh = ordered[0]
    else if (ordered[0] === 14 && ordered[1] === 5 && ordered[4] === 2) straightHigh = 5
  }

  if (flush && straightHigh) return { category: "straight-flush", tieBreak: [straightHigh], cards }
  if (groups[0][1] === 4) return { category: "four-of-a-kind", tieBreak: groupRanks, cards }
  if (groups[0][1] === 3 && groups[1][1] === 2) return { category: "full-house", tieBreak: groupRanks, cards }
  if (flush) return { category: "flush", tieBreak: ordered, cards }
  if (straightHigh) return { category: "straight", tieBreak: [straightHigh], cards }
  if (groups[0][1] === 3) return { category: "three-of-a-kind", tieBreak: groupRanks, cards }
  if (groups[0][1] === 2 && groups[1][1] === 2) return { category: "two-pair", tieBreak: groupRanks, cards }
  if (groups[0][1] === 2) return { category: "one-pair", tieBreak: groupRanks, cards }
  return { category: "high-card", tieBreak: ordered, cards }
}

export function evaluateFive(cards: readonly Card[]): HandValue {
  validateCards(cards, 5)
  return rankFive([...cards])
}

export function compareHands(left: HandValue, right: HandValue): number {
  const categoryDifference = categories.indexOf(left.category) - categories.indexOf(right.category)
  if (categoryDifference) return Math.sign(categoryDifference)
  for (let i = 0; i < left.tieBreak.length; i++) {
    const difference = left.tieBreak[i] - right.tieBreak[i]
    if (difference) return Math.sign(difference)
  }
  return 0
}

export function bestFive(cards: readonly Card[]): HandValue {
  if (cards.length === 6) {
    validateCards(cards, 6)
    let best = rankFive(cards.slice(1))
    for (let i = 1; i < cards.length; i++) {
      const candidate = rankFive(cards.filter((_, index) => index !== i))
      if (compareHands(candidate, best) > 0) best = candidate
    }
    return best
  }
  validateCards(cards, 7)
  let best = rankFive(cards.slice(2))

  for (let i = 0; i < cards.length - 1; i++) {
    // The pair (0, 1) was evaluated above.
    for (let j = Math.max(i + 1, 2); j < cards.length; j++) {
      const candidate = rankFive(cards.filter((_, index) => index !== i && index !== j))
      if (compareHands(candidate, best) > 0) best = candidate
    }
  }
  return best
}

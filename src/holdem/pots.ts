import type { SeatId } from "./engine"

export interface ChipAmount {
  readonly seatId: SeatId
  readonly amount: number
}

export interface PotContribution {
  readonly seatId: SeatId
  readonly contribution: number
  readonly eligible: boolean
}

export interface Pot {
  /** Zero is the main pot. Positive numbers identify side pots in ascending contribution order. */
  readonly id: number
  readonly amount: number
  readonly contributors: readonly SeatId[]
  readonly eligibleSeats: readonly SeatId[]
}

export interface PotResult extends Pot {
  readonly winners: readonly SeatId[]
  readonly awards: readonly ChipAmount[]
}

/** Partition settled betting, retaining dead money and returning the unique live uncalled excess. */
export function partitionPots(entries: readonly PotContribution[]): {
  readonly refund: ChipAmount | null
  readonly pots: readonly Pot[]
} {
  const byAmount = [...entries].sort((left, right) => right.contribution - left.contribution)
  const [top, next] = byAmount
  const matched = next?.contribution ?? 0
  const refund = top?.eligible && top.contribution > matched ? { seatId: top.seatId, amount: top.contribution - matched } : null
  const contributions = entries.map(row => ({ ...row, contribution: row.seatId === refund?.seatId ? matched : row.contribution }))
  const heights = [...new Set(contributions.map(row => row.contribution).filter(amount => amount > 0))].sort((left, right) => left - right)
  const live = entries.filter(row => row.eligible).map(row => row.seatId)
  const layers: { amount: number; contributors: Set<SeatId>; eligibleSeats: readonly SeatId[] }[] = []
  let floor = 0
  for (const height of heights) {
    const contributing = contributions.filter(row => row.contribution >= height)
    const eligible = contributing.filter(row => row.eligible).map(row => row.seatId)
    const previous = layers.at(-1)
    // Only a change in who can win creates a separate pot. Dead chips above the last
    // live contribution stay in its pot, including when everyone but one seat folded.
    const eligibleSeats = eligible.length ? eligible : previous?.eligibleSeats ?? live
    const amount = (height - floor) * contributing.length
    if (previous && eligibleSeats.length === previous.eligibleSeats.length && eligibleSeats.every((seat, i) => seat === previous.eligibleSeats[i])) {
      previous.amount += amount
      for (const row of contributing) previous.contributors.add(row.seatId)
    } else {
      layers.push({ amount, eligibleSeats, contributors: new Set(contributing.map(row => row.seatId)) })
    }
    floor = height
  }
  return {
    refund,
    pots: layers.map(({ amount, contributors, eligibleSeats }, id) => ({
      id, amount, eligibleSeats, contributors: entries.filter(row => contributors.has(row.seatId)).map(row => row.seatId),
    })),
  }
}

export function splitPot(pot: Pot, winners: readonly SeatId[], clockwiseAfterButton: readonly SeatId[]): PotResult {
  const share = Math.floor(pot.amount / winners.length)
  const odd = pot.amount % winners.length
  const extras = new Set(clockwiseAfterButton.filter(seat => winners.includes(seat)).slice(0, odd))
  return { ...pot, winners, awards: winners.map(seatId => ({ seatId, amount: share + Number(extras.has(seatId)) })) }
}

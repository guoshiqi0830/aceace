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

export interface ContributionLayer {
  readonly from: number
  readonly to: number
  readonly amount: number
  readonly contributors: readonly SeatId[]
  readonly eligibleSeats: readonly SeatId[]
}

/** Layers of actual contributions, before any refund or settlement. */
export function contributionLayers(entries: readonly PotContribution[]): readonly ContributionLayer[] {
  const heights = [...new Set(entries.map(row => row.contribution).filter(amount => amount > 0))].sort((left, right) => left - right)
  return heights.map((to, index) => {
    const from = heights[index - 1] ?? 0
    const contributors = entries.filter(row => row.contribution >= to)
    return {
      from, to, amount: (to - from) * contributors.length,
      contributors: contributors.map(row => row.seatId),
      eligibleSeats: contributors.filter(row => row.eligible).map(row => row.seatId),
    }
  })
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
  const live = entries.filter(row => row.eligible).map(row => row.seatId)
  const layers: { amount: number; contributors: Set<SeatId>; eligibleSeats: readonly SeatId[] }[] = []
  for (const { amount, contributors, eligibleSeats: eligible } of contributionLayers(contributions)) {
    const previous = layers.at(-1)
    // Only a change in who can win creates a separate pot. Dead chips above the last
    // live contribution stay in its pot, including when everyone but one seat folded.
    const eligibleSeats = eligible.length ? eligible : previous?.eligibleSeats ?? live
    if (previous && eligibleSeats.length === previous.eligibleSeats.length && eligibleSeats.every((seat, i) => seat === previous.eligibleSeats[i])) {
      previous.amount += amount
      for (const seatId of contributors) previous.contributors.add(seatId)
    } else {
      layers.push({ amount, eligibleSeats, contributors: new Set(contributors) })
    }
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

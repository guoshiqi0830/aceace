import type { SeatId } from "../holdem/engine"
import type { HandSummary } from "../game/match-history"
import type { ReportHand } from "./hand-summary"

export const streets = ["preflop", "flop", "turn", "river"] as const
export const ratio = (count: number, opportunities: number) => opportunities ? count / opportunities : null

export interface SeatStats {
  handsPlayed: number
  vpip: number
  pfr: number
  foldsToRaise: number
  facingRaises: number
  showdownCount: number
  allInCount: number
}

export function emptySeatStats(): SeatStats {
  return { handsPlayed: 0, vpip: 0, pfr: 0, foldsToRaise: 0, facingRaises: 0, showdownCount: 0, allInCount: 0 }
}

export function countHand(stats: SeatStats, seatId: SeatId, hand: Pick<HandSummary, "participatingSeats" | "actions" | "showdown" | "allInSeats">) {
  if (!hand.participatingSeats.includes(seatId)) return
  const preflop = hand.actions.preflop.filter(action => action.seatId === seatId)
  stats.handsPlayed++
  stats.vpip += Number(preflop.some(action => action.amount > 0))
  stats.pfr += Number(preflop.some(action => action.action.type === "raise"))
  stats.showdownCount += Number(hand.showdown.some(row => row.seatId === seatId))
  stats.allInCount += Number(hand.allInSeats.includes(seatId))
  for (const street of streets) {
    let facingRaise = false
    for (const action of hand.actions[street]) {
      if (facingRaise && action.seatId === seatId) {
        stats.facingRaises++
        stats.foldsToRaise += Number(action.action.type === "fold")
        facingRaise = false
      }
      if (action.action.type === "raise") facingRaise = action.seatId !== seatId
    }
  }
}

export function playerStats(hands: readonly ReportHand[], seatId: string) {
  const stats = emptySeatStats()
  let flops = 0, wins = 0, aggression = 0, calls = 0, threeBets = 0, chances = 0
  for (const hand of hands) {
    if (!hand.participatingSeats.includes(seatId)) continue
    countHand(stats, seatId, hand)
    const { preflop } = hand.actions
    if (hand.sawFlop && !preflop.some(a => a.seatId === seatId && a.action.type === "fold")) flops++
    if (hand.showdown.length && hand.paid.has(seatId)) wins++
    // A 3-bet opportunity requires chips beyond the first raise and a possible caller.
    let raises = 0, price = 0, acted = false
    const folded = new Set<string>()
    const stack = hand.startingStacks.find(row => row.seatId === seatId)!.stack
    for (const a of preflop) {
      if (raises === 1 && a.seatId === seatId && stack > price
        && (!acted || price - hand.big >= hand.big) && hand.startingStacks.some(
        row => row.seatId !== seatId && !folded.has(row.seatId) && row.stack > price)) {
        chances++
        if (a.action.type === "raise") threeBets++
      }
      if (a.seatId === seatId) acted = true
      if (a.action.type === "fold") folded.add(a.seatId)
      if (a.action.type === "raise") { raises++; price = a.action.to }
    }
    for (const street of ["flop", "turn", "river"] as const) {
      for (const a of hand.actions[street]) if (a.seatId === seatId) {
        if (a.action.type === "bet" || a.action.type === "raise") aggression++
        if (a.action.type === "call") calls++
      }
    }
  }
  return playerRates({ ...stats, flops, wins, aggression, calls, threeBets, chances })
}

export type PlayerCounts = SeatStats & {
  flops: number, wins: number, aggression: number, calls: number, threeBets: number, chances: number
}

export function playerRates(stats: PlayerCounts) {
  const { flops, wins, aggression, calls, threeBets, chances } = stats
  return {
    counts: stats,
    hands: stats.handsPlayed, vpip: ratio(stats.vpip, stats.handsPlayed), pfr: ratio(stats.pfr, stats.handsPlayed),
    foldToRaise: ratio(stats.foldsToRaise, stats.facingRaises), wtsd: ratio(stats.showdownCount, flops),
    wsd: ratio(wins, stats.showdownCount), threeBet: ratio(threeBets, chances),
    af: calls ? aggression / calls : aggression ? Infinity : null, allIns: stats.allInCount,
  }
}

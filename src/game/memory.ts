import type { Card } from "../holdem/cards"
import type { Action, SeatId, Street } from "../holdem/engine"
import type { HandSummary } from "./match-history"
import type { MemorySettings } from "./memory-settings"

const streets = ["preflop", "flop", "turn", "river"] as const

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

export function countHand(stats: SeatStats, seatId: SeatId, hand: HandSummary) {
  const preflop = hand.actions.preflop.filter(action => action.seatId === seatId)
  stats.handsPlayed++
  stats.vpip += Number(preflop.some(action => action.amount > 0))
  stats.pfr += Number(preflop.some(action => action.action.type === "raise"))
  stats.showdownCount += Number(hand.result.reason === "showdown")
  stats.allInCount += Number(hand.allInSeats.includes(seatId))
  for (const street of streets) {
    const actions = hand.actions[street]
    for (let i = 1; i < actions.length; i++) {
      const current = actions[i]
      const previous = actions[i - 1]
      if (current.seatId === seatId && previous.seatId !== seatId && previous.action.type === "raise") {
        stats.facingRaises++
        stats.foldsToRaise += Number(current.action.type === "fold")
      }
    }
  }
}

interface Rate {
  readonly count: number
  readonly opportunities: number
}

interface OpponentStats {
  readonly seatId: SeatId
  readonly handsPlayed: number
  readonly vpip: Rate
  readonly pfr: Rate
  readonly foldToRaise?: Rate
  readonly showdownCount: number
  readonly allInCount: number
}

interface RememberedAction {
  readonly seatId: SeatId
  readonly action: Action
  readonly amount: number
  readonly allIn?: true
}

interface RememberedHand {
  readonly handId: number
  readonly dealerSeat: SeatId
  readonly startingStacks: HandSummary["startingStacks"]
  readonly ownHoleCards: readonly Card[]
  readonly actions: Partial<Record<Street, readonly RememberedAction[]>>
  readonly board: readonly Card[]
  readonly showdown?: HandSummary["showdown"]
  readonly result: HandSummary["result"]
  readonly net: HandSummary["net"]
}

export interface SeatMemory {
  readonly completedHands: number
  readonly omittedHands: number
  readonly recentHands: readonly RememberedHand[]
  readonly opponentStats?: OpponentStats
}

function projectHand(hand: HandSummary, ownHoleCards: readonly Card[]): RememberedHand {
  const actions: RememberedHand["actions"] = {}
  for (const street of streets) {
    if (!hand.actions[street].length) continue
    actions[street] = hand.actions[street].map(({ seatId, action, amount, stack }) => ({
      seatId, action, amount, ...(amount > 0 && stack === 0 ? { allIn: true } : {}),
    }))
  }
  return {
    handId: hand.handId, dealerSeat: hand.dealerSeat, startingStacks: hand.startingStacks, ownHoleCards,
    actions, board: hand.board, ...(hand.showdown.length ? { showdown: hand.showdown } : {}),
    result: hand.result, net: hand.net,
  }
}

export function buildMemory(
  settings: MemorySettings, completedHands: number, recent: readonly { hand: HandSummary; ownHoleCards: readonly Card[] }[],
  opponent: { seatId: SeatId; stats: SeatStats } | undefined,
): SeatMemory | undefined {
  if (!settings.enabled || completedHands === 0) return
  const stats = opponent?.stats
  const opponentStats: OpponentStats | undefined = settings.opponentStats && opponent && stats?.handsPlayed ? {
    seatId: opponent.seatId, handsPlayed: stats.handsPlayed,
    vpip: { count: stats.vpip, opportunities: stats.handsPlayed },
    pfr: { count: stats.pfr, opportunities: stats.handsPlayed },
    ...(stats.facingRaises ? { foldToRaise: { count: stats.foldsToRaise, opportunities: stats.facingRaises } } : {}),
    showdownCount: stats.showdownCount, allInCount: stats.allInCount,
  } : undefined
  const memory = (recentHands: readonly RememberedHand[], stats?: OpponentStats): SeatMemory => ({
    completedHands, omittedHands: completedHands - recentHands.length, recentHands, ...(stats ? { opponentStats: stats } : {}),
  })
  const withinBudget = (candidate: SeatMemory) => JSON.stringify(candidate).length <= settings.maxHistoryChars
  let includedStats = withinBudget(memory([], opponentStats)) ? opponentStats : undefined
  let result = memory([], includedStats)
  for (let index = recent.length - 1; index >= Math.max(0, recent.length - settings.recentHands); index--) {
    const { hand, ownHoleCards } = recent[index]
    const hands = [projectHand(hand, ownHoleCards), ...result.recentHands]
    const withOlderHand = memory(hands, includedStats)
    if (withinBudget(withOlderHand)) {
      result = withOlderHand
    } else if (result.recentHands.length === 0 && includedStats && withinBudget(memory(hands))) {
      // Keep the latest hand if the aggregate is the only thing preventing it from fitting.
      includedStats = undefined
      result = memory(hands)
    } else break
  }
  return structuredClone(result)
}

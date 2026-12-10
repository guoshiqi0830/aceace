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

interface Rate {
  readonly count: number
  readonly opportunities: number
}

interface OpponentStats {
  readonly seatId: SeatId
  readonly eliminated?: true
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
  readonly result: Omit<HandSummary["result"], "pots"> & Partial<Pick<HandSummary["result"], "pots">>
  readonly participatingSeats?: HandSummary["participatingSeats"]
  readonly eliminatedSeats?: HandSummary["eliminatedSeats"]
  readonly smallBlindSeat?: SeatId
  readonly bigBlindSeat?: SeatId
  readonly net: HandSummary["net"]
}

export interface SeatMemory {
  readonly completedHands: number
  readonly omittedHands: number
  readonly recentHands: readonly RememberedHand[]
  readonly opponentStats?: OpponentStats // Existing heads-up payload.
  readonly omittedOpponentStats?: number
  readonly opponentStatsBySeat?: Readonly<Record<SeatId, OpponentStats>>
}

function projectHand(hand: HandSummary, ownHoleCards: readonly Card[], multiplayer: boolean): RememberedHand {
  const actions: RememberedHand["actions"] = {}
  for (const street of streets) {
    if (!hand.actions[street].length) continue
    actions[street] = hand.actions[street].map(({ seatId, action, amount, stack }) => ({
      seatId, action, amount, ...(amount > 0 && stack === 0 ? { allIn: true } : {}),
    }))
  }
  const { pots, ...outcome } = hand.result
  return {
    handId: hand.handId, dealerSeat: hand.dealerSeat, startingStacks: hand.startingStacks, ownHoleCards,
    actions, board: hand.board, ...(hand.showdown.length ? { showdown: hand.showdown } : {}),
    result: multiplayer ? { ...outcome, pots } : outcome, net: hand.net,
    ...(multiplayer ? {
      participatingSeats: hand.participatingSeats, eliminatedSeats: hand.eliminatedSeats,
      smallBlindSeat: hand.smallBlindSeat, bigBlindSeat: hand.bigBlindSeat,
    } : {}),
  }
}

export function buildMemory(
  settings: MemorySettings, completedHands: number, recent: readonly { hand: HandSummary; ownHoleCards: readonly Card[] }[],
  opponents: readonly { seatId: SeatId; stats: SeatStats; eliminated: boolean }[],
): SeatMemory | undefined {
  if (!settings.enabled || completedHands === 0) return
  const multiplayer = opponents.length > 1
  const rows: OpponentStats[] = settings.opponentStats ? opponents.filter(opponent => opponent.stats.handsPlayed > 0)
    .map(({ seatId, stats, eliminated }) => ({
      seatId, handsPlayed: stats.handsPlayed, ...(eliminated && multiplayer ? { eliminated: true as const } : {}),
      vpip: { count: stats.vpip, opportunities: stats.handsPlayed },
      pfr: { count: stats.pfr, opportunities: stats.handsPlayed },
      ...(stats.facingRaises ? { foldToRaise: { count: stats.foldsToRaise, opportunities: stats.facingRaises } } : {}),
      showdownCount: stats.showdownCount, allInCount: stats.allInCount,
    })) : []
  const memory = (recentHands: readonly RememberedHand[], stats: readonly OpponentStats[]): SeatMemory => ({
    completedHands, omittedHands: completedHands - recentHands.length, recentHands,
    ...(stats.length < rows.length ? { omittedOpponentStats: rows.length - stats.length } : {}),
    ...(stats.length === 0 ? {} : multiplayer
      ? { opponentStatsBySeat: Object.fromEntries(stats.map(row => [row.seatId, row])) }
      : { opponentStats: stats[0] }),
  })
  const withinBudget = (candidate: SeatMemory) => JSON.stringify(candidate).length <= settings.maxHistoryChars
  let includedStats = withinBudget(memory([], rows)) ? rows : []
  let result = memory([], includedStats)
  for (const { hand, ownHoleCards } of recent.slice(Math.max(0, recent.length - settings.recentHands)).reverse()) {
    const hands = [projectHand(hand, ownHoleCards, multiplayer), ...result.recentHands]
    const withOlderHand = memory(hands, includedStats)
    if (withinBudget(withOlderHand)) {
      result = withOlderHand
    } else if (!multiplayer && result.recentHands.length === 0 && includedStats.length && withinBudget(memory(hands, []))) {
      // Preserve the heads-up preference for the newest hand when both cannot fit.
      includedStats = []
      result = memory(hands, [])
    } else break
  }
  return structuredClone(result)
}

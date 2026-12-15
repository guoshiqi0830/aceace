import type { HandSummary, MatchRecord } from "../game/match-history"
import type { PublicAction } from "../game/views"
import type { RecordedStack } from "../game/recording-types"
import type { Street } from "../holdem/engine"

export type ReportHand = Pick<HandSummary, "handId" | "participatingSeats" | "startingStacks" | "actions" |
  "showdown" | "allInSeats" | "finalStacks" | "net"> & {
  big: number
  pot: number
  sawFlop: boolean
  paid: Set<string>
  endedAt: number
}

// Only commit at settlement. A truncated journal may end in the middle of a hand.
export function settledHands(records: readonly MatchRecord[], opening: readonly RecordedStack[], big: number) {
  const hands: ReportHand[] = []
  let stacks = opening
  let participants: readonly string[] = []
  let actions: Record<Street, PublicAction[]> = { preflop: [], flop: [], turn: [], river: [] }
  const allIn = new Set<string>()
  let sawFlop = false
  for (const event of records) {
    switch (event.type) {
      case "hand-started":
        participants = event.participatingSeats ?? stacks.filter(row => row.stack > 0).map(row => row.seatId)
        actions = { preflop: [], flop: [], turn: [], river: [] }
        allIn.clear()
        sawFlop = false
        break
      case "board-revealed": sawFlop = true; break
      case "blind-posted":
      case "action-taken":
        if (event.stack === 0 && event.amount > 0) allIn.add(event.seatId)
        if (event.type === "action-taken") actions[event.street].push(event)
        break
      case "hand-settled": {
        const { result, handId } = event
        hands.push({
          handId, big, participatingSeats: participants, startingStacks: stacks, actions, sawFlop,
          showdown: result.reason === "showdown" ? result.hands : [], allInSeats: [...allIn],
          pot: result.pot, paid: new Set(result.awards.filter(row => row.amount > 0).map(row => row.seatId)),
          endedAt: event.at, finalStacks: event.stacks,
          net: event.stacks.map(({ seatId, stack }) => ({ seatId, amount: stack - stacks.find(p => p.seatId === seatId)!.stack })),
        })
        stacks = event.stacks
      }
    }
  }
  return hands
}

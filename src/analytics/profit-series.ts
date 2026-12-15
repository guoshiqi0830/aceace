import type { ReportHand } from "./hand-summary"

export function profitSeries(hands: readonly ReportHand[], seatId: string, opening: number, big: number) {
  const stacks = [opening]
  let peak = opening, drawdown = 0
  for (const hand of hands) {
    const stack = hand.finalStacks.find(row => row.seatId === seatId)!.stack
    peak = Math.max(peak, stack)
    drawdown = Math.max(drawdown, peak - stack)
    stacks.push(stack)
  }
  return { stacks, profit: stacks.map(stack => (stack - opening) / big), drawdown, drawdownBB: drawdown / big }
}

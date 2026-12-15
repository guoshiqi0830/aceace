import { createMemo, For } from "solid-js"
import { chartRows } from "./analytics/chart"
import type { ReportPlayer } from "./analytics/match-report"
import { chips, colors } from "./table-theme"

const palette = [colors.mint, colors.gold, colors.sky, colors.error, "#D8ACFF", "#F5AED1"]
const axis = (n: number | null) => {
  if (n === null) return ""
  return Math.abs(n) >= 1e7 ? n.toExponential(1) : String(+n.toFixed(2))
}

export function ProfitChart(props: {
  players: ReportPlayer[]; selected: number; chips: boolean; width: number; height: number
}) {
  const visible = createMemo(() => props.players.filter((_, i) => props.selected < 0 || props.selected === i))
  const ink = (p: ReportPlayer) => palette[props.players.indexOf(p)]
  const width = () => Math.max(8, props.width - 10)
  const graph = createMemo(() => chartRows(visible().map(p => props.chips ? p.stacks : p.profit), width(),
    Math.max(4, Math.min(24, props.height - visible().length - 4))))
  const hands = () => props.players[0].profit.length - 1
  const ticks = createMemo(() => {
    const n = hands()
    const intervals = Math.min(n, Math.max(1, Math.min(6, Math.floor(width() / 10))))
    const line = Array<string>(width()).fill(" ")
    for (let i = 0; i <= intervals; i++) {
      const hand = Math.round(n * i / intervals)
      const label = String(hand)
      const x = Math.round(hand * (line.length - 1) / n)
      const left = Math.max(0, Math.min(line.length - label.length, x - Math.floor(label.length / 2)))
      line.splice(left, label.length, ...label)
    }
    return "    Hands " + line.join("")
  })
  return <box flexShrink={0}>
    <text fg={colors.gold}>{props.chips ? "Stack · chips" : "Cumulative profit · BB"}</text>
    <For each={graph()}>{row =>
      <box height={1} flexDirection="row">
        <text fg={colors.muted}>{axis(row.label).padStart(9) + "│"}</text>
        <For each={row.segments}>{s =>
          <text fg={s.owner === -1 ? colors.border : s.owner === -2 ? colors.ink : ink(visible()[s.owner])}>{s.text}</text>
        }</For>
      </box>
    }</For>
    <text height={1} fg={colors.dim} wrapMode="none">{ticks()}</text>
    <For each={visible()}>{p =>
      <text fg={ink(p)} wrapMode="word">
        {`● ${p.name}   ${props.chips ? chips(p.stack) : p.netBB.toFixed(2) + " BB"}   Max DD ${props.chips ? chips(p.drawdown) : p.drawdownBB.toFixed(2) + " BB"}`}
      </text>
    }</For>
  </box>
}

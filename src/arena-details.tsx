import { TextAttributes } from "@opentui/core"
import { For } from "solid-js"
import type { SeatLabel } from "./game/controller"
import type { PotView, TableView } from "./game/views"
import { avatarGlyph } from "./player-identity"
import { chips, colors, seatName, signedChips } from "./table-theme"

function layerRows(layers: PotView): string[] {
  return [...layers.matched.map(layer => ({ layer, label: "Matched" })), ...layers.unmatched.map(layer => ({ layer, label: "Unmatched" }))]
    .flatMap(({ label, layer }) => [
      `${label} ${chips(layer.amount)} · ${layer.from}–${layer.to} per seat`,
      `  Contributors ${layer.contributors.join(" / ")}`,
      `  Eligible now ${layer.eligibleSeats.join(" / ") || "–"}`,
    ])
}

export function potDetailRows(view: TableView): string[] {
  const hand = view.hand
  if (!hand) return []
  if (hand.result?.pots) {
    const result = hand.result
    return [
      `${result.reason === "showdown" ? "Showdown" : "By fold"} · Total awarded ${chips(result.pot)}`,
      ...result.pots!.flatMap(pot => [
        `${pot.id === 0 ? "Main pot" : `Side pot ${pot.id}`} · ${chips(pot.amount)}`,
        `  Contributors ${pot.contributors.join(" / ")}`,
        `  Eligible ${pot.eligibleSeats.join(" / ")}`,
        `  Paid ${pot.awards.map(row => `${row.seatId} +${chips(row.amount)}`).join(" / ")}`,
      ]),
      ...(result.players ?? []).filter(player => hand.positions?.participatingSeats.includes(player.seatId))
        .map(player => `${player.seatId} · Net ${signedChips(player.net)} · Stack ${chips(player.stack)}${result.eliminatedSeats?.includes(player.seatId) ? " · OUT" : ""}`),
    ]
  }
  return [
    `Total pot ${chips(hand.pot)} · Current contributions`,
    ...(hand.layers ? layerRows(hand.layers) : []),
    ...(hand.ifCall ? [
      `If ${hand.ifCall.seatId} calls ${chips(hand.ifCall.amount)} · Hypothetical layers`,
      ...layerRows(hand.ifCall.layers),
    ] : []),
  ]
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

export function wrapDetailRows(rows: readonly string[], width: number): string[] {
  const limit = Math.max(4, width)
  return rows.flatMap(row => {
    const lines: string[] = []
    let line = ""
    for (const { segment } of graphemes.segment(row)) {
      if (Bun.stringWidth(line + segment) > limit) {
        const space = line.lastIndexOf(" ")
        if (space > 2) { lines.push(line.slice(0, space)); line = line.slice(space + 1) }
        else { lines.push(line); line = "" }
      }
      line += segment
    }
    return [...lines, line.trimEnd()]
  })
}

export function ArenaDetails(props: { title: string; rows: readonly string[]; offset?: number; limit?: number }) {
  return <box width="100%" flexGrow={1} minHeight={0} border borderStyle="rounded" borderColor={colors.border}
    paddingX={1} backgroundColor={colors.panel}>
    <text height={1} fg={colors.gold} attributes={TextAttributes.BOLD} wrapMode="none" truncate>{props.title}</text>
    <For each={props.rows.slice(props.offset ?? 0, (props.offset ?? 0) + (props.limit ?? props.rows.length))}>
      {line => <text height={1} fg={colors.ink} wrapMode="none" truncate>{line}</text>}
    </For>
  </box>
}

export function arenaRankingRows(view: TableView, seats: readonly SeatLabel[], initial: ReadonlyMap<string, number>) {
  return (view.matchResult?.rankings ?? []).map(({ seatId, stack, rank }) => {
    const identity = seats.find(seat => seat.seatId === seatId)
    const avatar = avatarGlyph(identity?.avatarId ?? "bot")
    const net = stack - (initial.get(seatId) ?? stack)
    const out = view.players.find(player => player.seatId === seatId)?.status === "eliminated"
    return `#${rank}  ${avatar} ${seatName(seats, seatId)} [${seatId}] · ${chips(stack)} (${signedChips(net)})${out ? " · OUT" : ""}`
  })
}

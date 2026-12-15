import { TextAttributes, type BoxRenderable } from "@opentui/core"
import { Show } from "solid-js"
import type { Card as CardValue } from "./holdem/cards"
import { cardWidth } from "./table-layout"
import { colors } from "./table-theme"

const suits = { c: "♣", d: "♦", h: "♥", s: "♠" } as const
const suitGlyph = (card: CardValue) => suits[card[1] as keyof typeof suits]
const cardRank = (card: CardValue) => card[0] === "T" ? "10" : card[0]

export function Card(props: { card?: CardValue | null; compact: boolean; tall?: boolean; featured?: boolean; flip?: number; highlight?: boolean; dim?: boolean; anchor?: (box: BoxRenderable) => void }) {
  const size = () => cardWidth(props.compact, props.featured, props.tall)
  const progress = () => Math.max(0, Math.min(1, props.flip ?? 1))
  const visibleWidth = () => Math.max(1, Math.round(size() * Math.abs(Math.cos(Math.PI * progress()))))
  const back = () => props.card === null || (props.card !== undefined && progress() < 0.5)
  const pattern = () => {
    if (!back()) return props.compact ? "·" : "┄ ┄"
    if (visibleWidth() < 5) return "◆"
    if (props.tall) return "╱╲╱╲╱\n╲╱╲╱╲\n╱╲◆╲╱\n╲╱╲╱╲\n╱╲╱╲╱"
    return props.compact ? "░◆░" : "╱╲╱╲╱\n╲╱◆╱╲\n╱╲╱╲╱"
  }
  const red = () => props.card?.[1] === "h" || props.card?.[1] === "d"
  const faceInk = () => props.dim ? colors.muted : red() ? colors.redSuit : colors.blackSuit

  return (
    <box width={size()} height={props.compact ? 1 : props.tall ? 5 : 3} alignItems="center" ref={box => props.anchor?.(box)}>
      <box width={visibleWidth()} height="100%" justifyContent="center" alignItems="center"
        backgroundColor={props.dim ? colors.empty : back() ? colors.back : props.card ? (props.highlight ? colors.gold : colors.face) : colors.empty}>
        <Show when={!back() && props.card} fallback={
          <text fg={back() && !props.dim ? colors.muted : colors.dim} wrapMode="none">
            {pattern()}
          </text>
        }>
          {(card) => (
            <Show when={!props.compact && visibleWidth() >= 5} fallback={
              <text fg={faceInk()} attributes={TextAttributes.BOLD} wrapMode="none">
                {visibleWidth() >= 3 ? cardRank(card()) + suitGlyph(card()) : suitGlyph(card())}
              </text>
            }>
              <text width="100%" paddingLeft={1} fg={faceInk()} attributes={TextAttributes.BOLD}>{cardRank(card())}</text>
              <text marginY={props.tall ? 1 : 0} fg={faceInk()} attributes={TextAttributes.BOLD}>{suitGlyph(card())}</text>
              <text alignSelf="flex-end" paddingRight={1} fg={faceInk()} attributes={TextAttributes.BOLD}>{cardRank(card())}</text>
            </Show>
          )}
        </Show>
      </box>
    </box>
  )
}

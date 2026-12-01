import { TextAttributes } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import { useTableReplay } from "./table-replay"

const colors = {
  background: "#111816",
  felt: "#183B31",
  panel: "#1E2926",
  border: "#4C665D",
  ink: "#F1EBDD",
  muted: "#B0C2B8",
  gold: "#F1CD82",
  face: "#F0E6CC",
  blackSuit: "#152620",
  redSuit: "#9E302B",
  back: "#356253",
  empty: "#234A3E",
  error: "#FFAA9E",
}

const sample = {
  hand: "07",
  blinds: "5/10",
  pot: 110,
  call: 30,
  minimumRaise: 60,
  maximumRaise: 960,
  board: ["Q♥", "9♠", "4♣"],
  history: ["Preflop · You raise to 40", "Preflop · Vela calls 40", "Flop · Vela bets 30"],
}

const actions = ["Fold", `Call ${sample.call}`, "Raise", "All-in"] as const
const raiseIndex = actions.indexOf("Raise")

function Card(props: { face?: string; back?: boolean; compact: boolean; flip?: number }) {
  const size = () => (props.compact ? 5 : 7)
  const progress = () => Math.max(0, Math.min(1, props.flip ?? 1))
  const visibleWidth = () => Math.max(1, Math.round(size() * Math.abs(2 * progress() - 1)))
  const back = () => props.back || (props.face && progress() < 0.5)
  const red = () => /[♥♦]/u.test(props.face ?? "")

  return (
    <box width={size()} height={props.compact ? 1 : 3} alignItems="center">
      <box width={visibleWidth()} height="100%" justifyContent="center" alignItems="center"
        backgroundColor={back() ? colors.back : props.face ? colors.face : colors.empty}>
        <text fg={props.face && !back() ? (red() ? colors.redSuit : colors.blackSuit) : colors.muted}>
          {visibleWidth() < 2 ? "" : back() ? "░░" : (props.face ?? "·")}
        </text>
      </box>
    </box>
  )
}

function Seat(props: { player: boolean; compact: boolean; dealt: boolean }) {
  return (
    <box alignItems="center">
      <text fg={props.player ? colors.gold : colors.muted} attributes={TextAttributes.BOLD}>
        {props.player ? "▸ YOU  ·  BTN / SB" : "VELA  ·  BB"}
      </text>
      <text fg={colors.ink}>{props.player ? "960 chips  ·  0 in" : "930 chips  ·  30 in"}</text>
      <box flexDirection="row" gap={1} marginTop={props.compact ? 0 : 1}>
        <Card face={props.player && props.dealt ? "A♠" : undefined} back={!props.player && props.dealt} compact={props.compact} />
        <Card face={props.player && props.dealt ? "Q♣" : undefined} back={!props.player && props.dealt} compact={props.compact} />
      </box>
    </box>
  )
}

function History() {
  return (
    <box border borderColor={colors.border} width="100%" height="100%" paddingX={1} backgroundColor={colors.panel}>
      <text fg={colors.gold} attributes={TextAttributes.BOLD}>ACTION HISTORY</text>
      <text fg={colors.ink}>Vela · Local Bot</text>
      <text fg={colors.muted}>Status · Your turn</text>
      <box marginTop={1}>
        <For each={sample.history}>{(entry) => <text fg={colors.muted}>{entry}</text>}</For>
      </box>
    </box>
  )
}

export function PokerTable() {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const replay = useTableReplay()
  const wide = () => dimensions().width >= 94
  const compact = () => dimensions().height < 29 || dimensions().width < 58
  const fits = () => dimensions().width >= 42 && dimensions().height >= 18
  const [historyOpen, setHistoryOpen] = createSignal(false)
  const [selected, setSelected] = createSignal(1)
  const [editing, setEditing] = createSignal(false)
  const [amount, setAmount] = createSignal(String(sample.minimumRaise))
  const [notice, setNotice] = createSignal("")
  const [invalid, setInvalid] = createSignal(false)

  useKeyboard((key) => {
    if (key.name === "escape") {
      key.preventDefault()
      if (!wide() && historyOpen()) setHistoryOpen(false)
      else renderer.destroy()
      return
    }
    if (!fits() || key.ctrl || key.meta) return

    if (key.name === "tab") {
      key.preventDefault()
      setEditing(!editing())
      if (editing()) setSelected(raiseIndex)
    } else if (key.name === "r") {
      key.preventDefault()
      setHistoryOpen(false)
      replay.play()
    } else if (key.name === "m") {
      key.preventDefault()
      replay.toggle()
    } else if (key.name === "h" && !wide()) {
      key.preventDefault()
      replay.finish()
      setHistoryOpen(!historyOpen())
    } else if (!editing() && (key.name === "left" || key.name === "right")) {
      key.preventDefault()
      const offset = key.name === "left" ? -1 : 1
      setSelected((current) => (current + offset + actions.length) % actions.length)
      setNotice("")
    } else if (key.name === "return") {
      key.preventDefault()

      if (selected() === raiseIndex && !editing()) {
        setEditing(true)
        return
      }

      const value = Number(amount())
      if (editing() && (!/^\d+$/.test(amount()) || value < sample.minimumRaise || value > sample.maximumRaise)) {
        setInvalid(true)
        setNotice(`Enter ${sample.minimumRaise}–${sample.maximumRaise} chips.`)
        return
      }

      replay.finish()
      setInvalid(false)
      setNotice(`Preview · ${editing() ? `Raise to ${value}` : actions[selected()]}`)
      setEditing(false)
    }
  })

  return (
    <box width="100%" height="100%" paddingX={1} backgroundColor={colors.background}>
      <Show when={fits()} fallback={<text fg={colors.gold}>AceAce · Enlarge pane · Esc exits</text>}>
        <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
          <text fg={colors.gold} attributes={TextAttributes.BOLD}>♠ AceAce</text>
          <text fg={colors.muted}>DEMO · HAND {sample.hand} · BLINDS {sample.blinds}</text>
        </box>
        <box flexGrow={1} minHeight={0} flexDirection="row" gap={1}>
          <Show
            when={wide() || !historyOpen()}
            fallback={<History />}
          >
            <box flexGrow={1} minWidth={0} border borderColor={colors.border} alignItems="center" justifyContent="space-around" backgroundColor={colors.felt}>
              <Seat player={false} compact={compact()} dealt={replay.frame().deal === 1} />
              <box alignItems="center">
                <text fg={colors.gold} attributes={TextAttributes.BOLD}>
                  {replay.frame().deal === 1 ? "FLOP" : "DEALING"}  ·  POT {replay.frame().chips === 1 ? sample.pot : sample.pot - sample.call}
                </text>
                <box flexDirection="row" gap={1} marginTop={compact() ? 0 : 1}>
                  <For each={sample.board}>
                    {(face, index) => <Card face={face} flip={replay.frame().flip * sample.board.length - index()} compact={compact()} />}
                  </For>
                  <Card compact={compact()} />
                  <Card compact={compact()} />
                </box>
              </box>
              <Seat player compact={compact()} dealt={replay.frame().deal === 1} />
              <table-motion position="absolute" width="100%" height="100%" zIndex={1} frame={replay.frame()} />
            </box>
            <Show when={wide()}>
              <box width={29} flexShrink={0}><History /></box>
            </Show>
          </Show>
        </box>
        <box height={5} flexShrink={0} paddingX={1} backgroundColor={colors.panel}>
          <box flexDirection="row" gap={1} height={1}>
            <For each={actions}>
              {(action, index) => (
                <text
                  fg={index() === selected() ? colors.blackSuit : colors.ink}
                  bg={index() === selected() ? colors.gold : colors.back}
                >
                  {` ${action} `}
                </text>
              )}
            </For>
          </box>
          <box flexDirection="row" height={1} gap={1}>
            <text fg={colors.muted}>Raise to</text>
            <input
              width={7}
              value={amount()}
              focused={editing()}
              backgroundColor={colors.empty}
              focusedBackgroundColor={colors.face}
              textColor={colors.ink}
              focusedTextColor={colors.blackSuit}
              onInput={(value) => {
                setAmount(value)
                setInvalid(false)
                setNotice("")
              }}
            />
            <text fg={colors.muted}>{sample.minimumRaise}–{sample.maximumRaise}</text>
          </box>
          <text fg={invalid() ? colors.error : colors.gold}>{notice() || "Your turn"}</text>
          <text fg={colors.muted}>←/→ Select · Tab Amount · Enter OK</text>
          <text fg={colors.muted}>
            {`R Replay · M Motion ${replay.enabled() ? "on" : "off"} · ${wide() ? "Esc Exit" : "H Log · Esc"}`}
          </text>
        </box>
      </Show>
    </box>
  )
}

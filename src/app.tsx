import { Show, createSignal } from "solid-js"
import { DEFAULT_TIMEOUT_MS } from "./game/agent"
import { LocalBot } from "./game/bot"
import { CodexAgent } from "./game/codex-agent"
import { GameController, type SeatController } from "./game/controller"
import { resolveModelKey, type ModelCatalog } from "./game/model-config"
import { OpenAICompatibleAgent } from "./game/openai-agent"
import { HoldemEngine } from "./holdem/engine"
import { Lobby, type LobbySelection } from "./lobby"
import { PokerTable } from "./table"
import { nextAnimationSpeed, type AnimationSpeed } from "./table-animation"
import { defaultEffects, type EffectsConfig } from "./effects-config"

export function App(props: { catalog: ModelCatalog; effects?: EffectsConfig }) {
  const [controller, setController] = createSignal<GameController | null>(null)
  const effects = props.effects ?? defaultEffects
  const [speed, setSpeed] = createSignal<AnimationSpeed>(effects.speed)
  const cycleSpeed = () => setSpeed(nextAnimationSpeed)

  function createAgent(seatId: string, modelId: string | null, localName: string): SeatController {
    if (!modelId) return { type: "agent", seatId, name: localName, agent: new LocalBot(undefined, 280), timeoutMs: DEFAULT_TIMEOUT_MS }
    const model = props.catalog.models.find(({ id }) => id === modelId)
    if (!model) throw new Error("Choose an available model")
    return {
      type: "agent", seatId, name: model.name, modelId: model.id, timeoutMs: model.timeoutMs,
      agent: model.provider === "codex" ? new CodexAgent(model) : new OpenAICompatibleAgent(model, resolveModelKey(model)),
    }
  }

  function start(selection: LobbySelection): string | undefined {
    try {
      const human = selection.mode === "human"
      const first: SeatController = human ? { type: "human", seatId: "one", name: "You" } : createAgent("one", selection.firstModel, "Local Bot 1")
      const second = createAgent("two", selection.secondModel, human ? "Local Bot" : "Local Bot 2")
      const seats: [SeatController, SeatController] = first.name === second.name
        ? [{ ...first, name: `${first.name} #1` }, { ...second, name: `${second.name} #2` }] : [first, second]
      const match = new GameController({
        seats, maxHands: selection.maxHands,
        createEngine: () => new HoldemEngine({ players: [{ seatId: first.seatId, stack: 1000 }, { seatId: second.seatId, stack: 1000 }] }),
      })
      if (match.startMatch()) setController(match)
      else return "Could not start match"
    } catch (error) {
      return error instanceof Error ? error.message : "Could not start match"
    }
  }

  return (
    <Show when={controller()} keyed fallback={<Lobby catalog={props.catalog} start={start} speed={speed()} cycleSpeed={cycleSpeed} />}>
      {(match) => <PokerTable controller={match} effects={effects} speed={speed()} cycleSpeed={cycleSpeed} onLobby={() => setController(null)} />}
    </Show>
  )
}

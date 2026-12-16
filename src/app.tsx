import { Match, Switch, createSignal } from "solid-js"
import { loadConfig, type LoadedConfig } from "./config"
import { type EffectsConfig } from "./effects-config"
import { GameController } from "./game/controller"
import { CredentialStore } from "./game/credentials"
import { captureMatchSetup, createMatchSeats, recordingSeats, type MatchSelection } from "./game/match-setup"
import { HoldemEngine } from "./holdem/engine"
import { availableProfile, initialSeats } from "./lobby-seats"
import { Lobby, type LobbyDraft } from "./lobby"
import { ExperimentBrowser } from "./experiment-browser"
import { MatchLibrary } from "./match-library"
import { defaultStakes, type Stakes } from "./stakes"
import { Settings } from "./settings"
import { PokerTable } from "./table"
import { nextAnimationSpeed, type AnimationSpeed } from "./table-animation"

type Screen = "lobby" | "settings" | "history" | "lab" | { controller: GameController; effects: EffectsConfig }

export function App(props: {
  initialConfig: LoadedConfig
  initialStakes?: Stakes
  onStakes?: (stakes: Stakes) => void
  onMatch?: (controller: GameController | null) => void
}) {
  const credentials = new CredentialStore()
  const [loaded, setLoaded] = createSignal(props.initialConfig)
  const [screen, navigate] = createSignal<Screen>("lobby")
  const back = () => navigate("lobby")
  const [lobby, setLobby] = createSignal<LobbyDraft>({
    menu: "human", stakes: props.initialStakes ?? defaultStakes, human: initialSeats(""), spectator: initialSeats("20"),
  })
  const [speed, setSpeed] = createSignal<AnimationSpeed>(loaded().data.game.effects.speed)
  const cycleSpeed = () => setSpeed(nextAnimationSpeed)

  function applyConfig(next: LoadedConfig) {
    credentials.retainConnections(next.data.models)
    setLoaded(next)
    setSpeed(next.data.game.effects.speed)
    const available = (id: string) => availableProfile(next.data, id).id
    setLobby(state => ({ ...state, human: { ...state.human, profiles: state.human.profiles.map(available) },
      spectator: { ...state.spectator, profiles: state.spectator.profiles.map(available) },
    }))
  }

  function start(selection: MatchSelection): string | undefined {
    try {
      const config = loaded().data
      const { small, big, stack } = lobby().stakes
      const setup = captureMatchSetup(config, selection)
      const seats = createMatchSeats(setup, credentials)
      const match = new GameController({
        seats, maxHands: setup.maxHands,
        traceSecrets: credentials.recordingSecrets(setup.seats.flatMap(seat => seat.type === "agent" && seat.model ? [seat.model] : [])),
        recording: { mode: config.game.recording ?? "public", seats: startedAt => recordingSeats(setup, seats, startedAt) },
        createEngine: () => new HoldemEngine({
          players: seats.map(({ seatId }) => ({ seatId, stack })), blinds: { small, big }, maxHands: setup.maxHands,
        }),
      })
      if (match.startMatch()) {
        props.onStakes?.(lobby().stakes)
        props.onMatch?.(match)
        navigate({ controller: match, effects: setup.effects })
      }
      else return "Could not start match"
    } catch (error) {
      return error instanceof Error ? error.message : "Could not start match"
    }
  }

  const match = () => {
    const current = screen()
    return typeof current === "object" && current
  }

  return (
    <Switch fallback={
      <Lobby config={loaded()} credentials={credentials} draft={lobby()} update={patch => setLobby(state => ({ ...state, ...patch }))}
        start={start} openSettings={() => navigate("settings")} openHistory={() => navigate("history")} openLab={() => navigate("lab")} speed={speed()} cycleSpeed={cycleSpeed} />
    }>
      <Match when={screen() === "settings"}>
        <Settings saved={loaded()} credentials={credentials} onUpdate={applyConfig} reload={loadConfig} onBack={back} />
      </Match>
      <Match when={screen() === "lab"}><ExperimentBrowser config={loaded().data} onBack={back} /></Match>
      <Match when={screen() === "history"}>
        <MatchLibrary speed={speed()} effects={loaded().data.game.effects} cycleSpeed={cycleSpeed} onBack={back} />
      </Match>
      <Match when={match()} keyed>
        {game => <PokerTable controller={game.controller} effects={game.effects} speed={speed()} cycleSpeed={cycleSpeed}
          onLobby={() => { props.onMatch?.(null); back() }} />}
      </Match>
    </Switch>
  )
}

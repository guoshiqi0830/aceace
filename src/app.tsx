import { Show, createSignal } from "solid-js"
import { loadConfig, type LoadedConfig } from "./config"
import { type EffectsConfig } from "./effects-config"
import { GameController } from "./game/controller"
import { CredentialStore } from "./game/credentials"
import { captureMatchSetup, createMatchSeats, recordingSeats, type MatchSelection } from "./game/match-setup"
import { HoldemEngine } from "./holdem/engine"
import { availableProfile, initialSeats } from "./lobby-seats"
import { Lobby, type LobbyDraft } from "./lobby"
import { MatchLibrary } from "./match-library"
import { Settings } from "./settings"
import { PokerTable } from "./table"
import { nextAnimationSpeed, type AnimationSpeed } from "./table-animation"

export function App(props: { initialConfig: LoadedConfig; onMatch?: (controller: GameController | null) => void }) {
  const credentials = new CredentialStore()
  const [loaded, setLoaded] = createSignal(props.initialConfig)
  const [playing, setPlaying] = createSignal<{ controller: GameController; effects: EffectsConfig } | null>(null)
  const [settings, setSettings] = createSignal(false)
  const [history, setHistory] = createSignal(false)
  const [lobby, setLobby] = createSignal<LobbyDraft>({
    menu: "human", human: initialSeats(""), spectator: initialSeats("20"),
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
      const setup = captureMatchSetup(config, selection)
      const seats = createMatchSeats(setup, credentials)
      const match = new GameController({
        seats, maxHands: setup.maxHands,
        traceSecrets: credentials.recordingSecrets(setup.seats.flatMap(seat => seat.type === "agent" && seat.model ? [seat.model] : [])),
        recording: { mode: config.game.recording ?? "public", seats: startedAt => recordingSeats(setup, seats, startedAt) },
        createEngine: () => new HoldemEngine({ players: seats.map(({ seatId }) => ({ seatId, stack: 1000 })), maxHands: setup.maxHands }),
      })
      if (match.startMatch()) {
        props.onMatch?.(match)
        setPlaying({ controller: match, effects: setup.effects })
      }
      else return "Could not start match"
    } catch (error) {
      return error instanceof Error ? error.message : "Could not start match"
    }
  }

  return (
    <Show when={playing()} keyed fallback={
      <Show when={settings()} fallback={
        <Show when={history()} fallback={
          <Lobby config={loaded()} credentials={credentials} draft={lobby()} update={patch => setLobby(state => ({ ...state, ...patch }))}
            start={start} openSettings={() => setSettings(true)} openHistory={() => setHistory(true)} speed={speed()} cycleSpeed={cycleSpeed} />
        }>
          <MatchLibrary speed={speed()} effects={loaded().data.game.effects} cycleSpeed={cycleSpeed} onBack={() => setHistory(false)} />
        </Show>
      }>
        <Settings saved={loaded()} credentials={credentials} onUpdate={applyConfig} reload={loadConfig} onBack={() => setSettings(false)} />
      </Show>
    }>
      {match => <PokerTable controller={match.controller} effects={match.effects} speed={speed()} cycleSpeed={cycleSpeed}
        onLobby={() => { props.onMatch?.(null); setPlaying(null) }} />}
    </Show>
  )
}

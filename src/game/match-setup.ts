import { localProfile, type GameConfig, type ModelConnection, type PlayerProfile } from "../config"
import { DEFAULT_TIMEOUT_MS } from "./agent"
import { LocalBot } from "./bot"
import { CredentialStore } from "./credentials"
import type { SeatController } from "./controller"
import { defaultMemory } from "./memory-settings"
import { createModelAgent } from "./model-agent"
import { httpRequestParameters } from "./model-config"
import { playerIdentity, type PlayerIdentity } from "../player-identity"
import type { RecordedSeat } from "./recording-types"

export type MatchSelection = {
  readonly mode: "human" | "spectator"
  readonly maxHands: number | null
} & (
  | { readonly firstPlayer: string; readonly secondPlayer: string }
  | { readonly playerIds: readonly string[] } // AI profiles in seat order; Play reserves the first seat for the human.
)

const seatIds = ["one", "two", "three", "four", "five", "six"] as const

type SeatSetup = ({ type: "human"; name: string } & PlayerIdentity) | { type: "agent"; profile: PlayerProfile; model?: ModelConnection }

export function captureMatchSetup(config: GameConfig, selection: MatchSelection) {
  function agent(id: string): SeatSetup {
    const profile = id === localProfile.id ? localProfile : config.players.find(row => row.id === id)
    if (!profile) throw new Error("Choose an available player profile")
    const model = config.models.find(row => row.id === profile.modelId)
    if (profile.modelId !== null && !model) throw new Error("This player's model is unavailable")
    return { type: "agent", profile, model }
  }

  const human = selection.mode === "human"
  const ids = "playerIds" in selection ? selection.playerIds
    : human ? [selection.secondPlayer] : [selection.firstPlayer, selection.secondPlayer]
  const count = ids.length + Number(human)
  if (count < 2 || count > seatIds.length) throw new Error("Choose two to six seats")
  const seats: SeatSetup[] = human ? [{ type: "human", ...config.human }, ...ids.map(agent)] : ids.map(agent)
  return structuredClone({ seats, effects: config.game.effects, maxHands: selection.maxHands, mode: selection.mode })
}

export function recordingSeats(setup: ReturnType<typeof captureMatchSetup>, seats: readonly SeatController[], startedAt: number): RecordedSeat[] {
  return setup.seats.map((entry, index) => {
    const { seatId, name, type } = seats[index]
    if (entry.type === "human") return { seatId, name, type }
    const { profile, model } = entry
    if (!model) return { seatId, name, type, statsId: profile.statsId, profileId: profile.id, provider: "local", timeoutMs: DEFAULT_TIMEOUT_MS }
    return {
      seatId, name, type, statsId: profile.statsId, profileId: profile.id, provider: model.provider, connectionId: model.id, modelId: model.model,
      timeoutMs: model.timeoutMs, memory: { ...(profile.memory ?? defaultMemory) },
      decisionRationale: profile.decisionRationale === true,
      requestOptions: model.provider === "codex" ? { reasoning_effort: model.requestOptions?.reasoning_effort ?? "low" } : httpRequestParameters(model),
      strategy: { version: 1, prompt: profile.strategyPrompt ?? "", createdAt: startedAt },
    }
  })
}

export function createMatchSeats(setup: ReturnType<typeof captureMatchSetup>, credentials = new CredentialStore()): SeatController[] {
  function seat(entry: SeatSetup, seatId: string): SeatController {
    if (entry.type === "human") return { ...entry, ...playerIdentity(entry, "human"), seatId }
    const { profile, model } = entry
    const identity = playerIdentity(profile, "agent", model)
    if (!model) return { ...identity, type: "agent", seatId, name: profile.name, agent: new LocalBot(undefined, 280), timeoutMs: DEFAULT_TIMEOUT_MS }
    const config = { ...model, strategyPrompt: profile.strategyPrompt, decisionRationale: profile.decisionRationale }
    return {
      ...identity, type: "agent", seatId, name: profile.name, modelId: model.id, timeoutMs: model.timeoutMs,
      memory: { ...(profile.memory ?? defaultMemory) }, agent: createModelAgent(config, credentials),
    }
  }
  const seats = setup.seats.map((entry, index) => seat(entry, seatIds[index]))
  const local = setup.seats.every(row => row.type === "agent" && row.profile.id === localProfile.id)
  return seats.map((player, index) => {
    const namesakes = seats.filter(other => other.name === player.name)
    return namesakes.length === 1 ? player : { ...player,
      name: `${player.name} ${local ? "" : "#"}${seats.slice(0, index + 1).filter(other => other.name === player.name).length}`,
    }
  })
}

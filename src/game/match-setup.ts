import { localProfile, type GameConfig, type ModelConnection, type PlayerProfile } from "../config"
import { DEFAULT_TIMEOUT_MS } from "./agent"
import { LocalBot } from "./bot"
import { CredentialStore } from "./credentials"
import type { SeatController } from "./controller"
import { defaultMemory } from "./memory-settings"
import { createModelAgent } from "./model-agent"
import { httpRequestParameters } from "./model-config"
import type { RecordedSeat } from "./recording-types"

export interface MatchSelection {
  readonly mode: "human" | "spectator"
  readonly firstPlayer: string
  readonly secondPlayer: string
  readonly maxHands: number | null
}

type SeatSetup = { type: "human"; name: string } | { type: "agent"; profile: PlayerProfile; model?: ModelConnection }

export function captureMatchSetup(config: GameConfig, selection: MatchSelection) {
  function agent(id: string): SeatSetup {
    const profile = id === localProfile.id ? localProfile : config.players.find(row => row.id === id)
    if (!profile) throw new Error("Choose an available player profile")
    const model = config.models.find(row => row.id === profile.modelId)
    if (profile.modelId !== null && !model) throw new Error("This player's model is unavailable")
    return { type: "agent", profile, model }
  }

  const seats: [SeatSetup, SeatSetup] = [
    selection.mode === "human" ? { type: "human", name: config.human.name } : agent(selection.firstPlayer),
    agent(selection.secondPlayer),
  ]
  return structuredClone({ seats, effects: config.game.effects, maxHands: selection.maxHands, mode: selection.mode })
}

export function recordingSeats(setup: ReturnType<typeof captureMatchSetup>, seats: readonly SeatController[], startedAt: number): RecordedSeat[] {
  return setup.seats.map((entry, index) => {
    const { seatId, name, type } = seats[index]
    if (entry.type === "human") return { seatId, name, type }
    const { profile, model } = entry
    if (!model) return { seatId, name, type, profileId: profile.id, provider: "local", timeoutMs: DEFAULT_TIMEOUT_MS }
    return {
      seatId, name, type, profileId: profile.id, provider: model.provider, connectionId: model.id, modelId: model.model,
      timeoutMs: model.timeoutMs, memory: { ...(profile.memory ?? defaultMemory) },
      decisionRationale: profile.decisionRationale === true,
      requestOptions: model.provider === "codex" ? { reasoning_effort: model.requestOptions?.reasoning_effort ?? "low" } : httpRequestParameters(model),
      strategy: { version: 1, prompt: profile.strategyPrompt ?? "", createdAt: startedAt },
    }
  })
}

export function createMatchSeats(setup: ReturnType<typeof captureMatchSetup>, credentials = new CredentialStore()): [SeatController, SeatController] {
  function seat(entry: SeatSetup, seatId: string): SeatController {
    if (entry.type === "human") return { ...entry, seatId }
    const { profile, model } = entry
    if (!model) return { type: "agent", seatId, name: profile.name, agent: new LocalBot(undefined, 280), timeoutMs: DEFAULT_TIMEOUT_MS }
    const config = { ...model, strategyPrompt: profile.strategyPrompt, decisionRationale: profile.decisionRationale }
    return {
      type: "agent", seatId, name: profile.name, modelId: model.id, timeoutMs: model.timeoutMs,
      memory: { ...(profile.memory ?? defaultMemory) }, agent: createModelAgent(config, credentials),
    }
  }
  const first = seat(setup.seats[0], "one")
  const second = seat(setup.seats[1], "two")
  if (first.name !== second.name) return [first, second]
  const local = first.name === localProfile.name && setup.seats.every(row => row.type === "agent" && row.profile.id === localProfile.id)
  return [{ ...first, name: `${first.name} ${local ? "" : "#"}1` }, { ...second, name: `${second.name} ${local ? "" : "#"}2` }]
}

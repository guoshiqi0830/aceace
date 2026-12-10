import { localProfile, type GameConfig } from "./config"
import type { CredentialStore } from "./game/credentials"

export interface LobbySeats {
  readonly count: number
  readonly profiles: readonly string[]
  readonly limit: string
}

export const initialSeats = (limit: string): LobbySeats => ({ count: 2, profiles: Array(6).fill(localProfile.id), limit })

export function availableProfile(config: GameConfig, id: string) {
  return config.players.find(profile => profile.id === id) ?? localProfile
}

export function fillSeats(seats: LobbySeats, offset: number, choices: readonly string[], random = Math.random): LobbySeats {
  return { ...seats, profiles: seats.profiles.map((profile, index) =>
    index >= offset && index < seats.count ? (choices[Math.floor(random() * choices.length)] ?? localProfile.id) : profile) }
}

export function randomProfiles(config: GameConfig, credentials: CredentialStore, codexAvailable: boolean): string[] {
  return [localProfile.id, ...config.players.filter(profile => {
    if (profile.modelId === null) return true
    const model = config.models.find(row => row.id === profile.modelId)
    if (!model) return false
    return model.provider === "codex" ? codexAvailable : credentials.status(model) !== "Missing"
  }).map(profile => profile.id)]
}

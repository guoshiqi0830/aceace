import type { PlayerIdentity } from "../player-identity"
import type { MatchResult, SeatId } from "../holdem/engine"
import type { MemorySettings } from "./memory-settings"
import type { RequestOptions } from "./model-config"

export type RecordingMode = "off" | "public" | "full"
export type RecordingStatus = { readonly mode: RecordingMode; readonly status: "off" | "recording" | "saving" | "saved" | "error"; readonly path?: string }
export type MatchStatus = "running" | "completed" | "abandoned" | "interrupted"
export type RecordedStack = { readonly seatId: SeatId; readonly stack: number }
export type FinalResult = (
  | { readonly kind: "bust"; readonly winner: SeatId }
  | { readonly kind: "hand-limit"; readonly leader: SeatId }
  | { readonly kind: "tie" | "abandoned" | "interrupted" }
) & { readonly players: readonly (RecordedStack & { readonly net?: number })[]; readonly pot: number; readonly rankings?: MatchResult["rankings"] }

// Opaque, opt-in profile identity. Never derive it from a model, name or prompt.
export const validStatsId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

export interface RecordedSeat extends PlayerIdentity {
  readonly seatId: SeatId
  readonly name: string
  readonly type: "human" | "agent"
  readonly statsId?: string
  readonly profileId?: string
  readonly provider?: "local" | "openai-compatible" | "codex"
  readonly modelId?: string
  readonly connectionId?: string
  readonly requestOptions?: RequestOptions
  readonly timeoutMs?: number
  readonly memory?: MemorySettings
  readonly decisionRationale?: boolean
  readonly strategy?: { readonly version: 1; readonly prompt: string; readonly createdAt: number; readonly redacted?: boolean }
}

export interface MatchMetadata {
  readonly schemaVersion: 1 | 2
  readonly matchId: string
  readonly gameVersion?: string
  readonly recordingMode: Exclude<RecordingMode, "off">
  readonly config: {
    readonly mode: "human" | "spectator"
    readonly seats: readonly RecordedSeat[]
    readonly startingStacks: readonly RecordedStack[]
    readonly blinds: { readonly small: number; readonly big: number }
    readonly maxHands: number | null
  }
  readonly startedAt: number
  readonly endedAt: number | null
  readonly status: MatchStatus
  readonly completedHands: number
  readonly lastSequence: number
  readonly recordCount: number
  readonly integrity: "pending" | "complete" | "incomplete"
  readonly finalResult: FinalResult | null
}

export function recordingMode(value: unknown): value is RecordingMode {
  return value === "off" || value === "public" || value === "full"
}

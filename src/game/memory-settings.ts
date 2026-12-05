export interface MemorySettings {
  readonly enabled: boolean
  readonly recentHands: number
  readonly maxHistoryChars: number
  readonly opponentStats: boolean
}

export const defaultMemory: MemorySettings = { enabled: true, recentHands: 5, maxHistoryChars: 8000, opponentStats: true }

export function parseMemorySettings(value: unknown): MemorySettings | undefined {
  if (value === undefined) return
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid memory settings")
  const { enabled = true, opponentStats = true, recentHands = 5, maxHistoryChars = 8000 } = value as Record<string, unknown>
  if (typeof enabled !== "boolean" || typeof opponentStats !== "boolean") throw new Error("memory toggles must be boolean")
  if (typeof recentHands !== "number" || !Number.isInteger(recentHands) || recentHands < 0 || recentHands > 50) {
    throw new Error("memory recentHands must be an integer from 0 to 50")
  }
  if (typeof maxHistoryChars !== "number" || !Number.isInteger(maxHistoryChars) || maxHistoryChars < 128 || maxHistoryChars > 50_000) {
    throw new Error("memory maxHistoryChars must be an integer from 128 to 50000")
  }
  return { enabled, recentHands, maxHistoryChars, opponentStats }
}

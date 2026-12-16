import { createHash } from "node:crypto"

// Separate streams make each deck independent of bot decisions and worker scheduling.
export function random(...key: (string | number)[]) {
  let state = parseInt(createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 8), 16)
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ state >>> 15, 1 | state)
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t)
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32
  }
}

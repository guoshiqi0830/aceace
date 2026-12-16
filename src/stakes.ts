import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

export type Stakes = Readonly<{ small: number; big: number; stack: number }>
export type StakeField = "blinds" | "stack"
export const defaultStakes: Stakes = { small: 5, big: 10, stack: 1000 }

const blindPairs = [[1, 2], [2, 5], [5, 10], [10, 20], [25, 50], [50, 100], [100, 200], [250, 500], [500, 1000]]
const stacks = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000]

function nextIndex(values: number[], current: number, step: number) {
  if (step < 0) {
    const index = values.findLastIndex(value => value < current)
    return index < 0 ? values.length - 1 : index
  }
  return Math.max(0, values.findIndex(value => value > current))
}

export function cycleStake(stakes: Stakes, field: StakeField, step: number): Stakes {
  if (field === "stack") return { ...stakes, stack: stacks[nextIndex(stacks, stakes.stack, step)] }
  const [small, big] = blindPairs[nextIndex(blindPairs.map(pair => pair[1]), stakes.big, step)]
  return { ...stakes, small, big }
}

const positive = (n: number) => Number.isSafeInteger(n) && n > 0
function valid({ small, big, stack }: Stakes) {
  return positive(small) && positive(big) && small < big && positive(stack) && Number.isSafeInteger(stack * 6)
}

export function editStake(stakes: Stakes, field: StakeField, input: string): Stakes | undefined {
  const text = input.trim()
  if (!(field === "stack" ? /^\d+$/ : /^\d+\s*\/\s*\d+$/).test(text)) return
  const [first, second] = text.split("/").map(Number)
  const next = field === "stack" ? { ...stakes, stack: first } : { ...stakes, small: first, big: second }
  if (valid(next)) return next
}

// Keep last-played preferences separate from model configuration and its migration flow.
const preferences = process.env.ACEACE_STAKES_FILE || ".aceace/stakes.json"

export function loadStakes(path = preferences): Stakes {
  try {
    const { small, big, stack } = JSON.parse(readFileSync(path, "utf8"))
    if (valid({ small, big, stack })) return { small, big, stack }
  } catch { /* A missing or damaged preference must not prevent offline play. */ }
  return defaultStakes
}

export function saveStakes(stakes: Stakes, path = preferences) {
  const temp = path + "." + crypto.randomUUID()
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temp, JSON.stringify(stakes), { flag: "wx" })
    renameSync(temp, path)
  } catch {
    try { unlinkSync(temp) } catch { /* No temporary file on read-only filesystems. */ }
  }
}

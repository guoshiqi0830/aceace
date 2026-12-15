import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultStakes, editStake, loadStakes, saveStakes } from "./stakes"

test("invalid and unsafe stakes cannot reach the table", () => {
  for (const value of ["0/5", "10/10", "1.5/3", "5", "10/5", "2/3/4"]) {
    expect(editStake(defaultStakes, "blinds", value)).toBeUndefined()
  }
  for (const value of ["", "0", "-10", "3.5", "1e3", String(Number.MAX_SAFE_INTEGER)]) {
    expect(editStake(defaultStakes, "stack", value)).toBeUndefined()
  }
})

test("last stakes persist across launches and malformed preferences fall back safely", () => {
  const root = mkdtempSync(join(tmpdir(), "aceace-stakes-"))
  try {
    const path = join(root, ".aceace", "stakes.json")
    expect(loadStakes(path)).toEqual(defaultStakes)
    const custom = { small: 10, big: 25, stack: 2500 }
    saveStakes(custom, path)
    expect(loadStakes(path)).toEqual(custom)
    writeFileSync(path, "{")
    expect(loadStakes(path)).toEqual(defaultStakes)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

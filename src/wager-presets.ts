import type { LegalAction } from "./holdem/engine"

type Wager = Extract<LegalAction, { type: "bet" | "raise" }>

export interface WagerPreset {
  readonly key: "1" | "2" | "3" | "4" | "5"
  readonly label: string
  readonly to: number | null
  readonly add: number | null
}

export function wagerPresets(
  range: Wager, pot: number, toCall: number, invested: number, allIn?: number,
): WagerPreset[] {
  const presets: WagerPreset[] = []
  const shoveTo = allIn === undefined ? undefined : invested + allIn
  const addPreset = (key: WagerPreset["key"], label: string, to: number) => {
    if (to >= range.minTo && to <= range.maxTo && to !== shoveTo) {
      presets.push({ key, label, to, add: to - invested })
    }
  }

  addPreset("1", "Min", range.minTo)
  const calledPot = pot + toCall
  const afterCall = invested + toCall
  addPreset("2", "½ Pot", afterCall + Math.floor(calledPot / 2))
  addPreset("3", "Pot", afterCall + calledPot)
  if (allIn !== undefined && shoveTo === range.maxTo) presets.push({ key: "4", label: "All-in", to: shoveTo, add: allIn })
  presets.push({ key: "5", label: "Custom", to: null, add: null })
  return presets
}

import type { LegalAction } from "./holdem/engine"

export type ActionMenu = "actions" | "presets" | "custom" | "all-in"

export const actionKeys = {
  fold: "f", call: "c", check: "c", raise: "r", bet: "r", "all-in": "a",
} satisfies Record<LegalAction["type"], string>

export function actionShortcut(key: string, actions: readonly LegalAction[]): LegalAction | undefined {
  return actions.find(action => actionKeys[action.type] === key)
}

export function isAmountEditKey(key: string): boolean {
  return /^\d$/.test(key) || ["left", "right", "home", "end", "delete", "backspace"].includes(key)
}

export function needsAllInConfirmation(action: LegalAction, allInAmount: number | undefined, added: number): boolean {
  return action.type === "all-in" || (added > 0 && added === allInAmount)
}

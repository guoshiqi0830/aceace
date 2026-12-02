import type { LegalAction } from "./holdem/engine"

export type ActionMenu = "actions" | "presets" | "custom" | "all-in"

export function actionShortcut(key: string, actions: readonly LegalAction[]): LegalAction | undefined {
  if (key === "f") return actions.find(action => action.type === "fold")
  if (key === "c") return actions.find(action => action.type === "check" || action.type === "call")
  if (key === "r") return actions.find(action => "minTo" in action)
  if (key === "a") return actions.find(action => action.type === "all-in")
}

export function isAmountEditKey(key: string): boolean {
  return /^\d$/.test(key) || ["left", "right", "home", "end", "delete", "backspace"].includes(key)
}

export function needsAllInConfirmation(action: LegalAction, allInAmount: number | undefined, added: number): boolean {
  return action.type === "all-in" || (added > 0 && added === allInAmount)
}

import { createEffect, createMemo, createSignal, on } from "solid-js"
import type { ActionInput, LegalAction } from "./holdem/engine"
import { actionShortcut, needsAllInConfirmation, type ActionMenu } from "./player-input"
import { wagerPresets } from "./wager-presets"

// A draft belongs to one engine turn, independent of table layout and overlays.
interface TurnContext {
  visibleTurn: () => string | null
  options: () => readonly LegalAction[]
  invested: () => number
  pot: () => number
  interactive: () => boolean
  afterRender: (callback: () => void) => void
  submit: (action: ActionInput) => void
}

export function useTurnInput({ visibleTurn, options, invested, pot, interactive, afterRender, submit }: TurnContext) {
  const [selected, setSelected] = createSignal(0)
  const [menu, setMenu] = createSignal<ActionMenu>("actions")
  const [presetKey, setPresetKey] = createSignal("1")
  const [amount, setAmount] = createSignal("")
  const [notice, setNotice] = createSignal<string | null>(null)

  const wager = () => options().find(option => "minTo" in option)
  const actionAmount = (type: "call" | "all-in") => {
    const option = options().find(action => action.type === type)
    return option && "amount" in option ? option.amount : undefined
  }
  const allIn = () => actionAmount("all-in")
  const presets = createMemo(() => {
    const range = wager()
    return range ? wagerPresets(range, pot(), actionAmount("call") ?? 0, invested(), allIn()) : []
  })
  const selectedPreset = () => presets().find(preset => preset.key === presetKey())
  const customTotal = () => {
    const range = wager()
    const to = /^\d+$/.test(amount()) ? Number(amount()) : NaN
    if (range && Number.isSafeInteger(to) && to >= range.minTo && to <= range.maxTo) return to
  }
  const investment = () => {
    const choice = options()[selected()]
    const preset = selectedPreset()
    if (menu() === "presets" && preset?.to != null && preset.add != null) return { to: preset.to, add: preset.add }
    if (menu() === "custom") {
      const to = customTotal()
      return to === undefined ? undefined : { to, add: to - invested() }
    }
    const add = menu() === "all-in" ? allIn() : menu() === "actions" && choice && "amount" in choice ? choice.amount : undefined
    if (add !== undefined) return { add, to: invested() + add }
  }

  // Never commit a revised amount until its preview has reached the terminal.
  const investmentPrompt = createMemo(() => {
    const turn = visibleTurn()
    const choice = investment()
    if (turn && choice && menu() !== "actions" && interactive()) {
      return `${turn}/${menu()}/${presetKey()}/${choice.to}`
    }
    return null
  })
  let shownInvestment: string | null = null
  createEffect(() => {
    const prompt = investmentPrompt()
    shownInvestment = null
    if (prompt) afterRender(() => { shownInvestment = prompt })
  })
  const canConfirmAmount = () => shownInvestment !== null && shownInvestment === investmentPrompt()

  createEffect(on(visibleTurn, () => {
    const defaultAction = options().findIndex(({ type }) => type === "call" || type === "check")
    setSelected(Math.max(0, defaultAction))
    setAmount(wager() ? String(wager()!.minTo) : "")
    setPresetKey(presets()[0]?.key ?? "5")
    setMenu("actions")
    setNotice(null)
  }))

  function chooseAction(choice: LegalAction) {
    if ("minTo" in choice) setMenu("presets")
    else if (needsAllInConfirmation(choice, allIn(), "amount" in choice ? choice.amount : 0)) setMenu("all-in")
    else submit({ type: choice.type })
  }

  function chooseWager(to: number) {
    const range = wager()
    if (!range) return
    if (needsAllInConfirmation(range, allIn(), to - invested())) setMenu("all-in")
    else submit({ type: range.type, to })
  }

  function handleKey(key: string) {
    if (menu() === "custom") {
      if (key === "escape") setMenu("actions")
      if (key === "tab") setMenu("presets")
      if (key === "return") {
        const to = customTotal()
        if (to !== undefined) {
          if (canConfirmAmount()) chooseWager(to)
        }
        else if (wager()) setNotice(`Enter ${wager()!.minTo}–${wager()!.maxTo} chips.`)
      }
      return
    }
    if (menu() === "all-in") {
      if (key === "return" && allIn() !== undefined && canConfirmAmount()) submit({ type: "all-in" })
      return
    }
    if (key === "tab" && wager()) {
      setNotice(null)
      setMenu("custom")
      return
    }
    const offset = key === "left" ? -1 : key === "right" ? 1 : 0
    if (menu() === "presets") {
      const sizes = presets()
      const preset = selectedPreset()
      if (offset && sizes.length) {
        const index = sizes.findIndex(item => item.key === presetKey())
        setPresetKey(sizes[(index + offset + sizes.length) % sizes.length].key)
      } else if (key === "return" && preset) {
        if (preset.to === null) setMenu("custom")
        else if (canConfirmAmount()) chooseWager(preset.to)
      } else if (sizes.some(item => item.key === key)) {
        setPresetKey(key)
      }
      return
    }
    const actions = options()
    if (offset) {
      setSelected(current => (current + offset + actions.length) % actions.length)
      setNotice(null)
    } else {
      const choice = key === "return" ? actions[selected()] : actionShortcut(key, actions)
      if (choice) {
        setSelected(actions.indexOf(choice))
        chooseAction(choice)
      }
    }
  }

  return {
    selected, menu, presetKey, amount, notice, presets, investment, handleKey,
    cancel: () => setMenu("actions"),
    edit: (value: string) => { setAmount(value); setNotice(null) },
    reject: () => setNotice("This action is unavailable."),
  }
}

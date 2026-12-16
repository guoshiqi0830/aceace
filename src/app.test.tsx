import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { App } from "./app"
import { defaultConfig, type LoadedConfig } from "./config"

const config: LoadedConfig = {
  path: "", source: "defaults", status: "missing", issues: [], revisions: [],
  data: { ...defaultConfig, game: { recording: "off", effects: { ...defaultConfig.game.effects, speed: "off" } } },
}

async function openLobby(width: number, height: number) {
  const ui = await testRender(() => <App initialConfig={config} />, { width, height, kittyKeyboard: true })
  await ui.renderOnce()
  return ui
}

test("a six-seat draft survives compact layout and Escape returns to the menu", async () => {
  await using ui = await openLobby(100, 32)
  const keys = ui.mockInput
  keys.pressArrow("right")
  keys.pressArrow("down")
  for (let i = 0; i < 4; i++) keys.pressArrow("right")
  ui.resize(42, 18)
  await ui.waitForFrame(frame => frame.includes("Seat 6") && frame.includes("Esc Menu"))
  keys.pressEscape()
  const lobby = await ui.waitForFrame(frame => frame.includes("Esc Quit"))
  expect(lobby).toContain("Enter  Watch")
  expect(lobby).toContain("Seat 6")
})

test("a wager survives the pot overlay and a resize, then all-in can be cancelled", async () => {
  await using ui = await openLobby(100, 32)
  const keys = ui.mockInput
  keys.pressArrow("down")
  keys.pressArrow("right")
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  keys.pressKey("r")
  keys.pressKey("3")
  await ui.waitForFrame(frame => frame.includes("Total 35"))
  keys.pressKey("d")
  await ui.waitForFrame(frame => frame.includes("Pot details"))
  ui.resize(52, 19)
  keys.pressKey("d")
  const resized = await ui.waitForFrame(frame => frame.includes("Total 35") && frame.includes("Raise size"))
  expect(resized.match(/░◆░/g)).toHaveLength(4)
  expect(resized).toMatch(/Local Bot #1 +SB /)
  expect(resized).toMatch(/Local Bot #2 +BB /)
  expect(resized).toMatch(/You +D /)
  keys.pressEscape()
  await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  keys.pressKey("a")
  await ui.waitForFrame(frame => frame.includes("Confirm all-in"))
  keys.pressEscape()
  await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
})

test("a heads-up hand fits the smallest table through settlement", async () => {
  await using ui = await openLobby(42, 18)
  ui.mockInput.pressEnter()
  const turn = await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  expect(turn).toContain("F Fold C Call 5 R Raise A All-in")
  expect(turn).toContain("B Lobby")
  expect(turn).toContain("You D SB")
  expect(turn).toContain("Local Bot BB")
  ui.mockInput.pressKey("f")
  const result = await ui.waitForFrame(frame => frame.includes("Next hand"))
  expect(result).toContain("Local Bot wins")
  expect(result).toContain("Stack 995")
  ui.mockInput.pressEnter()
  const next = await ui.waitForFrame(frame => frame.includes("HAND 2") && frame.includes("Local Bot D SB"))
  expect(next).toContain("You BB")
})

test("spectators can pause and return to the Watch draft", async () => {
  await using ui = await openLobby(96, 30)
  const keys = ui.mockInput
  keys.pressArrow("right")
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("P Pause"))
  keys.pressKey("p")
  await ui.waitForFrame(frame => frame.includes("P Resume"))
  keys.pressKey("b")
  await ui.waitForFrame(frame => frame.includes("Leave match?"))
  keys.pressEnter()
  const lobby = await ui.waitForFrame(frame => frame.includes("Enter  Watch"))
  expect(lobby).toContain("Max hands")
})

test("full-size dealer and blind labels remain separate in heads-up play", async () => {
  await using ui = await openLobby(104, 36)
  ui.mockInput.pressEnter()
  const table = await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  expect(table).toMatch(/You +DEALER +SMALL BLIND/)
  expect(table).toMatch(/Local Bot +BIG BLIND/)
})

test("custom blinds and stacks update depth, posted chips and the call amount", async () => {
  await using ui = await openLobby(84, 26)
  const keys = ui.mockInput
  keys.pressArrow("down")
  keys.pressArrow("down")
  keys.pressKey("e")
  await ui.waitForFrame(frame => frame.includes("Enter  Apply"))
  await keys.typeText("10/25")
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("1,000 · 40 BB"))
  keys.pressArrow("down")
  keys.pressKey("e")
  await ui.waitForFrame(frame => frame.includes("Chips per player"))
  await keys.typeText("2500")
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("2,500 · 100 BB"))
  keys.pressEnter()
  const turn = await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  expect(turn).toContain("BLINDS 10/25")
  expect(turn).toContain("2,490 · 10 in")
  expect(turn).toContain("2,475 · 25 in")
  expect(turn).toContain("POT 35")
  expect(turn).toContain("Call 15")
})

test("a rejected blind edit can be cancelled without losing a Watch preset", async () => {
  await using ui = await openLobby(42, 18)
  const keys = ui.mockInput
  keys.pressArrow("right")
  keys.pressArrow("down")
  keys.pressArrow("down")
  keys.pressArrow("right")
  keys.pressKey("e")
  await ui.waitForFrame(frame => frame.includes("Enter  Apply"))
  await keys.typeText("20/10")
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("SB < BB"))
  keys.pressEscape()
  await ui.waitForFrame(frame => frame.includes("10 / 20"))
  keys.pressArrow("down")
  keys.pressArrow("right")
  await ui.waitForFrame(frame => frame.includes("2,000 · 100 BB"))
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("BLINDS 10/20"))
})

for (const [count, height] of [[3, 19], [4, 19], [5, 20], [6, 20]]) {
  test(`a ${count}-seat match only starts when the whole table fits`, async () => {
    let starts = 0
    await using ui = await testRender(() => <App initialConfig={config}
      onMatch={controller => { if (controller) starts++ }} />, { width: 42, height: 18, kittyKeyboard: true })
    await ui.renderOnce()
    const keys = ui.mockInput
    keys.pressArrow("down")
    for (let i = 2; i < count; i++) keys.pressArrow("right")
    keys.pressEnter()
    await ui.waitForFrame(frame => frame.includes(`52×${height}`))
    expect(starts).toBe(0)
    ui.resize(52, height - 1)
    await ui.renderOnce()
    keys.pressEnter()
    expect(starts).toBe(0)
    ui.resize(52, height)
    await ui.waitForFrame(frame => !frame.includes("Resize to start"))
    keys.pressEnter()
    await ui.waitForFrame(frame => frame.includes("HAND 1"))
    expect(starts).toBe(1)
  })
}

test("large raise presets keep every digit across compact and standard widths", async () => {
  const stakes = { small: 500, big: 1000, stack: 100000 }
  await using ui = await testRender(() => <App initialConfig={config} initialStakes={stakes} />,
    { width: 42, height: 18, kittyKeyboard: true })
  await ui.renderOnce()
  ui.mockInput.pressEnter()
  await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  ui.mockInput.pressKey("r")
  await ui.waitForFrame(frame => frame.includes("1 Min"))
  for (const width of [42, 52, 74, 75, 90, 110]) {
    ui.resize(width, width < 58 ? 18 : 30)
    await ui.renderOnce()
    const frame = ui.captureCharFrame()
    for (const label of ["1 Min +1,500", "2 ½ Pot +1,500", "3 Pot +2,500", "4 All-in +99,500", "5 Custom", "Add 1,500 · Total 2,000", "Esc Back"]) {
      expect(frame).toContain(label)
    }
  }
})

test("all-in shows both full amounts and the confirmation controls at minimum width", async () => {
  const stakes = { small: 10_000_000, big: 20_000_000, stack: 1_234_567_890_123 }
  await using ui = await testRender(() => <App initialConfig={config} initialStakes={stakes} />,
    { width: 42, height: 18, kittyKeyboard: true })
  await ui.renderOnce()
  ui.mockInput.pressEnter()
  await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  ui.mockInput.pressKey("a")
  const frame = await ui.waitForFrame(text => text.includes("Confirm all-in"))
  expect(frame).toMatch(/Add 1,234,557,890,123 *\n +Total 1,234,567,890,123/)
  expect(frame).toContain("Enter All-in · Esc Cancel")
  ui.resize(90, 30)
  await ui.waitForFrame(text => text.includes("Add 1,234,557,890,123 · Total 1,234,567,890,123"))
})

test("recording off still supports post-match reporting and a public hand replay", async () => {
  await using ui = await openLobby(98, 32)
  const keys = ui.mockInput
  keys.pressArrow("up")
  await ui.renderOnce()
  keys.pressKey("1")
  await ui.renderOnce()
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("YOUR TURN"))
  keys.pressKey("f")
  await ui.waitForFrame(frame => frame.includes("T Report"))
  keys.pressKey("t")
  const overview = await ui.waitForFrame(frame => frame.includes("MATCH REPORT"))
  expect(overview).toContain("Biggest pot")
  expect(overview).toContain("Local Bot +5")
  keys.pressKey("2")
  await ui.waitForFrame(frame => frame.includes("Fold to raise"))
  keys.pressKey("3")
  keys.pressKey("u")
  await ui.waitForFrame(frame => frame.includes("Stack · chips"))
  keys.pressArrow("right")
  const solo = await ui.waitForFrame(frame => frame.includes("Max DD") && !frame.includes("You"))
  expect(solo).toContain("Local Bot")
  keys.pressKey("4")
  await ui.waitForFrame(frame => frame.includes("P95"))
  keys.pressKey("1")
  keys.pressKey("p")
  await ui.waitForFrame(frame => frame.includes("AceAce · Replay") && frame.includes("Hand 1"))
  keys.pressEscape()
  await ui.waitForFrame(frame => frame.includes("MATCH REPORT"))
  keys.pressEscape()
  await ui.waitForFrame(frame => frame.includes("T Report"))
  keys.pressEnter()
  await ui.waitForFrame(frame => frame.includes("Enter  Play"))
})

test("History opens a report and starts replay at the selected hand, returning to the same report", async () => {
  const previous = process.env.ACEACE_MATCHES_DIR
  process.env.ACEACE_MATCHES_DIR = import.meta.dir + "/game/fixtures/v1"
  try {
    await using ui = await openLobby(98, 32)
    const keys = ui.mockInput
    keys.pressArrow("right")
    keys.pressArrow("right")
    keys.pressEnter()
    await ui.waitForFrame(frame => frame.includes("The Shark"), { maxPasses: 100 })
    keys.pressEnter()
    await ui.waitForFrame(frame => frame.includes("T Report"), { maxPasses: 100 })
    keys.pressKey("t")
    await ui.waitForFrame(frame => frame.includes("MATCH REPORT"))
    keys.pressKey("5")
    keys.pressArrow("down")
    await ui.waitForFrame(frame => frame.includes("› Hand #2"))
    keys.pressEnter()
    await ui.waitForFrame(frame => frame.includes("AceAce · Replay") && frame.includes("Hand 2"))
    keys.pressKey("e")
    const analysis = await ui.waitForFrame(frame => frame.includes("Break-even equity 25.0%"))
    expect(analysis).toContain("All hands hidden")
    expect(analysis).toContain("0 samples")
    keys.pressEscape()
    await ui.waitForFrame(frame => frame.includes("E Equity"))
    keys.pressEscape()
    await ui.waitForFrame(frame => frame.includes("› Hand #2"))
    keys.pressEscape()
    await ui.waitForFrame(frame => frame.includes("Match details"))
  } finally {
    if (previous === undefined) delete process.env.ACEACE_MATCHES_DIR
    else process.env.ACEACE_MATCHES_DIR = previous
  }
})

test("compact replay Equity accepts S, right, P and Space and shows only supported shortcuts", async () => {
  const { readMatch } = await import("./game/match-reader")
  const { ReplayScreen } = await import("./replay-screen")
  const match = await readMatch(import.meta.dir + "/game/fixtures/v1/42f7db64-3f29-4cca-91cf-d72d6545aaa5")
  await using ui = await testRender(() => <ReplayScreen match={match} initialHand={1}
    speed="off" effects={config.data.game.effects} cycleSpeed={() => {}} onBack={() => {}} />,
    { width: 42, height: 18, kittyKeyboard: true })
  await ui.renderOnce()
  const keys = ui.mockInput
  const open = async () => {
    keys.pressKey("e")
    const frame = await ui.waitForFrame(frame => frame.includes("E / Esc Close"))
    expect(frame).not.toMatch(/H Log|M Off|O Reveal/)
  }
  for (const step of [() => keys.pressKey("s"), () => keys.pressArrow("right")]) {
    await open()
    step()
    await ui.waitForFrame(frame => frame.includes("Hand 1 · 2/") && frame.includes("E Equity"))
    keys.pressArrow("left")
    await ui.waitForFrame(frame => frame.includes("Hand 1 · 1/"))
  }
  for (const key of ["p", " "]) {
    await open()
    keys.pressKey(key)
    await ui.waitForFrame(frame => frame.includes("Playing") && frame.includes("P Pause"))
    keys.pressKey("p")
    await ui.waitForFrame(frame => frame.includes("Paused"))
  }
})

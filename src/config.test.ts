import { expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfig, defaultConfigPaths, deleteModel, loadConfig, saveConfig, updateModel, updatePlayer, validateConfig } from "./config"
import { applyForm, formFields, modelForm, playerForm } from "./settings-forms"

const model = {
  id: "flash", name: "Flash", provider: "openai-compatible", model: "model-a", baseUrl: "http://localhost:8000/v1",
  apiKeyEnv: "POKER_KEY", timeoutMs: 2000, requestOptions: { temperature: 0.7, thinking: { type: "disabled" } },
} as const

async function files(run: (paths: ReturnType<typeof defaultConfigPaths>, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "aceace-settings-test-"))
  try {
    const paths = defaultConfigPaths({
      ACEACE_CONFIG_FILE: join(dir, "unified.json"),
      ACEACE_MODELS_FILE: join(dir, "legacy-models.json"),
      ACEACE_EFFECTS_FILE: join(dir, "legacy-effects.json"),
    })
    await run(paths, dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("missing files use defaults and legacy env paths migrate without changing the originals", async () => {
  await files(async paths => {
    const missing = await loadConfig(paths)
    expect(missing).toMatchObject({ source: "defaults", issues: [], data: defaultConfig })
    const models = JSON.stringify({ models: [{ ...model, strategyPrompt: "Value bet.\nPlay carefully." }] })
    const effects = JSON.stringify({ effects: { motion: false, speed: "fast" } })
    await writeFile(paths.models, models)
    await writeFile(paths.effects, effects)
    const legacy = await loadConfig(paths)
    expect(legacy).toMatchObject({
      source: "legacy", issues: [], data: {
        models: [model], players: [{ id: "flash", modelId: "flash", name: "Flash", strategyPrompt: "Value bet.\nPlay carefully." }],
        game: { effects: { motion: false, speed: "fast", actionFeedback: true, celebration: true } },
      },
    })
    expect(legacy.data.models[0]).not.toHaveProperty("strategyPrompt")
    const saved = await saveConfig(legacy, legacy.data)
    expect(await loadConfig(paths)).toEqual(saved)
    expect(await readFile(paths.models, "utf8")).toBe(models)
    expect(await readFile(paths.effects, "utf8")).toBe(effects)
    await writeFile(paths.effects, '{"effects":{"speed":"off"}}')
    expect((await loadConfig(paths)).data.game.effects.speed).toBe("fast")
  })
})

test("validation shows safe field errors and retains valid profiles and defaults", () => {
  const { data, issues } = validateConfig({
    version: 1, game: { effects: { speed: "wrong" } }, human: { name: "\u001b[2J" },
    models: [model, { ...model, id: "bad", apiKey: "sample-secret" }],
    players: [
      { id: "shark", name: "Shark", modelId: "flash" },
      { id: "missing", name: "Missing", modelId: "other" },
      { id: "local-bot", name: "Conflict", modelId: null },
    ],
  })
  expect(data.human).toEqual(defaultConfig.human)
  expect(data.game).toEqual(defaultConfig.game)
  expect(data.models.map(row => row.id)).toEqual(["flash"])
  expect(data.players.map(row => row.id)).toEqual(["shark"])
  expect(issues.join(" ")).toMatch(/credential reference.*model does not exist.*reserved ID.*Invalid effects settings.*Invalid human/)
  expect(JSON.stringify({ data, issues })).not.toContain("sample-secret")
})

test("reports unreadable JSON in the unified file and leaves the offline default available", async () => {
  await files(async paths => {
    await writeFile(paths.models, JSON.stringify({ models: [model] }))
    await writeFile(paths.config, "{")
    expect(await loadConfig(paths)).toMatchObject({
      source: "config", data: defaultConfig, issues: ["Configuration file contains invalid JSON"],
    })
  })
})

test("refuses an external change, including a legacy change before migration", async () => {
  await files(async (paths, dir) => {
    const original = await loadConfig(paths)
    await writeFile(paths.models, JSON.stringify({ models: [model] }))
    await expect(saveConfig(original, defaultConfig)).rejects.toThrow("Reload before saving")
    const legacy = await loadConfig(paths)
    const saved = await saveConfig(legacy, legacy.data)
    const external = JSON.stringify({ ...saved.data, human: { name: "External update" } })
    await writeFile(paths.config, external)
    await expect(saveConfig(saved, { ...saved.data, human: { name: "Stale draft" } })).rejects.toThrow("Reload before saving")
    expect(await readFile(paths.config, "utf8")).toBe(external)
    expect((await readdir(dir)).some(name => name.endsWith(".tmp"))).toBe(false)
  })
})

test("a write failure retains the previous configuration and releases the save", async () => {
  await files(async (paths, dir) => {
    const saved = await saveConfig(await loadConfig(paths), defaultConfig)
    const previousContents = await readFile(paths.config, "utf8")
    if (process.getuid?.() === 0) {
      await expect(saveConfig({ ...saved, path: join(paths.config, "invalid") }, defaultConfig)).rejects.toThrow("Could not save")
    } else {
      await chmod(dir, 0o500)
      try {
        await expect(saveConfig(saved, { ...saved.data, human: { name: "Changed" } })).rejects.toThrow("Could not save")
      } finally { await chmod(dir, 0o700) }
    }
    expect(await readFile(paths.config, "utf8")).toBe(previousContents)
    expect((await readdir(dir)).some(name => name.endsWith(".tmp"))).toBe(false)
    expect((await saveConfig(saved, { ...saved.data, human: { name: "Changed" } })).data.human.name).toBe("Changed")
  })
})

test("a connection can be shared by multiple policies and cannot be removed while referenced", () => {
  let config = updateModel(defaultConfig, null, model)
  config = updatePlayer(config, null, { id: "shark", name: "Shark", modelId: "flash", strategyPrompt: "Bet aggressively." })
  config = updatePlayer(config, null, { id: "rock", name: "Rock", modelId: "flash", strategyPrompt: "Play tight." })
  expect(config.players.map(player => [player.modelId, player.strategyPrompt])).toEqual([
    ["flash", "Bet aggressively."], ["flash", "Play tight."],
  ])
  expect(() => deleteModel(config, "flash")).toThrow("Change or remove")
  const renamed = updateModel(config, "flash", { ...model, id: "backup" })
  expect(renamed.players.map(player => player.modelId)).toEqual(["backup", "backup"])
  expect(() => updatePlayer(config, null, { id: "bad", name: "Bad", modelId: "unknown" })).toThrow("model does not exist")
})

test("settings forms use shared validation and copy provider options independently from strategy", () => {
  const config = updateModel(defaultConfig, null, model)
  const draft = modelForm(config, config.models[0], true)
  const copied = applyForm(config, draft)
  expect(copied.models.map(({ id }) => id)).toEqual(["flash", "flash-copy"])
  expect(copied.models[1].requestOptions).toEqual(model.requestOptions)
  expect(() => applyForm(copied, { ...draft, values: { ...draft.values, id: "bad", requestOptions: '{"tools":[]}' } })).toThrow("reserved field")

  const entry = { ...draft, values: { ...draft.values, id: "codex", provider: "codex", reasoning: "none" } }
  expect(formFields(entry, config).some(field => field.key === "apiKeyEnv")).toBe(false)
  const withCodex = applyForm(copied, entry)
  expect(withCodex.models[2]).toMatchObject({ provider: "codex", requestOptions: { reasoning_effort: "none" } })
  expect(withCodex.models[2]).not.toHaveProperty("apiKeyEnv")
  const player = playerForm(withCodex)
  const strategyPrompt = "Be patient.\nWatch the pot size."
  const edited = applyForm(withCodex, { ...player, values: { ...player.values, name: "Night Owl", modelId: "flash-copy", strategyPrompt } })
  expect(edited.players[0]).toMatchObject({ modelId: "flash-copy", strategyPrompt })
})

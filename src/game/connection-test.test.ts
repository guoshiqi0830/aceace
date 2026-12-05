import { expect, test } from "bun:test"
import { defaultConfig, deleteModel } from "../config"
import { ModelConnectionTest, type ConnectionResult } from "./connection-test"
import { CredentialStore } from "./credentials"
import { captureMatchSetup, createMatchSeats } from "./match-setup"
import { parseModel, type HttpModelConfig } from "./model-config"

const sessionModel: HttpModelConfig = {
  id: "fixture", model: "test-model", name: "Test", provider: "openai-compatible",
  baseUrl: "http://localhost:8000/v1", timeoutMs: 1500, credentialSource: "session",
  requestOptions: { temperature: 0.3 },
}
const fixtureKey = "fixture-session-key"
const selection = { mode: "human", firstPlayer: "local-bot", secondPlayer: "owl", maxHands: 1 } as const

test("session identity is bound to provider, configured model identity and normalized destination", () => {
  const store = new CredentialStore()
  store.set(sessionModel, fixtureKey)
  expect(store.resolve({ ...sessionModel, baseUrl: "http://LOCALHOST:8000/v1/" })).toBe(fixtureKey)
  const copy = { ...sessionModel, id: "copy" }
  const changed = { ...sessionModel, baseUrl: "http://localhost:8001/v1" }
  expect(() => store.resolve(copy)).toThrow("Missing session key")
  expect(() => store.resolve(changed, () => "other-key")).toThrow("Missing session key")
  const env = { ...sessionModel, credentialSource: undefined, apiKeyEnv: "FIXTURE_ENV" }
  expect(store.resolve(env, () => "environment-key")).toBe("environment-key")
  expect(parseModel({ ...sessionModel, apiKeyEnv: "FIXTURE_ENV" })).toBe("choose either a session key or an environment variable")
  expect(parseModel({ ...sessionModel, sessionKey: fixtureKey })).toBe("use a credential reference")
  expect(parseModel({ ...sessionModel, requestOptions: { sessionKey: fixtureKey } })).toBe("requestOptions contains a reserved field")

  const cancelled = store.fork()
  cancelled.set(sessionModel, "replacement")
  cancelled.retainConnections([changed])
  expect(cancelled.status(sessionModel)).toBe("Missing")
  expect(store.resolve(sessionModel)).toBe(fixtureKey)

  const prepared = store.fork()
  prepared.retainConnections([changed])
  store.replaceFrom(prepared, [changed])
  expect(store.status(sessionModel)).toBe("Missing")
  expect(store.status(changed)).toBe("Missing")
  store.set(changed, "replacement")
  const deleted = deleteModel({ ...defaultConfig, models: [changed] }, changed.id)
  store.retainConnections(deleted.models)
  expect(store.status(changed)).toBe("Missing")
})

test("session credentials are excluded from configuration, match snapshots, prompts and errors", async () => {
  const requests: { authorization: string | null; body: string }[] = []
  let code = 200
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, async fetch(request) {
      requests.push({ authorization: request.headers.get("Authorization"), body: await request.text() })
      if (code !== 200) return new Response(fixtureKey, { status: code })
      return Response.json({ choices: [{ message: { content: '{"action":"fold"}' } }],
        usage: { prompt_tokens: 21, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 0 }, total_tokens: 26 } })
    },
  })
  try {
    const model = { ...sessionModel, baseUrl: server.url.href }
    const credentials = new CredentialStore()
    const config = { ...defaultConfig, models: [model], players: [{ id: "owl", modelId: model.id, name: "Owl", strategyPrompt: "Bet for value." }] }
    const setup = captureMatchSetup(config, selection)
    const probe = new ModelConnectionTest()
    expect((await probe.start(model, credentials))?.detail).toBe("Missing credential")
    expect(requests).toHaveLength(0)
    credentials.set(model, fixtureKey)
    const result = await probe.start(model, credentials)
    expect(result).toMatchObject({ status: "Success", legal: true, action: { type: "fold" },
      usage: { promptTokens: 21, completionTokens: 5, reasoningTokens: 0, totalTokens: 26 } })
    expect(requests[0].authorization).toBe(`Bearer ${fixtureKey}`)
    expect(JSON.parse(requests[0].body)).toMatchObject({ model: model.model, temperature: 0.3 })
    expect(requests[0].body).not.toContain(fixtureKey)
    expect(JSON.stringify([config, setup, result, credentials])).not.toContain(fixtureKey)
    const [, seat] = createMatchSeats(setup, credentials)
    if (seat.type !== "agent") throw new Error("Expected a model")
    const observation = JSON.parse(JSON.parse(requests[0].body).messages[1].content)
    await seat.agent.decide(observation, new AbortController().signal)
    const played = JSON.parse(requests[1].body)
    expect(played).toMatchObject({ model: model.model, temperature: 0.3, stream: false })
    expect(played.messages[1].content).toContain("Bet for value.")
    expect(requests[1].authorization).toBe(requests[0].authorization)
    expect(requests[1].body).not.toContain(fixtureKey)

    for (const [status, detail] of [[401, "Authentication failed"], [403, "Authentication failed"], [400, "Request rejected"],
      [429, "Rate limited"], [500, "Provider error"]] as const) {
      code = status
      const failed = await probe.start(model, credentials)
      expect(failed).toMatchObject({ status: "Failed", detail })
      expect(JSON.stringify(failed)).not.toContain(fixtureKey)
    }
    credentials.clear(model)
    const calls = requests.length
    expect(() => createMatchSeats(setup, credentials)).toThrow("Missing session key")
    expect((await probe.start(model, credentials))?.detail).toBe("Missing credential")
    expect(requests).toHaveLength(calls)
  } finally {
    server.stop(true)
  }
})

test("connection test rejects malformed responses and engine-illegal actions without falling back", async () => {
  let reply: () => Response = () => Response.json({ choices: [{ message: { content: "not JSON" } }] })
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => reply() })
  const model = { ...sessionModel, baseUrl: server.url.href, credentialSource: undefined }
  const credentials = new CredentialStore()
  const probe = new ModelConnectionTest()
  try {
    expect(await probe.start(model, credentials)).toMatchObject({ status: "Failed", detail: "Invalid response" })
    reply = () => Response.json({ choices: [{ message: { content: '{"action":"raise","to":9000}' } }] })
    expect(await probe.start(model, credentials)).toMatchObject({
      status: "Failed", detail: "Illegal action", legal: false, action: { type: "raise", to: 9000 },
    })
    reply = () => new Response("{", { status: 200, headers: { "Content-Type": "application/json" } })
    expect(await probe.start(model, credentials)).toMatchObject({ status: "Failed", detail: "Invalid response" })
  } finally {
    server.stop(true)
  }
})

test("cancellation and timeout win over late responses, and repeated starts share no active probe", async () => {
  const results: ReturnType<typeof Promise.withResolvers<ConnectionResult>>[] = []
  const probe = new ModelConnectionTest(async () => {
    const next = Promise.withResolvers<ConnectionResult>()
    results.push(next)
    return next.promise
  })
  const credentials = new CredentialStore()
  const first = probe.start(sessionModel, credentials)
  expect(probe.start(sessionModel, credentials)).toBeUndefined()
  probe.cancel()
  expect(await first).toMatchObject({ status: "Cancelled" })
  const second = probe.start({ ...sessionModel, timeoutMs: 25 }, credentials)
  results[0].resolve({ status: "Success", elapsedMs: 30, legal: true })
  expect(await second).toMatchObject({ status: "Failed", detail: "Timeout" })
  results[1].resolve({ status: "Success", elapsedMs: 50, legal: true })
  const third = probe.start(sessionModel, credentials)
  await Promise.resolve()
  results[2].resolve({ status: "Success", elapsedMs: 5, legal: true })
  expect(await third).toMatchObject({ status: "Success", legal: true })
})

test("an overdue response cannot win if the deadline timer is delayed", async () => {
  const probe = new ModelConnectionTest(async () => {
    Bun.sleepSync(40)
    return { status: "Success", elapsedMs: 0 }
  })
  expect(await probe.start({ ...sessionModel, timeoutMs: 10 }, new CredentialStore())).toMatchObject({
    status: "Failed", detail: "Timeout",
  })
})

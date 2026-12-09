import { describe, expect, test } from "bun:test"
import { standardDeck, type Card } from "../holdem/cards"
import { HoldemEngine, type Action } from "../holdem/engine"
import { GameController, type GameState } from "./controller"
import { buildPokerPrompt } from "./model-action"
import { loadModelCatalog, parseModelCatalog, resolveModelKey } from "./model-config"
import { OpenAICompatibleAgent } from "./openai-agent"
import { observePlayer, projectEvents } from "./views"

function engine() {
  const top: Card[] = ["Kh", "As", "Kd", "Ad"]
  return new HoldemEngine({
    players: [{ seatId: "one", stack: 1000 }, { seatId: "two", stack: 1000 }],
    deck: [...top, ...standardDeck().filter(card => !top.includes(card))],
  })
}

function observation() {
  const table = engine()
  table.startHand()
  return observePlayer(table.getSnapshot(), "one", [])!
}

function completion(content: string, usage?: unknown) {
  return Response.json({ choices: [{ message: { content, reasoning_content: "never append this" } }], usage })
}

function serve(fetch: (request: Request) => Response | Promise<Response>) {
  return Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })
}

async function play(first: OpenAICompatibleAgent, second: OpenAICompatibleAgent, timeoutMs = 1000): Promise<GameState> {
  const controller = new GameController({
    createEngine: engine, maxHands: 1, actionDelayMs: 0,
    seats: [
      { seatId: "one", name: "First", type: "agent", agent: first, timeoutMs, modelId: "first" },
      { seatId: "two", name: "Second", type: "agent", agent: second, timeoutMs: 500, modelId: "second" },
    ],
  })
  const done = Promise.withResolvers<GameState>()
  const timer = setTimeout(() => done.reject(new Error("Match did not settle")), 3000)
  const unsubscribe = controller.subscribe((state) => {
    if (state.batch) controller.completePresentation(state.batch)
    if (state.phase === "match-ended") done.resolve(state)
  })
  try {
    controller.startMatch()
    return await done.promise
  } finally {
    clearTimeout(timer)
    unsubscribe()
    controller.exit()
  }
}

describe("model catalog", () => {
  const model = { id: "first", name: "First provider", baseUrl: "https://example.test/v1/", model: "some-model", apiKeyEnv: "UNIT_TEST_KEY" }

  test("loads defaults, rejects bad rows and duplicate IDs, and resolves only selected keys", () => {
    const parsed = parseModelCatalog(JSON.stringify({ models: [
      model, { ...model, id: "duplicate" }, { ...model, id: "duplicate" },
      { ...model, id: "zero", timeoutMs: 0 }, { ...model, id: "large", timeoutMs: 2_147_483_648 },
      { ...model, id: "url", baseUrl: "https://user:password@example.test" },
      { ...model, id: "query", baseUrl: "https://example.test?key=secret" },
      { ...model, id: "scheme", baseUrl: "ftp://example.test" },
      { ...model, id: "ansi", name: "bad\u001b[2J" },
      { ...model, id: "key", apiKeyEnv: "invalid key" },
      { ...model, id: "empty-model", model: " " },
      { ...model, id: "bad-thinking", thinking: true },
      { ...model, id: "local", apiKeyEnv: undefined, baseUrl: "http://127.0.0.1:8000/v1", timeoutMs: 60000, thinking: "disabled" },
    ] }))
    expect(parsed.models.map(({ id, timeoutMs }) => [id, timeoutMs])).toEqual([["first", 15000], ["local", 60000]])
    const [first, local] = parsed.models
    if (first?.provider !== "openai-compatible" || local?.provider !== "openai-compatible") throw new Error("Expected HTTP models")
    expect(first.baseUrl).toBe("https://example.test/v1")
    expect(local.thinking).toBe("disabled")
    expect(parsed.issues).toHaveLength(11)
    expect(JSON.stringify(parsed.issues)).not.toMatch(/password|secret/)

    const lookedUp: string[] = []
    const env = (name: string) => { lookedUp.push(name); return " test-key " }
    expect(resolveModelKey(local, env)).toBeUndefined()
    expect(lookedUp).toEqual([])
    expect(resolveModelKey(first, env)).toBe("test-key")
    expect(lookedUp).toEqual(["UNIT_TEST_KEY"])
    expect(() => resolveModelKey(first, () => undefined)).toThrow("Set UNIT_TEST_KEY")
  })

  test("a missing or malformed file leaves the built-in seat available", async () => {
    expect(await loadModelCatalog(`/tmp/aceace-missing-${crypto.randomUUID()}`)).toEqual({ models: [], issues: [] })
    expect(parseModelCatalog("not json").models).toEqual([])
    expect(parseModelCatalog("{}").issues).toHaveLength(1)
  })

  test("rejects reserved protocol and credential fields without echoing their values", () => {
    for (const requestOptions of [
      { model: "secret" }, { messages: ["secret"] }, { stream: true }, { stream_options: {} },
      { instructions: "secret" }, { extensions: [{ extra_headers: { Authorization: "secret" } }] },
      { n: 2 }, { tools: [] }, { tool_choice: "auto" }, { web_search_options: {} }, { audio: {} },
      { extension: { tool_declarations: [] } }, { candidate_count: 3 }, { modalities: ["audio"] },
      { apiKey: "secret" }, JSON.parse('{"__proto__":{}}'), [],
    ]) {
      const parsed = parseModelCatalog(JSON.stringify({ models: [model, { ...model, id: "bad", requestOptions }] }))
      expect(parsed.models.map(({ id }) => id)).toEqual(["first"])
      expect(parsed.issues).toHaveLength(1)
      expect(parsed.issues[0]).not.toContain("secret")
    }
    expect(() => new OpenAICompatibleAgent({ ...model, requestOptions: { messages: [] } })).toThrow("reserved field")
  })

  test("requires explicit opt-in for plain HTTP outside loopback", () => {
    const remote = { ...model, baseUrl: "http://model.example.test/v1" }
    const parsed = parseModelCatalog(JSON.stringify({ models: [
      model,
      { ...model, id: "hostname", baseUrl: "http://localhost:8000/v1" },
      { ...model, id: "ipv4", baseUrl: "http://127.0.0.1:8000/v1" },
      { ...model, id: "ipv6", baseUrl: "http://[::1]:8000/v1" },
      { ...remote, id: "implicit" },
      { ...remote, id: "disabled", allowInsecureHttp: false },
      { ...remote, id: "string", allowInsecureHttp: "true" },
      { ...remote, id: "enabled", allowInsecureHttp: true },
      { ...remote, id: "lookalike", baseUrl: "http://localhost.example.test/v1" },
    ] }))
    expect(parsed.models.map(({ id }) => id)).toEqual(["first", "hostname", "ipv4", "ipv6", "enabled"])
    expect(parsed.issues).toHaveLength(4)
    expect(() => new OpenAICompatibleAgent(remote, "secret-key")).toThrow("non-loopback HTTP requires allowInsecureHttp")
    expect(() => new OpenAICompatibleAgent({ ...remote, allowInsecureHttp: true })).not.toThrow()
    expect(() => new OpenAICompatibleAgent({ ...remote, baseUrl: "http://user:secret-key@localhost" })).toThrow(/^invalid baseUrl$/)
    expect(() => new OpenAICompatibleAgent({ ...model, baseUrl: "https://example.test/v1?" })).toThrow(/^invalid baseUrl$/)
  })
})

test("the prompt separates strategy from the observation and retains every public action across streets", () => {
  const game = engine()
  const viewpoint = { kind: "player", seatId: "one" } as const
  game.startHand()
  const history = ([{ type: "call" }, { type: "check" }, { type: "bet", to: 10 }, { type: "call" }, { type: "check" }] satisfies Action[])
    .flatMap(action => {
      const hand = game.getSnapshot().hand!
      const transition = game.submit({ handId: hand.id, actionVersion: hand.actionVersion, seatId: hand.actingSeat!, action })
      if (!transition.ok) throw new Error(transition.reason)
      return projectEvents(transition.events, viewpoint, hand.street).filter(event => event.type === "action-taken")
    })
  const visible = observePlayer(game.getSnapshot(), viewpoint.seatId, history)!
  const strategyPrompt = "Favor value bets on the turn."
  const prompt = buildPokerPrompt(visible, strategyPrompt)
  expect(prompt.protocol).toContain("total contribution on this street")
  expect(prompt.protocol).toContain("Return exactly one JSON object")
  expect(prompt.protocol).not.toContain(strategyPrompt)
  expect(JSON.parse(prompt.input)).toEqual({ strategyPrompt, observation: visible })
  expect(history.map(({ street, action }) => [street, action.type])).toEqual([
    ["preflop", "call"], ["preflop", "check"], ["flop", "bet"], ["flop", "call"], ["turn", "check"],
  ])
  expect(visible.holeCards).toEqual(["As", "Ad"])
  expect(visible.board).toHaveLength(4)
  expect(visible.legalActions.length).toBeGreaterThan(0)
  expect(prompt.input).not.toMatch(/Kh|Kd|deck|random|credential|authorization/i)
})

describe("Chat Completions adapter", () => {
  test("two services play a match with distinct model IDs, keys, private observations and optional usage", async () => {
    type Payload = { model: string; thinking?: { type: string }; messages: { role: string; content: string }[] }
    const requests: { path: string; authorization: string | null; payload: Payload }[] = []
    const server = (response: Response) => serve(async (request) => {
      requests.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization"), payload: await request.json() as Payload })
      return response.clone()
    })
    const first = server(completion('{"action":"call"}', { prompt_tokens: 102, completion_tokens: 5, total_tokens: 107 }))
    const second = server(completion('```json\n{"action":"fold"}\n```'))
    try {
      const state = await play(new OpenAICompatibleAgent({ baseUrl: `${first.url}v1`, model: "model-a" }, "test-key-a"),
        new OpenAICompatibleAgent({ baseUrl: `${second.url}proxy/v1/`, model: "model-b", thinking: "disabled" }, "test-key-b"))
      expect(requests.map(({ path, authorization, payload }) => [path, authorization, payload.model])).toEqual([
        ["/v1/chat/completions", "Bearer test-key-a", "model-a"], ["/proxy/v1/chat/completions", "Bearer test-key-b", "model-b"],
      ])
      expect(requests.map(({ payload }) => payload.messages.map(message => message.role))).toEqual([["system", "user"], ["system", "user"]])
      expect(requests.map(({ payload }) => payload.thinking)).toEqual([undefined, { type: "disabled" }])
      const [one, two] = requests.map(({ payload }) => JSON.parse(payload.messages[1].content))
      expect(one).toMatchObject({ seatId: "one", holeCards: ["As", "Ad"], pot: 15, history: [] })
      expect(two).toMatchObject({ seatId: "two", holeCards: ["Kh", "Kd"], pot: 20, history: [{ action: { type: "call" } }] })
      expect(JSON.stringify(one)).not.toMatch(/Kh|Kd|deck|random|test-key|auth/)
      expect(JSON.stringify(two)).not.toMatch(/As|Ad|deck|random|test-key|auth|reasoning_content/)
      expect(state.decisions).toMatchObject([
        { action: { type: "call" }, source: "agent", modelId: "first", usage: { promptTokens: 102, completionTokens: 5, totalTokens: 107 } },
        { action: { type: "fold" }, source: "agent", modelId: "second" },
      ])
      expect(state.decisions[1].usage).toBeUndefined()
      expect(JSON.stringify(state)).not.toMatch(/test-key|never append|As|Ad|Kh|Kd/)
    } finally {
      first.stop(true)
      second.stop(true)
    }
  })

  test("sends only configured options and strategy for each profile of the same model", async () => {
    type Payload = Record<string, unknown> & { messages: { role: string; content: string }[] }
    const requests: { payload: Payload; authorization: string | null }[] = []
    const server = serve(async request => {
      const payload = await request.json() as Payload
      requests.push({ payload, authorization: request.headers.get("authorization") })
      if (payload.reasoning_effort === "unsupported") return new Response("rejected", { status: 400 })
      return completion('{"action":"fold"}', { prompt_tokens: 240, completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 0 } })
    })
    try {
      const base = { name: "Shared Model", baseUrl: server.url.href, model: "same-model" }
      const catalog = parseModelCatalog(JSON.stringify({ models: [
        { ...base, id: "first", apiKeyEnv: "TEST_API_KEY", strategyPrompt: "Play tight.", thinking: "enabled",
          requestOptions: { thinking: { type: "disabled" }, temperature: 0.7, max_tokens: 300, reasoning_effort: "low" } },
        { ...base, id: "second", strategyPrompt: "Prefer bluffs.", requestOptions: { max_completion_tokens: 480, vendor: { priority: ["fast"] } } },
      ] }))
      expect(catalog.issues).toEqual([])
      const [first, second] = catalog.models
      if (first?.provider !== "openai-compatible" || second?.provider !== "openai-compatible") throw new Error("Expected HTTP models")
      const visible = observation()
      const signal = new AbortController().signal
      for (const config of [first, second]) {
        const agent = new OpenAICompatibleAgent(config, resolveModelKey(config, () => "first-test-secret"))
        expect(await agent.decide(visible, signal)).toEqual({
          type: "fold", usage: { promptTokens: 240, completionTokens: 7, reasoningTokens: 0 },
        })
      }
      expect(requests.map(({ payload, authorization }) => {
        const { messages, ...fields } = payload
        return { fields, authorization, prompt: JSON.parse(messages[1].content) }
      })).toEqual([
        { fields: { model: "same-model", stream: false, thinking: { type: "disabled" }, temperature: 0.7, max_tokens: 300, reasoning_effort: "low" },
          authorization: "Bearer first-test-secret", prompt: { strategyPrompt: "Play tight.", observation: visible } },
        { fields: { model: "same-model", stream: false, max_completion_tokens: 480, vendor: { priority: ["fast"] } },
          authorization: null, prompt: { strategyPrompt: "Prefer bluffs.", observation: visible } },
      ])
      expect(JSON.stringify(requests.map(({ payload }) => payload))).not.toMatch(/first-test-secret|Kh|Kd|reasoning_content/)
      const unsupported = new OpenAICompatibleAgent({ ...first, requestOptions: { reasoning_effort: "unsupported" } })
      await expect(unsupported.decide(visible, signal)).rejects.toMatchObject({ kind: "provider-error" })
      expect(requests).toHaveLength(3)
    } finally {
      server.stop(true)
    }
  })

  test("classifies HTTP failures, malformed replies and invalid envelopes without auth", async () => {
    let reply = () => completion('{"action":"fold"}')
    const server = serve((request) => {
      expect(request.headers.has("authorization")).toBe(false)
      return reply()
    })
    const agent = new OpenAICompatibleAgent({ baseUrl: server.url.href, model: "local" })
    const decide = () => agent.decide(observation(), new AbortController().signal)
    try {
      expect(await decide()).toEqual({ type: "fold" })
      for (const code of [401, 429, 500]) {
        reply = () => new Response("a provider body that may contain secrets", { status: code })
        await expect(decide()).rejects.toMatchObject({ kind: "provider-error", message: "provider-error" })
      }
      for (const content of ["{invalid", '{"action":"raise"}', '{"action":"check","to":9}', 'I think {"action":"fold"}', '[{"action":"fold"}]', '{"action":"all-in"}']) {
        reply = () => completion(content)
        await expect(decide()).rejects.toMatchObject({ kind: "parse-error" })
      }
      reply = () => new Response("not JSON")
      await expect(decide()).rejects.toMatchObject({ kind: "parse-error" })
      reply = () => Response.json({ choices: [] })
      await expect(decide()).rejects.toMatchObject({ kind: "parse-error" })
    } finally {
      server.stop(true)
    }
    await expect(decide()).rejects.toMatchObject({ kind: "provider-error" })
  })

  test("rejects redirects without contacting the other service", async () => {
    let visited = false
    const target = serve(() => { visited = true; return completion('{"action":"fold"}') })
    const server = serve(() => Response.redirect(target.url.href, 307))
    try {
      const agent = new OpenAICompatibleAgent({ baseUrl: server.url.href, model: "local" }, "test-token")
      await expect(agent.decide(observation(), new AbortController().signal)).rejects.toMatchObject({ kind: "provider-error" })
      expect(visited).toBe(false)
    } finally {
      server.stop(true)
      target.stop(true)
    }
  })

  test("accepts only a single response choice with no tool calls", async () => {
    const plain = { message: { content: '{"action":"fold"}' } }
    let choices: object[] = [plain, plain]
    const server = serve(() => Response.json({ choices }))
    try {
      const agent = new OpenAICompatibleAgent({ baseUrl: server.url.href, model: "local", requestOptions: { n: 1 } })
      const decide = () => agent.decide(observation(), new AbortController().signal)
      await expect(decide()).rejects.toMatchObject({ kind: "parse-error" })
      choices = [{ message: { ...plain.message, tool_calls: [{ id: "fake" }] } }]
      await expect(decide()).rejects.toMatchObject({ kind: "parse-error" })
      choices = [{ message: { ...plain.message, tool_calls: [] } }]
      expect(await decide()).toEqual({ type: "fold" })
    } finally {
      server.stop(true)
    }
  })

  test("aborts a pending fetch and times out while its HTTP body is still streaming", async () => {
    let started = Promise.withResolvers<void>()
    const server = serve(() => {
      started.resolve()
      return new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode('{"choices":')) }))
    })
    const createAgent = () => new OpenAICompatibleAgent({ baseUrl: server.url.href, model: "slow" })
    const agent = createAgent()
    try {
      const abort = new AbortController()
      const decision = agent.decide(observation(), abort.signal)
      await started.promise
      abort.abort()
      await expect(decision).rejects.toMatchObject({ name: "AbortError" })

      started = Promise.withResolvers<void>()
      const state = await play(agent, createAgent(), 70)
      await started.promise
      expect(state.decisions).toMatchObject([{ failure: "timeout", source: "fallback", action: { type: "fold" } }])
    } finally {
      server.stop(true)
    }
  })

  test("lets the engine reject invalid wager amounts and records the chosen fallback", async () => {
    const server = serve(() => completion('{"action":"raise","to":3}', { total_tokens: 7 }))
    try {
      const createAgent = () => new OpenAICompatibleAgent({ baseUrl: server.url.href, model: "local" })
      const state = await play(createAgent(), createAgent())
      expect(state.decisions).toMatchObject([{ failure: "illegal-action", source: "fallback", usage: { totalTokens: 7 }, action: { type: "fold" } }])
    } finally {
      server.stop(true)
    }
  })
})

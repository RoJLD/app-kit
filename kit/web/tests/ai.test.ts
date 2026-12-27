import { describe, expect, it } from "vitest";
import {
  AiError,
  apiRunner,
  checkShape,
  createAi,
  DEFAULT_MODELS,
  memoryCap,
  mergeTurns,
  parseJsonReply,
  statusOf,
  storeCap,
  toMessages,
  utcDay,
  type AiRunner,
  type RunnerRequest,
} from "../src/ai/index.ts";
import { brainUsageGuard, cliRunner, execFile, promptOf, type Exec } from "../src/ai/node.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqliteDb } from "../src/store/sqlite-node.ts";
import { memoryDb } from "../src/testing.ts";

/** A runner that answers what it is told and records what it was asked. */
function fakeRunner(answer: string | ((r: RunnerRequest) => string), extra: Partial<AiRunner> = {}) {
  const asked: RunnerRequest[] = [];
  const runner: AiRunner = {
    name: "fake",
    async run(req) {
      asked.push(req);
      return { text: typeof answer === "string" ? answer : answer(req), truncated: false, modelTierApplied: req.modelTier };
    },
    ...extra,
  };
  return { runner, asked };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://127.0.0.1:8800/api/ai/sample", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const caught = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AiError;
  }
  throw new Error("did not reject");
};

describe("the contract's checks", () => {
  it("takes a prompt or turns that start and end on a user turn, at most 256 KiB", () => {
    expect(toMessages("hi")).toEqual([{ role: "user", content: "hi" }]);
    expect(toMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }])).toHaveLength(3);
    for (const bad of ["  ", [], [{ role: "assistant", content: "x" }], [{ role: "user", content: "" }], [{ role: "system", content: "x" }], 42, null]) {
      expect(() => toMessages(bad)).toThrow(AiError);
    }
    expect(() => toMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }])).toThrow(/end on a user/);
    try {
      toMessages("x".repeat(262145));
    } catch (e) {
      expect((e as AiError).code).toBe("prompt_too_large");
    }
  });

  it("reads consecutive turns of one role as one", () => {
    expect(mergeTurns([{ role: "user", content: "rules" }, { role: "user", content: "q" }])).toEqual([{ role: "user", content: "rules\n\nq" }]);
  });

  it("reads a JSON reply tolerantly, as the artifact does", () => {
    expect(parseJsonReply('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonReply('Here:\n```json\n[1,2]\n```\nDone.')).toEqual([1, 2]);
    expect(parseJsonReply('Sure. {"a": [1]} Hope it helps.')).toEqual({ a: [1] });
    expect(parseJsonReply("no json here")).toBeUndefined();
    expect(parseJsonReply('{"a":1} and {"b":2}')).toBeUndefined();
  });

  it("checks a value's shape and says where it fails", () => {
    const shape = {
      type: "object" as const,
      required: ["candidates"],
      properties: { candidates: { type: "array" as const, minItems: 1, maxItems: 3, items: { type: "object" as const, required: ["name"], properties: { name: { type: "string" as const }, days: { type: "integer" as const } } } } },
    };
    expect(checkShape({ candidates: [{ name: "Ficus", days: 7 }] }, shape)).toBeNull();
    expect(checkShape({}, shape)).toBe("$.candidates: required");
    expect(checkShape({ candidates: [] }, shape)).toBe("$.candidates: at least 1 items");
    expect(checkShape({ candidates: [{}, {}, {}, {}] }, shape)).toBe("$.candidates: at most 3 items");
    expect(checkShape({ candidates: [{ name: 3 }] }, shape)).toBe("$.candidates[0].name: a string");
    expect(checkShape({ candidates: [{ name: "a", days: 1.5 }] }, shape)).toBe("$.candidates[0].days: an integer");
    expect(checkShape([], shape)).toBe("$: an object");
    expect(checkShape("high", { enum: ["low", "high"] })).toBeNull();
    expect(checkShape("mid", { enum: ["low", "high"] })).toMatch(/one of/);
    expect(checkShape(null, { type: "null" })).toBeNull();
  });

  it("maps each code onto its HTTP status", () => {
    expect([statusOf("rate_limited"), statusOf("not_granted"), statusOf("sampling_disabled"), statusOf("upstream_error"), statusOf("invalid_json"), statusOf("invalid_request")]).toEqual([429, 403, 503, 502, 422, 400]);
    expect(new AiError("refused", "no").toJSON()).toEqual({ code: "refused", message: "no" });
    expect(new AiError("invalid_json", "x", { text: "t", reason: "r" }).toJSON()).toEqual({ code: "invalid_json", message: "x", text: "t", reason: "r" });
  });
});

describe("the daily cap", () => {
  it("in memory: limit calls a day per user, a new day starts again", async () => {
    const cap = memoryCap(2);
    expect([await cap.take("a", "d1"), await cap.take("a", "d1"), await cap.take("a", "d1"), await cap.take("b", "d1"), await cap.take("a", "d2")]).toEqual([true, true, false, true, true]);
    expect(() => memoryCap(-1)).toThrow();
    expect(utcDay(new Date("2026-12-07T23:30:00Z"))).toBe("2026-12-07");
  });

  it("in the store: its table created, the count kept, the last slot taken once", async () => {
    const db = sqliteDb(memoryDb(mkdtempSync(join(tmpdir(), "web-kit-ai-"))));
    const cap = storeCap(db, 2);
    const takes = await Promise.all([cap.take("a", "d"), cap.take("a", "d"), cap.take("a", "d")]);
    expect(takes.filter(Boolean)).toHaveLength(2);
    expect(await storeCap(db, 2).take("a", "d")).toBe(false);
    expect(await db.first<{ count: number }>("SELECT count FROM _ai_usage WHERE day = ? AND user = ?", ["d", "a"])).toEqual({ count: 2 });
    expect(await storeCap(db, 0).take("z", "d")).toBe(false);
    expect(() => storeCap(db, 1, "x; drop")).toThrow(/table name/);
  });
});

describe("the AI entry's HTTP face", () => {
  it("GET says what it offers: the runner, the tiers, the images, the cap", async () => {
    const { runner } = fakeRunner("x", { images: { maxCount: 2, maxInputBytes: 100, mediaTypes: ["image/png"] } });
    const r = await createAi({ runner, cap: memoryCap(5) }).fetch(new Request("http://h/api/ai/sample"));
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ ok: true, runner: "fake", modelTiers: ["quick", "default", "complex"], images: { maxCount: 2 }, cap: 5, maxPromptBytes: 262144 });
    expect(await (await createAi({ runner: null }).fetch(new Request("http://h/"))).json()).toMatchObject({ ok: false, runner: null, cap: null });
  });

  it("POST answers a sample with the artifact's result shape", async () => {
    const { runner, asked } = fakeRunner("Bonjour");
    const r = await createAi({ runner }).fetch(post({ input: "Say hi", modelTier: "quick", effort: "low", model: "m" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ text: "Bonjour", truncated: false, modelTierApplied: "quick" });
    expect(asked[0]).toMatchObject({ messages: [{ role: "user", content: "Say hi" }], modelTier: "quick", effort: "low", model: "m", images: [] });
  });

  it("a json call: the instruction added, the value parsed, its shape checked", async () => {
    const { runner, asked } = fakeRunner('```json\n{"name":"Ficus"}\n```');
    const ai = createAi({ runner });
    const ok = await ai.fetch(post({ verb: "json", input: "Name it", shape: { type: "object", required: ["name"] } }));
    expect(await ok.json()).toMatchObject({ value: { name: "Ficus" }, truncated: false });
    expect(asked[0]?.messages[0]?.content).toMatch(/^Name it\n\nReply with only the JSON value/);
    const bad = await ai.fetch(post({ verb: "json", input: "Name it", shape: { type: "object", required: ["days"] } }));
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ code: "invalid_json", text: '```json\n{"name":"Ficus"}\n```' });
    const none = await createAi({ runner: fakeRunner("plain words").runner }).fetch(post({ verb: "json", input: "x" }));
    expect(await none.json()).toMatchObject({ code: "invalid_json", message: "the reply holds no JSON value" });
  });

  it("a truncated json answer is invalid_json; a server route uses json() with a shape", async () => {
    const runner: AiRunner = { name: "t", run: async (r) => ({ text: '{"a":', truncated: true, modelTierApplied: r.modelTier }) };
    expect((await caught(createAi({ runner }).json("x", {}, "u"))).code).toBe("invalid_json");
    const ai = createAi({ runner: fakeRunner('{"days":7}').runner });
    expect(await ai.json("x", { shape: { type: "object", properties: { days: { type: "integer" } } } }, "u")).toEqual({ days: 7 });
    expect((await ai.sample("x", {}, "u")).text).toBe('{"days":7}');
  });

  it("refuses what the contract refuses, before the runner", async () => {
    const { runner, asked } = fakeRunner("x");
    const ai = createAi({ runner });
    const cases: [Request, number, string][] = [
      [post({ input: "" }), 400, "invalid_request"],
      [post({ input: "x", modelTier: "huge" }), 400, "invalid_request"],
      [post({ input: "x", effort: "max" }), 400, "invalid_request"],
      [post({ input: "x", verb: "stream" }), 400, "invalid_request"],
      [post({ input: "x", images: [{ mediaType: "image/png", data: "AAAA" }] }), 400, "images_unavailable"],
      [post({ input: "x", images: [{ nope: 1 }] }), 400, "invalid_request"],
      [new Request("http://h/", { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" }), 400, "invalid_request"],
      [new Request("http://h/", { method: "POST", headers: { "content-type": "application/json" }, body: "null" }), 400, "invalid_request"],
    ];
    for (const [req, status, code] of cases) {
      const r = await ai.fetch(req);
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([status, code]);
    }
    expect((await ai.fetch(new Request("http://h/", { method: "PUT" }))).status).toBe(405);
    expect((await ai.fetch(new Request("http://h/", { method: "POST", body: "x" }))).status).toBe(415);
    expect((await createAi({ runner, maxBodyBytes: 10 }).fetch(post({ input: "a long enough prompt" }))).status).toBe(400);
    expect(asked).toHaveLength(0);
  });

  it("checks images against the runner's limits", async () => {
    const { runner, asked } = fakeRunner("a plant", { images: { maxCount: 1, maxInputBytes: 6, mediaTypes: ["image/png"] } });
    const ai = createAi({ runner });
    const code = async (images: unknown) => ((await (await ai.fetch(post({ input: "x", images }))).json()) as { code?: string }).code;
    expect(await code([{ mediaType: "image/png", data: "AAAA" }, { mediaType: "image/png", data: "AAAA" }])).toBe("image_rejected");
    expect(await code([{ mediaType: "image/bmp", data: "AAAA" }])).toBe("image_rejected");
    expect(await code([{ mediaType: "image/png", data: "AAAAAAAAAAAA" }])).toBe("image_rejected");
    expect(await code([{ mediaType: "image/png", data: "AAAA" }])).toBeUndefined();
    expect(asked[0]?.images).toEqual([{ mediaType: "image/png", data: "AAAA" }]);
  });

  it("no runner, no user, the cap and the guard each say why", async () => {
    const off = await createAi({ runner: null }).fetch(post({ input: "x" }));
    expect([off.status, ((await off.json()) as { code: string }).code]).toEqual([503, "sampling_disabled"]);
    const { runner, asked } = fakeRunner("x");
    const anon = await createAi({ runner, userOf: () => null }).fetch(post({ input: "x" }));
    expect([anon.status, ((await anon.json()) as { code: string }).code]).toEqual([403, "not_granted"]);
    const capped = createAi({ runner, cap: memoryCap(1), userOf: (r) => r.headers.get("x-user"), now: () => new Date("2026-12-07T10:00:00Z") });
    expect((await capped.fetch(post({ input: "x" }, { "x-user": "alice" }))).status).toBe(200);
    const second = await capped.fetch(post({ input: "x" }, { "x-user": "alice" }));
    expect([second.status, await second.json()]).toEqual([429, { code: "rate_limited", message: "the daily cap: 1 calls a day", reason: "daily_cap" }]);
    expect((await capped.fetch(post({ input: "x" }, { "x-user": "ana" }))).status).toBe(200);
    const guarded = await createAi({ runner, guard: async () => "the week at 96 %" }).fetch(post({ input: "x" }));
    expect(await guarded.json()).toMatchObject({ code: "rate_limited", reason: "usage_guard" });
    expect(asked).toHaveLength(2);
    expect((await createAi({ runner, guard: async () => true }).fetch(post({ input: "x" }))).status).toBe(200);
  });

  it("a runner's failure keeps its code; a thrown error is upstream_error", async () => {
    const refusing: AiRunner = { name: "r", run: async () => { throw new AiError("refused", "no"); } };
    expect((await createAi({ runner: refusing }).fetch(post({ input: "x" }))).status).toBe(422);
    const broken: AiRunner = { name: "b", run: async () => { throw new Error("boom"); } };
    expect(await (await createAi({ runner: broken }).fetch(post({ input: "x" }))).json()).toEqual({ code: "upstream_error", message: "boom" });
  });
});

/** A fetch that answers the Messages API's reply and records the request. */
function fakeFetch(status: number, reply: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(reply), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const req = (over: Partial<RunnerRequest> = {}): RunnerRequest => ({ messages: [{ role: "user", content: "hi" }], modelTier: "default", images: [], ...over });

describe("the Claude API runner", () => {
  it("sends the tier's model, the key in its header, the images with the last user turn", async () => {
    const { f, calls } = fakeFetch(200, { content: [{ type: "text", text: "Hello" }], stop_reason: "end_turn" });
    const runner = apiRunner({ apiKey: "test-key", fetch: f, models: { quick: "q-model" } });
    expect(await runner.run(req({ modelTier: "quick", images: [{ mediaType: "image/png", data: "AAAA" }], messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] }))).toEqual({ text: "Hello", truncated: false, modelTierApplied: "quick" });
    const call = calls[0];
    expect(call?.url).toBe("https://api.anthropic.com/v1/messages");
    expect((call?.init.headers as Record<string, string>)["x-api-key"]).toBe("test-key");
    const body = JSON.parse(String(call?.init.body)) as { model: string; messages: { content: { type: string }[] }[] };
    expect(body.model).toBe("q-model");
    expect(body.messages[2]?.content.map((c) => c.type)).toEqual(["image", "text"]);
    expect(body.messages[0]?.content.map((c) => c.type)).toEqual(["text"]);
    expect(runner.images?.mediaTypes).toContain("image/jpeg");
    expect(DEFAULT_MODELS.default).toMatch(/^claude-/);
  });

  it("a named model only when the app allows it; max_tokens is truncated", async () => {
    const { f, calls } = fakeFetch(200, { content: [{ type: "text", text: "long" }], stop_reason: "max_tokens" });
    const runner = apiRunner({ apiKey: "k", fetch: f, allowModels: ["claude-x"] });
    expect(await runner.run(req({ model: "claude-x" }))).toEqual({ text: "long", truncated: true, modelTierApplied: "default", modelApplied: "claude-x" });
    await runner.run(req({ model: "claude-other" }));
    expect((JSON.parse(String(calls[1]?.init.body)) as { model: string }).model).toBe(DEFAULT_MODELS.default);
  });

  it("sends the effort a call names in output_config, none otherwise", async () => {
    const { f, calls } = fakeFetch(200, { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" });
    const runner = apiRunner({ apiKey: "k", fetch: f });
    await runner.run(req({ effort: "low" }));
    await runner.run(req());
    const bodies = calls.map((c) => JSON.parse(String(c.init.body)) as { output_config?: { effort: string } });
    expect(bodies[0]?.output_config).toEqual({ effort: "low" });
    expect(bodies[1]).not.toHaveProperty("output_config");
    // through the entry: ai.json's effort reaches the API
    const ai = createAi({ runner });
    await ai.sample("hi", { effort: "medium" }, "u").catch(() => undefined);
    expect((JSON.parse(String(calls[2]?.init.body)) as { output_config?: { effort: string } }).output_config).toEqual({ effort: "medium" });
  });

  it("maps the API's failures onto the contract's codes", async () => {
    const code = async (status: number, reply: unknown) => (await caught(apiRunner({ apiKey: "k", fetch: fakeFetch(status, reply).f }).run(req()))).code;
    expect(await code(401, { error: { message: "bad key" } })).toBe("sampling_disabled");
    expect(await code(429, {})).toBe("rate_limited");
    expect(await code(400, {})).toBe("invalid_request");
    expect(await code(529, {})).toBe("upstream_error");
    expect(await code(200, { content: [], stop_reason: "refusal" })).toBe("refused");
    expect(await code(200, { content: [{ type: "text", text: " " }] })).toBe("empty_completion");
    const down = (async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch;
    expect((await caught(apiRunner({ apiKey: "k", fetch: down }).run(req()))).code).toBe("upstream_error");
    const ctl = new AbortController();
    ctl.abort();
    expect((await caught(apiRunner({ apiKey: "k", fetch: down }).run(req(), ctl.signal))).code).toBe("cancelled");
    const notJson = (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch;
    expect((await caught(apiRunner({ apiKey: "k", fetch: notJson }).run(req()))).message).toMatch(/HTTP 502/);
  });

  it("refuses to start without a key", () => {
    expect(() => apiRunner({ apiKey: "" })).toThrow(/no key/);
  });
});

/** An exec that answers a fixed result and records the call. */
function fakeExec(result: { code: number; out: string; err?: string; timedOut?: boolean }) {
  const calls: { command: string; args: readonly string[]; stdin?: string }[] = [];
  const exec: Exec = async (command, args, o) => {
    calls.push({ command, args, ...(o.stdin !== undefined ? { stdin: o.stdin } : {}) });
    return { err: "", ...result };
  };
  return { exec, calls };
}

describe("the Claude CLI runner", () => {
  it("runs claude -p with JSON out, no MCP server, no tool, the tier's model; the prompt on stdin", async () => {
    const { exec, calls } = fakeExec({ code: 0, out: JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Salut" }) });
    expect(await cliRunner({ exec }).run(req({ modelTier: "complex" }))).toEqual({ text: "Salut", truncated: false, modelTierApplied: "complex" });
    const c = calls[0];
    expect(c?.command).toBe("claude");
    expect(c?.args).toEqual(["-p", "--output-format", "json", "--strict-mcp-config", "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task,Read,Glob,Grep,TodoWrite", "--model", "opus"]);
    expect(c?.stdin).toBe("hi");
    expect(cliRunner({ exec }).images).toBeUndefined();
  });

  it("opens the app's folder read-only only when asked; an npm shim through a prefix", async () => {
    const { exec, calls } = fakeExec({ code: 0, out: JSON.stringify({ result: "ok" }) });
    await cliRunner({ exec, readOnlyTools: true, command: "node", prefix: ["cli.js"], cwd: "C:\\app" }).run(req());
    expect(calls[0]?.args.slice(0, 2)).toEqual(["cli.js", "-p"]);
    expect(calls[0]?.args).toContain("Read,Glob,Grep");
    expect(calls[0]?.args.join(" ")).toMatch(/--disallowedTools Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task,TodoWrite/);
  });

  it("labels a conversation turn by turn", () => {
    expect(promptOf([{ role: "user", content: "a" }])).toBe("a");
    expect(promptOf([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }])).toMatch(/User:\na\n\nAssistant:\nb\n\nUser:\nc$/);
  });

  it("maps the CLI's failures onto the contract's codes", async () => {
    const code = async (r: { code: number; out: string; err?: string; timedOut?: boolean }, signal?: AbortSignal) => (await caught(cliRunner({ exec: fakeExec(r).exec }).run(req(), signal))).code;
    expect(await code({ code: -1, out: "", err: "spawn claude ENOENT" })).toBe("sampling_disabled");
    expect(await code({ code: 1, out: "garbage" })).toBe("upstream_error");
    expect(await code({ code: 1, out: "", timedOut: true })).toBe("upstream_error");
    expect(await code({ code: 1, out: JSON.stringify({ is_error: true, result: "Usage limit reached" }) })).toBe("rate_limited");
    expect(await code({ code: 1, out: JSON.stringify({ is_error: true, subtype: "error_during_execution" }) })).toBe("upstream_error");
    expect(await code({ code: 0, out: JSON.stringify({ result: "" }) })).toBe("empty_completion");
    const ctl = new AbortController();
    ctl.abort();
    expect(await code({ code: 0, out: "{}" }, ctl.signal)).toBe("cancelled");
    expect((await cliRunner({ exec: fakeExec({ code: 0, out: JSON.stringify({ subtype: "error_max_turns", result: "part" }) }).exec }).run(req())).truncated).toBe(true);
  });

  it("execFile runs a program without a shell, its stdin given, and kills it at its timeout", async () => {
    const echo = await execFile(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { stdin: "ping" });
    expect([echo.code, echo.out]).toEqual([0, "ping"]);
    const slow = await execFile(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { timeoutMs: 200 });
    expect(slow.timedOut).toBe(true);
    const missing = await execFile("no-such-program-hub-kit", [], {});
    expect(missing.code).toBe(-1);
  });
});

describe("the brain's usage guard", () => {
  it("lets a call run under the threshold, refuses at it, lifts on an override, and is off without a brain", async () => {
    const guard = (out: string, code = 0) => brainUsageGuard({ exec: fakeExec({ code, out }).exec })();
    expect(await guard("week 40 %\ncritical 95 %\noverride none")).toBe(true);
    expect(await guard("week 96 %\ncritical 95 %\noverride none")).toMatch(/96 %/);
    expect(await guard("week 99 %\noverride until 2026-12-08")).toBe(true);
    expect(await guard("  week 95 %")).toMatch(/threshold 95 %/);
    expect(await guard("", -1)).toBe(true);
  });
});

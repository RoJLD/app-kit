// The owner's choice of an AI provider (ADR-2026-12-25-kit-alerts-and-ai-choice): each provider behind the same
// runner, the setting checked and kept, its key never told. A made-up AI answers on this computer: nothing leaves.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AiError, createAi, createAiChoice, listModels, memoryVault, PROVIDERS, receiver, settingIn, settingRunner, staysHere,
  type AiChoiceOptions, type AiRunner, type AiSetting, type AiVault, type RunnerRequest,
} from "../src/ai/index.ts";
import { aiVault } from "../src/ai/node.ts";
import { hubRequestAllowed } from "../src/hub/node.ts";
import { fileSecrets } from "../src/secrets/node.ts";
import { sqliteDb } from "../src/store/sqlite-node.ts";
import { fakeAi, type Answer, type Asked } from "./fake-ai.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let ai: Awaited<ReturnType<typeof fakeAi>>, answer: (asked: Asked, n: number) => Answer;
beforeEach(async () => { answer = () => "Bonjour"; ai = await fakeAi((a, n) => answer(a, n)); });
afterEach(() => ai.close());

const KEY = "sk-" + "SECRET-123456";
/** Any provider, spoken to on this computer. */
const setting = (provider: string, more: Partial<AiSetting> = {}): AiSetting => ({ provider, base: ai.url, model: "small", key: provider === "ollama" ? "" : KEY, limit: 50, ...more });
const ask = (more: Partial<RunnerRequest> = {}): RunnerRequest => ({ messages: [{ role: "user", content: "Salut" }], modelTier: "default", images: [], ...more });
const SHAPE = { type: "object", properties: { name: { type: "string" } }, required: ["name"] } as const;
const shape = () => structuredClone(SHAPE) as unknown as NonNullable<RunnerRequest["shape"]>;
const refused = (p: Promise<unknown>): Promise<AiError> => p.then(() => { throw new Error("it answered"); }, (e: AiError) => { expect(e.message).not.toContain("SECRET"); return e; });
const PIXEL = { mediaType: "image/png", data: "AAAA" };

describe("a provider behind the kit's runner", () => {
  it("is Ollama, in its own way, with room for the whole question", async () => {
    answer = () => "<think>hm</think> Bonjour ";
    expect(await settingRunner(setting("ollama")).run(ask({ modelTier: "quick", shape: shape() }))).toEqual({ text: "Bonjour", truncated: false, modelTierApplied: "quick", modelApplied: "small" });
    expect(ai.seen[0]).toMatchObject({ path: "/api/chat", body: { model: "small", format: SHAPE, think: false, options: { num_ctx: 8192 }, messages: [{ role: "user", content: "Salut" }] } });
    expect(ai.seen[0]?.headers.authorization).toBeUndefined();
    expect(await refused(settingRunner(setting("ollama")).run(ask({ messages: [{ role: "user", content: "x".repeat(100_000) }] })))).toMatchObject({ code: "prompt_too_large" });
    answer = () => ({ raw: '{"error":"SECRET out of memory"}\n' });
    expect(await refused(settingRunner(setting("ollama")).run(ask()))).toMatchObject({ code: "upstream_error", reason: "memory" });
  });

  it("is one that speaks as OpenAI does, its JSON mode asked for an object only", async () => {
    const body = async (provider: string, more: Partial<RunnerRequest> = {}) => { await settingRunner(setting(provider)).run(ask(more)); return ai.seen.at(-1)?.body; };
    expect(await body("openai", { shape: shape(), images: [PIXEL] })).toMatchObject({
      max_completion_tokens: 16_000, response_format: { type: "json_object" },
      messages: [{ role: "user", content: [{ type: "text", text: "Salut" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }],
    });
    expect(ai.seen[0]).toMatchObject({ path: "/chat/completions", headers: { authorization: `Bearer ${KEY}` } });
    expect((await body("mistral", { shape: { type: "array" } })).response_format).toBeUndefined();
    expect(await body("lmstudio", { shape: shape() })).toMatchObject({ max_tokens: 3000, response_format: { type: "json_schema", json_schema: { schema: SHAPE } } });
    expect([settingRunner(setting("openai")).images !== undefined, settingRunner(setting("other")).images]).toEqual([true, undefined]);
  });

  it("is Claude through the kit's own runner, the chosen model for every tier", async () => {
    const runner = settingRunner(setting("claude", { model: "claude-opus-5-6" }));
    expect(runner).toMatchObject({ name: "claude", images: { maxCount: 4 } });
    for (const modelTier of ["quick", "complex"] as const) await runner.run(ask({ modelTier }));
    expect(ai.seen.map((x) => [x.path, x.headers["x-api-key"], x.body.model])).toEqual(Array(2).fill(["/v1/messages", KEY, "claude-opus-5-6"]));
  });

  it("is asked again without what its model does not know", async () => {
    answer = (a) => (a.body.response_format ? { status: 400, body: {} } : "{}");
    expect((await settingRunner(setting("other")).run(ask({ shape: shape() }))).text).toBe("{}");
    expect(ai.seen).toHaveLength(2);
    answer = () => ({ status: 400, body: {} });
    expect(await refused(settingRunner(setting("other")).run(ask()))).toMatchObject({ reason: "refused" });
    expect(ai.seen).toHaveLength(3);
  });

  it("says each « no » by its kind, never in the provider's words", async () => {
    const said = async (status: number, body: Json = { error: { message: KEY } }) => { answer = () => ({ status, body }); const e = await refused(settingRunner(setting("mistral")).run(ask())); return `${e.code} ${e.reason}`; };
    expect(await said(401)).toBe("upstream_error key");
    expect(await said(402)).toBe("upstream_error credit");
    expect(await said(429, { error: { code: "insufficient_quota" } })).toBe("upstream_error credit");
    expect(await said(429)).toBe("rate_limited busy");
    expect(await said(404)).toBe("upstream_error model");
    expect(await said(413)).toBe("prompt_too_large too_long");
    expect(await said(503)).toBe("upstream_error down");
  });

  it("tells a whole answer from one that was cut, declined, empty or unreadable", async () => {
    const run = (a: Answer, provider = "openai") => { answer = () => a; return settingRunner(setting(provider)).run(ask()); };
    expect(await run({ text: "Bon", ended: "length" })).toMatchObject({ text: "Bon", truncated: true });
    expect(await run({ text: "Bon", ended: "nothing" })).toMatchObject({ truncated: true });
    expect(await refused(run({ text: "x", ended: "content_filter" }))).toMatchObject({ code: "refused" });
    expect(await refused(run(""))).toMatchObject({ code: "empty_completion" });
    expect(await refused(run({ raw: "data: {SECRET\n\n" }))).toMatchObject({ code: "upstream_error" });
    expect(await refused(run({ raw: 'data: {"error":{"message":"SECRET"}}\n\n' }))).toMatchObject({ reason: "down" });
    expect(await refused(run({ raw: "x".repeat(200_100) }))).toMatchObject({ reason: "too_long" });
    expect(await refused(run("x".repeat(200_100)))).toMatchObject({ reason: "too_long" });
  });

  it("stops when asked, and says when nobody is there or nothing comes in time", async () => {
    const hang = (init: RequestInit) => new Promise<Response>((_, no) => { init.signal?.addEventListener("abort", () => no(init.signal?.reason)); });
    const runner = (f: (url: string, init: RequestInit) => Promise<Response>) => settingRunner(setting("openai"), { fetch: f });
    const stop = new AbortController(), asked = refused(runner((_, init) => hang(init)).run(ask(), stop.signal));
    stop.abort();
    expect(await asked).toMatchObject({ code: "cancelled" });
    expect(await refused(runner((_, init) => hang(init)).run(ask(), AbortSignal.timeout(5)))).toMatchObject({ reason: "slow" });
    expect(await refused(runner(async (url) => { throw new Error(`${url} SECRET`); }).run(ask()))).toMatchObject({ reason: "unreachable" });
    const cut = () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode("data: ")); c.error(new Error("SECRET")); } }));
    expect(await refused(runner(async () => cut()).run(ask()))).toMatchObject({ reason: "cut" });
    let redirect = "";
    await refused(runner(async (_, init) => { redirect = String(init.redirect); return new Response(null); }).run(ask()));
    expect(redirect).toBe("error");
  });

  it("lists what writes, the usual ones first", async () => {
    expect((await listModels(setting("ollama"))).map((m) => m.id)).toEqual(["ministral-3:8b", "qwen3.5:4b"]);
    expect(await listModels(setting("claude"))).toEqual([{ id: "claude-opus-5-6", name: "Claude Opus 5.6" }, { id: "small" }]);
    expect(ai.seen.at(-1)).toMatchObject({ path: "/v1/models?limit=100", headers: { "x-api-key": KEY } });
    answer = () => ({ status: 401, body: {} });
    expect(await refused(listModels(setting("openai")))).toMatchObject({ reason: "key" });
    answer = () => ({ status: 200, body: { odd: 1 } });
    expect(await listModels(setting("openai"))).toEqual([]);
    expect(() => settingRunner(setting("pigeon"))).toThrow("not a provider");
    await expect(listModels(setting("pigeon"))).rejects.toThrow("not a provider");
  });

  it("knows what stays on this computer, and who receives the rest", () => {
    const at = (provider: string, base: string, model = "m") => ({ provider, base, model });
    expect([at("ollama", "http://127.0.0.1:11434"), at("lmstudio", "http://localhost:1234/v1")].map(staysHere)).toEqual([true, true]);
    expect([at("ollama", "http://nas.lan:11434"), at("ollama", "http://127.0.0.1:11434", "big:cloud"), at("other", "http://127.0.0.1:9"), at("ollama", "not an address")].map(staysHere)).toEqual([false, false, false, false]);
    expect([at("openai", "https://api.openai.com/v1"), at("ollama", "http://127.0.0.1:11434", "big-cloud"), at("other", "odd")].map(receiver)).toEqual(["openai api.openai.com", "ollama 127.0.0.1:11434 cloud", "other odd"]);
  });
});

describe("the choice", () => {
  let vault: AiVault;
  const HERE = { host: "localhost:8850", origin: "http://localhost:8850", "content-type": "application/json" };
  const open = (more: Partial<AiChoiceOptions> = {}) => createAiChoice({ vault, mayChange: hubRequestAllowed, ...more });
  const post = async (choice: ReturnType<typeof open>, verb: string, body: unknown = {}, headers: Record<string, string> = HERE): Promise<Json> => {
    const res = await choice.routes.request(`http://localhost:8850/api/ai/choice/${verb}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    const said = await res.text();
    expect(said).not.toContain("SECRET");
    return { status: res.status, ...JSON.parse(said) };
  };
  const look = async (choice: ReturnType<typeof open>, host = HERE.host): Promise<Json> => { const res = await choice.routes.request("http://localhost:8850/api/ai/choice", { headers: { host } }); return { status: res.status, ...((await res.json()) as object) }; };
  beforeEach(() => { vault = memoryVault(); });

  it("is nothing until someone chooses, then answers at once through the app's one entry", async () => {
    const choice = open(), db = sqliteDb(new DatabaseSync(":memory:")), entry = createAi({ runner: choice.runner, cap: choice.cap(db) });
    expect(await look(choice)).toMatchObject({ on: false, chosen: null, mayChange: true, setting: null });
    expect(entry.limits()).toMatchObject({ ok: false, runner: null, cap: 50 });
    await expect(entry.sample("Salut", {}, "alice")).rejects.toMatchObject({ code: "sampling_disabled" });
    expect(await post(choice, "models", { provider: "ollama", base: ai.url })).toMatchObject({ models: [{ id: "ministral-3:8b" }, { id: "qwen3.5:4b" }] });
    expect(await post(choice, "save", { provider: "ollama", base: `${ai.url}/`, model: "ministral-3:8b", limit: 2 })).toMatchObject({ status: 200, on: true, chosen: { provider: "ollama", name: "Ollama", here: true }, setting: { base: ai.url, limit: 2, key: false } });
    expect(entry.limits()).toMatchObject({ ok: true, runner: "ollama", cap: 2 });
    answer = () => '{"name":"Ficus"}';
    expect(await entry.json("Une plante", { shape: shape() }, "alice")).toEqual({ name: "Ficus" });
    expect(ai.seen.at(-1)?.body.format).toEqual(SHAPE);
    const http = await entry.fetch(new Request("http://localhost/api/ai/sample", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ verb: "json", input: "Une plante", shape: SHAPE }) }));
    expect(await http.json()).toMatchObject({ value: { name: "Ficus" } });
    expect((await entry.sample("Salut", {}, "alice")).text).toContain("Ficus");
    await expect(entry.sample("Salut", {}, "alice")).rejects.toMatchObject({ code: "rate_limited" });
    // More is allowed the same day: what was asked already still counts.
    await post(choice, "save", { provider: "ollama", base: ai.url, model: "ministral-3:8b", limit: 3 });
    await entry.sample("Salut", {}, "alice");
    await expect(entry.sample("Salut", {}, "alice")).rejects.toMatchObject({ code: "rate_limited" });
    expect(await post(choice, "off")).toMatchObject({ on: false, chosen: null });
    expect([entry.limits().ok, choice.chosen()]).toEqual([false, false]);
  });

  it("leaves the app its own runner while nothing is chosen", async () => {
    const own: AiRunner = { name: "claude-cli", run: async () => ({ text: "own", truncated: false, modelTierApplied: "default" }) }, choice = open({ otherwise: own });
    expect([choice.runner(), (await look(choice)).on, choice.cap(sqliteDb(new DatabaseSync(":memory:")), 7).limit]).toEqual([own, true, 7]);
    await post(choice, "save", { provider: "openai", key: KEY, model: "gpt" });
    expect([choice.runner()?.name, choice.runner() === choice.runner(), choice.chosen()]).toEqual(["openai", true, true]);
  });

  it("uses a kept key again for the same address, and for no other", async () => {
    const choice = open(), other = { provider: "other", base: "https://one.example/v1", model: "m" };
    expect(await post(choice, "save", { ...other, key: KEY })).toMatchObject({ setting: { key: true, limit: 50 } });
    await post(choice, "save", { ...other, model: "n", limit: 9 });
    expect(vault.read()).toMatchObject({ key: KEY, model: "n", limit: 9 });
    await post(choice, "save", { ...other, base: "https://two.example/v1" });
    expect(vault.read()?.key).toBe("");
    expect(await post(choice, "save", { provider: "openai", model: "gpt" })).toMatchObject({ status: 400, code: "key.missing" });
  });

  it("says what is wrong with a setting, and keeps the one before", async () => {
    const choice = open(), base = { provider: "other", base: "https://one.example/v1", model: "m" };
    for (const [bad, code] of [
      [{ provider: "pigeon" }, "provider"], [{ base: "" }, "address"], [{ base: "https://u:p" + "@one.example" }, "address"], [{ base: "https://one.example/?k=1" }, "address"], [{ base: "http://one.example/v1" }, "address.https"], [{ base: "ftp://nas.lan" }, "address.https"],
      [{ key: "short" }, "key"], [{ model: "a b" }, "model"], [{ model: 3 }, "model"], [{ limit: 0 }, "limit"], [{ limit: 501 }, "limit"],
    ] as const) expect(await post(choice, "save", { ...base, ...bad }), code).toMatchObject({ status: 400, code });
    expect(await post(choice, "save", "not json")).toMatchObject({ code: "provider" });
    expect(await post(choice, "save", "3")).toMatchObject({ code: "provider" });
    expect(vault.read()).toBeNull();
    for (const home of ["http://nas.lan:11434", "http://192.168.1.20:11434", "http://100.101.1.1:11434"]) expect(await post(choice, "save", { provider: "ollama", base: home, model: "m" })).toMatchObject({ status: 200, chosen: { here: false } });
    answer = () => ({ status: 401, body: { error: { message: KEY } } });
    expect(await post(choice, "models", { provider: "other", base: ai.url, key: KEY })).toMatchObject({ status: 502, code: "provider.key" });
  });

  it("is the owner's to change, on this PC; everyone else sees only where their words go", async () => {
    const choice = open();
    for (const headers of [{ ...HERE, origin: "https://elsewhere.example" }, { ...HERE, "x-forwarded-for": "10.0.0.2" }, { ...HERE, "content-type": "text/plain" }]) expect(await post(choice, "save", { provider: "ollama", model: "m" }, headers)).toMatchObject({ status: 403, code: "local" });
    await post(choice, "save", { provider: "openai", key: KEY, model: "gpt" });
    const seen = await look(choice, "app.example.org");
    expect(seen).toEqual({ status: 200, ok: true, on: true, mayChange: false, chosen: { provider: "openai", name: "OpenAI", to: "openai api.openai.com", here: false } });
    expect((await look(open({ userOf: () => null }))).status).toBe(401);
  });

  it("offers no address on a host, nor follows one kept from elsewhere", async () => {
    const choice = open({ hosted: true, mayChange: () => true });
    expect((await look(choice)).providers.map((p: Json) => p.id)).toEqual(["claude", "openai", "mistral", "gemini"]);
    expect(await post(choice, "models", { provider: "ollama", base: "http://169.254.169.254" })).toMatchObject({ code: "provider" });
    vault.write(setting("ollama"));
    expect(choice.runner()).toBeNull();
  });

  it("is kept with the app's secrets, for this user alone", () => {
    const home = mkdtempSync(join(tmpdir(), "kit-ai-")), file = join(home, "secrets", "hub-garden-ai");
    const secrets = fileSecrets({ env: { BRAIN_HOME: home } });
    try {
      const kept = aiVault("garden", { secrets });
      expect(kept.read()).toBeNull();
      kept.write(setting("openai"));
      expect(kept.read()).toBe(kept.read());
      expect(JSON.parse(readFileSync(file, "utf8")).key).toBe(KEY);
      expect(aiVault("garden", { secrets }).read()).toEqual(setting("openai"));
      writeFileSync(file, "{half");
      expect(aiVault("garden", { secrets }).read()).toBeNull();
      kept.write(null);
      expect([kept.read(), secrets.read("hub-garden-ai")]).toEqual([null, ""]);
    } finally { rmSync(home, { recursive: true }); }
  });

  it("reads back only what it wrote", () => {
    const good = setting("openai");
    expect(settingIn({ ...good, extra: 1 })).toEqual(good);
    for (const bad of [null, 3, { ...good, provider: "x" }, { ...good, base: 1 }, { ...good, model: "a b" }, { ...good, key: null }, { ...good, limit: 0 }, { ...good, limit: "9" }]) expect(settingIn(bad)).toBeNull();
    expect(new Set(PROVIDERS.map((p) => p.id)).size).toBe(PROVIDERS.length);
  });
});

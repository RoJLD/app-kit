// @vitest-environment happy-dom
// The settings panels of the page (client/panel.js, client/alerts.js, client/ai-choice.js, 
// ADR-2026-12-25-kit-alerts-and-ai-choice), over a made-up server: what a person sees, sends, and is told.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_TEXT, mountAiChoice } from "../src/client/ai-choice.js";
import { ALERT_TEXT, mountAlerts } from "../src/client/alerts.js";
import { askServer, copyable, fill, secretField } from "../src/client/panel.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let calls: { path: string; body: Json }[], answers: Record<string, Json>;
const server = (async (url: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ path: url, body });
  const a = answers[url];
  const said = typeof a === "function" ? a(body) : a;
  if (said === undefined) throw new TypeError("no network");
  if (said === "page") return new Response("<html>", { status: 502 });
  return Response.json(said, { status: said.ok ? 200 : 400 });
}) as typeof fetch;

let host: HTMLElement;
const settle = () => new Promise((ok) => setTimeout(ok, 5));
const button = (label: string, inside: ParentNode = host) => {
  const b = [...inside.querySelectorAll("button")].find((x) => x.textContent === label);
  if (!b) throw new Error(`no button "${label}" in ${host.textContent}`);
  return b;
};
const click = async (label: string, inside?: ParentNode) => { button(label, inside).click(); await settle(); };
const type = (selector: string, value: string, event = "input") => { const f = host.querySelector<HTMLInputElement>(selector); if (!f) throw new Error(`no ${selector}`); f.value = value; f.dispatchEvent(new Event(event, { bubbles: true })); };
const submit = async (inside: ParentNode = host) => { inside.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await settle(); };
const part = (of: string) => host.querySelector<HTMLElement>(`[data-part="${of}"]`)!;
const said = (inside: ParentNode = host) => [...inside.querySelectorAll("[role=status]:not(.mute)")].map((x) => `${{ ok: "✓ ", error: "✕ " }[x.getAttribute("data-ui-state") ?? ""] ?? ""}${x.textContent}`).join("");
/** The words as the panel writes them: its app, its unbroken blanks. */
const words = (text: string) => fill(text, { app: "Garden" });

beforeEach(() => {
  document.body.innerHTML = '<div id="here" hidden></div>';
  document.title = "Garden";
  host = document.querySelector("#here")!;
  calls = [];
  answers = {};
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("the panels' parts", () => {
  it("fills the words and leaves an unknown place as it is", () => {
    expect(fill("{app} et {other}", { app: "Garden" })).toBe("Garden et {other}");
    expect(fill("Vous « {x} » ?", { x: "oui" })).toBe("Vous «\u00a0oui\u00a0»\u00a0?");
  });

  it("gives a refusal its code, and says silent when nobody answered properly", async () => {
    answers = { "/no": { ok: false, code: "wait" }, "/bare": { ok: false }, "/page": "page" };
    await expect(askServer(server, "/no")).rejects.toMatchObject({ code: "wait" });
    for (const url of ["/bare", "/page", "/gone"]) await expect(askServer(server, url)).rejects.toMatchObject({ code: "silent" });
  });

  it("copies a text, and says when it could not", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("no"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    host.append(copyable("secret-topic", ALERT_TEXT));
    await click("Copier");
    expect(host.textContent).toContain(ALERT_TEXT.copied);
    await click("Copier");
    expect(writeText).toHaveBeenCalledWith("secret-topic");
    expect(host.textContent).toContain(ALERT_TEXT.copyNo);
  });

  it("hides a secret until one asks to see it", async () => {
    host.append(secretField("token", "Jeton", ALERT_TEXT));
    const field = host.querySelector("input")!;
    expect(field.type).toBe("password");
    await click("Voir");
    expect([field.type, button("Cacher").getAttribute("aria-pressed")]).toEqual(["text", "true"]);
    await click("Cacher");
    expect(field.type).toBe("password");
  });
});

const way = (kind: string, more: Json = {}) => ({ kind, on: false, waiting: false, link: "", address: "", ...more });
const ways = (...list: Json[]) => ({ ok: true, ways: list });
const mount = (more: Json = {}) => mountAlerts("#here", { fetch: server, ...more });

describe("one person's ways", () => {
  it("stays hidden when the app offers nothing, and needs a place", async () => {
    const panel = await mount();
    expect(host.hidden).toBe(true);
    panel.destroy();
    expect(host.childElementCount).toBe(0);
    await expect(mountAlerts("#nowhere", { fetch: server })).rejects.toThrow("no element");
  });

  it("asks the page's own server when no other is given, and never for the setting when told not to", async () => {
    vi.stubGlobal("fetch", server);
    answers = { "/api/alerts": ways(way("ntfy")) };
    await mountAlerts(host, { setup: false, text: { title: "Autres moyens" } });
    expect(calls.map((c) => c.path)).toEqual(["/api/alerts"]);
    expect(host.querySelector("h3")!.textContent).toBe("Autres moyens");
    expect(host.textContent).toContain("Garden n'y envoie que quelques mots");
  });

  it("walks ntfy through its three steps, to a trial that switches it on, then stops it", async () => {
    const begun = way("ntfy", { waiting: true, address: "garden-abc", link: "https://ntfy.sh/garden-abc" });
    answers = { "/api/alerts": ways(way("ntfy")), "/api/alerts/start": ways(begun), "/api/alerts/confirm": ways({ ...begun, waiting: false, on: true }), "/api/alerts/test": ways({ ...begun, waiting: false, on: true }), "/api/alerts/stop": ways(way("ntfy")) };
    await mount({ setup: false });
    await click("Commencer");
    expect(host.textContent).toContain("Étape 1 sur 3");
    expect(document.activeElement?.textContent).toBe(ALERT_TEXT["ntfy.1"]);
    await click("Suite");
    expect(host.querySelector("code")!.textContent).toBe("garden-abc");
    await click("Retour");
    await click("Suite");
    await click("Suite");
    await click("Envoyer l'essai");
    expect(calls.at(-1)).toEqual({ path: "/api/alerts/confirm", body: { kind: "ntfy" } });
    expect(said()).toBe(`✓ ${words(ALERT_TEXT.doneTrial!)}`);
    expect(host.querySelector(".tag")!.textContent).toBe("Activé");
    await click("Essayer");
    expect(said()).toBe(`✓ ${words(ALERT_TEXT.tested!)}`);
    await click("Arrêter");
    expect(said()).toBe(`✓ ${words(ALERT_TEXT.stopped!)}`);
    expect(host.querySelector(".tag")).toBeNull();
  });

  it("gives the whole address when ntfy is on another server", async () => {
    answers = { "/api/alerts": ways(way("ntfy", { waiting: true, address: "garden-abc", link: "https://ntfy.home/garden-abc" })) };
    await mount({ setup: false });
    expect(part("ntfy").hasAttribute("open")).toBe(true);
    await click("Suite");
    expect(host.querySelector("code")!.textContent).toBe("https://ntfy.home/garden-abc");
  });

  it("walks Telegram, and says it has not been seen yet", async () => {
    const begun = way("telegram", { waiting: true, link: "https://t.me/garden_bot?start=abc" });
    answers = { "/api/alerts": ways(begun), "/api/alerts/confirm": { ok: false, code: "not-seen" }, "/api/alerts/stop": ways(way("telegram")) };
    await mount({ setup: false });
    const a = host.querySelector("a")!;
    expect([a.getAttribute("href"), a.getAttribute("rel")]).toEqual(["https://t.me/garden_bot?start=abc", "noopener noreferrer"]);
    await click("Suite");
    await click("C'est fait");
    expect(said()).toBe(`✕ ${words(ALERT_TEXT["no.not-seen"]!)}`);
    expect(button("C'est fait").disabled).toBe(false);
    await click("Annuler");
    expect(host.textContent).toContain("Commencer");
    answers["/api/alerts/start"] = ways({ ...begun, link: "" });
    await click("Commencer");
    expect(host.textContent).toContain(ALERT_TEXT["no.no-answer"]);
  });

  it("keeps what was typed after a refusal of the mail, then takes the code", async () => {
    const begun = way("mail", { waiting: true, address: "a@example.org" });
    answers = { "/api/alerts": ways(way("mail")), "/api/alerts/start": { ok: false, code: "address" } };
    await mount({ setup: false });
    type("[name=address]", "a@example");
    await submit();
    expect(said()).toBe(`✕ ${words(ALERT_TEXT["no.address"]!)}`);
    expect(host.querySelector<HTMLInputElement>("[name=address]")!.value).toBe("a@example");
    delete answers["/api/alerts/start"];
    await submit();
    expect(said()).toContain("Garden n'a pas répondu");
    answers["/api/alerts/start"] = ways(begun);
    await submit();
    expect(host.textContent).toContain("parti à a@example.org");
    answers["/api/alerts/confirm"] = ways({ ...begun, waiting: false, on: true });
    type("[name=code]", "123456");
    await submit();
    expect(calls.at(-1)!.body).toEqual({ kind: "mail", code: "123456" });
    expect(said()).toBe(`✓ ${words(ALERT_TEXT.done!)}`);
  });

  it("takes a Discord webhook in a hidden field, says a refusal in Discord's own words, then the code", async () => {
    const begun = way("discord", { waiting: true, address: "Discord …5678" });
    answers = { "/api/alerts": ways(way("discord")), "/api/alerts/start": { ok: false, code: "address" } };
    await mount({ setup: false });
    expect(host.querySelector<HTMLInputElement>("[name=address]")!.type).toBe("password");
    type("[name=address]", "https://elsewhere.test/hook");
    await submit();
    expect(said()).toBe(`✕ ${words(ALERT_TEXT["no.address.discord"]!)}`);
    answers["/api/alerts/start"] = ways(begun);
    await submit();
    expect(calls.at(-1)!.body).toEqual({ kind: "discord", address: "https://elsewhere.test/hook" });
    expect(host.textContent).toContain("dans votre salon (Discord …5678)");
    expect(host.textContent).not.toContain("elsewhere.test");
    answers["/api/alerts/confirm"] = ways({ ...begun, waiting: false, on: true });
    type("[name=code]", "123456");
    await submit();
    expect(calls.at(-1)!.body).toEqual({ kind: "discord", code: "123456" });
    expect(said()).toBe(`✓ ${words(ALERT_TEXT.done!)}`);
  });

  it("stops showing a way as on when a trial finds the server forgot it", async () => {
    const on = way("discord", { on: true, address: "Discord …5678" });
    answers = { "/api/alerts": ways(on), "/api/alerts/test": { ok: false, code: "no-answer" } };
    await mount({ setup: false });
    await click("Essayer");
    // The webhook still exists for the server: the card stays on, with the refusal.
    expect(said()).toBe(`✕ ${words(ALERT_TEXT["no.no-answer.discord"]!)}`);
    expect(host.querySelector(".tag")!.textContent).toBe("Activé");
    answers["/api/alerts"] = ways(way("discord"));
    await click("Essayer");
    await settle();
    expect(said()).toBe(`✕ ${words(ALERT_TEXT.gone!)}`);
    expect(host.querySelector(".tag")).toBeNull();
    expect(host.querySelector("[name=address]")).not.toBeNull();
  });

  it("says it is working, and sends one call for two clicks", async () => {
    answers = { "/api/alerts": ways(way("ntfy")), "/api/alerts/start": ways(way("ntfy", { waiting: true, link: "https://ntfy.sh/x", address: "x" })) };
    await mount({ setup: false });
    const b = button("Commencer");
    b.click();
    expect([said(), b.disabled]).toEqual([ALERT_TEXT.wait, true]);
    b.disabled = false;
    b.click();
    await settle();
    expect(calls.filter((c) => c.body)).toHaveLength(1);
  });
});

const off = { on: false, address: "" };
describe("the owner's setting", () => {
  beforeEach(() => { answers = { "/api/alerts": ways(way("ntfy")), "/api/alerts/setup": { ok: true, telegram: off, mail: off } }; });
  const line = (n: number) => part("setup").querySelectorAll("li")[n]!;

  it("sets the robot, tries it, changes it and stops it only after a second yes", async () => {
    await mount();
    await click("Régler", line(0));
    expect(host.textContent).toContain("Créez un robot pour Garden");
    await click("Suite");
    await click("Retour");
    await click("Suite");
    const on = { ok: true, telegram: { on: true, address: "@garden_bot" }, mail: off, bot: "garden_bot", link: "https://t.me/garden_bot?start=c", code: "c" };
    answers["/api/alerts/setup/telegram"] = { ok: false, code: "token.refused" };
    type("[name=token]", "123:abc");
    await submit(part("setup"));
    expect(said(part("setup"))).toBe(`✕ ${words(ALERT_TEXT["set.no.token.refused"]!)}`);
    expect(host.querySelector<HTMLInputElement>("[name=token]")!.value).toBe("123:abc");
    answers["/api/alerts/setup/telegram"] = on;
    answers["/api/alerts"] = ways(way("ntfy"), way("telegram"));
    await submit(part("setup"));
    expect(host.innerHTML).not.toContain("123:abc");
    expect(host.textContent).toContain("Essayez @garden_bot");
    expect(part("telegram")).not.toBeNull();
    answers["/api/alerts/setup/telegram/test"] = on;
    await click("M'envoyer un essai");
    expect(calls.findLast((c) => c.body)!.body).toEqual({ code: "c" });
    expect(said(part("setup"))).toBe(`✓ ${words(ALERT_TEXT["tg.3.ok"]!)}`);
    await click("Terminer");
    expect(line(0).textContent).toContain("@garden_bot");
    answers["/api/alerts/setup/telegram/again"] = on;
    await click("Essayer", line(0));
    await click("Terminer");
    await click("Changer", line(0));
    await click("Annuler", part("setup"));
    await click("Arrêter", line(0));
    await click("Annuler", line(0));
    await click("Arrêter", line(0));
    answers["/api/alerts/setup/telegram/off"] = { ok: true, telegram: off, mail: off };
    answers["/api/alerts"] = ways(way("ntfy"));
    await click("Oui, arrêter");
    expect(said(part("setup"))).toBe(`✓ ${words(ALERT_TEXT["set.off"]!)}`);
    expect(part("telegram")).toBeNull();
  });

  it("sets a known mailbox, or another by its server", async () => {
    await mount();
    await click("Régler", line(1));
    await click("Suite");
    expect(host.querySelector("[name=host]")).toBeNull();
    expect(host.textContent).toContain("Mots de passe d'application");
    await click("Retour");
    type("[value=free]", "free", "change");
    await click("Suite");
    expect(host.textContent).not.toContain("Google");
    await click("Retour");
    type("[value=other]", "other", "change");
    await click("Suite");
    type("[name=user]", "a@example.org"); type("[name=host]", "smtp.example.org"); type("[name=password]", "PaSs");
    answers["/api/alerts/setup/mail"] = { ok: true, telegram: off, mail: { on: true, address: "a@example.org" } };
    // The ways above could not be read again: they stay as they were.
    delete answers["/api/alerts"];
    await submit(part("setup"));
    expect(calls.findLast((c) => c.body)!.body).toEqual({ user: "a@example.org", host: "smtp.example.org", password: "PaSs" });
    expect(host.innerHTML).not.toContain("PaSs");
    expect(said(part("setup"))).toBe(`✓ ${words(ALERT_TEXT["set.sent"]!)}`);
    expect(part("ntfy")).not.toBeNull();
    answers["/api/alerts/setup/mail/test"] = { ok: false, code: "mail.login" };
    await click("Essayer", line(1));
    expect(said(part("setup"))).toBe(`✕ ${words(ALERT_TEXT["set.no.mail.login"]!)}`);
    answers["/api/alerts/setup/mail/test"] = answers["/api/alerts/setup/mail"];
    await click("Essayer", line(1));
    expect(said(part("setup"))).toBe(`✓ ${words(ALERT_TEXT["set.sent"]!)}`);
  });

  it("remembers what was folded", async () => {
    await mount();
    const p = part("setup") as HTMLDetailsElement;
    p.open = true;
    p.dispatchEvent(new Event("toggle"));
    await click("Régler", line(0));
    expect(part("setup").hasAttribute("open")).toBe(true);
    const q = part("setup") as HTMLDetailsElement;
    q.open = false;
    q.dispatchEvent(new Event("toggle"));
    await click("Suite");
    expect(part("setup").hasAttribute("open")).toBe(false);
  });
});

const PROVIDERS = [
  { id: "ollama", name: "Ollama", base: "http://localhost:11434", here: true, key: false, free: false, site: "https://ollama.com" },
  { id: "claude", name: "Claude", base: "https://api.anthropic.com", here: false, key: true, free: false, site: "https://console.anthropic.com" },
  { id: "other", name: "", base: "", here: false, key: false, free: true, site: "" },
];
const choice = (more: Json = {}) => ({ ok: true, on: false, mayChange: true, chosen: null, setting: null, providers: PROVIDERS, ...more });
const claude = choice({ on: true, chosen: { name: "Claude", to: "claude api.anthropic.com", here: false }, setting: { provider: "claude", base: "https://api.anthropic.com", model: "m-1", key: true, limit: 20 } });
const AT = "/api/ai/choice";
const mountAi = (more: Json = {}) => mountAiChoice("#here", { fetch: server, ...more });

describe("the choice of an AI", () => {
  it("stays hidden without the routes, and needs a place", async () => {
    vi.stubGlobal("fetch", server);
    const panel = await mountAiChoice(host);
    expect(host.hidden).toBe(true);
    panel.destroy();
    await expect(mountAi({}).then(() => mountAiChoice("#nowhere"))).rejects.toThrow("no element");
  });

  it("tells everyone who answers and where the words go, and offers the setting to its owner alone", async () => {
    answers[AT] = { ...claude, mayChange: false, setting: null, providers: [] };
    await mountAi();
    expect(host.textContent).toContain("Ce que vous demandez part chez Claude (api.anthropic.com)");
    expect(host.querySelector("button")).toBeNull();
    answers[AT] = choice({ on: true, chosen: { name: "Ollama", to: "ollama localhost", here: true } });
    await mountAi();
    expect(host.textContent).toContain("Tout reste sur l'ordinateur de Garden.");
    answers[AT] = choice({ on: true, chosen: { name: "", to: "other ai.example.org", here: false } });
    await mountAi();
    expect(host.textContent).toContain("ai.example.org répond.");
    answers[AT] = choice({ on: true });
    await mountAi();
    expect(host.textContent).toContain("son IA habituelle");
    answers[AT] = choice();
    await mountAi();
    expect(host.textContent).toContain(words(AI_TEXT.none!));
  });

  it("chooses a provider, reads its models, sends the key once and forgets it", async () => {
    answers[AT] = choice();
    const onChange = vi.fn();
    await mountAi({ onChange });
    await click("Choisir une IA");
    expect(host.querySelector("[data-ai=key]")).toBeNull();
    expect(document.activeElement?.getAttribute("data-ai")).toBe("provider");
    answers[`${AT}/models`] = { ok: true, models: [] };
    await click("Voir les modèles");
    expect(said()).toBe(`✕ ${words(AI_TEXT.modelsNoneHere!)}`);
    type("[data-ai=provider]", "claude", "change");
    expect(host.querySelector("[data-ai=base]")).toBeNull();
    type("[data-ai=key]", " sk-SECRET ");
    await click("Voir les modèles");
    expect(said()).toBe(`✕ ${words(AI_TEXT.modelsNone!)}`);
    answers[`${AT}/models`] = { ok: true, models: [{ id: "m-1", name: "Model One" }, { id: "m-2", name: "" }] };
    await click("Voir les modèles");
    expect([...host.querySelectorAll("[data-ai=model] option")].map((o) => o.textContent)).toEqual(["Model One (m-1)", "m-2"]);
    type("[data-ai=model]", "m-2", "change");
    await click("Voir les modèles");
    type("[data-ai=limit]", "20");
    answers[`${AT}/save`] = { ok: false, code: "provider.key" };
    await submit();
    expect(said()).toBe(`✕ ${words(AI_TEXT["no.provider.key"]!)}`);
    expect(host.querySelector<HTMLInputElement>("[data-ai=key]")!.value).toBe("sk-SECRET");
    answers[`${AT}/save`] = claude;
    await submit();
    expect(calls.at(-1)!.body).toEqual({ provider: "claude", base: "https://api.anthropic.com", model: "m-2", limit: 20, key: "sk-SECRET" });
    expect(said()).toBe(`✓ ${words(AI_TEXT.saved!)}`);
    expect(host.innerHTML).not.toContain("sk-SECRET");
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("changes a setting without asking for the kept key again, and stops", async () => {
    answers[AT] = claude;
    await mountAi();
    await click("Changer");
    expect(host.querySelector("[data-ai=key]")!.getAttribute("placeholder")).toBe(words(AI_TEXT.keyKept!));
    answers[`${AT}/save`] = "page";
    await submit();
    expect(calls.at(-1)!.body).not.toHaveProperty("key");
    expect(said()).toContain("Garden n'a pas répondu");
    type("[data-ai=provider]", "other", "change");
    type("[data-ai=base]", "https://ai.example.org/v1");
    type("[data-ai=model]", "big");
    expect(host.textContent).toContain(AI_TEXT.keyMaybe);
    await click("Annuler");
    expect(document.activeElement?.getAttribute("data-ai")).toBe("open");
    answers[`${AT}/off`] = choice();
    await click("Ne plus utiliser cette IA");
    expect(host.textContent).toContain(words(AI_TEXT.none!));
  });

  it("works once at a time", async () => {
    answers[AT] = claude;
    answers[`${AT}/off`] = choice();
    await mountAi();
    const b = button("Ne plus utiliser cette IA");
    b.click();
    expect(said()).toBe(AI_TEXT.wait);
    b.click();
    await settle();
    expect(calls.filter((c) => c.path.endsWith("/off"))).toHaveLength(1);
  });
});

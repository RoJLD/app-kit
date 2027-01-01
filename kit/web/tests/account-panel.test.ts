// The panel of an account's safety (client/account.js, ADR-2026-12-25-kit-account-panel), over the kit's own
// sign-in called in memory: what a lost phone asks for, done from the device one still has. Only the document is
// happy-dom's: its requests drop the cookie a test sets.
import { Window } from "happy-dom";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_MIGRATION, Accounts, INVITATIONS_MIGRATION, Invitations, passkeyAuth, SIGN_IN_TRACE_MIGRATION, type WebAuthnLib } from "../src/accounts/index.ts";
import { ACCOUNT_TEXT, mountAccount, SAYS_PASSKEY } from "../src/client/account.js";
import { fill } from "../src/client/panel.js";
import { createSignIn } from "../src/client/passkey.js";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";

const ORIGIN = "http://localhost:8800";
let host: HTMLElement, accounts: Accounts, app: Hono, jar: string, down: boolean;

let asked = 0, under = 0;
const ask = (async (url: string, init: RequestInit = {}) => {
  asked++;
  if (down) throw new TypeError("no network");
  under++;
  try { return await app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), origin: ORIGIN, cookie: jar } }); } finally { under--; }
}) as typeof fetch;
const signIn = createSignIn({ fetch: ask });
/** Until no request is under way nor was made for 20 ms, however slow the machine. */
const settle = async () => {
  for (let before = -1; under || before !== asked;) { before = asked; await new Promise((ok) => setTimeout(ok, 20)); }
};
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent!) === label);
const click = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no button "${label}" in ${host.textContent}`);
  b.click();
  await settle();
};
const said = () => host.querySelector("[role=status]")?.textContent;

beforeEach(async () => {
  const file = openSqlite(":memory:");
  file.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION);
  accounts = new Accounts(sqliteDb(file), { trace: true });
  app = new Hono();
  app.route("/", passkeyAuth(accounts, { origin: ORIGIN, name: "Garden", cookie: "garden", lib: {} as WebAuthnLib }).routes);
  const key = (id: string, deviceLabel: string) => ({ id, userId: "u1", publicKey: "AQID", counter: 0, transports: [], deviceLabel });
  await accounts.addPasskey(key("aaaaaaaa-pc", "PC Windows"), "Alice");
  await accounts.addPasskey(key("bbbbbbbb-phone", "Android"));
  jar = `garden_session=${await accounts.openSession("u1")}`;
  const phone = await accounts.openSession("u1");
  await accounts.note("sign-in", { userId: "u1", device: "Android", token: phone });
  vi.stubGlobal("document", new Window().document);
  document.body.innerHTML = '<section id="here" hidden></section>';
  host = document.querySelector("#here")!;
  down = false;
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("what the app keeps", () => {
  it("is said from what the app really does, its own sentences among them", async () => {
    const file = openSqlite(":memory:");
    file.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION);
    const kept = new Accounts(sqliteDb(file), { trace: { days: 30 }, care: { idleDays: 7 } });
    const routes = passkeyAuth(kept, { origin: ORIGIN, name: "Garden", cookie: "garden", lib: {} as WebAuthnLib, kept: { copyDays: 14, more: ["Les plantes et leurs photos."] } }).routes;
    const asks = signIn.kept;
    const say = { ...signIn, kept: async () => (await routes.request("/auth/kept")).json() } as typeof signIn;
    expect(await asks()).toEqual({ sessionDays: 30, idleDays: null, traceDays: 90, copyDays: null, more: [] });
    await mountAccount("#here", { signIn: say });
    const lines = [...host.querySelectorAll("details")].at(-1)!.textContent!;
    for (const words of [ACCOUNT_TEXT.kept, "pendant 7 jours", "refus, 30 jours", "Les plantes et leurs photos.", "encore 14 jours"]) expect(lines).toContain(words);
  });

  it("is not said by a server from before", async () => {
    await mountAccount("#here", { signIn: { ...signIn, kept: async () => { throw new Error("404"); } } });
    expect(host.textContent).not.toContain(ACCOUNT_TEXT.kept);
    expect(host.hidden).toBe(false);
  });
});

describe("inviting someone", () => {
  /** The same panel, on a server that takes invitations. */
  async function open() {
    const file = openSqlite(":memory:");
    file.exec(ACCOUNTS_MIGRATION + SIGN_IN_TRACE_MIGRATION + INVITATIONS_MIGRATION);
    accounts = new Accounts(sqliteDb(file), { trace: true });
    const invitations = new Invitations(sqliteDb(file));
    app = new Hono().route("/", passkeyAuth(accounts, { origin: ORIGIN, name: "Garden", cookie: "garden", lib: {} as WebAuthnLib, invitations, firstFree: true }).routes);
    for (const [userId, name] of [["u1", "Alice"], ["u2", "Bo"]] as const) await accounts.addPasskey({ id: `${userId}-key-long`, userId, publicKey: "AQID", counter: 0, transports: [], deviceLabel: "PC Windows" }, name);
    jar = `garden_session=${await accounts.openSession("u1")}`;
    return invitations;
  }

  it("draws a code shown once, and takes it back", async () => {
    const invitations = await open();
    await mountAccount(host, { signIn });
    const field = host.querySelector<HTMLInputElement>("input[name=guest]")!;
    field.value = "Cy";
    field.dispatchEvent(new (document.defaultView as unknown as { Event: typeof Event }).Event("input"));
    host.querySelector("form")!.dispatchEvent(new (document.defaultView as unknown as { Event: typeof Event }).Event("submit", { cancelable: true }));
    await settle();
    const code = host.querySelector("code")!.textContent!;
    expect((await invitations.list()).map((i) => i.label)).toEqual(["Cy"]);
    expect(await invitations.hold(code, "u3")).toBe(true);
    expect(host.querySelector<HTMLInputElement>("input[name=guest]")!.value).toBe("");
    await click("Annuler l'invitation : Cy");
    expect([await invitations.list(), host.querySelector("code")]).toEqual([[], null]);
  });

  it("is offered to nobody else, nor by an app without invitations", async () => {
    await mountAccount(host, { signIn });
    expect(host.querySelector("form")).toBeNull();
    await open();
    jar = `garden_session=${await accounts.openSession("u2")}`;
    await mountAccount(host, { signIn });
    expect([host.hidden, host.querySelector("form")]).toEqual([false, null]);
  });
});

describe("an account's safety", () => {
  it("shows the keys, the devices signed in with one's own named, and what happened", async () => {
    await mountAccount("#here", { signIn });
    expect(host.hidden).toBe(false);
    const rows = [...host.querySelectorAll("li")].map((li) => li.textContent!.replace(/\u00a0/g, " "));
    expect(rows[0]).toMatch(/^PC Windows créée le /);
    expect(rows.some((r) => /^Android depuis le .*Déconnecter$/.test(r))).toBe(true);
    expect(rows.some((r) => /^Appareil inconnu depuis le .* · celui-ci/.test(r))).toBe(true);
    expect(rows.some((r) => / · connexion · Android$/.test(r))).toBe(true);
  });

  it("takes the page's own words and the class of its buttons", async () => {
    await mountAccount(host, { signIn, text: SAYS_PASSKEY, button: "btn ghost" });
    expect(host.querySelector("h3")?.textContent).toBe("Passkeys");
    expect([...host.querySelectorAll("button")].every((b) => b.className === "btn ghost")).toBe(true);
    expect(Object.keys(SAYS_PASSKEY).filter((k) => !(k in ACCOUNT_TEXT))).toEqual([]);
  });

  it("signs a lost phone out", async () => {
    await mountAccount(host, { signIn });
    await click("Déconnecter : Android");
    expect(said()).toBe(ACCOUNT_TEXT["close.done"]);
    expect(await accounts.sessionsOf("u1")).toHaveLength(1);
    expect(button("Déconnecter : Android")).toBeUndefined();
  });

  it("takes its key off after a question, and offers no removal of the last one", async () => {
    await mountAccount(host, { signIn });
    await click("Retirer : Android");
    await click("Annuler");
    expect(await accounts.passkeysOf("u1")).toHaveLength(2);
    await click("Retirer : Android");
    await click("Oui, retirer : Android");
    expect((await accounts.passkeysOf("u1")).map((k) => k.deviceLabel)).toEqual(["PC Windows"]);
    expect(await accounts.sessionsOf("u1")).toHaveLength(1);
    expect(said()).toBe(ACCOUNT_TEXT["remove.done"]);
    expect(button("Retirer : PC Windows")).toBeUndefined();
    expect(host.textContent).toContain(fill(ACCOUNT_TEXT.one!));
  });

  it("ends every other session at once when there are several", async () => {
    await accounts.openSession("u1");
    await mountAccount(host, { signIn });
    await click(ACCOUNT_TEXT.others!);
    expect((await accounts.sessionsOf("u1", jar.split("=")[1])).map((s) => s.current)).toEqual([true]);
  });

  it("says a refusal in the server's words, and reads again when asked", async () => {
    const panel = await mountAccount(host, { signIn });
    await accounts.closeOtherSessions("u1", jar.split("=")[1]);
    await click("Déconnecter : Android");
    expect(host.querySelector("[role=status]")?.getAttribute("data-ui-state")).toBe("error");
    expect(said()).toBe("Cette session n'existe plus.");
    await accounts.addPasskey({ id: "cccccccc-tab", userId: "u1", publicKey: "AQID", counter: 0, transports: [], deviceLabel: null });
    await panel.refresh();
    expect(host.textContent).toContain("Appareil créée le");
  });

  it("shows nothing to somebody signed out, nor when the server is off, nor without accounts", async () => {
    jar = "";
    await mountAccount(host, { signIn });
    expect([host.hidden, host.childElementCount]).toEqual([true, 0]);
    down = true;
    await mountAccount(host, { signIn });
    expect(host.hidden).toBe(true);
    await mountAccount(host, { signIn: createSignIn({ fetch: (async () => Response.json({ mode: "local", user: { id: "local" }, passkeys: [] })) as typeof fetch }) });
    expect(host.hidden).toBe(true);
    await expect(mountAccount("#nowhere")).rejects.toThrow("no element");
  });
});

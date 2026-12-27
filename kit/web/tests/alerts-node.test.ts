// The owner's setting of Telegram and the mail, and the mailbox (ADR-2026-12-25-kit-alerts-and-ai-choice): what is
// tried, what is kept, what each trouble is called, who may not come near. No service is reached.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createPlain, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ways } from "../src/alerts/index.ts";
import { headerText } from "../src/alerts/mail.ts";
import { loadWays, MailError, mailer, waysSetup, type Mailbox, type MailTrouble } from "../src/alerts/node.ts";
import { fileSecrets } from "../src/secrets/node.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const TOKEN = `123456:${"Secret_-".repeat(5)}`;
const APP = { id: "garden", name: "Garden" };
let home: string, setup: Hono, ways: Ways, known: boolean, updates: Json[], answer: number, trouble: MailTrouble | null, breaks: boolean;
let calls: { method: string; body: Json }[], sent: { box: Mailbox; to: string; title: string }[];

const HERE = { host: "localhost:8850", origin: "http://localhost:8850", "content-type": "application/json", "sec-fetch-site": "same-origin" };
const post = async (path: string, body: Json = {}, headers: Record<string, string> = HERE): Promise<Json> => {
  const res = await setup.request(`http://localhost:8850/api/alerts/setup${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const said = await res.text();
  for (const secret of [TOKEN, "PaSs", "abcdefghijklmnop"]) expect(said).not.toContain(secret);
  return { status: res.status, ...JSON.parse(said) };
};
const look = async (host = HERE.host) => { const res = await setup.request("http://localhost:8850/api/alerts/setup", { headers: { host } }); return { status: res.status, ...((await res.json()) as object) } as Json; };
const secret = (name: string) => join(home, "secrets", name);
const env = () => ({ BRAIN_HOME: home });
const net = async (url: string, init: RequestInit) => {
  const method = url.split("/").pop() ?? "", body = JSON.parse(String(init.body));
  calls.push({ method, body });
  if (answer === 0) throw new Error(`cannot reach ${url}`);
  if (!known) return Response.json({ ok: false }, { status: 401 });
  if (method === "getMe") return Response.json({ ok: answer < 300, result: { username: "garden_bot" } }, { status: answer });
  if (method === "getUpdates") return Response.json({ ok: answer < 300, result: updates }, { status: answer });
  return Response.json({ ok: answer !== 200 ? false : !breaks }, { status: breaks ? 403 : answer });
};
const make = (box: Mailbox) => async (to: string, w: { title: string }) => { if (trouble) throw new MailError(trouble, "no"); sent.push({ box, to, title: w.title }); };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kit-ways-"));
  known = true; updates = []; answer = 200; calls = []; sent = []; trouble = null; breaks = false; ways = {};
  setup = waysSetup({ app: APP, ways, env: env(), fetch: net, mailer: make });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("what this machine has", () => {
  it("offers ntfy without any setting, another server, or none", () => {
    expect(loadWays({ app: APP, env: env() })).toEqual({ ways: { ntfy: { base: "https://ntfy.sh" } }, notes: [] });
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "http://nas.lan:8080" } }).ways.ntfy).toEqual({ base: "http://nas.lan:8080" });
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "0" } }).ways).toEqual({});
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "https://u:p" + "@x.fr/a" } })).toMatchObject({ ways: {}, notes: [expect.stringContaining("ntfy off")] });
  });

  it("offers Discord and another service's webhooks only when its owner says so, on the hosts named", () => {
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "0", HUB_DISCORD: "1" } })).toEqual({ ways: { discord: {} }, notes: [] });
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "0", HUB_DISCORD: "yes" } }).ways).toEqual({});
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "0", HUB_WEBHOOK_HOSTS: " Hooks.Example.org, chat.example.net " } }).ways).toEqual({ webhook: { hosts: ["hooks.example.org", "chat.example.net"] } });
    expect(loadWays({ app: APP, env: { ...env(), HUB_NTFY: "0", HUB_WEBHOOK_HOSTS: "https://hooks.example.org/x" } })).toMatchObject({ ways: {}, notes: [expect.stringContaining("webhook off")] });
  });

  it("reads its secrets, and says what is wrong without them", () => {
    mkdirSync(join(home, "secrets"));
    writeFileSync(secret("hub-garden-telegram"), "not-a-token-SECRET");
    writeFileSync(secret("hub-garden-mail"), "{SECRET");
    const bad = loadWays({ app: APP, env: env() });
    expect(Object.keys(bad.ways)).toEqual(["ntfy"]);
    expect(bad.notes).toHaveLength(2);
    expect(bad.notes.join()).not.toContain("SECRET");
    writeFileSync(secret("hub-garden-telegram"), `${TOKEN}\n`);
    writeFileSync(secret("hub-shared-mail"), JSON.stringify({ host: "smtp.example.org", user: "a@example.org", password: "p" }));
    expect(Object.keys(loadWays({ app: APP, env: env(), names: { mail: "hub-shared-mail" } }).ways)).toEqual(["ntfy", "telegram", "mail"]);
    writeFileSync(secret("hub-shared-mail"), JSON.stringify({ host: "smtp.example.org" }));
    expect(loadWays({ app: APP, env: env(), names: { mail: "hub-shared-mail" } }).notes.join()).toContain("mail off");
  });

  it("keeps a secret for this user alone", () => {
    const secrets = fileSecrets({ env: env() });
    expect(secrets.read("hub-x")).toBe("");
    secrets.keep("hub-x", "one"); secrets.keep("hub-x", "two");
    expect([secrets.read("hub-x"), secrets.file("hub-x")]).toEqual(["two", secret("hub-x")]);
    if (process.platform !== "win32") expect(statSync(secret("hub-x")).mode & 0o777).toBe(0o600);
    secrets.forget("hub-x"); secrets.forget("hub-x");
    expect(existsSync(secret("hub-x"))).toBe(false);
  });
});

describe("Telegram's setting", () => {
  it("finds the token in BotFather's whole message, keeps it, and uses it at once", async () => {
    const got = await post("/telegram", { token: `Done! Use this token:\n${TOKEN}\nKeep it safe.` });
    expect(got).toMatchObject({ status: 200, bot: "garden_bot", telegram: { on: true }, mail: { on: false, address: "" }, link: `https://t.me/garden_bot?start=${got.code}` });
    expect(ways.telegram).toEqual({ token: TOKEN });
    expect(loadWays({ app: APP, env: env() }).ways.telegram).toEqual({ token: TOKEN });
  });

  it("keeps nothing that Telegram does not know", async () => {
    expect(await post("/telegram", { token: "bonjour" })).toMatchObject({ status: 400, code: "token" });
    expect(await post("/telegram")).toMatchObject({ code: "token" });
    expect(calls).toEqual([]);
    known = false;
    expect(await post("/telegram", { token: TOKEN })).toMatchObject({ code: "token.refused" });
    known = true;
    for (answer of [0, 500]) expect(await post("/telegram", { token: TOKEN })).toMatchObject({ code: "net" });
    expect([existsSync(secret("hub-garden-telegram")), ways.telegram]).toEqual([false, undefined]);
  });

  it("writes to the one who pressed « Start » with the trial's code, and marks nothing as read", async () => {
    expect(await post("/telegram/test", { code: "essai-x" })).toMatchObject({ code: "none" });
    const { code } = await post("/telegram", { token: TOKEN });
    updates = [{ update_id: 1, message: { text: "/start someone-1234567", chat: { id: 5, type: "private" } } }];
    expect(await post("/telegram/test", { code })).toMatchObject({ status: 400, code: "start" });
    expect(await post("/telegram/test", { code: "someone-1234567" })).toMatchObject({ code: "start" });
    updates.push({ update_id: 2, message: { text: `/start ${code}`, chat: { id: 7, type: "private" } } });
    expect(await post("/telegram/test", { code })).toMatchObject({ status: 200 });
    expect(calls.at(-1)).toMatchObject({ method: "sendMessage", body: { chat_id: 7, text: expect.stringContaining("Garden") } });
    expect(calls.filter((c) => "offset" in c.body)).toEqual([]);
    breaks = true;
    expect(await post("/telegram/test", { code })).toMatchObject({ code: "blocked" });
    breaks = false;
    for (const [status, why] of [[409, "busy"], [500, "net"]] as const) { answer = status; expect(await post("/telegram/test", { code })).toMatchObject({ code: why }); }
  });

  it("is tried again, then stopped and erased", async () => {
    await post("/telegram", { token: TOKEN });
    expect(await post("/telegram/again")).toMatchObject({ status: 200, bot: "garden_bot" });
    expect(await post("/telegram/off")).toMatchObject({ status: 200, telegram: { on: false } });
    expect([existsSync(secret("hub-garden-telegram")), ways.telegram]).toEqual([false, undefined]);
    expect(await post("/telegram/again")).toMatchObject({ code: "none" });
  });
});

describe("the mail's setting", () => {
  const gmail = { user: "garden@example.org", host: "smtp.gmail.com", password: "abcd efgh ijkl mnop" };
  it("is kept once a trial has left, Google's spaces taken out", async () => {
    expect(await post("/mail/test")).toMatchObject({ code: "none" });
    expect(await post("/mail", gmail)).toMatchObject({ status: 200, mail: { on: true, address: "garden@example.org" } });
    expect(sent).toMatchObject([{ to: "garden@example.org", title: "Essai réussi", box: { password: gmail.password.replaceAll(" ", ""), name: "Garden" } }]);
    expect(await look()).toMatchObject({ mail: { on: true, address: "garden@example.org" } });
    await post("/mail/test");
    expect(sent).toHaveLength(2);
    await post("/mail/off");
    expect([existsSync(secret("hub-garden-mail")), (await look()).mail.on]).toEqual([false, false]);
  });

  it("says what is wrong, and leaves the mailbox before it alone", async () => {
    await post("/mail", { ...gmail, host: "smtp.example.org", password: "PassWord with a space" });
    const before = readFileSync(secret("hub-garden-mail"), "utf8");
    expect(JSON.parse(before).password).toBe("PassWord with a space");
    for (const why of ["host", "reach", "secure", "login", "sender", "refused"] as const) {
      trouble = why;
      expect(await post("/mail", gmail)).toMatchObject({ status: 400, code: `mail.${why}` });
    }
    trouble = null;
    expect(await post("/mail", { ...gmail, user: "garden" })).toMatchObject({ code: "address" });
    expect(await post("/mail", { ...gmail, password: 3 })).toMatchObject({ code: "mail.login" });
    for (const host of ["localhost", "http://x.fr", "x.fr:25", "x.fr\r\nQUIT"]) expect(await post("/mail", { ...gmail, host })).toMatchObject({ code: "server" });
    expect(readFileSync(secret("hub-garden-mail"), "utf8")).toBe(before);
  });

  it("says when this computer cannot keep it", async () => {
    writeFileSync(join(home, "secrets"), "a file where the folder should be");
    expect(await post("/mail", gmail)).toMatchObject({ code: "store" });
    expect(ways.mail).toBeUndefined();
  });

  it("calls a trouble it does not know a lack of answer", async () => {
    setup = waysSetup({ app: APP, ways, env: env(), mailer: () => async () => { throw new Error("odd"); } });
    expect(await post("/mail", gmail)).toMatchObject({ code: "net" });
  });
});

describe("the setting", () => {
  it("answers this PC's own page only, and writes no secret in the log", async () => {
    const spies = (["log", "error", "warn"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => undefined));
    const others: Record<string, string>[] = [
      { ...HERE, host: "garden.example.org", origin: "https://garden.example.org" }, { ...HERE, "sec-fetch-site": "cross-site" }, { ...HERE, origin: "https://elsewhere.example" },
      { ...HERE, "x-forwarded-for": "10.0.0.2" }, { ...HERE, "content-type": "text/plain" }, { host: HERE.host, "content-type": "application/json" }];
    for (const headers of others) expect(await post("/telegram", { token: TOKEN }, headers)).toMatchObject({ status: 403, code: "local" });
    expect((await look("garden.example.org")).status).toBe(403);
    expect(calls).toEqual([]);
    await post("/telegram", { token: TOKEN });
    answer = 0;
    await post("/telegram/again");
    for (const s of spies) { expect(s.mock.calls).toEqual([]); s.mockRestore(); }
  });
});

describe("the mailbox", () => {
  it("cuts a subject between letters, and refuses a box or an address that is not one", async () => {
    const pieces = headerText("Séance déplacée ".repeat(6)).split("\r\n ").map((p) => Buffer.from(p.slice(10, -2), "base64").toString("utf8"));
    expect([pieces.length > 1, pieces.join("")]).toEqual([true, "Séance déplacée ".repeat(6)]);
    expect(() => mailer({ host: "", user: "a@example.org", password: "p" })).toThrow("a mailbox needs");
    await expect(mailer({ host: "smtp.example.org", user: "a@example.org", password: "p" })("nobody", { title: "", body: "" })).rejects.toThrow("not an address");
  });

  it("speaks to a real server over a safe line only, and never says the password", async () => {
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(home, "k.pem"), "-out", join(home, "c.pem"), "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
    } catch { return; /* no openssl on this machine: the rest is tried above */ }
    const key = readFileSync(join(home, "k.pem")), cert = readFileSync(join(home, "c.pem"));
    let bare = "", safe = "", offers = true, login = 235;
    const talk = (s: Socket, hear: (t: string) => void, upgrade?: () => void) => {
      let step = 0, data = false, part = "";
      s.on("error", () => undefined);
      s.on("data", (raw) => {
        const said = String(raw); hear(said); part += said;
        if (data) { if (part.endsWith("\r\n.\r\n")) { data = false; part = ""; s.write("250 kept\r\n"); } return; }
        if (!part.endsWith("\r\n")) return;
        const line = part; part = "";
        if (line.startsWith("STARTTLS")) { if (!offers) { s.write("502 no\r\n"); return; } s.removeAllListeners("data"); s.write("220 go\r\n", () => upgrade?.()); }
        else if (line.startsWith("AUTH")) { step = 1; s.write("334 x\r\n"); } else if (step === 1) { step = 2; s.write("334 x\r\n"); } else if (step === 2) { step = 3; s.write(`${login} login\r\n`); }
        else if (line.startsWith("DATA")) { data = true; s.write("354 go\r\n"); } else s.write("250-localhost\r\n250 ok\r\n");
      });
    };
    const tls = (s: Socket) => talk(new TLSSocket(s, { isServer: true, key, cert }), (x) => { safe += x; });
    const starts = createPlain((s) => { s.write("220 hello\r\n"); talk(s, (x) => { bare += x; }, () => tls(s)); });
    const closed = createPlain((s) => { s.destroy(); });
    const port = async (s: Server) => { await new Promise<void>((r) => { s.listen(0, "127.0.0.1", r); }); return (s.address() as { port: number }).port; };
    const doors = [{ port: await port(closed), direct: true }, { port: await port(starts), direct: false }];
    const box = { host: "localhost", user: "garden@example.org", password: "PaSs", name: "Garden" }, mail = { title: "Essai", body: "Bonjour" };
    const why = (p: Promise<void>) => p.then(() => "", (e: MailError) => { expect(e.message).not.toContain("PaSs"); return e.why; });
    try {
      const send = mailer(box, { ca: cert }, doors);
      await send("alice@example.org", mail);
      expect(bare).toBe("EHLO app.local\r\nSTARTTLS\r\n");
      for (const part of [Buffer.from("PaSs").toString("base64"), "RCPT TO:<alice@example.org>\r\n", `From: ${headerText("Garden")} <garden@example.org>`, Buffer.from("Bonjour").toString("base64")]) expect(safe).toContain(part);
      await send("alice@example.org", mail);
      login = 535;
      expect(await why(send("alice@example.org", mail))).toBe("login");
      safe = "";
      expect([await why(mailer(box, {}, doors)("alice@example.org", mail)), safe.includes("AUTH")]).toEqual(["secure", false]);
      offers = false; bare = "";
      expect([await why(mailer(box, { ca: cert }, doors)("alice@example.org", mail)), bare.includes("AUTH")]).toEqual(["secure", false]);
      expect(await why(mailer(box, {}, doors.slice(0, 1))("alice@example.org", mail))).toBe("reach");
    } finally { starts.close(); closed.close(); }
  });
});

// The sign-in's trial: a page a person opens on their phone to try `accounts`, `access` and client/passkey.js with a real
// device, on made-up data kept in memory. Not part of the kit an app takes (package.json « files »). README, « Trying the
// sign-in on a phone ».
import * as webauthn from "@simplewebauthn/server";
import { Hono } from "hono";
import { fileURLToPath } from "node:url";
import { ACCESS_MIGRATION, AccessRefused, callerOf, createAccess } from "../src/access/index.ts";
import { Accounts, ACCOUNTS_MIGRATION, passkeyAuth, randomToken } from "../src/accounts/index.ts";
import { buildServer } from "../src/server/node.ts";
import { hostOf } from "../src/server/headers.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";

const SPACE = "essai";
const MEMBER = "vous";
const DAY = 86_400_000;
const LINK_ENDED = "Ce lien n'ouvre plus rien : il a expiré, ou il a déjà servi. Demandez-en un nouveau à l'organisateur.";
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** One line of the trial's result, as the page tells it. */
export interface TrialLine {
  step: string;
  ok: boolean;
  detail?: string;
}

export interface TrialOptions {
  /** The address the phone opens: https, or http://localhost for this machine's own browser. */
  origin: string;
  port: number;
  onLine?: (line: TrialLine, device: string) => void;
  /** For the tests: the time the sign-in reads. */
  now?: () => Date;
}

const textOf = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\p{Cc}/gu, " ").slice(0, max) : "");

/** The trial's server, and the address to open: it carries the sign-up's code and the member's personal link. */
export async function createTrial({ origin, port, onLine, now }: TrialOptions) {
  const raw = openSqlite(":memory:");
  raw.exec(`${ACCOUNTS_MIGRATION}\n${ACCESS_MIGRATION}\nCREATE TABLE notes (member TEXT NOT NULL, text TEXT NOT NULL);`);
  const db = sqliteDb(raw);
  const code = randomToken(12);
  const accounts = new Accounts(db, { now });
  const signIn = passkeyAuth(accounts, { origin, name: "Essai de connexion", cookie: "essai", lib: webauthn, invite: code });
  const access = createAccess({ db, now });
  // The space has an organiser who is nobody: the buttons below act for them.
  await access.found(SPACE, { userId: "organisateur", name: "Organisateur" });
  await access.add(SPACE, { id: MEMBER, name: "Vous" });
  const first = await access.drawPersonal(SPACE, MEMBER);

  const routes = new Hono();
  routes.get("/api/health", (c) => c.json({ ok: true }));
  routes.use("/api/trial/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method !== "GET" && !signIn.sameOrigin(c)) return c.json({ error: "Origine refusée." }, 403);
    return next();
  });
  routes.route("/", signIn.routes);

  /** Signed in with a personal link in hand: the account takes the member's place. */
  routes.post("/api/trial/join", async (c) => {
    const user = await signIn.currentUser(c);
    if (!user) return c.json({ error: "Connectez-vous." }, 401);
    const { token } = await c.req.json<{ token?: unknown }>().catch(() => ({ token: null }));
    try {
      const member = await access.attach(textOf(token, 200), user);
      await db.run("INSERT INTO notes (member, text) VALUES (?, ?)", [member.id, "arrivée"]);
      return c.json({ name: member.name });
    } catch (e) {
      if (!(e instanceof AccessRefused)) throw e;
      return c.json({ error: e.code === "unknown" ? LINK_ENDED : "Cette place est déjà prise.", code: e.code }, 409);
    }
  });

  /** What a link opens, before any sign-in. */
  routes.post("/api/trial/open", async (c) => {
    const { token } = await c.req.json<{ token?: unknown }>().catch(() => ({ token: null }));
    const caller = await access.open(textOf(token, 200));
    return caller ? c.json({ role: caller.role }) : c.json({ error: LINK_ENDED }, 410);
  });

  // The member's place and history: what a lost phone must not lose.
  routes.use("/api/trial/place", access.guard({ user: signIn.currentUser, space: () => SPACE }));
  routes.get("/api/trial/place", async (c) => {
    const caller = callerOf(c.req.raw)!;
    const member = caller.via === "account" ? caller.member : "";
    return c.json({ member, visits: (await db.all("SELECT text FROM notes WHERE member = ?", [member])).length });
  });

  /** A link that ended yesterday. */
  routes.post("/api/trial/ended-link", async (c) => {
    if (!(await signIn.currentUser(c))) return c.json({ error: "Connectez-vous." }, 401);
    const then = createAccess({ db, now: () => new Date(Date.now() - 31 * DAY) });
    return c.json({ token: (await then.drawSharing(SPACE, "feuille:1")).token });
  });

  /** The organiser's two gestures for a lost phone, then the new link the person receives. */
  routes.post("/api/trial/lost", async (c) => {
    const user = await signIn.currentUser(c);
    if (!user || (await access.of(SPACE, user))?.id !== MEMBER) return c.json({ error: "Connectez-vous." }, 401);
    await access.releaseAccount(SPACE, MEMBER);
    return c.json({ token: (await access.drawPersonal(SPACE, MEMBER)).token });
  });

  routes.post("/api/trial/line", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    onLine?.({ step: textOf(b.step, 80), ok: b.ok === true, detail: textOf(b.detail, 200) }, textOf(c.req.header("user-agent"), 240));
    return c.body(null, 204);
  });

  const server = buildServer({
    routes,
    port,
    webRoot: here("web"),
    mounts: [
      { prefix: "/kit", dir: here("../src/client") },
      { prefix: "/ui", dir: here("../../template/ui") },
    ],
    allowedHosts: [hostOf(origin)],
  });
  return { fetch: server.fetch, address: `${origin}/#code=${code}&lien=${first.token}`, accounts, access, close: () => raw.close() };
}

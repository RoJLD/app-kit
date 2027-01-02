// @hub/web-kit/links/node: an app gives another one its data only when the person has said yes, once per exchange.
//
// The answers are in one file for every app of this account on this computer, `<brain's folder>/app-links.json`
// (contracts/schemas/app-links-1.schema.json): who gives, who reads, on which topic, yes or no, and the folder the exchanges
// go through. No answer is a no; so is a file that is damaged or of a newer format. The one who writes asks it before each write,
// and the one who reads before each read:
//
//   const root = linkedRoot({ from: "garden", to: "kitchen", topic: "garden/harvest" });   // null: nothing leaves, nothing is read
//   if (root) write(feedPath(root, "garden", "personal", "garden/harvest"), ...);
//
// A no erases the file that was given. This is an agreement between the person's apps, not a lock: any program of the same
// account can open these files. An app in Python has links.py, beside this file. The page's side is ../client/links.js. Node only.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { brainHome } from "../alone/apart.ts";
import { dataRoot, feedPath, USAGES } from "../feeds/index.ts";
import { hubRequestAllowed, record } from "../hub/node.ts";

/** The format this kit writes and the newest it reads. */
export const LINKS_VERSION = 1;
/** The routes' path. */
export const LINKS_PATH = "/api/app/links";
const MAX_BYTES = 1024 * 1024;

const APP = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TOPIC = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/;

/** One exchange: `from` gives `topic`, `to` reads it. */
export interface AppLink {
  from: string;
  to: string;
  topic: string;
}
export interface LinkAnswer extends AppLink {
  allowed: boolean;
  /** When the person answered, in UTC. */
  at: string;
}
export interface Links {
  /** The folder the exchanges go through, the same for every app; null: no exchange was allowed yet. */
  folder: string | null;
  links: LinkAnswer[];
}
export type LinksRead = ({ ok: true } & Links) | { ok: false; why: "invalid" | "newer-format" };
export type LinkState = "asked" | "allowed" | "refused";

export class LinksError extends Error {
  readonly code: "newer-format" | "folder" | "busy";
  constructor(code: LinksError["code"], detail: string) {
    super(detail);
    this.name = "LinksError";
    this.code = code;
  }
}

/** Where the answers are: one place per account, however the app was started. */
export const linksFile = (): string => join(brainHome(), "app-links.json");

const same = (a: AppLink, b: AppLink) => a.from === b.from && a.to === b.to && a.topic === b.topic;
const isLink = (v: Record<string, unknown>) =>
  typeof v.from === "string" && APP.test(v.from) && typeof v.to === "string" && APP.test(v.to) && typeof v.topic === "string" && TOPIC.test(v.topic);

/** The answers as they stand. A file that is not there holds none; one doubtful line makes the whole file unusable. */
export function readLinks(file = linksFile()): LinksRead {
  let raw: Record<string, unknown>;
  try {
    if (statSync(file).size > MAX_BYTES) return { ok: false, why: "invalid" };
    raw = record(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { ok: true, folder: null, links: [] } : { ok: false, why: "invalid" };
  }
  const { v, folder = null, links } = raw;
  if (Number.isInteger(v) && (v as number) > LINKS_VERSION) return { ok: false, why: "newer-format" };
  if (v !== LINKS_VERSION || !Array.isArray(links) || !(folder === null || (typeof folder === "string" && isAbsolute(folder)))) return { ok: false, why: "invalid" };
  const answers = links.map(record);
  if (!answers.every((a) => isLink(a) && typeof a.allowed === "boolean" && typeof a.at === "string")) return { ok: false, why: "invalid" };
  const all = answers as unknown as LinkAnswer[];
  // Two answers to one question: neither is believed.
  if (all.some((a, i) => all.findIndex((b) => same(a, b)) !== i)) return { ok: false, why: "invalid" };
  return { ok: true, folder, links: all };
}

const stateIn = (read: LinksRead, link: AppLink): LinkState => {
  const answer = read.ok ? read.links.find((a) => same(a, link)) : undefined;
  return !answer ? "asked" : answer.allowed ? "allowed" : "refused";
};

/** What the person said of an exchange. Unusable answers count as none given. */
export const linkState = (link: AppLink, file = linksFile()): LinkState => stateIn(readLinks(file), link);

/** The folder an exchange goes through, or null when the person did not allow it. Asked before each write and each read. */
export function linkedRoot(link: AppLink, file = linksFile()): string | null {
  const read = readLinks(file);
  return read.ok && stateIn(read, link) === "allowed" ? read.folder : null;
}

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** One app at a time changes the file: two answers given at once are both kept. */
function inTurn<T>(file: string, work: () => T): T {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  for (let n = 0; ; n++) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EBUSY") throw e;
      // Left by an app that was stopped in the middle: the work takes milliseconds.
      const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (since !== undefined && Date.now() - since > 10_000) rmSync(lock, { force: true });
      if (n >= 120) throw new LinksError("busy", "another app is writing the answers");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

export interface AnswerOptions {
  file?: string;
  /** The common folder this app knows (`dataRoot`), taken for the first exchange allowed; null: a folder of the brain's. */
  known?: string | null;
  now?: Date;
}

/**
 * Keeps the person's answer. The first yes fixes the folder, so that apps started in different ways meet in the same one.
 * A no erases what was given, unless another app is still allowed to read it.
 */
export function answerLink(link: AppLink, allowed: boolean, { file = linksFile(), known = null, now = new Date() }: AnswerOptions = {}): void {
  if (!isLink({ ...link }) || link.from === link.to) throw new Error(`not an exchange: ${link.from}, ${link.to}, ${link.topic}`);
  inTurn(file, () => {
    const read = readLinks(file);
    if (!read.ok && read.why === "newer-format") throw new LinksError("newer-format", "the answers are of a newer format");
    // A damaged file is kept beside, and every question is asked again.
    if (!read.ok) renameSync(file, `${file}.damaged`);
    const before: Links = read.ok ? read : { folder: null, links: [] };
    let folder = before.folder;
    if (allowed) {
      if (folder === null && known === null) mkdirSync(join(dirname(file), "app-shared"), { recursive: true, mode: 0o700 });
      folder ??= known ?? join(dirname(file), "app-shared");
      if (!isAbsolute(folder) || !isFolder(folder)) throw new LinksError("folder", "the common folder is not there");
    }
    const { from, to, topic } = link;
    const links = [...before.links.filter((a) => !same(a, link)), { from, to, topic, allowed, at: now.toISOString() }];
    const draft = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(draft, JSON.stringify({ v: LINKS_VERSION, folder, links }, null, 2) + "\n", { mode: 0o600 });
      renameSync(draft, file);
    } catch (e) {
      rmSync(draft, { force: true });
      throw e;
    }
    // The answer first: from here on the writer gives nothing any more.
    const at = folder ?? known;
    if (!allowed && at !== null && !links.some((a) => a.allowed && a.from === from && a.topic === topic))
      for (const usage of USAGES) rmSync(feedPath(at, from, usage, topic), { force: true });
  });
}

/** An exchange as the page tells it. */
export interface DeclaredLink extends AppLink {
  /** The two apps' names, as the person knows them. */
  fromName: string;
  toName: string;
  /** What is given and what is not, in the person's words: « vos totaux du mois ; aucun libellé, aucun compte ». */
  what: string;
}

export interface LinksOptions {
  /** This app's id: it is one of the two ends of each exchange. */
  app: string;
  links: readonly DeclaredLink[];
  /** The app's folder, where its own choice of a common folder is kept; the current one by default. */
  root?: string;
  file?: string;
  env?: Record<string, string | undefined>;
  /** After an answer: the app gives its data at once, or forgets what it had read. */
  onAnswer?: (link: AppLink, allowed: boolean) => void | Promise<void>;
}

/** GET the exchanges of this app and their answers, POST one answer. This computer's own page only. */
export function linksRoutes({ app, links, root = process.cwd(), file, env = process.env, onAnswer }: LinksOptions): Hono {
  for (const l of links) if (!isLink({ ...l }) || l.from === l.to || (l.from !== app && l.to !== app)) throw new Error(`linksRoutes: not an exchange of ${app}: ${l.topic}`);
  const at = () => file ?? linksFile();
  const view = () => {
    const read = readLinks(at());
    return { ok: true, trouble: read.ok ? null : read.why, links: links.map(({ from, to, topic, fromName, toName, what }) => ({ from, to, topic, fromName, toName, what, state: stateIn(read, { from, to, topic }) })) };
  };
  const routes = new Hono();
  routes.get(LINKS_PATH, (c) => {
    c.header("Cache-Control", "no-store");
    return hubRequestAllowed(c.req.raw) ? c.json(view()) : c.json({ ok: false, code: "local" }, 403);
  });
  routes.post(LINKS_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    if (!hubRequestAllowed(c.req.raw, true) || !(c.req.header("content-type") ?? "").startsWith("application/json")) return c.json({ ok: false, code: "local" }, 403);
    const b = record(await c.req.json().catch(() => null));
    const link = links.find((l) => l.from === b.from && l.to === b.to && l.topic === b.topic);
    if (!link || typeof b.allowed !== "boolean") return c.json({ ok: false, code: "unknown" }, 400);
    try {
      answerLink(link, b.allowed, { file: at(), known: dataRoot(env, root) });
    } catch (e) {
      console.warn(`${app}: the answer was not kept: ${(e as Error).message}`);
      return c.json({ ok: false, code: e instanceof LinksError ? e.code : "store" }, 409);
    }
    try {
      await onAnswer?.({ from: link.from, to: link.to, topic: link.topic }, b.allowed);
    } catch (e) {
      // The answer holds; the exchange will be made at the next change.
      console.warn(`${app}: the answer is kept, and what follows it failed: ${(e as Error).message}`);
    }
    return c.json(view());
  });
  return routes;
}

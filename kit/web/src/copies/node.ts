// @hub/web-kit/copies/node: where the last copy of the app's data is, for its page to say. Two things copy an app on a
// computer: its own command, once a day when it is opened (../alone/copies.ts), and the hub's daily backup. Both are read
// here, and nothing is written: no copy is made, moved or proven.
//
//   routes.route("/", copiesRoutes({ root: REPO, port: listen }));   // GET /api/app/copies
//
// A copy of the hub that did not end well is not one. The hub's backup is looked for in its usual folder: a hub told to
// keep it elsewhere is not seen from here. Its page's side is ../client/copies.js. Node only.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { readConfig, type AloneConfig } from "../alone/config.ts";
import { copiesOf, folderCopiesOf } from "../alone/copies.ts";
import { hubFolder, usualHubFolder } from "../hub/cache.ts";
import { hubRequestAllowed } from "../hub/node.ts";

/** The route's path. */
export const COPIES_PATH = "/api/app/copies";

export interface LastCopy {
  /** Who made it: the app itself, or the hub's daily backup. */
  by: "app" | "hub";
  /** When, in UTC. */
  at: string;
  /** The file, or the folder, on this computer. */
  path: string;
}

/** « app-2027-01-02T085433399Z.db » says its instant without the signs a file's name cannot hold. */
function instantOf(name: string): string | null {
  const m = /(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/.exec(name);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
}

const newest = (list: LastCopy[]): LastCopy | null => list.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;

function ownCopy(cfg: AloneConfig): LastCopy | null {
  // An app that keeps its data outside its folder: that folder is the data, its store only holds the kit's tables.
  const name = (cfg.folder && existsSync(cfg.folder) ? folderCopiesOf(cfg) : copiesOf(cfg))[0];
  const at = name ? instantOf(name) : null;
  return name && at ? { by: "app", at, path: join(cfg.copies, name) } : null;
}

/** The newest whole day of the hub's backup of this app, in one of the folders the hub may use. */
function hubCopy(app: string, folders: readonly string[]): LastCopy | null {
  return newest(
    folders.flatMap((folder) => {
      const dir = join(folder, "backups", app);
      const days = existsSync(dir) ? readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse() : [];
      for (const day of days) {
        try {
          const said = JSON.parse(readFileSync(join(dir, day, "backup.json"), "utf8")) as { ok?: unknown; time?: unknown };
          if (said.ok === true && typeof said.time === "string" && !Number.isNaN(Date.parse(said.time))) return [{ by: "hub" as const, at: new Date(said.time).toISOString(), path: join(dir, day) }];
        } catch {
          // No list, or one half written: the day before may be whole.
        }
      }
      return [];
    }),
  );
}

export interface CopiesOptions {
  /** The app's folder. */
  root: string;
  port: number;
  /** The folders where the hub may keep its files; this computer's by default. */
  hubFolders?: readonly string[];
}

/** The newest whole copy of the app's data found on this computer, or null. */
export function lastCopy({ root, port, hubFolders = [...new Set([hubFolder(), usualHubFolder()])] }: CopiesOptions): LastCopy | null {
  const cfg = readConfig(root, port);
  return newest([ownCopy(cfg), hubCopy(cfg.app, hubFolders)].filter((c) => c !== null));
}

/** GET the last copy. This computer's own page only: the answer names a folder. */
export function copiesRoutes(options: CopiesOptions): Hono {
  const routes = new Hono();
  routes.get(COPIES_PATH, (c) => {
    c.header("Cache-Control", "no-store");
    if (!hubRequestAllowed(c.req.raw)) return c.json({ ok: false, code: "local" }, 403);
    try {
      return c.json({ ok: true, last: lastCopy(options) });
    } catch (e) {
      // « No copy » would be a guess: the folder could not be read.
      console.warn(`the last copy is not known: ${(e as Error).message}`);
      return c.json({ ok: false, code: "unread" }, 500);
    }
  });
  return routes;
}

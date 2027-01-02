// The common folder of a copy of the app, where the other apps leave what they publish (../feeds). Alone until it is linked
// to a hub; linking brings the hub's; what the person chose here wins over both, whoever opens the app. Kept beside the link
// in data/alone.json, which nothing but the app reads. Only Node's own modules, as the whole folder.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What data/alone.json may hold: the link (./config.ts), the hub's common folder as it was when linked, and the person's choice. */
export interface Remembered {
  hub?: unknown;
  machine?: unknown;
  /** The hub's folder; absent: it has none, or was linked before this was noted. */
  hub_data?: unknown;
  /** The person's choice: a folder, or null for none at all. Absent: no choice was made. */
  data?: unknown;
}

const fileOf = (root: string) => join(root, "data", "alone.json");

export const remembered = (root: string): Remembered => (existsSync(fileOf(root)) ? (JSON.parse(readFileSync(fileOf(root), "utf8")) as Remembered) : {});

/** Writes what is left to remember; no file when there is nothing. */
export function remember(root: string, what: Remembered): void {
  const kept = Object.entries(what).filter(([, v]) => v !== undefined);
  if (!kept.length) return rmSync(fileOf(root), { force: true });
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(fileOf(root), JSON.stringify(Object.fromEntries(kept), null, 2) + "\n", "utf8");
}

/** The person's choice: a folder, null for none, undefined when they made none. */
export function chosen(root: string): string | null | undefined {
  const { data } = remembered(root);
  return data === null || typeof data === "string" ? data : undefined;
}

/** The folder in use: the person's choice, else the one the app was started with (`given`, the hub's own word), else the linked hub's. */
export function commonFolder(root: string, given?: string): string | null {
  const own = chosen(root);
  if (own !== undefined) return own;
  const { hub, hub_data } = remembered(root);
  return given || (typeof hub === "string" && typeof hub_data === "string" ? hub_data : null);
}

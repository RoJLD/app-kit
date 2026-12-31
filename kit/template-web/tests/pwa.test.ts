// The kit's PWA piece (ADR-028): the manifest the browser installs, the service worker the page registers,
// and the icons tools/make-icons.mjs draws from the manifest.
// Then the page first (ADR-2026-12-23-page-first-reads): the app opened once shows its last data with the
// server, the hub and the bus off.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";
import { buildServer } from "@hub/web-kit/server/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { ICON_FILES, icoOf, initialOf, inkOn, makeIcons, pngIcon, rgb, svgIcon } from "../tools/make-icons.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");
const manifest = JSON.parse(read("web/manifest.webmanifest"));
// An app with a page of its own (a prototype's, hub.ps1 promote, a hub's, or an installed kit's, which cannot change this file) has
// no « hello » read: the cases that drive the template's page are not for it.
const ownPage = !read("web/index.html").includes('id="hello"');

describe("the web manifest", () => {
  it("names the app, opens standalone at its root, with its colours", () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest).toMatchObject({ start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("lists the icons make-icons draws: 192 and 512 px PNGs, a maskable one and the SVG", () => {
    const icons: { src: string; sizes: string; purpose: string }[] = manifest.icons;
    expect(icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512", "any"]));
    expect(icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const i of icons) expect(ICON_FILES).toContain(i.src.replace("/icons/", ""));
  });

  it("is linked from the page, with the theme colour", () => {
    const page = read("web/index.html");
    expect(page).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(page).toContain(`<meta name="theme-color" content="${manifest.theme_color}">`);
  });
});

describe("the service worker", () => {
  const sw = read("web/sw.js");

  it("is registered by the page", () => {
    expect(read("web/app.js")).toMatch(/navigator\.serviceWorker\.register\("\/sw\.js"\)/);
  });

  it("caches the shell with the offline page, never the API", () => {
    const shell = JSON.parse(/const SHELL = (\[[^\]]*\]);/.exec(sw)?.[1]?.replace("OFFLINE", '"/offline.html"') ?? "[]");
    expect(shell).toEqual(expect.arrayContaining(["/", "/index.html", "/app.js", "/offline.html", "/manifest.webmanifest"]));
    expect(sw).toMatch(/const NEVER = \["\/api\/", "\/auth\/"\]/);
    expect(read("web/offline.html")).toContain("Hors ligne");
  });

  it("names its cache after the app, to raise with the shell", () => {
    expect(sw).toMatch(/const VERSION = "[^"]+-shell-v\d+";/);
  });
});

// A browser as far as this needs one: the app's real page, its real service worker and the kit's real modules, over the
// app's real server called in memory. Its caches and its IndexedDB outlive a page, as on a device.
const ORIGIN = "http://127.0.0.1:8820";
/** The address the hub's window opens: the page with the hub's theme. */
const FROM_HUB = "/?hubtheme=dark&hubthemetoggle=hide";
type Asked = { url: string; method: string; mode: string; cache?: string; headers: Headers };
type Handler = (event: { request?: Asked; waitUntil?(p: Promise<unknown>): void; respondWith?(p: Promise<Response>): void }) => void;

function device() {
  const server = buildServer({
    routes: createApp(), port: 8820, webRoot: join(REPO, "web"),
    mounts: [{ prefix: "/ui", dir: join(REPO, "ui") }, { prefix: "/kit", dir: join(REPO, "vendor", "hub-web-kit", "src", "client") }],
  });
  const never = () => new Promise<Response>(() => undefined);
  // checked: the files asked for past the browser's own copies. stuck: the server takes the requests and never answers. hello: what the first read answers instead of the app's route.
  const state = { online: true, stuck: false, hello: null as null | (() => Response | Promise<Response>), asked: [] as string[], checked: [] as string[] };
  const network = async (input: string | Asked | Request, init?: { cache?: string }): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.url, ORIGIN);
    if ((init?.cache ?? (typeof input === "string" ? "" : (input as { cache?: string }).cache)) === "no-cache") state.checked.push(url.pathname);
    state.asked.push(url.href);
    if (!state.online || url.origin !== ORIGIN) throw new TypeError("fetch failed");
    if (state.stuck) return never();
    if (state.hello && url.pathname === "/api/hello") return state.hello();
    return server.request(url.href, { headers: { host: url.host } });
  };

  const stores = new Map<string, Map<string, Response>>();
  const key = (r: string | Asked) => new URL(typeof r === "string" ? r : r.url, ORIGIN).href;
  const caches = {
    open: async (name: string) => {
      const held = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, held);
      return {
        add: async (url: string | Asked) => {
          const res = await network(url);
          if (!res.ok) throw new TypeError(`${key(url)}: ${res.status}`);
          held.set(key(url), res);
        },
        put: async (r: string | Asked, res: Response) => void held.set(key(r), res),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (r: string | Asked) => [...stores.values()].map((held) => held.get(key(r))).find(Boolean)?.clone(),
  };
  /** The browser's Request, as much of it as the worker makes: an address of the app and its cache mode. */
  class Ask {
    readonly url: string;
    readonly cache: string;
    constructor(url: string, init: { cache?: string } = {}) {
      this.url = new URL(url, ORIGIN).href;
      this.cache = init.cache ?? "default";
    }
  }
  const handlers = new Map<string, Handler>();
  const worker = { addEventListener: (type: string, handler: Handler) => handlers.set(type, handler), location: { origin: ORIGIN }, skipWaiting: async () => undefined, clients: { claim: async () => undefined } };
  /** What navigator.serviceWorker.register does: the page that registers it is not under it yet, the next one is. */
  const install = async () => {
    // (its waits a hundred times shorter)
    const soon = (then: () => void, ms: number) => setTimeout(then, ms / 100);
    runInContext(read("web/sw.js"), createContext({ self: worker, caches, fetch: network, Request: Ask, Response, URL, setTimeout: soon }));
    for (const type of ["install", "activate"]) {
      const waits: Promise<unknown>[] = [];
      handlers.get(type)!({ waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    }
  };
  /** A request of a page: through the worker once it is there, as the browser sends it. */
  const browse = (url: string, mode = "cors", cache = "default", headers: Record<string, string> = {}): Promise<Response> => {
    let answer: Promise<Response> | null = null;
    const request = { url: new URL(url, ORIGIN).href, method: "GET", mode, cache, headers: new Headers(headers) };
    handlers.get("fetch")?.({ request, respondWith: (p) => (answer = p) });
    return answer ?? network(request);
  };
  return { state, browse, install, cached: () => [...stores.values()].flatMap((held) => [...held.keys()].map((url) => new URL(url).pathname)) };
}

/** An IndexedDB with what reads.js asks of it: one store keyed by path, its transactions one after the other. */
function idb() {
  type Req = { result?: unknown; onsuccess?: () => void };
  const rows = new Map<string, unknown>();
  const task = () => new Promise<void>((r) => setTimeout(r));
  let last = Promise.resolve();
  const transaction = () => {
    const asked: (() => void)[] = [];
    const later = (produce: () => unknown) => {
      const req: Req = {};
      asked.push(() => { req.result = produce(); req.onsuccess?.(); });
      return req;
    };
    const store = { get: (k: string) => later(() => rows.get(k)), put: (v: { path: string }) => later(() => void rows.set(v.path, structuredClone(v))), delete: (k: string) => later(() => void rows.delete(k)), clear: () => later(() => rows.clear()) };
    const tx: { objectStore: () => typeof store; oncomplete?: () => void } = { objectStore: () => store };
    last = last.then(async () => {
      await task();
      for (let next = asked.shift(); next; next = asked.shift()) {
        next();
        await task();
      }
      tx.oncomplete?.();
    });
    return tx;
  };
  const open = () => {
    const req: Req = { result: { transaction } };
    setTimeout(() => req.onsuccess?.());
    return req;
  };
  return { open };
}

describe("the service worker, its server off", () => {
  it.skipIf(ownPage)("answers from the device a server that does not answer in time, then without asking it for a moment", async () => {
    const on = device();
    await on.install();
    on.state.stuck = true;
    expect(await (await on.browse(FROM_HUB, "navigate")).text()).toContain('id="hello"');
    on.state.asked = [];
    expect((await on.browse("/app.js")).ok).toBe(true);
    expect(on.state.asked).toEqual([]);
  });

  it("asks the server for each file, past the browser's own copies, but for a part of one", async () => {
    const on = device();
    await on.install();
    expect(on.cached().filter((path) => !on.state.checked.includes(path))).toEqual([]);
    on.state.checked = [];
    await on.browse("/app.js");
    await on.browse(FROM_HUB, "navigate");
    await on.browse("/app.js", "no-cors", "default", { range: "bytes=0-" });
    expect(on.state.checked).toEqual(["/app.js", "/"]);
  });

  it("leaves to the network what the page asks for past every cache", async () => {
    const on = device();
    await on.install();
    on.state.online = false;
    expect((await on.browse("/app.js")).ok).toBe(true);
    await expect(on.browse("/app.js", "cors", "no-store")).rejects.toThrow("fetch failed");
  });
});

describe.skipIf(ownPage)("the page first", () => {
  let dir = "";
  let at = Date.parse("2026-12-23T10:00:00Z");
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "page-first-"));
    at = Date.parse("2026-12-23T10:00:00Z");
    vi.stubGlobal("indexedDB", idb());
    vi.useFakeTimers({ toFake: ["Date"], now: at });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  let modules = 0;
  /** Opens the app as the hub does: its page, then its script with the kit's modules, everything asked through the browser. */
  async function open(on: ReturnType<typeof device>) {
    const page = await (await on.browse(FROM_HUB, "navigate")).text();
    const ids = new Map([...page.matchAll(/ id="([^"]+)"[^>]*>([^<]*)/g)].map((m) => [m[1]!, { textContent: m[2]!, hidden: true }]));
    const listeners = new Map<string, (e: { detail: { state: string } }) => void>();
    const loads: Promise<unknown>[] = [];
    /** A module as a file, those it imports beside it asked for the same way: one the shell lacks fails offline. */
    const fileOf = async (path: string): Promise<string> => {
      const res = await on.browse(path);
      if (!res.ok) throw new TypeError(`${path}: ${res.status}`);
      let code = await res.text();
      for (const [, beside] of code.matchAll(/ from "\.\/([^"]+)"/g)) code = code.replaceAll(` from "./${beside}"`, ` from "${pathToFileURL(await fileOf(`/kit/${beside}`)).href}"`);
      const file = join(dir, `module-${++modules}.mjs`);
      writeFileSync(file, code, "utf8");
      return file;
    };
    const kit = (path: string) => {
      const loading = fileOf(path).then((file) => import(/* @vite-ignore */ pathToFileURL(file).href) as Promise<unknown>);
      loads.push(loading.catch(() => undefined));
      return loading;
    };
    const asks = (url: string, init?: RequestInit) => on.browse(url, "cors", init?.cache);
    vi.stubGlobal("fetch", asks);
    const script = (await (await on.browse("/app.js")).text()).replaceAll("import(", "kit(");
    const mount = vi.fn();
    const ticks: (() => void)[] = [];
    runInContext(script, createContext({
      kit, fetch: asks, hubui: { status: { mount } }, setInterval: (f: () => void) => ticks.push(f),
      document: { getElementById: (id: string) => ids.get(id) ?? null, addEventListener: (type: string, f: never) => listeners.set(type, f) },
      navigator: { platform: "", serviceWorker: { register: async () => undefined } },
    }));
    const text = (id: string) => ids.get(id)!.textContent;
    await soon(() => expect([text("hello"), text("health")]).not.toContain("…"));
    await Promise.all(loads);
    expect(mount).toHaveBeenCalledWith(expect.objectContaining({ health: "/api/health" }));
    return { page, text, chip: (state: string) => listeners.get("hubui:status")!({ detail: { state } }), tick: () => ticks.forEach((f) => f()) };
  }
  /** Waits for it, on a machine that may be busy. (Each try moves the test's clock by 50 ms: an age is set half a unit past.) */
  const soon = (check: () => void) => vi.waitFor(check, { timeout: 4_000 });

  it("opens on its last data, with their age, when the server, the hub and the bus are off", async () => {
    const on = device();
    expect(await open(on)).toBeTruthy();
    await on.install();
    on.state.online = false;
    on.state.asked = [];
    vi.setSystemTime(at + 5.5 * 60_000);
    const app = await open(on);
    expect(app.text("hello")).toBe("Bonjour");
    await soon(() => expect(app.text("hello-age")).toBe("Dernières données, il y a 5 minutes."));
    expect(app.text("health")).toBe("non (le serveur ne répond pas)");
    // Every script and style of the page comes from the device; the icons are drawn at the install, the devkit is not the app's.
    for (const [, url] of app.page.matchAll(/(?:src|href)="(\/(?!icons\/|devkit\/)[^"]+)"/g)) expect([url, (await on.browse(url!)).ok]).toEqual([url, true]);
    // It asked its own server alone: no hub, no bus.
    expect([...new Set(on.state.asked.map((url) => new URL(url).origin))]).toEqual([ORIGIN]);
    expect(on.state.asked.filter((url) => /\/(bus|hub)\//.test(url))).toEqual([]);
  });

  it("keeps the API's answers in the reads alone, never in the worker's cache", async () => {
    const on = device();
    await on.install();
    await open(on);
    expect(on.cached()).toEqual(expect.arrayContaining(["/", "/app.js", "/kit/reads.js"]));
    expect(on.cached().filter((path) => path.startsWith("/api/"))).toEqual([]);
  });

  it("shows the last data before the server answers", async () => {
    const on = device();
    await open(on);
    on.state.hello = () => new Promise(() => undefined);
    vi.setSystemTime(at + 5.5 * 60_000);
    const app = await open(on);
    expect([app.text("hello"), app.text("hello-age")]).toEqual(["Bonjour", "Dernières données, il y a 5 minutes."]);
  });

  it("asks again when the server is back, and says no age then, even when the chip said « offline » before the page listened", async () => {
    const on = device();
    await open(on);
    await on.install();
    on.state.online = false;
    const app = await open(on);
    await soon(() => expect(app.text("hello-age")).toMatch(/^Dernières données, /));
    on.state.online = true;
    app.chip("online");
    await soon(() => expect(app.text("hello-age")).toBe(""));
    expect(app.text("hello")).toBe("Bonjour");
  });

  it("says the age of what it shows once its server stops, and keeps it true while the page stays open", async () => {
    const on = device();
    const app = await open(on);
    await soon(() => expect(app.text("hello")).toBe("Bonjour"));
    expect(app.text("hello-age")).toBe("");
    on.state.online = false;
    vi.setSystemTime(at + 5.5 * 60_000);
    app.chip("offline");
    await soon(() => expect(app.text("hello-age")).toBe("Dernières données, il y a 5 minutes."));
    vi.setSystemTime(at + 3.5 * 3_600_000);
    app.tick();
    expect(app.text("hello-age")).toBe("Dernières données, il y a 3 heures.");
  });

  it("takes off the screen what the server refuses", async () => {
    const on = device();
    await open(on);
    on.state.hello = () => Response.json({}, { status: 401 });
    const app = await open(on);
    await soon(() => expect(app.text("hello")).toBe("pas de donnée (le serveur a répondu 401)"));
    expect(app.text("hello-age")).toBe("");
  });

  it("asks the server even when it cannot draw the answer an older version kept", async () => {
    const on = device();
    on.state.hello = () => Response.json(null);
    await open(on);
    on.state.hello = null;
    const app = await open(on);
    await soon(() => expect(app.text("hello")).toBe("Bonjour"));
  });

  it("says there is nothing kept when it never opened with its server", async () => {
    const on = device();
    await on.install();
    on.state.online = false;
    const app = await open(on);
    expect(app.text("hello")).toBe("aucune donnée gardée sur cet appareil");
    expect(app.text("hello-age")).toBe("");
  });
});

describe("make-icons", () => {
  it("takes the initial of the name, its accents removed", () => {
    expect(initialOf("garden")).toBe("G");
    expect(initialOf("Éphéméride")).toBe("E");
    expect(initialOf("  3 pommes")).toBe("3");
    expect(initialOf("—")).toBeNull();
  });

  it("reads #rrggbb only, and inks white on dark, black on light", () => {
    expect(rgb("#2f5d8a")).toEqual([47, 93, 138]);
    expect(() => rgb("blue")).toThrow("not a #rrggbb");
    expect(inkOn("#2f5d8a")).toBe("#ffffff");
    expect(inkOn("#f5f5f5")).toBe("#14161a");
  });

  it("draws the SVG: the colour and the initial's dots, or the square alone", () => {
    const svg = svgIcon({ letter: "I", color: "#2f5d8a" });
    expect(svg).toContain('fill="#2f5d8a"');
    expect(svg.match(/<circle /g)).toHaveLength(11);
    expect(svgIcon({ letter: null, color: "#2f5d8a" })).not.toContain("<circle");
  });

  it("writes PNGs of the asked size and an ICO holding the 256 px PNG", () => {
    const png = pngIcon({ size: 48, letter: "G", color: "#2f5d8a" });
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe(48);
    expect(png.readUInt32BE(20)).toBe(48);
    const ico = icoOf(png);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt32LE(14)).toBe(png.length);
    expect(ico.subarray(22).equals(png)).toBe(true);
  });

  it("writes the manifest's icons and the shortcut's from the manifest", () => {
    const dir = mkdtempSync(join(tmpdir(), "make-icons-"));
    try {
      const m = join(dir, "manifest.webmanifest");
      writeFileSync(m, JSON.stringify({ short_name: "Zoé", theme_color: "#f5f5f5" }));
      const written = makeIcons({ manifest: m, out: join(dir, "icons") });
      expect(written.map((p) => p.slice(join(dir, "icons").length + 1))).toEqual(ICON_FILES);
      const svg = readFileSync(join(dir, "icons", "icon.svg"), "utf8");
      expect(svg).toContain('fill="#f5f5f5"');
      expect(svg).toContain('fill="#14161a"');
      expect(readFileSync(join(dir, "icons", "icon-512.png")).readUInt32BE(16)).toBe(512);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000); // it draws every icon: past 5 s on a busy machine

  it("draws them too when it is called through a folder that is a link", () => {
    const dir = mkdtempSync(join(tmpdir(), "make-icons-"));
    try {
      const m = join(dir, "manifest.webmanifest"), link = join(dir, "tools");
      writeFileSync(m, JSON.stringify({ short_name: "Zoé", theme_color: "#f5f5f5" }));
      symlinkSync(join(REPO, "tools"), link, "junction");
      execFileSync(process.execPath, [join(link, "make-icons.mjs"), "--manifest", m, "--out", join(dir, "icons")]);
      expect(readFileSync(join(dir, "icons", "icon-512.png")).readUInt32BE(16)).toBe(512);
      rmSync(link);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The devkit's backlog route (ADR-032): GET /api/hub/dev runs the brain's reads for the app's project, on
// a loopback Host only, never a write.
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "../src/ai/node.ts";
import { buildServer } from "../src/server/node.ts";
import { DEV_PATH, devRequestAllowed, devRoutes, docsOf, itemsOf, waitingOf, type DevOptions } from "../src/dev/node.ts";

const ITEMS = [
  { id: "wi-garden-water", status: "todo", title: "Water reminders", priority: "P2", external_blocker: null },
  { id: "wi-garden-key", status: "blocked", title: "The API key", priority: null, external_blocker: "the owner adds the key" },
  { id: "wi-garden-old", status: "done", title: "Done one", priority: "P3", external_blocker: null },
];
const PENDING = {
  project: "garden",
  pending: [{ id: "ddr-1", title: "Pick a store", question: "SQLite or D1?" }],
  stores: [
    {
      open_questions: [{ id: "spec-a", title: "Spec A", open: "the owner: keep section 5?" }],
      spec_questions: [{ id: "spec-b", title: "Spec B", questions: [{ answered: false }, { answered: true }, { answered: false }] }, { id: "spec-c", title: "Spec C", questions: [{ answered: false }] }],
      blocked_on_owner: [{ id: "wi-garden-key", title: "The API key", external_blocker: "the owner adds the key" }],
      proposed_specs: [{ id: "spec-d", title: "Spec D" }],
    },
  ],
};

/** An exec answering by the brain's subcommand, recording each call. */
function fakeBrain(answers: { items?: ExecResult; pending?: ExecResult } = {}) {
  const calls: { command: string; args: readonly string[] }[] = [];
  const exec: Exec = async (command, args) => {
    calls.push({ command, args });
    if (args.includes("items")) return answers.items ?? { code: 0, out: JSON.stringify(ITEMS), err: "" };
    return answers.pending ?? { code: 0, out: JSON.stringify(PENDING), err: "" };
  };
  return { exec, calls };
}

const get = (path = DEV_PATH, headers: Record<string, string> = {}, host = "127.0.0.1:8820") =>
  new Request(`http://${host}${path}`, { headers: { host, ...headers } });

const route = (o: Partial<DevOptions> & { exec: Exec }) => devRoutes({ project: "garden", ...o });

describe("devRequestAllowed", () => {
  it("takes a loopback Host, from the page itself or typed in the address bar", () => {
    expect(devRequestAllowed(get())).toBe(true);
    expect(devRequestAllowed(get(DEV_PATH, {}, "localhost:8820"))).toBe(true);
    expect(devRequestAllowed(get(DEV_PATH, {}, "garden.localhost:8820"))).toBe(true);
    expect(devRequestAllowed(get(DEV_PATH, {}, "localhost.example.org:8820"))).toBe(false);
    expect(devRequestAllowed(get(DEV_PATH, {}, "[::1]:8820"))).toBe(true);
    expect(devRequestAllowed(get(DEV_PATH, { "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(devRequestAllowed(get(DEV_PATH, { "sec-fetch-site": "none" }))).toBe(true);
    expect(devRequestAllowed(get(DEV_PATH, { origin: "http://127.0.0.1:8820" }))).toBe(true);
  });
  it("refuses a public host, another site, another origin", () => {
    expect(devRequestAllowed(get(DEV_PATH, {}, "plantes.example.org"))).toBe(false);
    expect(devRequestAllowed(get(DEV_PATH, {}, "pc.tailnet:8800"))).toBe(false);
    expect(devRequestAllowed(get(DEV_PATH, { "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(devRequestAllowed(get(DEV_PATH, { "sec-fetch-site": "same-site" }))).toBe(false);
    expect(devRequestAllowed(get(DEV_PATH, { origin: "http://127.0.0.1:9999" }))).toBe(false);
    expect(devRequestAllowed(new Request("http://127.0.0.1:8820/x"))).toBe(true);
  });
});

describe("the brain's rows", () => {
  it("keeps the open items with their fields", () => {
    expect(itemsOf(ITEMS)).toEqual([
      { id: "wi-garden-water", status: "todo", priority: "P2", title: "Water reminders", external_blocker: null },
      { id: "wi-garden-key", status: "blocked", priority: null, title: "The API key", external_blocker: "the owner adds the key" },
    ]);
    expect(itemsOf({ not: "a list" })).toEqual([]);
    expect(itemsOf([null, 3, { id: 7 }])).toEqual([{ id: "", status: "", priority: null, title: "", external_blocker: null }]);
  });
  it("lists what waits on the owner once each, the items' blockers last", () => {
    const w = waitingOf(PENDING, [...itemsOf(ITEMS), { id: "wi-garden-go", status: "todo", priority: null, title: "Go", external_blocker: "the owner's go" }]);
    expect(w.map((x) => [x.kind, x.id, x.why])).toEqual([
      ["decision", "ddr-1", "SQLite or D1?"],
      ["question", "spec-a", "the owner: keep section 5?"],
      ["spec", "spec-b", "2 questions to answer"],
      ["spec", "spec-c", "1 question to answer"],
      ["action", "wi-garden-key", "the owner adds the key"],
      ["spec", "spec-d", "a proposed spec to review"],
      ["action", "wi-garden-go", "the owner's go"],
    ]);
    expect(waitingOf(null)).toEqual([]);
    expect(waitingOf({ pending: [{ title: "no id" }] })).toEqual([]);
  });
  it("lists the docs that exist, links in https only, never a path out of the folder", () => {
    const root = mkdtempSync(join(tmpdir(), "devkit-docs-"));
    writeFileSync(join(root, "README.md"), "# garden");
    mkdirSync(join(root, "docs"));
    expect(docsOf(root, undefined)).toEqual([
      { path: "README.md", exists: true },
      { path: "docs/", exists: true },
    ]);
    expect(docsOf(root, ["README.md", "NOTES.md", "../secret.md", { title: "Repo", url: "https://github.com/x/y" }, { title: "Bad", url: "javascript:alert(1)" }])).toEqual([
      { path: "README.md", exists: true },
      { path: "NOTES.md", exists: false },
      { title: "Repo", url: "https://github.com/x/y" },
    ]);
    expect(docsOf(undefined, undefined)).toEqual([]);
  });
});

describe("GET /api/hub/dev", () => {
  it("runs the brain's two reads for the project, fixed arguments, and answers them", async () => {
    const { exec, calls } = fakeBrain();
    const res = await route({ exec }).fetch(get());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.project).toBe("garden");
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(["wi-garden-water", "wi-garden-key"]);
    expect(body.waiting).toHaveLength(6);
    expect(body.hub).toEqual({ page: "#dev-garden", command: ".\\hub.ps1 dev garden" });
    expect(calls).toEqual([
      { command: "brain", args: ["--project", "garden", "items", "--json"] },
      { command: "brain", args: ["--project", "garden", "decision", "pending", "--json"] },
    ]);
  });
  it("reads another store by prop or text when the app's items live there", async () => {
    const { exec, calls } = fakeBrain({ pending: { code: 1, out: "", err: "brain: unknown project 'garden'" } });
    const body = await (await route({ exec, items: { prop: "module=A7", text: "garden items" }, command: "C:\\bin\\brain.exe" }).fetch(get())).json();
    expect(calls[0]).toEqual({ command: "C:\\bin\\brain.exe", args: ["items", "--json", "--prop", "module=A7", "--text", "garden items"] });
    expect(body.ok).toBe(true);
    expect(body.waiting).toEqual([{ id: "wi-garden-key", kind: "action", title: "The API key", why: "the owner adds the key" }]);
  });
  it("keeps an answer for cacheMs, shares one read between callers, ?refresh=1 reads again", async () => {
    let t = 1_000;
    const { exec, calls } = fakeBrain();
    const app = route({ exec, now: () => t, cacheMs: 30_000 });
    await Promise.all([app.fetch(get()), app.fetch(get())]);
    expect(calls).toHaveLength(2);
    await app.fetch(get());
    expect(calls).toHaveLength(2);
    await app.fetch(get(`${DEV_PATH}?refresh=1`));
    expect(calls).toHaveLength(4);
    t += 30_001;
    await app.fetch(get());
    expect(calls).toHaveLength(6);
  });
  it("says why when the brain cannot answer, with the hub's own way to the backlog", async () => {
    const why = async (items: ExecResult, extra: Partial<DevOptions> = {}) => {
      const body = await (await route({ exec: fakeBrain({ items }).exec, ...extra }).fetch(get())).json();
      expect(body.ok).toBe(false);
      expect(body.hub.page).toBe("#dev-garden");
      return body.why as string;
    };
    expect(await why({ code: -1, out: "", err: "spawn brain ENOENT" })).toMatch(/no brain on this PC/);
    expect(await why({ code: -1, out: "", err: "", timedOut: true }, { timeoutMs: 5000 })).toBe("the brain did not answer in 5 s");
    expect(await why({ code: 1, out: "", err: "brain: unknown project 'garden' (registry ...)" })).toMatch(/garden is not a project of the brain's registry yet/);
    expect(await why({ code: 2, out: "", err: "boom\nmore" })).toBe("the brain failed: boom");
    expect(await why({ code: 3, out: "", err: "" })).toBe("the brain failed: exit 3");
    expect(await why({ code: 0, out: "not json", err: "" })).toBe("the brain's answer is not JSON");
    const pendingFails = await (await route({ exec: fakeBrain({ pending: { code: 1, out: "", err: "unknown project" } }).exec }).fetch(get())).json();
    expect(pendingFails).toMatchObject({ ok: false, why: "garden is not a project of the brain's registry yet (brain adopt)" });
  });
  it("refuses a foreign host before running anything, and takes no other method", async () => {
    const { exec, calls } = fakeBrain();
    const app = route({ exec });
    const res = await app.fetch(get(DEV_PATH, {}, "garden.example.org"));
    expect(res.status).toBe(403);
    expect((await app.fetch(get(DEV_PATH, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      expect((await app.fetch(new Request(`http://127.0.0.1:8820${DEV_PATH}`, { method, headers: { host: "127.0.0.1:8820" } }))).status).toBe(404);
    }
    expect(calls).toEqual([]);
  });
  it("refuses a project, a prop or a text the brain's arguments would not take", () => {
    const exec = fakeBrain().exec;
    expect(() => devRoutes({ project: "Garden; rm", exec })).toThrow(/not a brain project id/);
    expect(() => devRoutes({ project: "garden", items: { prop: "--all" }, exec })).toThrow(/not a prop filter/);
    expect(() => devRoutes({ project: "garden", items: { text: "a;b" }, exec })).toThrow(/not a text filter/);
  });
  it("mounts beside the app's routes in the kit's server, which keeps its own Host check and guards", async () => {
    const { exec } = fakeBrain();
    const server = buildServer({ routes: route({ exec }), port: 8820, webRoot: "." });
    const ok = await server.fetch(get());
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await server.fetch(get(DEV_PATH, {}, "127.0.0.1:9999"))).status).toBe(403);
  });
});

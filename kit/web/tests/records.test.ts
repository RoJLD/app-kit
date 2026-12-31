// The page's records (ADR-2026-12-25-kit-page-base): the store over each of its places, the artifact's database
// played with its contract (frozen snapshots, a first copy that may be old, own writes echoed at once), the server's
// routes real, over SQLite and over D1's adapter, with the kit's own outbox and reads between them.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createOutbox, jsonSender, memoryStore } from "../src/client/outbox.js";
import { createReads, memoryReads } from "../src/client/reads.js";
import { artifactPlace, createRecords, isListName, isRecordId, localPlace, memoryPlace, serverPlace, type Place } from "../src/client/records.js";
import { RECORDS_MIGRATION, recordsRoutes, type RecordsOptions } from "../src/records/index.ts";
import { d1Db } from "../src/store/db.ts";
import { sqliteDb } from "../src/store/sqlite-node.ts";
import { fakeD1 } from "../src/testing.ts";

const settle = () => new Promise((r) => setTimeout(r, 5));

/** A place whose writes the test answers itself. */
function heldPlace(initial: Record<string, any[]> = {}) {
  const writes: { list: string; id: string; doc: any; ok: () => void; fail: (e: unknown) => void }[] = [];
  let events: any;
  const place: Place = {
    name: "held",
    keeps: true,
    open: async () => true,
    watch(lists, e) {
      events = e;
      for (const l of lists) e.list(l, initial[l] ?? [], true);
      return () => undefined;
    },
    write: (change) => new Promise((ok, fail) => writes.push({ ...change, ok: () => ok(undefined), fail })),
  };
  return { place, writes, events: () => events };
}

describe("the store", () => {
  it("writes at once on the screen, freezes what it gives, and undoes", async () => {
    const r = createRecords({ lists: ["trips"], places: [memoryPlace({ trips: [{ id: "a", name: "Lyon" }] })] });
    expect(() => r.put("trips", { name: "too soon" })).toThrow(/ready/);
    await r.ready;
    const source = { id: "b", name: "Lisbonne", days: [1, 2], none: undefined };
    const done = r.put("trips", source);
    source.days.push(3);
    expect(r.all("trips")).toEqual([{ id: "a", name: "Lyon" }, { id: "b", name: "Lisbonne", days: [1, 2] }]);
    expect(Object.isFrozen(r.get("trips", "b")!.days)).toBe(true);
    await done.saved;
    const gone = r.remove("trips", "a");
    expect(r.get("trips", "a")).toBeNull();
    const back = gone.undo();
    expect(back.kept).toBe(0);
    expect(r.get("trips", "a")).toEqual({ id: "a", name: "Lyon" });
    back.undo();
    expect(r.get("trips", "a")).toBeNull();
    expect(r.status()).toMatchObject({ place: "memory", keeps: false });
  });

  it("takes back several steps, makes them again, and forgets what was taken back once something else is written", async () => {
    const r = createRecords({ lists: ["t"], places: [memoryPlace()] });
    await r.ready;
    r.put("t", { id: "a", n: 1 }, { label: "Ajouté" });
    r.put("t", { id: "a", n: 2 }, { label: "Changé" });
    r.put("t", { id: "seen" }, { history: false });
    r.put("t", { id: "a", n: 2 }, { label: "Rien de neuf" });
    expect(r.history()).toEqual({ undo: ["Changé", "Ajouté"], redo: [] });
    expect(r.undo()).toMatchObject({ label: "Changé", kept: 0 });
    expect(r.get("t", "a")!.n).toBe(1);
    r.undo();
    expect(r.get("t", "a")).toBeNull();
    expect(r.undo()).toBeNull();
    expect(r.history()).toEqual({ undo: [], redo: ["Ajouté", "Changé"] });
    r.redo();
    expect(r.redo()).toMatchObject({ label: "Changé" });
    expect(r.get("t", "a")!.n).toBe(2);
    // A toast's own button takes its step out of the history.
    const gone = r.remove("t", "a", { label: "Supprimé" });
    gone.undo();
    expect(r.history()).toEqual({ undo: ["Changé", "Ajouté"], redo: ["Supprimé"] });
    r.put("t", { id: "b" }, { label: "Autre" });
    expect(r.history().redo).toEqual([]);
    for (let i = 0; i < 60; i += 1) r.put("t", { id: "c", i });
    expect(r.history().undo).toHaveLength(50);
    await r.replace({ format: "hubkit.records/v1", lists: { t: [] } });
    expect(r.history().undo).toEqual([]);
  });

  it("keeps a text typed as one step, names what has no label, and takes back only what the page asks", async () => {
    const place = heldPlace({ t: [{ id: "x", n: 0 }] });
    const r = createRecords({ lists: ["t", "u"], places: [place.place], nameOf: ([c]) => (c!.before ? (c!.doc ? "Modifié" : "Supprimé") : "Ajouté") });
    await r.ready;
    r.put("t", { id: "a", text: "" });
    for (const text of ["L", "Li", "Lis"]) r.put("t", { id: "a", text }, { typing: true });
    expect(r.history().undo).toEqual(["Modifié", "Ajouté"]);
    r.put("u", { id: "b", n: 1 });
    r.put("t", { id: "a", text: "Lisb" }, { typing: true });
    expect(r.history().undo).toEqual(["Modifié", "Ajouté", "Modifié", "Ajouté"]);
    expect(r.undo({ list: "u" })).toMatchObject({ label: "Ajouté", done: 1 });
    expect([r.all("u"), r.get("t", "a")!.text]).toEqual([[], "Lisb"]);
    expect(r.undo({ list: "t", id: "z" })).toBeNull();
    expect(r.history({ list: "u" })).toEqual({ undo: [], redo: ["Ajouté"] });
    r.undo((x) => x.id === "a");
    expect(r.get("t", "a")!.text).toBe("Lis");
    r.undo();
    expect(r.get("t", "a")!.text).toBe("");
    r.redo({ list: "t", id: "a" });
    expect(r.get("t", "a")!.text).toBe("Lis");
    expect(r.redo({ list: "u" })).toMatchObject({ done: 1 });
    // Changed elsewhere since: said, and not offered to make again.
    r.put("t", { id: "x", n: 1 });
    r.put("t", { id: "x", n: 2 }, { history: false });
    const redo = r.history().redo.length;
    expect(r.undo()).toMatchObject({ done: 0, kept: 1 });
    expect(r.history().redo).toHaveLength(redo);
  });

  it("makes one step of a gesture of several writes, which read each other", async () => {
    const r = createRecords({ lists: ["t"], places: [memoryPlace({ t: [{ id: "a", n: 1 }, { id: "b", of: "a" }] })] });
    await r.ready;
    const made = r.together(() => {
      r.remove("t", "a");
      for (const x of r.all("t")) if (!r.get("t", x.of)) r.put("t", { id: x.id });
      r.put("t", { id: "b", seen: true });
      r.put("t", { id: "c" });
      r.remove("t", "c");
    }, { label: "Projet supprimé" });
    await made.saved;
    expect(r.all("t")).toEqual([{ id: "b", seen: true }]);
    expect(r.history().undo).toEqual(["Projet supprimé"]);
    expect(made.undo()).toMatchObject({ done: 2, records: [{ list: "t", id: "a" }, { list: "t", id: "b" }] });
    expect(r.get("t", "b")).toEqual({ id: "b", of: "a" });
    r.redo();
    expect(r.all("t")).toEqual([{ id: "b", seen: true }]);
    expect(() => r.together(() => { r.put("t", { id: "d" }); throw new Error("stop"); }, { label: "À moitié" })).toThrow("stop");
    expect(r.undo()).toMatchObject({ label: "À moitié" });
    expect(r.get("t", "d")).toBeNull();
    r.load({ format: "hubkit.records/v1", lists: { t: [{ id: "e" }] } }, { label: "Copie ajoutée" });
    expect(r.history().undo[0]).toBe("Copie ajoutée");
  });

  it("gives an id to a record without one, and refuses what a place could not keep, before writing anything", async () => {
    const r = createRecords({ lists: ["trips"], places: [], newId: () => "n1" });
    await r.ready;
    r.put("trips", { name: "x" });
    expect(r.get("trips", "n1")).toEqual({ id: "n1", name: "x" });
    expect(() => r.write([{ list: "trips", put: { id: "ok" } }, { list: "trips", put: { id: "a/b" } }])).toThrow(/id/);
    expect(r.get("trips", "ok")).toBeNull();
    expect(() => r.put("trips", { id: "big", text: "é".repeat(140_000) })).toThrow(/256 KiB/);
    expect(() => r.put("nope", { id: "a" })).toThrow(/no list/);
    expect(() => r.write([{ list: "trips" }])).toThrow(/a write is/);
    expect(() => createRecords({ lists: ["Bad Name"] })).toThrow(/list's name/);
    expect(isRecordId("..")).toBe(false);
    expect(isListName("trips_2")).toBe(true);
  });

  it("sends one write at a time for a record, and only the last of those typed meanwhile", async () => {
    const { place, writes } = heldPlace();
    const r = createRecords({ lists: ["t"], places: [place] });
    await r.ready;
    r.put("t", { id: "a", n: 1 });
    r.put("t", { id: "a", n: 2 });
    await settle();
    expect(writes.map((w) => w.doc.n)).toEqual([2]);
    r.put("t", { id: "a", n: 3 });
    const last = r.put("t", { id: "a", n: 4 });
    await settle();
    expect(writes).toHaveLength(1);
    expect(r.status()).toMatchObject({ state: "saving", saving: 1 });
    writes[0]!.ok();
    await settle();
    expect(writes.map((w) => w.doc.n)).toEqual([2, 4]);
    writes[1]!.ok();
    await last.saved;
    await settle();
    expect(r.status().state).toBe("saved");
    r.put("t", { id: "a", n: 4 });
    await settle();
    expect(writes).toHaveLength(2);
  });

  it("keeps a failed write on the screen until it is sent again or given up", async () => {
    const { place, writes } = heldPlace({ t: [{ id: "a", n: 1 }] });
    const r = createRecords({ lists: ["t"], places: [place] });
    await r.ready;
    const w = r.put("t", { id: "a", n: 2 });
    await settle();
    writes[0]!.fail(new Error("full"));
    await expect(w.saved).rejects.toThrow("full");
    expect(r.get("t", "a")!.n).toBe(2);
    expect(r.status()).toMatchObject({ state: "error", failed: 1, saving: 0 });
    r.retry();
    await settle();
    expect(writes).toHaveLength(2);
    writes[1]!.fail(new Error("full"));
    await settle();
    r.discard();
    expect(r.get("t", "a")!.n).toBe(1);
    expect(r.status().state).toBe("saved");
  });

  it("undoes only what nobody changed since", async () => {
    const r = createRecords({ lists: ["t"] });
    await r.ready;
    const both = r.write([{ list: "t", put: { id: "a" } }, { list: "t", put: { id: "b" } }]);
    r.put("t", { id: "b", mine: true });
    expect(both.undo().kept).toBe(1);
    expect(r.all("t")).toEqual([{ id: "b", mine: true }]);
  });

  it("tells once for several changes, and a drawing that throws stops nobody", async () => {
    const r = createRecords({ lists: ["t"] });
    await r.ready;
    await settle();
    const noise = vi.spyOn(console, "error").mockImplementation(() => undefined);
    r.subscribe(() => { throw new Error("drawing"); });
    const told = vi.fn();
    const stop = r.subscribe(told);
    expect(told).toHaveBeenCalledTimes(1);
    r.put("t", { id: "a" });
    r.put("t", { id: "b" });
    await Promise.resolve();
    expect(told).toHaveBeenCalledTimes(2);
    expect(noise).toHaveBeenCalled();
    await settle();
    stop();
    const n = told.mock.calls.length;
    r.put("t", { id: "c" });
    await settle();
    expect(told).toHaveBeenCalledTimes(n);
    r.close();
    expect(() => r.put("t", {})).toThrow(/closed/);
    noise.mockRestore();
  });

  it("carries the records from one place to another, and refuses a copy that is not one", async () => {
    const a = createRecords({ lists: ["t", "u"], places: [memoryPlace({ t: [{ id: "a", n: 1 }], u: [{ id: "x" }] })], now: () => new Date("2026-12-25T08:00:00Z") });
    await a.ready;
    const copy = JSON.parse(JSON.stringify(a.dump()));
    expect(copy).toEqual({ format: "hubkit.records/v1", at: "2026-12-25T08:00:00.000Z", lists: { t: [{ id: "a", n: 1 }], u: [{ id: "x" }] } });
    const b = createRecords({ lists: ["t", "u"], places: [memoryPlace({ t: [{ id: "a", n: 0 }, { id: "z" }] })] });
    await b.ready;
    const done = b.load(copy);
    expect(b.all("t")).toEqual([{ id: "a", n: 1 }, { id: "z" }]);
    done.undo();
    expect(b.all("t")).toEqual([{ id: "a", n: 0 }, { id: "z" }]);
    expect(b.all("u")).toEqual([]);
    for (const bad of [null, {}, { ...copy, format: "x" }, { ...copy, lists: { t: {} } }, { ...copy, lists: { t: [{}] } }, { ...copy, lists: { other: [{ id: "a" }] } }]) expect(() => b.load(bad)).toThrow(TypeError);
  });

  it("says when the first read is slow, and takes the first place this page has", async () => {
    vi.useFakeTimers();
    const never: Place = { ...memoryPlace(), name: "never", watch: () => () => undefined };
    const broken: Place = { ...memoryPlace(), open: async () => { throw new Error("no"); } };
    const absent: Place = { ...memoryPlace(), open: async () => false };
    const r = createRecords({ lists: ["t"], places: [absent, broken, never] });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(r.status()).toMatchObject({ state: "loading", slow: false, place: "never" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r.status()).toMatchObject({ state: "loading", slow: true });
    vi.useRealTimers();
  });
});

/** The artifact's database, on its contract: per-path documents, listeners, own writes echoed before they are confirmed. */
function fakeClaude({ user = "u1" as string | null, cached = false } = {}) {
  const docs = new Map<string, any>();
  const listeners = new Map<string, { next: (s: any) => void; error: (e: any) => void }>();
  const fails: any[] = [];
  const snap = (col: string, fromCache: boolean) => ({
    docs: [...docs].filter(([p]) => p.slice(0, p.lastIndexOf("/")) === col).map(([p, d]) => ({ id: p.slice(col.length + 1), data: () => Object.freeze({ ...d }) })),
    metadata: { fromCache },
  });
  const tell = (path: string) => { const col = path.slice(0, path.lastIndexOf("/")); listeners.get(col)?.next(snap(col, false)); };
  const db = {
    collection(path: string) {
      if (path.split("/").length % 2 === 0) throw new TypeError("a collection has an odd number of segments");
      return { onSnapshot(next: any, error: any) { listeners.set(path, { next, error }); queueMicrotask(() => next(snap(path, cached))); return () => void listeners.delete(path); } };
    },
    doc: (path: string) => {
      if (path.split("/").length % 2) throw new TypeError("a document has an even number of segments");
      const change = async (f: () => void) => { const e = fails.shift(); if (e) throw e; f(); tell(path); await Promise.resolve(); };
      return { set: (d: any) => change(() => docs.set(path, d)), delete: () => change(() => docs.delete(path)) };
    },
  };
  const claude = { use: async (name: string) => (name === "db" ? db : name === "user" ? { id: async () => user } : null) };
  return { claude, docs, listeners, fails, tell, confirm: (col: string) => listeners.get(col)!.next(snap(col, false)) };
}

describe("the artifact's database", () => {
  it("reads the lists, writes the records and follows the others", async () => {
    const f = fakeClaude();
    f.docs.set("trips/a", { name: "Lyon" });
    const r = createRecords({ lists: ["trips"], places: [artifactPlace({ claude: f.claude })] });
    await r.ready;
    expect(r.all("trips")).toEqual([{ id: "a", name: "Lyon" }]);
    await r.put("trips", { id: "b" }).saved;
    expect(f.docs.get("trips/b")).toEqual({ id: "b" });
    f.docs.set("trips/c", { name: "from elsewhere" });
    f.tell("trips/c");
    expect(r.all("trips").map((d) => d.id)).toEqual(["a", "b", "c"]);
    await r.remove("trips", "a").saved;
    expect(f.docs.has("trips/a")).toBe(false);
    r.close();
    expect(f.listeners.size).toBe(0);
  });

  it("shows a copy that may be old, but writes nothing before the database has answered", async () => {
    const f = fakeClaude({ cached: true });
    f.docs.set("t/a", { n: 1 });
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude })] });
    await settle();
    expect(r.all("t")).toHaveLength(1);
    expect(r.status().state).toBe("loading");
    expect(() => r.put("t", { id: "a", n: 2 })).toThrow(/ready/);
    f.confirm("t");
    await settle();
    expect(r.status().state).toBe("loading"); // the lists' current generation is not known yet
    f.confirm("records-now");
    await r.ready;
    expect(r.status().state).toBe("saved");
  });

  it("replaces everything at once: other pages see the old copy, then the new one, never a mix", async () => {
    const f = fakeClaude();
    for (const id of ["a", "b"]) f.docs.set(`t/${id}`, { v: "old" });
    f.docs.set("u/x", { v: "old" });
    const window = fakeWindow(), key = "hubkit:records-left";
    const open = () => createRecords({ lists: ["t", "u"], places: [artifactPlace({ claude: f.claude, window })] });
    const [mine, other] = [open(), open()];
    await Promise.all([mine.ready, other.ready]);
    expect(mine.canReplace()).toBe(true);
    const seen = new Set<string>();
    other.subscribe(() => seen.add([...other.all("t"), ...other.all("u")].map((d) => d.id + d.v).join()));
    const steps: number[] = [];
    mine.subscribe(() => { const p = mine.status().replacing; if (p) steps.push(p.done); });
    const copy = { format: "hubkit.records/v1", lists: { t: [{ id: "b", v: "new" }, { id: "c", v: "new" }], u: [] } };
    vi.useFakeTimers();
    const going = mine.replace(copy);
    expect(() => mine.put("t", { id: "z" })).toThrow(/replaced/);
    await vi.advanceTimersByTimeAsync(50);
    const back = await going;
    expect(steps.at(-1)).toBe(2);
    expect(mine.all("t").map((d) => d.id)).toEqual(["b", "c"]);
    expect([...f.docs.keys()].filter((k) => /^t\/g\w+\/records\/[bc]$/.test(k))).toHaveLength(2);
    expect([...seen].filter((s) => s !== "aold,bold,xold")).toEqual(["bnew,cnew"]);
    // The old lists go away afterwards, and nobody sees them empty themselves.
    await vi.advanceTimersByTimeAsync(11_000);
    expect(f.docs.has("t/a")).toBe(false);
    expect(other.all("t").map((d) => d.id)).toEqual(["b", "c"]);
    await other.put("t", { id: "d", v: "after" }).saved;
    await vi.advanceTimersByTimeAsync(10);
    expect(mine.get("t", "d")).toEqual({ id: "d", v: "after" });
    const undone = back();
    await vi.advanceTimersByTimeAsync(50);
    await undone;
    expect([...mine.all("t"), ...mine.all("u")].map((d) => d.id + d.v)).toEqual(["aold", "bold", "xold"]);
    vi.useRealTimers();
    // The page that put it back closed at once: the next one of this browser removes what is left.
    mine.close(); other.close();
    const g = f.docs.get("records-now/now").g;
    expect(f.docs.get("records-now/now")).toEqual({ id: "now", g });
    f.docs.set("t/gleft/records/z", {}); f.docs.set("t/gbusy/records/z", {});
    window.entries.set(key, JSON.stringify({ now: g, left: [{ g: "gleft", at: 0 }, { g, at: 0 }, { g: "gbusy", at: Date.now() }] }));
    vi.useFakeTimers();
    const later = open();
    await later.ready;
    await vi.advanceTimersByTimeAsync(11_000);
    vi.useRealTimers();
    expect(f.docs.has("t/gleft/records/z")).toBe(false);
    expect(f.docs.has("t/gbusy/records/z")).toBe(true); // another page may still be writing it
    expect(JSON.parse(window.entries.get(key)!).left.map((l: any) => l.g)).toEqual(["gbusy"]);
    expect(later.all("t")).toHaveLength(2);
    for (const r of [mine, other, later]) r.close();
  });

  it("erases nothing on the word of the shared record « now », which someone else may have written", async () => {
    vi.useFakeTimers();
    for (const now of [
      { g: "gnone", making: [{ g: "", at: 0 }, { g: "greal", at: 0 }] },
      { g: "../../t", making: [{ g: "", at: 0 }] },
      { g: "a/records/b/c", making: [{ g: "../x", at: 0 }] },
      { g: 7, making: "all" },
    ]) {
      const f = fakeClaude();
      f.docs.set("t/a", { v: "base" }); f.docs.set("t/greal/records/a", { v: "real" }); f.docs.set("records-now/now", now);
      const window = fakeWindow();
      // What this browser has left to remove belongs to another replacement than the one named.
      window.entries.set("hubkit:records-left", JSON.stringify({ now: "gmine", left: [{ g: "", at: 0 }] }));
      const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude, window })] });
      await vi.advanceTimersByTimeAsync(12_000);
      expect(r.all("t")).toEqual(now.g === "gnone" ? [] : [{ id: "a", v: "base" }]);
      // Even a replacement made from there removes only what it replaced.
      if (now.g === "gnone") {
        void r.replace({ format: "hubkit.records/v1", lists: { t: [{ id: "n" }] } });
        await vi.advanceTimersByTimeAsync(12_000);
        expect(r.all("t")).toEqual([{ id: "n" }]);
      }
      expect([f.docs.get("t/a"), f.docs.get("t/greal/records/a")]).toEqual([{ v: "base" }, { v: "real" }]);
      r.close();
    }
    vi.useRealTimers();
  });

  it("changes nothing when a replacement fails half way, and removes what it left", async () => {
    const f = fakeClaude();
    f.docs.set("t/a", { v: "old" });
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude })] });
    await r.ready;
    const db = await f.claude.use("db") as any;
    const doc = db.doc;
    db.doc = (p: string) => ({ ...doc(p), set: async (d: any) => { if (p.endsWith("/r7")) throw { code: "quota_exceeded" }; await doc(p).set(d); } });
    const copy = { format: "hubkit.records/v1", lists: { t: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}` })) } };
    await expect(r.replace(copy)).rejects.toMatchObject({ code: "quota_exceeded" });
    await settle();
    expect(r.all("t")).toEqual([{ id: "a", v: "old" }]);
    expect([...f.docs.keys()].sort()).toEqual(["t/a"]);
    await r.put("t", { id: "b" }).saved;
    expect(f.docs.has("t/b")).toBe(true);
    r.close();
  });

  it("never covers another person's write that came before its own answer", async () => {
    const f = fakeClaude();
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude })] });
    await r.ready;
    const w = r.put("t", { id: "a", who: "me" });
    await Promise.resolve();
    await Promise.resolve();
    f.docs.set("t/a", { who: "someone else, after" });
    f.tell("t/a");
    await w.saved;
    await settle();
    expect(r.get("t", "a")!.who).toBe("someone else, after");
  });

  it("shows what was written until the database tells it, even long after it took it, undo included", async () => {
    let next: any;
    const say = (n: number | null) => next({ docs: n === null ? [] : [{ id: "a", data: () => ({ n }) }], metadata: { fromCache: false } });
    const db = { collection: () => ({ onSnapshot: (f: any) => { next = f; queueMicrotask(() => say(1)); return () => undefined; } }), doc: () => ({ set: async () => undefined, delete: async () => undefined }) };
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: { use: async () => db } })] });
    await r.ready;
    const n = () => r.get("t", "a")?.n ?? null;
    const w = r.put("t", { id: "a", n: 2 });
    await w.saved;
    await settle();
    expect([n(), r.status().state]).toEqual([2, "saved"]);
    say(1); // a list told for another record, older than the write
    expect(n()).toBe(2);
    // Undone before the first write came back: that one, on its way, does not show again.
    const back = w.undo();
    expect(back.kept).toBe(0);
    await back.saved;
    say(2);
    expect(n()).toBe(1);
    say(1);
    expect(n()).toBe(1);
    await r.put("t", { id: "a", n: 3 }).saved;
    await settle();
    say(9); // someone else, after
    expect(n()).toBe(9);
    // Never told back: the database is believed in the end.
    vi.useFakeTimers();
    await r.remove("t", "a").saved;
    await vi.advanceTimersByTimeAsync(4000);
    expect(n()).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    vi.useRealTimers();
    expect(n()).toBe(9);
    r.close();
  });

  it("sends a large copy four records at a time", async () => {
    const f = fakeClaude();
    let now = 0, most = 0;
    const db = await f.claude.use("db") as any;
    const doc = db.doc;
    db.doc = (p: string) => ({ ...doc(p), set: async (d: any) => { most = Math.max(most, ++now); await settle(); await doc(p).set(d); now -= 1; } });
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude })] });
    await r.ready;
    await r.write(Array.from({ length: 30 }, (_, i) => ({ list: "t", put: { id: `r${i}` } }))).saved;
    expect(f.docs.size).toBe(30);
    expect(most).toBe(4);
    await settle();
    expect(r.status().state).toBe("saved");
  });

  it("keeps a person's lists under their own path, and never falls back on the shared ones", async () => {
    const f = fakeClaude();
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ own: true, claude: f.claude })] });
    await r.ready;
    await r.put("t", { id: "a" }).saved;
    expect([...f.docs.keys()]).toEqual(["data/users/u1/lists/t/a"]);
    const nobody = fakeClaude({ user: null });
    const s = createRecords({ lists: ["t"], places: [artifactPlace({ own: true, claude: nobody.claude })] });
    await s.ready;
    await s.put("t", { id: "a" }).saved;
    expect(s.status().place).toBe("memory");
    expect(nobody.docs.size).toBe(0);
  });

  it("tries again once when the platform is unavailable, not when it refuses", async () => {
    const f = fakeClaude();
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude })] });
    await r.ready;
    f.fails.push({ code: "unavailable" });
    await r.put("t", { id: "a" }).saved;
    expect(f.docs.has("t/a")).toBe(true);
    f.fails.push({ code: "quota_exceeded" });
    await expect(r.put("t", { id: "b" }).saved).rejects.toMatchObject({ code: "quota_exceeded" });
    expect(f.docs.has("t/b")).toBe(false);
  });

  it("says that the lists no longer follow, and follows again on retry", async () => {
    const f = fakeClaude();
    const r = createRecords({ lists: ["t"], places: [artifactPlace({ claude: f.claude })] });
    await r.ready;
    f.listeners.get("t")!.error({ code: "unavailable" });
    expect(r.status()).toMatchObject({ state: "error", failed: 0, error: { code: "unavailable" } });
    r.retry();
    await settle();
    expect(r.status().state).toBe("saved");
  });

  it("is absent from a page with no database, or none granted", async () => {
    expect(await artifactPlace({ claude: undefined }).open()).toBe(false);
    expect(await artifactPlace({ claude: { use: async () => null } }).open()).toBe(false);
  });
});

/** A browser's window, as the local and server places use it. */
function fakeWindow() {
  const target = new EventTarget();
  const entries = new Map<string, string>();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  return Object.assign(target, {
    entries,
    document: doc,
    location: { protocol: "http:" },
    localStorage: {
      get length() { return entries.size; },
      key: (i: number) => [...entries.keys()][i] ?? null,
      getItem: (k: string) => entries.get(k) ?? null,
      setItem: (k: string, v: string) => void entries.set(k, v),
      removeItem: (k: string) => void entries.delete(k),
    },
  });
}

describe("this browser", () => {
  it("keeps one entry per record, reads them back and follows another tab", async () => {
    const window = fakeWindow();
    window.entries.set("garden:records:t/bad", "{");
    window.entries.set("other:records:t/a", "{}");
    const r = createRecords({ lists: ["t"], places: [localPlace("garden", { window })] });
    await r.ready;
    await r.put("t", { id: "a", n: 1 }).saved;
    expect(window.entries.get("garden:records:t/a")).toBe('{"id":"a","n":1}');
    const again = createRecords({ lists: ["t"], places: [localPlace("garden", { window })] });
    await again.ready;
    expect(again.all("t")).toEqual([{ id: "a", n: 1 }]);
    window.entries.set("garden:records:t/b", '{"id":"b"}');
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "garden:records:t/b" }));
    expect(again.all("t")).toHaveLength(2);
    await again.remove("t", "a").saved;
    expect(window.entries.has("garden:records:t/a")).toBe(false);
    again.close();
  });

  it("replaces everything at once, and removes the old entries, a replacement after another included", async () => {
    vi.useFakeTimers();
    const window = fakeWindow();
    const r = createRecords({ lists: ["t"], places: [localPlace("garden", { window })] });
    await vi.advanceTimersByTimeAsync(1);
    await r.put("t", { id: "a" }).saved;
    for (const id of ["b", "c"]) {
      await r.replace({ format: "hubkit.records/v1", lists: { t: [{ id }] } });
      expect(r.all("t")).toEqual([{ id }]);
      await vi.advanceTimersByTimeAsync(5);
    }
    await vi.advanceTimersByTimeAsync(11_000);
    expect([...window.entries.values()].filter((v) => !v.includes('"id":"now"'))).toEqual(['{"id":"c"}']);
    vi.useRealTimers();
    r.close();
  });

  it("is not there in a frame without storage", async () => {
    const r = createRecords({ lists: ["t"], places: [localPlace("x", { window: { get localStorage() { throw new Error("sandboxed"); } } })] });
    await r.ready;
    expect(r.status().place).toBe("memory");
  });
});

/** An app's server and a page of it, the network between them under the test's hand. */
function app(options: Partial<RecordsOptions> = {}, engine: "sqlite" | "d1" = "sqlite") {
  const raw = new DatabaseSync(":memory:");
  raw.exec(RECORDS_MIGRATION);
  const routes = recordsRoutes({ db: engine === "d1" ? d1Db(fakeD1(raw)) : sqliteDb(raw), lists: ["t"], ...options });
  const net = { up: true, loseAnswer: false, posts: 0 };
  const fetch = (async (url: string, init: RequestInit) => {
    if (!net.up) throw new TypeError("offline");
    if (init.method === "POST") net.posts += 1;
    const res = await routes.request(url, { method: init.method ?? "GET", headers: init.headers as any, body: init.body as any });
    if (net.loseAnswer) { net.loseAnswer = false; throw new TypeError("cut"); }
    return res;
  }) as typeof globalThis.fetch;
  const device = () => ({ queue: memoryStore(), kept: memoryReads() });
  const page = (d = device()) => {
    const window = fakeWindow();
    const place = serverPlace("garden", { outbox: createOutbox({ send: jsonSender("/api/records", { fetch }), store: d.queue }), reads: createReads({ store: d.kept, fetch }), window, fetch });
    return { r: createRecords({ lists: ["t"], places: [place] }), window, place };
  };
  const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) => routes.request("/api/records", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { raw, routes, net, device, page, post };
}

describe("the app's server", () => {
  for (const engine of ["sqlite", "d1"] as const) {
    it(`keeps the records for the next page (${engine})`, async () => {
      const a = app({}, engine);
      const { r } = a.page();
      await r.ready;
      await r.write([{ list: "t", put: { id: "a", n: 1 } }, { list: "t", put: { id: "b" } }]).saved;
      await r.remove("t", "b").saved;
      const other = a.page();
      await other.r.ready;
      expect(other.r.all("t")).toEqual([{ id: "a", n: 1 }]);
      expect(other.r.status()).toMatchObject({ place: "server", keeps: true, state: "saved" });
      r.close();
      other.r.close();
    });
  }

  it("opens offline on what the server said last, writes there, and sends it once the network is back", async () => {
    const a = app();
    const d = a.device();
    const first = a.page(d);
    await first.r.ready;
    await first.r.put("t", { id: "a", n: 1 }).saved;
    first.window.dispatchEvent(new Event("online"));
    await settle();
    first.r.close();

    a.net.up = false;
    const second = a.page(d);
    await second.r.ready;
    expect(second.r.all("t")).toEqual([{ id: "a", n: 1 }]);
    await second.r.put("t", { id: "b" }).saved;
    second.r.close();
    // The page was closed: the write waits on the device, and the next page shows it.
    const third = a.page(d);
    await third.r.ready;
    expect(third.r.all("t").map((x) => x.id)).toEqual(["a", "b"]);
    expect(a.raw.prepare("SELECT id FROM records").all()).toHaveLength(1);
    a.net.up = true;
    third.window.dispatchEvent(new Event("online"));
    await settle();
    expect(a.raw.prepare("SELECT id FROM records").all()).toHaveLength(2);
    expect(await third.place.outbox.pending()).toEqual([]);
    third.r.close();
  });

  it("keeps on the device what the server took: a server that stops loses no write, on this page nor the next", async () => {
    const a = app();
    const d = a.device();
    const first = a.page(d);
    await first.r.ready;
    await first.r.put("t", { id: "a", name: "old", km: 1 }).saved;
    first.window.dispatchEvent(new Event("online"));
    await settle();
    await first.r.put("t", { ...first.r.get("t", "a")!, name: "new" }).saved;
    await first.r.put("t", { id: "gone" }).saved;
    await first.r.remove("t", "gone").saved;
    a.net.up = false;
    // The page that is open asks again, and shows what it wrote.
    first.window.dispatchEvent(new Event("online"));
    await settle();
    expect(first.r.all("t")).toEqual([{ id: "a", name: "new", km: 1 }]);
    first.r.close();
    // The next page too: its own change goes over the last one, not over the one before.
    const second = a.page(d);
    await second.r.ready;
    expect(second.r.all("t")).toEqual([{ id: "a", name: "new", km: 1 }]);
    await second.r.put("t", { ...second.r.get("t", "a")!, km: 2 }).saved;
    a.net.up = true;
    second.window.dispatchEvent(new Event("online"));
    await settle();
    expect(a.raw.prepare("SELECT doc FROM records").all().map((x: any) => JSON.parse(x.doc))).toEqual([{ id: "a", name: "new", km: 2 }]);
    second.r.close();
  });

  it("keeps on the device a write sent by a later page, when the server stops right after", async () => {
    const a = app();
    const d = a.device();
    const first = a.page(d);
    await first.r.ready;
    a.net.up = false;
    await first.r.put("t", { id: "a", n: 1 }).saved;
    first.r.close();
    a.net.up = true;
    // The status chip sends what waits; no list is read after it.
    await first.place.outbox.flush();
    a.net.up = false;
    const second = a.page(d);
    await second.r.ready;
    expect(second.r.all("t")).toEqual([{ id: "a", n: 1 }]);
    second.r.close();
  });

  /** A page of an app with a sign-in, its reads' store as slow as the test wants, and what each person had sent. */
  function signedInPage(storeSession: () => Promise<unknown> = async () => undefined) {
    const net = { up: true, who: "ann" as string | null, held: undefined as Promise<void> | undefined, refuse: false };
    const sent: { as: string | null; owner: unknown; record: unknown; n?: unknown }[] = [];
    const store = memoryReads();
    const outbox = createOutbox({
      owner: "ann",
      send: async (events) => {
        await net.held;
        if (!net.up) throw new TypeError("offline");
        sent.push(...events.map((e) => ({ as: net.who, owner: e.owner, record: e.record, ...((e.doc as any)?.n && { n: (e.doc as any).n }) })));
        return { results: events.map((e) => ({ id: e.id, status: net.refuse ? "refused" as const : "applied" as const })) };
      },
    });
    const held = { ...store, session: async () => { const now = await store.session(); await storeSession(); return now; } };
    const reads = createReads({ store: held, fetch: (async () => new Response(JSON.stringify({ lists: { t: [] } }), { headers: { "content-type": "application/json" } })) as typeof globalThis.fetch });
    return { net, sent, store, outbox, reads };
  }

  it("sends a write made just before a sign-out for its author, or keeps it for them", async () => {
    for (const up of [true, false]) {
      // (the browser's store answers in a later task, never at once)
      const a = signedInPage(settle);
      const window = fakeWindow();
      const r = createRecords({ lists: ["t"], places: [serverPlace("garden", { ...a, window })] });
      await r.ready;
      a.net.up = up;
      r.put("t", { id: "typed" });
      // The sign-out button's click is the page's next task.
      await new Promise((next) => setImmediate(next));
      const left = await a.outbox.signOut();
      const anns = [{ as: "ann", owner: "ann", record: "typed" }];
      expect({ sent: a.sent, kept: left.kept }).toEqual(up ? { sent: anns, kept: 0 } : { sent: [], kept: 1 });
      r.close();
      a.net.up = true;
      a.net.who = "ann";
      await a.outbox.setOwner("ann");
      await a.outbox.flush();
      expect(a.sent).toEqual(anns);
    }
  });

  it("never sends a write as the next person, however slow the browser's store is", async () => {
    let answer = () => {};
    const slow = new Promise<void>((ok) => { answer = ok; });
    const a = signedInPage(() => slow);
    const place = serverPlace("garden", { ...a, window: fakeWindow() });
    a.net.up = false;
    const writing = place.write({ list: "t", id: "anns", doc: { id: "anns" } });
    expect(await a.outbox.signOut()).toMatchObject({ sent: 0, kept: 1 });
    a.net.up = true;
    a.net.who = "ben";
    await a.reads.clear();
    await a.outbox.setOwner("ben");
    await a.store.put({ path: "/api/records", at: "2026-01-01T00:00:00.000Z", data: { lists: { t: [{ id: "bens" }] } } }, await a.store.session());
    answer();
    await writing;
    await settle();
    await a.outbox.flush();
    expect(a.sent).toEqual([]);
    expect(await a.outbox.status()).toMatchObject({ pending: 0, others: 1 });
    // Nor puts it in what they see offline.
    expect((await a.store.get("/api/records"))?.data).toEqual({ lists: { t: [{ id: "bens" }] } });
  });

  it("keeps the last of two quick writes of one record for its author, when they sign out while the first is on its way", async () => {
    for (const refuse of [false, true]) {
      const a = signedInPage(settle);
      const r = createRecords({ lists: ["t"], places: [serverPlace("garden", { ...a, window: fakeWindow() })] });
      await r.ready;
      let answer = () => {};
      a.net.held = new Promise<void>((ok) => { answer = ok; });
      a.net.refuse = refuse;
      r.put("t", { id: "x", n: 1 }).saved.catch(() => undefined);
      await settle();
      r.put("t", { id: "x", n: 2 }).saved.catch(() => undefined);
      await new Promise((next) => setImmediate(next));
      const leaving = a.outbox.signOut();
      answer();
      await leaving;
      a.net.refuse = false;
      a.net.who = "ben";
      await a.outbox.setOwner("ben");
      await settle();
      await a.outbox.flush();
      expect(await a.outbox.pending()).toEqual([]);
      a.net.who = "ann";
      await a.outbox.setOwner("ann");
      await a.outbox.flush();
      expect(a.sent.map((e) => [e.as, e.owner, e.n])).toEqual([["ann", "ann", 1], ["ann", "ann", 2]]);
      r.close();
    }
  });

  it("asks the server again after a refusal: what the write had covered may be refused too", async () => {
    const a = signedInPage();
    await a.store.put({ path: "/api/records", at: "2026-01-01T00:00:00.000Z", data: { lists: { t: [{ id: "x", n: 0 }] } } }, await a.store.session());
    const place = serverPlace("garden", { ...a, window: fakeWindow() });
    a.net.up = false;
    await place.write({ list: "t", id: "x", doc: { id: "x", n: 1 } });
    a.net.up = true;
    a.net.refuse = true;
    await expect(place.write({ list: "t", id: "x", doc: { id: "x", n: 2 } })).rejects.toMatchObject({ name: "RecordRefused" });
    await settle();
    // (this server has no record)
    expect((await a.store.get("/api/records"))?.data).toEqual({ lists: { t: [] } });
  });

  it("does not put a write in the next person's copy when its answer comes after they signed in", async () => {
    const a = signedInPage();
    const keepFor = async (id: string) => a.store.put({ path: "/api/records", at: "2026-01-01T00:00:00.000Z", data: { lists: { t: [{ id }] } } }, await a.store.session());
    await keepFor("anns");
    const place = serverPlace("garden", { ...a, window: fakeWindow() });
    let answer = () => {};
    a.net.held = new Promise<void>((ok) => { answer = ok; });
    const writing = place.write({ list: "t", id: "typed", doc: { id: "typed" } });
    await settle();
    await a.reads.clear();
    await keepFor("bens");
    answer();
    await writing;
    await settle();
    expect((await a.store.get("/api/records"))?.data).toEqual({ lists: { t: [{ id: "bens" }] } });
  });

  it("puts back in the kept copy what a refused write had covered, without the server, and never over a newer record", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const path = "/api/records";
    const cases = [
      { doc: { id: "x", n: 2 }, since: undefined, left: [{ id: "x", n: 1 }] },
      { doc: null, since: undefined, left: [{ id: "x", n: 1 }] },
      { doc: { id: "x", n: 2 }, since: { id: "x", n: 3 }, left: [{ id: "x", n: 3 }] },
    ];
    for (const { doc, since, left } of cases) {
      const a = signedInPage();
      await a.store.put({ path, at, data: { lists: { t: [{ id: "x", n: 1 }] } } }, await a.store.session());
      let answer = () => {};
      a.net.held = new Promise<void>((ok) => { answer = ok; });
      a.net.refuse = true;
      a.reads.get = async () => { throw new TypeError("offline"); };
      const writing = serverPlace("garden", { ...a, window: fakeWindow() }).write({ list: "t", id: "x", doc });
      await settle();
      expect((await a.store.get(path))?.data).toEqual({ lists: { t: doc ? [doc] : [] } });
      if (since) await a.store.put({ path, at, data: { lists: { t: [since] } } }, await a.store.session());
      answer();
      await expect(writing).rejects.toMatchObject({ name: "RecordRefused" });
      await settle();
      expect((await a.store.get(path))?.data).toEqual({ lists: { t: left } });
    }
  });

  it("does not put a copy brought in by one person in what the next one sees offline", async () => {
    const a = signedInPage();
    const kept = async (id: string) => a.store.put({ path: "/api/records", at: "2026-01-01T00:00:00.000Z", data: { lists: { t: [{ id }] } } }, await a.store.session());
    await kept("anns");
    let answer = () => {};
    const asked = new Promise<Response>((ok) => { answer = () => ok(new Response("{}")); });
    const place = serverPlace("garden", { ...a, window: fakeWindow(), fetch: (() => asked) as typeof globalThis.fetch });
    let after: unknown;
    const get = a.reads.get;
    // What is kept as the replacement ends, before the lists are asked again.
    a.reads.get = async (path) => { after = (await a.store.get(path))?.data; return get(path); };
    const replacing = place.replace!({ t: [{ id: "anns-copy" }] }, () => undefined);
    await settle();
    await a.reads.clear();
    await kept("bens");
    answer();
    await replacing;
    expect(after).toEqual({ lists: { t: [{ id: "bens" }] } });
  });

  for (const engine of ["sqlite", "d1"] as const) {
    it(`keeps what two devices changed in one record, a field apart (${engine})`, async () => {
      const a = app({}, engine);
      const stored = () => a.raw.prepare("SELECT doc FROM records").all().map((x: any) => JSON.parse(x.doc));
      const one = a.page().r;
      await one.ready;
      await one.put("t", { id: "a", name: "old", km: 1, note: "x" }).saved;
      const device = a.device();
      const two = a.page(device);
      await two.r.ready;
      await one.put("t", { id: "a", name: "new", km: 1 }).saved; // a field taken off too
      // The second one has not read it yet: its change goes beside, and it shows both at once.
      await two.r.put("t", { ...two.r.get("t", "a")!, km: 2 }).saved;
      expect(stored()).toEqual([{ id: "a", name: "new", km: 2 }]);
      expect(two.r.get("t", "a")).toEqual({ id: "a", name: "new", km: 2 });
      expect((await two.place.reads.last("/api/records"))!.data).toEqual({ lists: { t: [{ id: "a", name: "new", km: 2 }] } });
      // The same field: the last one that arrives.
      await one.put("t", { ...one.get("t", "a")!, name: "one", km: 5 }).saved;
      await two.r.put("t", { ...two.r.get("t", "a")!, name: "two" }).saved;
      expect(stored()).toEqual([{ id: "a", name: "two", km: 5 }]);
      // Several changes made offline, the page closed and opened in between, then one of the other device before they go.
      a.net.up = false;
      await two.r.put("t", { ...two.r.get("t", "a")!, color: "red" }).saved;
      two.r.close();
      const later = a.page(device);
      await later.r.ready;
      expect(later.r.get("t", "a")).toEqual({ id: "a", name: "two", km: 5, color: "red" });
      await later.r.put("t", { ...later.r.get("t", "a")!, wheels: [1, 2] }).saved;
      a.net.up = true;
      await one.put("t", { ...one.get("t", "a")!, km: 9 }).saved;
      later.window.dispatchEvent(new Event("online"));
      await settle();
      const all = { id: "a", name: "two", km: 9, color: "red", wheels: [1, 2] };
      expect(stored()).toEqual([all]);
      expect(later.r.get("t", "a")).toEqual(all);
      // Taken off by one, changed by the other: it comes back whole. The other way round, it goes.
      await one.remove("t", "a").saved;
      await later.r.put("t", { ...all, km: 10 }).saved;
      expect(stored()).toEqual([{ ...all, km: 10 }]);
      await one.put("t", { id: "b", n: 1 }).saved;
      later.window.dispatchEvent(new Event("online"));
      await settle();
      await later.r.put("t", { id: "b", n: 2 }).saved;
      await one.remove("t", "b").saved;
      expect(stored()).toEqual([{ ...all, km: 10 }]);
      one.close();
      later.r.close();
    });
  }

  it("puts only what a form changed since it opened, over what another device changed meanwhile", async () => {
    const a = app();
    const one = a.page();
    await one.r.ready;
    await one.r.put("t", { id: "a", name: "n", km: 1, note: "x" }).saved;
    const two = a.page();
    await two.r.ready;
    const opened = two.r.get("t", "a")!;
    await one.r.put("t", { ...one.r.get("t", "a")!, km: 9 }).saved;
    two.window.dispatchEvent(new Event("online")); // the page reads again under its open form
    await vi.waitFor(() => expect(two.r.get("t", "a")).toMatchObject({ km: 9 }));
    const typed = { id: "a", km: 1, name: "new" }; // its note taken off
    const made = two.r.put("t", typed, { from: opened, label: "Renamed" });
    await made.saved;
    expect(two.r.get("t", "a")).toEqual({ id: "a", name: "new", km: 9 });
    expect(JSON.parse((a.raw.prepare("SELECT doc FROM records").get() as any).doc)).toEqual({ id: "a", name: "new", km: 9 });
    expect(two.r.history().undo).toEqual(["Renamed"]);
    await made.undo().saved;
    expect(two.r.get("t", "a")).toEqual({ id: "a", name: "n", km: 9, note: "x" });
    // Nothing typed: nothing written. Removed meanwhile: it comes back whole. Another record's form: refused.
    two.r.put("t", opened, { from: opened });
    expect(two.r.history().undo).toEqual([]);
    await two.r.remove("t", "a").saved;
    await two.r.write([{ list: "t", put: { ...opened, name: "z" }, from: opened }]).saved;
    expect(two.r.get("t", "a")).toEqual({ ...opened, name: "z" });
    expect(() => two.r.put("t", { id: "b" }, { from: opened })).toThrow("from is the record a, not b");
    one.r.close();
    two.r.close();
  });

  it("carries over a merge what is typed while it goes, and what a refused write had changed", async () => {
    const a = app({ check: (_l, _id, doc) => (doc && doc.name === "" ? "un nom est nécessaire" : null) });
    const [one, two] = [a.page().r, a.page().r];
    await one.ready;
    await one.put("t", { id: "a", name: "n", km: 1, text: "" }).saved;
    await two.ready;
    const three = a.page().r;
    await three.ready;
    await one.put("t", { ...one.get("t", "a")!, km: 2 }).saved;
    const first = three.put("t", { ...three.get("t", "a")!, text: "b" });
    await Promise.resolve();
    const second = three.put("t", { ...three.get("t", "a")!, text: "bo" });
    await Promise.all([first.saved, second.saved]);
    expect(three.get("t", "a")).toEqual({ id: "a", name: "n", km: 2, text: "bo" });
    // Refused, then put right: the other field changed with it goes too.
    await expect(three.put("t", { ...three.get("t", "a")!, name: "", text: "kept" }).saved).rejects.toThrow("un nom");
    await one.put("t", { ...one.get("t", "a")!, km: 3 }).saved;
    await three.put("t", { ...three.get("t", "a")!, name: "ok" }).saved;
    expect(three.get("t", "a")).toEqual({ id: "a", name: "ok", km: 3, text: "kept" });
    // The same, in one batch sent after a time offline.
    const e = (id: string, doc: object, fields?: unknown) => ({ id, list: "t", record: "a", doc: { id: "a", ...doc }, ...(fields ? { fields } : {}) });
    const res = await (await a.post({ events: [e("1", { name: "", km: 7 }, ["name", "km"]), e("2", { name: "z", km: 7 }, ["name"])] })).json() as any;
    expect(res.results.map((r: any) => r.status)).toEqual(["refused", "applied"]);
    for (const bad of ["name", [1], {}]) expect(((await (await a.post({ events: [e("3", { name: "z" }, bad)] })).json()) as any).results[0]).toMatchObject({ status: "refused", why: "not the names of fields" });
    expect(res.results[1].doc).toEqual({ id: "a", name: "z", km: 7, text: "kept" });
    for (const r of [one, two, three]) r.close();
  });

  it("puts whole the record of a page of before, and reads again when a write comes in the middle of a merge", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(RECORDS_MIGRATION);
    const db = sqliteDb(raw);
    let times = 1;
    const routes = recordsRoutes({ lists: ["t"], db: { ...db, batch: async (w) => {
      if (times-- > 0) raw.prepare("UPDATE records SET doc = json_set(doc, '$.n', json_extract(doc, '$.n') + 1)").run();
      return db.batch(w);
    } } });
    const send = async (id: string, doc: object, fields?: string[]) => {
      const res = await routes.request("/api/records", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [{ id, list: "t", record: "a", doc: { id: "a", ...doc }, fields }] }) });
      return res.status === 200 ? ((await res.json()) as any).results[0] : res.status;
    };
    raw.prepare("INSERT INTO records VALUES ('local', 't', 'a', ?, '')").run('{"id":"a","n":1,"x":1}');
    expect(await send("1", { n: 1, x: 2 }, ["x"])).toEqual({ id: "1", status: "applied", doc: { id: "a", n: 2, x: 2 } });
    expect(await send("1", { n: 1, x: 2 }, ["x"])).toEqual({ id: "1", status: "duplicate" });
    // Another write each time: nothing is written, nor its event remembered, and the page sends it again.
    times = 99;
    expect(await send("2", { x: 3 }, ["x"])).toBe(500);
    times = 0;
    expect(await send("2", { x: 3 }, ["x"])).toMatchObject({ status: "applied", doc: { x: 3 } });
    expect(await send("3", { x: 4 })).toEqual({ id: "3", status: "applied" });
    expect(raw.prepare("SELECT doc FROM records").all()).toEqual([{ doc: '{"id":"a","x":4}' }]);
  });

  it("keeps on the device a newer field another tab read, under this page's own change and after its refusal", async () => {
    // The server stops as soon as it has refused: no read puts the copy right.
    const a: ReturnType<typeof app> = app({ check: (_l, _id, doc) => (doc && doc.bad ? ((a.net.up = false), "refusé") : null) });
    const d = a.device();
    const { r, place } = a.page(d);
    await r.ready;
    await r.put("t", { id: "a", n: 1, km: 1 }).saved;
    const copy = async () => (await place.reads.last("/api/records"))!.data;
    // What a tab of the same device reads after another device's change: this page does not show it yet.
    a.raw.prepare("UPDATE records SET doc = ?").run('{"id":"a","n":1,"km":9}');
    await place.reads.change("/api/records", () => ({ lists: { t: [{ id: "a", n: 1, km: 9 }] } }), await place.reads.session());
    a.net.up = false;
    await r.put("t", { ...r.get("t", "a")!, n: 2 }).saved;
    await settle();
    expect(await copy()).toEqual({ lists: { t: [{ id: "a", n: 2, km: 9 }] } });
    r.close();
    a.net.up = true;
    const next = a.page(d);
    await next.r.ready;
    await settle();
    await next.place.reads.change("/api/records", () => ({ lists: { t: [{ id: "a", n: 2, km: 12 }] } }), await next.place.reads.session());
    await expect(next.r.put("t", { ...next.r.get("t", "a")!, bad: 1 }).saved).rejects.toMatchObject({ why: "refusé" });
    await settle();
    expect(await copy()).toEqual({ lists: { t: [{ id: "a", n: 2, km: 12 }] } });
    next.r.close();
  });

  it("does not keep a record the server refused", async () => {
    const a = app({ check: (_l, _id, doc) => (doc && doc.bad ? "refusé" : null) });
    const d = a.device();
    const { r } = a.page(d);
    await r.ready;
    await r.put("t", { id: "a", n: 1 }).saved;
    await expect(r.put("t", { id: "a", bad: 1 }).saved).rejects.toMatchObject({ why: "refusé" });
    r.close();
    a.net.up = false;
    const next = a.page(d);
    await next.r.ready;
    expect(next.r.all("t")).toEqual([{ id: "a", n: 1 }]);
    next.r.close();
  });

  it("replaces everything in one go, or nothing, and shows it offline afterwards", async () => {
    const a = app({ check: (_l, _id, doc) => (doc && doc.bad ? "refusé" : null) });
    const d = a.device();
    const { r } = a.page(d);
    await r.ready;
    await r.put("t", { id: "a" }).saved;
    const copy = (docs: any[]) => ({ format: "hubkit.records/v1", lists: { t: docs } });
    await expect(r.replace(copy([{ id: "b" }, { id: "c", bad: 1 }]))).rejects.toMatchObject({ why: "t: refusé" });
    expect(r.all("t")).toEqual([{ id: "a" }]);
    const back = await r.replace(copy([{ id: "b" }]));
    expect(a.raw.prepare("SELECT id FROM records").all()).toEqual([{ id: "b" }]);
    r.close();
    a.net.up = false;
    const offline = a.page(d);
    await offline.r.ready;
    expect(offline.r.all("t")).toEqual([{ id: "b" }]);
    offline.r.close();
    a.net.up = true;
    await back();
    expect(a.raw.prepare("SELECT id FROM records").all()).toEqual([{ id: "a" }]);
    for (const lists of [null, { t: {} }, { t: [], x: [] }, { t: [null] }]) {
      const res = await a.routes.request("/api/records/replace", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lists }) });
      expect(res.status).toBe(400);
    }
    expect((await a.routes.request("/api/records/replace", { method: "POST", body: "{}" })).status).toBe(403);
    expect(a.raw.prepare("SELECT id FROM records").all()).toHaveLength(1);
  });

  it("applies once a write whose answer was lost", async () => {
    const a = app();
    const { r, window } = a.page();
    await r.ready;
    a.net.loseAnswer = true;
    await r.put("t", { id: "a", n: 1 }).saved;
    a.raw.prepare("UPDATE records SET doc = ? WHERE id = 'a'").run('{"id":"a","n":"changed elsewhere since"}');
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(r.get("t", "a")!.n).toBe("changed elsewhere since");
    r.close();
  });

  it("tells the person why a record is refused, and keeps the others", async () => {
    const a = app({ check: (_list, _id, doc) => (doc && !doc.name ? "un nom est nécessaire" : null) });
    const { r } = a.page();
    await r.ready;
    const bad = r.put("t", { id: "a" });
    const good = r.put("t", { id: "b", name: "ok" });
    await expect(bad.saved).rejects.toMatchObject({ name: "RecordRefused", why: "un nom est nécessaire" });
    await good.saved;
    expect(r.status()).toMatchObject({ state: "error", failed: 1 });
    r.discard();
    expect(r.all("t")).toEqual([{ id: "b", name: "ok" }]);
    r.close();
  });

  it("says that nothing is known when the first page ever opens offline, then opens when the server answers", async () => {
    const a = app();
    a.net.up = false;
    const { r, window } = a.page();
    await expect(r.ready).rejects.toMatchObject({ status: 0 });
    expect(r.status().state).toBe("error");
    a.net.up = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(r.status().state).toBe("saved");
    await r.put("t", { id: "a" }).saved;
    r.close();
  });

  it("does not ask the server while nobody looks, and is not there in an artifact or a file", async () => {
    const a = app();
    const { r, window } = a.page();
    await r.ready;
    a.net.up = false;
    window.document.visibilityState = "hidden";
    window.document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(r.status().state).toBe("saved");
    r.close();
    const deps = { outbox: createOutbox({ send: async () => ({ results: [] }) }), reads: createReads() };
    expect(await serverPlace("x", { ...deps, window: { location: { protocol: "https:" }, claude: { use() {} } } }).open()).toBe(false);
    expect(await serverPlace("x", { ...deps, window: { location: { protocol: "file:" } } }).open()).toBe(false);
  });

  it("keeps each owner's lists apart, and nobody's from everyone", async () => {
    const a = app({ ownerOf: (q) => q.headers.get("x-who") });
    const as = (who: string) => ({ "content-type": "application/json", "x-who": who });
    const event = { id: "e1", list: "t", record: "a", doc: { id: "a", of: "ana" } };
    expect((await a.post({ events: [event] }, as("ana"))).status).toBe(200);
    // The same event id from someone else is theirs, not a duplicate.
    expect(await (await a.post({ events: [{ ...event, doc: { id: "a", of: "bob" } }] }, as("bob"))).json()).toEqual({ results: [{ id: "e1", status: "applied" }] });
    expect(await (await a.routes.request("/api/records", { headers: as("ana") })).json()).toEqual({ lists: { t: [{ id: "a", of: "ana" }] } });
    expect((await a.routes.request("/api/records")).status).toBe(401);
    expect((await a.post({ events: [event] })).status).toBe(401);
  });

  it("refuses another site's write, a body that is not a batch, and each event that is not a record of the lists", async () => {
    const a = app();
    expect((await a.post({ events: [] }, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await a.post({ events: [] }, { "content-type": "text/plain" })).status).toBe(403);
    for (const bad of ["{", {}, { events: [{}] }, { events: [null] }]) expect((await a.post(bad)).status).toBe(400);
    const e = (id: string, more: object) => ({ id, list: "t", record: "a", doc: { id: "a" }, ...more });
    const res = (await (await a.post({ events: [
      e("1", { list: "other" }), e("2", { record: "a/b" }), e("3", { doc: { id: "z" } }), e("4", { doc: [] }), e("5", { doc: undefined }),
      e("6", { doc: { id: "a", x: "x".repeat(300_000) } }), e("7", {}), e("7", {}),
    ] })).json()) as { results: { status: string }[] };
    expect(res.results.map((x) => x.status)).toEqual(["refused", "refused", "refused", "refused", "refused", "refused", "applied", "duplicate"]);
    expect(() => recordsRoutes({ db: null as any, lists: ["Bad!"] })).toThrow(TypeError);
  });

  it("puts whole lists in the place of those that were there, all or none, and leaves the lists it does not name", async () => {
    for (const engine of ["sqlite", "d1"] as const) {
      const a = app({ lists: ["t", "u"] }, engine);
      const lists = async () => (await (await a.routes.request("/api/records")).json()) as unknown;
      const replace = (body: unknown, headers: Record<string, string> = {}) => a.routes.request("/api/records/replace", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      await a.post({ events: [{ id: "1", list: "t", record: "old", doc: { id: "old" } }, { id: "2", list: "u", record: "kept", doc: { id: "kept" } }] });
      expect(await (await replace({ lists: { t: [{ id: "b" }, { id: "a", n: 1 }] } })).json()).toEqual({ ok: true, records: 2 });
      const after = { lists: { t: [{ id: "a", n: 1 }, { id: "b" }], u: [{ id: "kept" }] } };
      expect(await lists()).toEqual(after);
      for (const bad of [null, {}, { lists: [] }, { lists: { other: [] } }, { lists: { t: {} } }, { lists: { t: [null] } }, { lists: { t: [], u: [{ id: "a/b" }] } }, { lists: { t: [{ id: "x" }, { id: "x" }] } }]) expect((await replace(bad)).status).toBe(400);
      expect((await replace({ lists: { t: [] } }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
      expect(await lists()).toEqual(after);
    }
  });

  it("answers duplicate when another request applied the event in between, and lets a real failure through", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(RECORDS_MIGRATION);
    const db = sqliteDb(raw);
    let race = true;
    const routes = recordsRoutes({ lists: ["t"], db: { ...db, first: async (sql: string, params: any) => (race ? ((race = false), raw.prepare("INSERT INTO record_events VALUES ('local', 'e', '2999')").run(), null) : db.first(sql, params)) as any } });
    const send = () => routes.request("/api/records", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [{ id: "e", list: "t", record: "a", doc: { id: "a" } }] }) });
    expect(await (await send()).json()).toEqual({ results: [{ id: "e", status: "duplicate" }] });
    raw.exec("DELETE FROM record_events; DROP TABLE records");
    expect((await send()).status).toBe(500);
    expect(raw.prepare("SELECT * FROM record_events").all()).toEqual([]);
  });

  it("forgets the events after 90 days, not before", async () => {
    let today = new Date("2026-01-01T00:00:00Z");
    const a = app({ now: () => today });
    const send = (id: string) => a.post({ events: [{ id, list: "t", record: id, doc: { id } }] });
    await send("e1");
    today = new Date("2026-03-01T00:00:00Z");
    await send("e2");
    today = new Date("2026-04-15T00:00:00Z");
    await send("e3");
    expect(a.raw.prepare("SELECT id FROM record_events ORDER BY id").all().map((x: any) => x.id)).toEqual(["e2", "e3"]);
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  createOutbox,
  indexedDbStore,
  jsonSender,
  memoryStore,
  OutboxSendError,
  type OutboxEvent,
  type OutboxResult,
} from "../src/client/outbox.js";

// A server that applies each id once, as the outbox's contract asks: a second send of an id is a duplicate.
function fakeServer(refuse: (e: OutboxEvent) => boolean = () => false) {
  const applied = new Map<string, OutboxEvent>();
  const calls: OutboxEvent[][] = [];
  const send = vi.fn(async (events: OutboxEvent[]) => {
    calls.push(events);
    const results: OutboxResult[] = events.map((e) => {
      if (refuse(e)) return { id: e.id, status: "refused" };
      if (applied.has(e.id)) return { id: e.id, status: "duplicate" };
      applied.set(e.id, e);
      return { id: e.id, status: "applied" };
    });
    return { results };
  });
  return { applied, calls, send };
}

let n = 0;
const ids = () => `ev-${++n}`;
const at = () => new Date("2026-12-07T10:00:00Z");

describe("outbox", () => {
  it("queues each event with a client id and the time, in order", async () => {
    const box = createOutbox({ send: fakeServer().send, newId: ids, now: at });
    const a = await box.add({ type: "water", plant: "p1" });
    const b = await box.add({ type: "note", id: "mine" });
    expect(a).toMatchObject({ type: "water", plant: "p1", at: "2026-12-07T10:00:00.000Z" });
    expect(a.id).toMatch(/^ev-/);
    expect(b.id).toBe("mine");
    expect((await box.pending()).map((e) => e.id)).toEqual([a.id, "mine"]);
  });

  it("sends the queue once and empties it", async () => {
    const server = fakeServer();
    const box = createOutbox({ send: server.send, newId: ids, now: at });
    await box.add({ type: "a" });
    await box.add({ type: "b" });
    const r = await box.flush();
    expect(r.sent.map((s) => s.status)).toEqual(["applied", "applied"]);
    expect(r.left).toBe(0);
    expect(await box.flush()).toEqual({ sent: [], refused: [], left: 0 });
    expect(server.calls).toHaveLength(1);
    expect(server.applied.size).toBe(2);
  });

  it("runs one flush at a time: two calls together send the queue once", async () => {
    const server = fakeServer();
    const box = createOutbox({ send: server.send, newId: ids, now: at });
    await box.add({ type: "a" });
    const [one, two] = await Promise.all([box.flush(), box.flush()]);
    expect(one).toBe(two);
    expect(server.calls).toHaveLength(1);
    await box.add({ type: "b" });
    await box.flush();
    expect(server.calls).toHaveLength(2);
    expect(server.calls[1]?.map((e) => e.type)).toEqual(["b"]);
  });

  it("keeps the queue when the send fails, and sends it on the next flush", async () => {
    const server = fakeServer();
    let offline = true;
    const send = vi.fn(async (events: OutboxEvent[]) => {
      if (offline) throw new OutboxSendError(0, "offline");
      return server.send(events);
    });
    const box = createOutbox({ send, newId: ids, now: at });
    await box.add({ type: "a" });
    await expect(box.flush()).rejects.toBeInstanceOf(OutboxSendError);
    expect(await box.pending()).toHaveLength(1);
    offline = false;
    expect((await box.flush()).left).toBe(0);
    expect(server.applied.size).toBe(1);
  });

  it("removes refused events (they would be refused again) and keeps the ones the server did not answer", async () => {
    const box = createOutbox({
      send: async (events) => ({ results: [{ id: events[0]!.id, status: "refused", error: "bad" }, { id: "stranger", status: "applied" }] }),
      newId: ids,
      now: at,
    });
    const first = await box.add({ type: "bad" });
    const second = await box.add({ type: "later" });
    const r = await box.flush();
    expect(r.refused.map((x) => x.id)).toEqual([first.id]);
    expect(r.sent.map((x) => x.id)).toEqual([first.id]);
    expect((await box.pending()).map((e) => e.id)).toEqual([second.id]);
    expect(r.left).toBe(1);
  });

  it("an event sent again after a lost answer is a duplicate on the server, applied once", async () => {
    const server = fakeServer();
    let loseAnswer = true;
    const send = async (events: OutboxEvent[]) => {
      const answer = await server.send(events);
      if (loseAnswer) {
        loseAnswer = false;
        throw new OutboxSendError(0, "the answer was lost");
      }
      return answer;
    };
    const box = createOutbox({ send, newId: ids, now: at });
    await box.add({ type: "a" });
    await expect(box.flush()).rejects.toThrow("lost");
    const r = await box.flush();
    expect(r.sent.map((s) => s.status)).toEqual(["duplicate"]);
    expect(server.applied.size).toBe(1);
  });

  it("flushes when the browser is back online, until stopped", async () => {
    const server = fakeServer();
    const box = createOutbox({ send: server.send, newId: ids, now: at });
    const target = new EventTarget();
    const stop = box.watch(target);
    await box.add({ type: "a" });
    target.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(server.calls).toHaveLength(1));
    stop();
    await box.add({ type: "b" });
    target.dispatchEvent(new Event("online"));
    await new Promise((r) => setTimeout(r, 10));
    expect(server.calls).toHaveLength(1);
  });

  it("watch reports a failed flush and keeps listening", async () => {
    const errors: unknown[] = [];
    const box = createOutbox({ send: async () => Promise.reject(new OutboxSendError(503, "down")), newId: ids, now: at });
    const target = new EventTarget();
    box.watch(target, (e) => errors.push(e));
    await box.add({ type: "a" });
    target.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect((errors[0] as OutboxSendError).status).toBe(503);
  });

  it("defaults: a memory store, crypto's UUIDs, the clock, the window's online event", async () => {
    const box = createOutbox({ send: fakeServer().send });
    const e = await box.add({ type: "a", at: "2026-01-01T00:00:00Z" });
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(e.at).toBe("2026-01-01T00:00:00Z");
    const plain = await box.add({ type: "b" });
    expect(Date.parse(plain.at)).not.toBeNaN();
    // Node has no window: the browser's global event target is played by one.
    const win = new EventTarget();
    vi.stubGlobal("addEventListener", win.addEventListener.bind(win));
    vi.stubGlobal("removeEventListener", win.removeEventListener.bind(win));
    try {
      const add = vi.spyOn(globalThis as unknown as EventTarget, "addEventListener");
      const stop = box.watch();
      expect(add).toHaveBeenCalledWith("online", expect.any(Function));
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// Whose writes (web-kit 0.13.0, ADR-2026-12-24-outbox-owner): on a shared device, a write waits for its author.
describe("outbox owners", () => {
  // A server that can be cut off: offline, a send fails with status 0 and the queue stays.
  function switchable() {
    const server = fakeServer();
    const state = { offline: false };
    const send = vi.fn(async (events: OutboxEvent[]) => {
      if (state.offline) throw new OutboxSendError(0, "offline");
      return server.send(events);
    });
    return { ...server, send, state };
  }
  const owners = (events: OutboxEvent[][]) => events.map((batch) => batch.map((e) => `${e.owner}:${e.type}`));

  it("an app with no sign-in: its events carry no owner, an owner field of its own is its own, and all of them go", async () => {
    const server = switchable();
    const box = createOutbox({ send: server.send, newId: ids, now: at });
    expect(box.owner()).toBeUndefined();
    const a = await box.add({ type: "a" });
    await box.add({ type: "b", owner: "the-list's-owner" });
    expect("owner" in a).toBe(false);
    await box.flush();
    expect(server.calls[0]?.map((e) => e.owner)).toEqual([undefined, "the-list's-owner"]);
    expect(await box.status()).toMatchObject({ pending: 0, others: 0, elsewhere: false });
  });

  it("each write carries its author; a sign-out offline keeps it for them, the next person never sends it, its author does", async () => {
    const server = switchable();
    const box = createOutbox({ send: server.send, store: memoryStore(), newId: ids, now: at, owner: null });
    expect(await box.setOwner("ana")).toMatchObject({ pending: 0, others: 0, elsewhere: false });
    server.state.offline = true;
    await box.add({ type: "a1" });
    await box.add({ type: "a2" });
    expect(await box.signOut()).toEqual({ sent: 0, refused: 0, kept: 2, dropped: 0 });
    expect(box.owner()).toBeNull();
    server.state.offline = false;

    await box.setOwner("bo");
    const b = await box.add({ type: "b1" });
    expect(b.owner).toBe("bo");
    expect(await box.status()).toMatchObject({ pending: 1, others: 2 });
    expect((await box.pending()).map((e) => e.type)).toEqual(["b1"]);
    expect((await box.flush()).left).toBe(0);
    expect(owners(server.calls)).toEqual([["bo:b1"]]);
    expect(await box.status()).toMatchObject({ pending: 0, others: 2 });
    expect(await box.signOut()).toEqual({ sent: 0, refused: 0, kept: 0, dropped: 0 });

    expect(await box.setOwner("ana")).toMatchObject({ pending: 2, others: 0 });
    await box.flush();
    expect(owners(server.calls)).toEqual([["bo:b1"], ["ana:a1", "ana:a2"]]);
  });

  it("a sign-out sends the leaver's writes while the server still knows them, or drops them and says how many, or keeps them", async () => {
    const server = fakeServer((e) => e.type === "bad");
    const box = createOutbox({ send: server.send, newId: ids, now: at, owner: "ana" });
    await box.add({ type: "a" });
    await box.add({ type: "bad" });
    expect(await box.signOut({ queued: "send" })).toEqual({ sent: 1, refused: 1, kept: 0, dropped: 0 });
    await box.setOwner("bo");
    await box.add({ type: "b1" });
    await box.add({ type: "b2" });
    expect(await box.signOut({ queued: "drop" })).toEqual({ sent: 0, refused: 0, kept: 0, dropped: 2 });
    await box.setOwner("cy");
    await box.add({ type: "c" });
    expect(await box.signOut({ queued: "keep" })).toEqual({ sent: 0, refused: 0, kept: 1, dropped: 0 });
    expect(server.calls).toHaveLength(1);
    expect(await box.status()).toMatchObject({ pending: 0, others: 1 });
    await expect(box.signOut({ queued: "later" as "keep" })).rejects.toThrow("send, keep, drop");
  });

  it("two tabs on one device: once the other signs someone else in, this one sends nothing, and its writes stay its author's", async () => {
    const server = switchable();
    const store = memoryStore();
    const one = createOutbox({ send: server.send, store, newId: ids, now: at, owner: null });
    const two = createOutbox({ send: server.send, store, newId: ids, now: at, owner: null });
    await one.setOwner("ana");
    await one.add({ type: "a1" });
    await two.setOwner("bo"); // the other tab: ana signed out there, bo signed in; the cookies are bo's now
    const seen: unknown[] = [];
    one.subscribe((s) => seen.push(s));
    await one.add({ type: "a2" }); // the page still on ana's screen
    expect(await one.flush()).toEqual({ sent: [], refused: [], left: 2 });
    expect(server.calls).toHaveLength(0);
    expect(await one.status()).toMatchObject({ pending: 2, others: 0, elsewhere: true });
    expect(seen.at(-1)).toMatchObject({ elsewhere: true });
    expect(await one.signOut()).toEqual({ sent: 0, refused: 0, kept: 2, dropped: 0 });
    await two.setOwner("bo");
    await two.add({ type: "b1" });
    await two.flush();
    expect(owners(server.calls)).toEqual([["bo:b1"]]);
    // The first tab is told again who is signed in: bo, then ana once she is back.
    expect(await one.setOwner("bo")).toMatchObject({ pending: 0, others: 2, elsewhere: false });
    await two.setOwner("ana");
    await two.flush();
    expect(owners(server.calls)).toEqual([["bo:b1"], ["ana:a1", "ana:a2"]]);
    expect(await one.status()).toMatchObject({ elsewhere: true });
  });

  it("what the device was told before this page never lets it send: a page that does not know yet sends nothing, not even nobody's", async () => {
    const server = switchable();
    const store = memoryStore();
    await store.add({ id: "old", at: "t", type: "from-an-older-page" }); // queued before owners: nobody's
    await store.setSignedIn?.("ana"); // a browser closed without a sign-out
    const box = createOutbox({ send: server.send, store, newId: ids, now: at, owner: null });
    expect(await box.flush()).toEqual({ sent: [], refused: [], left: 1 });
    expect(await box.status()).toMatchObject({ pending: 1, elsewhere: true });
    await box.setOwner("bo");
    expect(await box.status()).toMatchObject({ pending: 0, others: 1, elsewhere: false });
    await box.flush();
    expect(server.calls).toHaveLength(0);
    await box.setOwner(null); // the server says nobody is signed in
    await box.flush();
    expect(owners(server.calls)).toEqual([["undefined:from-an-older-page"]]);
  });

  it("refuses an owner that is no person's id, and an event that brings its own owner", async () => {
    expect(() => createOutbox({ send: fakeServer().send, owner: "" })).toThrow(TypeError);
    const box = createOutbox({ send: fakeServer().send, owner: "ana" });
    await expect(box.setOwner(42 as unknown as string)).rejects.toThrow("a person's id");
    await expect(box.add({ type: "a", owner: "bo" })).rejects.toThrow("owner is the outbox's field");
    expect(await box.pending()).toEqual([]);
    const later = createOutbox({ send: fakeServer().send });
    await later.setOwner("ana"); // an app that learns of its sign-in late: from then on, owners
    await expect(later.add({ type: "a", owner: "bo" })).rejects.toThrow("owner is the outbox's field");
  });

  it("a sign-out or a sign-in waits for the flush that runs, so that flush is the leaver's alone", async () => {
    const server = fakeServer();
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => (release = r));
    const send = vi.fn(async (events: OutboxEvent[]) => {
      await gate;
      return server.send(events);
    });
    const box = createOutbox({ send, newId: ids, now: at, owner: "ana" });
    await box.add({ type: "a" });
    const flushing = box.flush();
    const out = box.signOut({ queued: "keep" });
    await new Promise((r) => setTimeout(r, 5));
    expect(box.owner()).toBe("ana");
    release();
    await flushing;
    expect(await out).toEqual({ sent: 0, refused: 0, kept: 0, dropped: 0 });
    expect(owners(server.calls)).toEqual([["ana:a"]]);
  });

  it("a store that cannot say who is signed in, or fails to, stops nothing and refuses nothing", async () => {
    const server = fakeServer();
    const plain = memoryStore();
    const bare = { all: plain.all, add: plain.add, remove: plain.remove };
    const box = createOutbox({ send: server.send, store: bare, newId: ids, now: at, owner: "ana" });
    await box.add({ type: "a" });
    expect((await box.flush()).left).toBe(0);
    const failing = { ...memoryStore(), signedIn: async () => Promise.reject(new Error("storage off")), setSignedIn: async () => Promise.reject(new Error("full")) };
    const other = createOutbox({ send: server.send, store: failing, newId: ids, now: at, owner: null });
    await other.setOwner("bo");
    await other.add({ type: "b" });
    expect((await other.flush()).left).toBe(0);
    expect(owners(server.calls)).toEqual([["ana:a"], ["bo:b"]]);
  });
});

// The outbox's state (web-kit 0.9.0, ADR-084): what the kit's status chip shows.
describe("outbox status", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("tells the state at once, read from the store (an earlier page's events counted)", async () => {
    const store = memoryStore();
    await store.add({ id: "old", at: "2026-12-07T09:00:00Z" });
    const box = createOutbox({ send: fakeServer().send, store, newId: ids, now: at });
    expect(await box.status()).toEqual({ pending: 1, flushing: false, error: null, refused: 0, flushed: null, others: 0, elsewhere: false });
    const seen: unknown[] = [];
    box.subscribe((s) => seen.push(s));
    await settle();
    expect(seen).toEqual([{ pending: 1, flushing: false, error: null, refused: 0, flushed: null, others: 0, elsewhere: false }]);
  });

  it("tells each event queued, a flush that starts and one that reaches the server", async () => {
    const box = createOutbox({ send: fakeServer((e) => e.type === "bad").send, newId: ids, now: at });
    const seen: Array<{ pending: number; flushing: boolean; refused: number; flushed: string | null }> = [];
    box.subscribe((s) => seen.push(s));
    await settle();
    await box.add({ type: "water" });
    await box.add({ type: "bad" });
    await box.flush();
    expect(seen.map((s) => [s.pending, s.flushing, s.refused, s.flushed])).toEqual([
      [0, false, 0, null],
      [1, false, 0, null],
      [2, false, 0, null],
      [2, true, 0, null],
      [0, false, 1, "2026-12-07T10:00:00.000Z"],
    ]);
  });

  it("tells a failed flush with its status (0: no answer), kept until a flush reaches the server", async () => {
    let fail: Error | null = new OutboxSendError(0, "offline: the server did not answer");
    const send = vi.fn(async (events: OutboxEvent[]) => {
      if (fail) throw fail;
      return { results: events.map((e) => ({ id: e.id, status: "applied" as const })) };
    });
    const box = createOutbox({ send, newId: ids, now: at });
    const seen: Array<{ error: { status: number; message: string } | null; pending: number }> = [];
    box.subscribe((s) => seen.push(s));
    await box.add({ type: "water" });
    await expect(box.flush()).rejects.toThrow("offline");
    expect(seen.at(-1)).toMatchObject({ pending: 1, flushing: false, error: { status: 0, message: "offline: the server did not answer" } });
    fail = new OutboxSendError(503, "the server answered 503");
    await expect(box.flush()).rejects.toThrow("503");
    expect(seen.at(-1)?.error).toEqual({ status: 503, message: "the server answered 503" });
    fail = Object.assign(new TypeError("boom"), {});
    await expect(box.flush()).rejects.toThrow("boom");
    expect(seen.at(-1)?.error).toEqual({ status: 0, message: "boom" });
    fail = null;
    await box.flush();
    expect(seen.at(-1)).toMatchObject({ pending: 0, error: null, flushed: "2026-12-07T10:00:00.000Z" });
  });

  it("a sender that throws a non-error still tells a failure", async () => {
    const box = createOutbox({ send: async () => Promise.reject("down"), newId: ids, now: at });
    const seen: Array<{ error: unknown }> = [];
    box.subscribe((s) => seen.push(s));
    await box.add({ type: "water" });
    await expect(box.flush()).rejects.toBe("down");
    expect(seen.at(-1)?.error).toEqual({ status: 0, message: "down" });
  });

  it("an empty queue's flush changes nothing; a listener that throws stops neither the queue nor the others", async () => {
    const box = createOutbox({ send: fakeServer().send, newId: ids, now: at });
    const seen: unknown[] = [];
    box.subscribe(() => {
      throw new Error("the listener's own bug");
    });
    box.subscribe((s) => seen.push(s));
    await settle();
    await box.flush();
    expect(seen).toHaveLength(1);
    await box.add({ type: "water" });
    await box.flush();
    expect(seen).toHaveLength(4);
  });

  it("stops telling once unsubscribed, even before the first state", async () => {
    const box = createOutbox({ send: fakeServer().send, newId: ids, now: at });
    const seen: unknown[] = [];
    const stop = box.subscribe((s) => seen.push(s));
    stop();
    await settle();
    await box.add({ type: "water" });
    expect(seen).toEqual([]);
  });

  it("a store that fails its first read leaves the listener waiting for the next change", async () => {
    const store = memoryStore();
    const all = store.all;
    let broken = true;
    store.all = async () => {
      if (broken) throw new Error("IndexedDB refused");
      return all();
    };
    const box = createOutbox({ send: fakeServer().send, store, newId: ids, now: at });
    const seen: Array<{ pending: number }> = [];
    box.subscribe((s) => seen.push(s));
    await settle();
    expect(seen).toEqual([]);
    broken = false;
    await box.add({ type: "water" });
    expect(seen.map((s) => s.pending)).toEqual([1]);
  });
});

describe("jsonSender", () => {
  const events: OutboxEvent[] = [{ id: "e1", at: "2026-12-07T10:00:00Z", type: "a" }];

  it("POSTs { events } as JSON and answers { results }", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ results: [{ id: "e1", status: "applied" }] }));
    const out = await jsonSender("/api/events", { fetch })(events);
    expect(out.results).toEqual([{ id: "e1", status: "applied" }]);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/events");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" } });
    expect(JSON.parse(String(init?.body))).toEqual({ events });
  });

  it("throws a status 0 when the network fails, the server's status when it fails", async () => {
    const down = jsonSender("/api/events", { fetch: async () => Promise.reject(new TypeError("failed to fetch")) });
    await expect(down(events)).rejects.toMatchObject({ status: 0 });
    const broken = jsonSender("/api/events", { fetch: async () => new Response("no", { status: 502 }) });
    await expect(broken(events)).rejects.toMatchObject({ status: 502 });
    const odd = jsonSender("/api/events", { fetch: async () => Response.json({ ok: true }) });
    await expect(odd(events)).rejects.toThrow("no results");
  });

  it("takes the global fetch by default", () => {
    expect(typeof jsonSender("/api/events")).toBe("function");
  });
});

// A small IndexedDB: open with an upgrade, one store with out-of-line autoIncrement keys, add, getAll, getAllKeys,
// delete; each request answers on a later task, as a browser's does.
function fakeIndexedDB() {
  const dbs = new Map<string, { names: Set<string>; rows: Map<number, unknown>; next: number }>();
  const request = <T>(produce: () => T) => {
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    setTimeout(() => {
      try {
        req.result = produce();
        req.onsuccess?.();
      } catch (e) {
        req.error = e;
        req.onerror?.();
      }
    });
    return req;
  };
  const factory = {
    open(name: string) {
      const fresh = !dbs.has(name);
      if (fresh) dbs.set(name, { names: new Set(), rows: new Map(), next: 1 });
      const data = dbs.get(name)!;
      const db = {
        objectStoreNames: { contains: (n: string) => data.names.has(n) },
        createObjectStore: (n: string) => data.names.add(n),
        transaction: (n: string) => {
          if (!data.names.has(n)) throw new Error(`no store ${n}`);
          return {
            objectStore: () => ({
              add: (v: unknown) => request(() => { data.rows.set(data.next, structuredClone(v)); return data.next++; }),
              getAll: () => request(() => [...data.rows.values()].map((v) => structuredClone(v))),
              getAllKeys: () => request(() => [...data.rows.keys()]),
              delete: (k: number) => request(() => { data.rows.delete(k); }),
            }),
          };
        },
      };
      const req: { result: typeof db; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = { result: db };
      setTimeout(() => {
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  return { factory: factory as unknown as IDBFactory, dbs };
}

describe("indexedDbStore", () => {
  it("keeps the queue in IndexedDB, in order, and removes by client id", async () => {
    const { factory, dbs } = fakeIndexedDB();
    const store = indexedDbStore("garden-outbox", { indexedDB: factory });
    const box = createOutbox({ send: fakeServer((e) => e.type === "bad").send, store, newId: ids, now: at });
    const a = await box.add({ type: "a" });
    const bad = await box.add({ type: "bad" });
    expect((await store.all()).map((e) => e.id)).toEqual([a.id, bad.id]);
    expect(dbs.get("garden-outbox")?.names.has("events")).toBe(true);
    const r = await box.flush();
    expect(r.refused.map((x) => x.id)).toEqual([bad.id]);
    expect(await store.all()).toEqual([]);
  });

  it("opens the database once, and again after a reload finds the queue", async () => {
    const { factory } = fakeIndexedDB();
    const open = vi.spyOn(factory, "open");
    const first = indexedDbStore("o", { indexedDB: factory });
    await first.add({ id: "x", at: "t" });
    await first.add({ id: "y", at: "t" });
    expect(open).toHaveBeenCalledTimes(1);
    const reloaded = indexedDbStore("o", { indexedDB: factory });
    expect((await reloaded.all()).map((e) => e.id)).toEqual(["x", "y"]);
    await reloaded.remove(["x"]);
    expect((await first.all()).map((e) => e.id)).toEqual(["y"]);
  });

  it("answers a failed request as a rejection", async () => {
    const failing = {
      open() {
        const req: { error: Error; onerror?: () => void; onsuccess?: () => void } = { error: new Error("blocked") };
        setTimeout(() => req.onerror?.());
        return req;
      },
    } as unknown as IDBFactory;
    await expect(indexedDbStore("o", { indexedDB: failing }).all()).rejects.toThrow("blocked");
  });

  it("keeps who is signed in under <name>:signed-in in localStorage, which every tab of the origin reads", async () => {
    const { factory, dbs } = fakeIndexedDB();
    const items = new Map<string, string>();
    const localStorage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
    const tab = indexedDbStore("garden-outbox", { indexedDB: factory, localStorage });
    const other = indexedDbStore("garden-outbox", { indexedDB: factory, localStorage });
    expect(await tab.signedIn?.()).toBeUndefined();
    const box = createOutbox({ send: fakeServer().send, store: tab, newId: ids, now: at, owner: null });
    await box.setOwner("ana");
    expect(items.get("garden-outbox:signed-in")).toBe('"ana"');
    expect(await other.signedIn?.()).toBe("ana");
    await box.signOut();
    expect(await other.signedIn?.()).toBeNull();
    expect(dbs.get("garden-outbox")?.names).toEqual(new Set(["events"])); // the database's version 1, unchanged
    items.set("garden-outbox:signed-in", "{not json");
    expect(await tab.signedIn?.()).toBeUndefined();
    items.set("garden-outbox:signed-in", "42");
    expect(await tab.signedIn?.()).toBeUndefined();
  });

  it("without localStorage (Node, a sandboxed frame) keeps no one and throws nothing", async () => {
    const { factory } = fakeIndexedDB();
    const store = indexedDbStore("o", { indexedDB: factory });
    const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: undefined });
      await store.setSignedIn?.("ana");
      expect(await store.signedIn?.()).toBeUndefined();
      // A browser whose storage is off throws when the page reads localStorage.
      Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("SecurityError"); } });
      await store.setSignedIn?.("ana");
      expect(await store.signedIn?.()).toBeUndefined();
    } finally {
      if (before) Object.defineProperty(globalThis, "localStorage", before);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("takes the browser's IndexedDB by default", () => {
    expect(typeof indexedDbStore("o").all).toBe("function");
  });
});

describe("memoryStore", () => {
  it("adds, lists a copy, removes by id", async () => {
    const s = memoryStore();
    await s.add({ id: "a", at: "t" });
    await s.add({ id: "b", at: "t" });
    const list = await s.all();
    list.pop();
    expect((await s.all()).map((e) => e.id)).toEqual(["a", "b"]);
    await s.remove(["a", "zz"]);
    expect((await s.all()).map((e) => e.id)).toEqual(["b"]);
  });
});

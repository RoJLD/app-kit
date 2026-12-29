import { describe, expect, it, vi } from "vitest";
import { ageText, createReads, indexedDbReads, keepable, memoryReads, ReadError, type ReadStore } from "../src/client/reads.js";

const json = (data: unknown, init: ResponseInit = {}) => Response.json(data, init);
const marked = (cacheControl: string) => ({ headers: { "cache-control": cacheControl } });

/** A server whose next answers are given one by one; « down »: it does not answer. */
function server(...answers: (Response | "down")[]) {
  const asked: { path: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (path: string, init: RequestInit = {}) => {
    asked.push({ path, init });
    const next = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (next === "down") throw new TypeError("fetch failed");
    return next.clone();
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, asked, next: (...more: (Response | "down")[]) => { answers.splice(0, answers.length, ...more); } };
}

/** A server that answers when the test says so: `answers[n]` ends the nth request, with an answer or by failing. */
function slowServer() {
  const answers: ((r: Response | "down") => void)[] = [];
  const fetch = () => new Promise<Response>((ok, no) => answers.push((r) => (r === "down" ? no(new TypeError("fetch failed")) : ok(r))));
  return { fetch: fetch as unknown as typeof globalThis.fetch, answers, asked: (n: number) => vi.waitFor(() => expect(answers).toHaveLength(n)) };
}

const clock = () => {
  const at = { now: Date.parse("2026-12-23T10:00:00Z") };
  return { at, now: () => new Date(at.now) };
};

const setup = (...answers: (Response | "down")[]) => {
  const s = server(...answers);
  const c = clock();
  const store = memoryReads();
  return { ...s, ...c, store, reads: createReads({ store, fetch: s.fetch, now: c.now }) };
};

const slowSetup = (store: ReadStore = memoryReads()) => {
  const s = slowServer();
  return { ...s, store, reads: createReads({ store, fetch: s.fetch }) };
};

describe("reads", () => {
  it("gives the server's answer, and the last one with its age once the server is off", async () => {
    const s = setup(json({ plants: 3 }));
    expect(await s.reads.last("/api/plants")).toBeNull();
    expect(await s.reads.get("/api/plants")).toEqual({ data: { plants: 3 }, at: "2026-12-23T10:00:00.000Z", stale: false, error: null });
    s.next("down");
    s.at.now += 5 * 60_000;
    expect(await s.reads.get("/api/plants")).toEqual({ data: { plants: 3 }, at: "2026-12-23T10:00:00.000Z", stale: true, error: { status: 0, message: "offline: the server did not answer" } });
    expect(await s.reads.last("/api/plants")).toEqual({ data: { plants: 3 }, at: "2026-12-23T10:00:00.000Z", stale: true, error: null });
  });

  it("asks with the app's cookies and past the browser's own cache, so that the age is true, and gives up after a time", async () => {
    const s = setup(json(1));
    await s.reads.get("/api/a?b=1");
    expect(s.asked[0]).toMatchObject({ path: "/api/a?b=1", init: { credentials: "same-origin", cache: "no-store", redirect: "manual", headers: { accept: "application/json" } } });
    expect(s.asked[0]!.init.signal).toBeInstanceOf(AbortSignal);
    const slow = createReads({ timeoutMs: 5, fetch: ((_p: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)))) as typeof globalThis.fetch });
    await expect(slow.get("/api/a")).rejects.toMatchObject({ name: "ReadError", status: 0 });
  });

  it("throws when the server fails and nothing was kept", async () => {
    const s = setup("down", json({ error: "no" }, { status: 503 }));
    await expect(s.reads.get("/api/a")).rejects.toThrow(ReadError);
    await expect(s.reads.get("/api/a")).rejects.toMatchObject({ status: 503, message: "the server answered 503" });
  });

  it("never keeps an error, and gives the last good answer under it", async () => {
    const s = setup(json("good"));
    await s.reads.get("/api/a");
    for (const status of [500, 502, 503, 429]) {
      s.next(json({ error: "busy" }, { status }));
      expect(await s.reads.get("/api/a")).toMatchObject({ data: "good", stale: true, error: { status } });
    }
    s.next(new Response("<html>a proxy's page</html>", { status: 200 }));
    expect(await s.reads.get("/api/a")).toMatchObject({ data: "good", stale: true, error: { status: 200, message: "the server's answer is not JSON" } });
    expect((await s.store.get("/api/a"))!.data).toBe("good");
  });

  it("says « no answer » of an answer cut half way, not « not JSON »", async () => {
    const cut = new ReadableStream({ pull: (c) => { c.enqueue(new TextEncoder().encode('{"plants":')); c.error(new TypeError("terminated")); } }, { highWaterMark: 0 });
    const reads = createReads({ fetch: (async () => new Response(cut)) as unknown as typeof globalThis.fetch });
    await expect(reads.get("/api/a")).rejects.toMatchObject({ status: 0, message: "offline: the server did not answer" });
  });

  it("keeps no answer marked private or no-store, and drops the copy kept before it was", async () => {
    for (const mark of ["private", "no-store", "max-age=60, Private", 'private="set-cookie"', "public, NO-STORE"]) {
      const s = setup(json("before"));
      await s.reads.get("/api/health-record");
      s.next(json("secret", marked(mark)));
      expect(await s.reads.get("/api/health-record")).toMatchObject({ data: "secret", stale: false });
      expect([mark, await s.store.get("/api/health-record")]).toEqual([mark, undefined]);
      s.next("down");
      await expect(s.reads.get("/api/health-record")).rejects.toMatchObject({ status: 0 });
    }
    expect(keepable(json(1))).toBe(true);
    expect(keepable(json(1, marked("no-cache")))).toBe(true);
    expect(keepable(json(1, { status: 404 }))).toBe(false);
  });

  it("forgets everything when the session ended, and one path when it is refused or gone", async () => {
    const s = setup(json("a"));
    await s.reads.get("/api/a");
    await s.reads.get("/api/b");
    for (const status of [403, 404, 410]) {
      s.next(json("b"));
      await s.reads.get("/api/b");
      s.next(json({}, { status }));
      await expect(s.reads.get("/api/b")).rejects.toMatchObject({ status });
      expect(await s.reads.last("/api/b")).toBeNull();
    }
    s.next(json({}, { status: 400 }));
    await expect(s.reads.get("/api/a")).rejects.toMatchObject({ status: 400 });
    expect(await s.reads.last("/api/a")).not.toBeNull();
    s.next(json({}, { status: 401 }));
    await expect(s.reads.get("/api/b")).rejects.toMatchObject({ status: 401 });
    expect(await s.reads.last("/api/a")).toBeNull();
  });

  it("takes a redirect for a session that ended: the sign-in page's answer is never the path's data", async () => {
    const hidden: Response = { type: "opaqueredirect", status: 0, ok: false, clone: () => hidden } as unknown as Response;
    for (const redirect of [new Response(null, { status: 302, headers: { location: "/sign-in" } }), hidden]) {
      const s = setup(json("plants"));
      await s.reads.get("/api/plants");
      s.next(redirect);
      await expect(s.reads.get("/api/plants")).rejects.toMatchObject({ status: 302 });
      expect(await s.reads.last("/api/plants")).toBeNull();
    }
  });

  it("gives and keeps nothing after clear() of a read that began before it", async () => {
    const s = slowSetup();
    const pending = s.reads.get("/api/a");
    await s.asked(1);
    await s.reads.clear();
    s.answers[0]!(json("the last person's"));
    await expect(pending).rejects.toMatchObject({ name: "ReadError", status: 0, message: "clear() was called before the answer" });
    expect(await s.store.get("/api/a")).toBeUndefined();
  });

  it("does not let an old 401 empty what the next person read", async () => {
    const s = slowSetup();
    const old = s.reads.get("/api/a");
    await s.asked(1);
    await s.reads.clear();
    const next = s.reads.get("/api/b");
    await s.asked(2);
    s.answers[1]!(json("the next person's"));
    await next;
    s.answers[0]!(json({}, { status: 401 }));
    await expect(old).rejects.toThrow(ReadError);
    expect((await s.store.get("/api/b"))!.data).toBe("the next person's");
  });

  it("keeps nothing of the reads that ran when another was answered 401", async () => {
    const s = slowSetup();
    const [running, refused] = [s.reads.get("/api/a"), s.reads.get("/api/b")];
    await s.asked(2);
    s.answers[1]!(json({}, { status: 401 }));
    await expect(refused).rejects.toMatchObject({ status: 401 });
    s.answers[0]!(json("the refused person's"));
    expect(await running).toMatchObject({ data: "the refused person's" });
    expect(await s.store.get("/api/a")).toBeUndefined();
  });

  it("keeps nothing of a read that ran in another tab when this one signed out", async () => {
    const store = memoryReads();
    const [one, two] = [slowSetup(store), createReads({ store })];
    const pending = one.reads.get("/api/a");
    await one.asked(1);
    await two.clear();
    one.answers[0]!(json("the last person's"));
    await pending;
    expect(await two.last("/api/a")).toBeNull();
  });

  it("gives to a read overtaken by a later one what the server said to that one", async () => {
    const s = slowSetup();
    for (const slow of [json("old"), json({}, { status: 404 }), "down" as const]) {
      const n = s.answers.length;
      const [first, second] = [s.reads.get("/api/a"), s.reads.get("/api/a")];
      await s.asked(n + 2);
      s.answers[n + 1]!(json("new"));
      await second;
      s.answers[n]!(slow);
      expect(await first).toMatchObject({ data: "new", stale: false });
      expect((await s.store.get("/api/a"))!.data).toBe("new");
    }
  });

  it("does not put back, with a slow answer, what the server refused since", async () => {
    for (const status of [403, 404, 410]) {
      const s = slowSetup();
      const [first, second] = [s.reads.get("/api/a"), s.reads.get("/api/a")];
      await s.asked(2);
      s.answers[1]!(json({}, { status }));
      await expect(second).rejects.toMatchObject({ status });
      s.answers[0]!(json("before the refusal"));
      await expect(first).rejects.toMatchObject({ status });
      expect(await s.store.get("/api/a")).toBeUndefined();
    }
  });

  it("does not put back, with a slow answer, what a later one marked private", async () => {
    const s = slowSetup();
    const [first, second] = [s.reads.get("/api/a"), s.reads.get("/api/a")];
    await s.asked(2);
    s.answers[1]!(json("private since", marked("private")));
    await second;
    s.answers[0]!(json("before the mark"));
    await first;
    expect(await s.store.get("/api/a")).toBeUndefined();
  });

  it("gives an answer that comes after a later request failed: a failure is not the server's word", async () => {
    const s = slowSetup();
    const [first, second] = [s.reads.get("/api/a"), s.reads.get("/api/a")];
    await s.asked(2);
    s.answers[1]!("down");
    await expect(second).rejects.toMatchObject({ status: 0 });
    s.answers[0]!(json("late, but true"));
    expect(await first).toMatchObject({ data: "late, but true", stale: false });
    expect((await s.store.get("/api/a"))!.data).toBe("late, but true");
  });

  it("reads on when the store fails: a full disk, a private window", async () => {
    const broken = () => Promise.reject(new Error("QuotaExceededError"));
    const store: ReadStore = { session: broken, get: broken, put: broken, remove: broken, clear: broken };
    const s = server(json("fresh"), "down", json({}, { status: 401 }));
    const reads = createReads({ store, fetch: s.fetch });
    expect(await reads.get("/api/a")).toMatchObject({ data: "fresh", stale: false });
    await expect(reads.get("/api/a")).rejects.toMatchObject({ status: 0 });
    await expect(reads.get("/api/a")).rejects.toMatchObject({ status: 401 });
    expect(await reads.last("/api/a")).toBeNull();
  });

  it("reads on when the store never answers", async () => {
    const stuck = () => new Promise<never>(() => undefined);
    const store: ReadStore = { session: stuck, get: stuck, put: stuck, remove: stuck, clear: stuck };
    const reads = createReads({ store, fetch: server(json("fresh")).fetch, storeMs: 5 });
    expect(await reads.last("/api/a")).toBeNull();
    expect(await reads.get("/api/a")).toMatchObject({ data: "fresh", stale: false });
    await expect(reads.clear()).rejects.toThrow("the browser's store does not answer");
  });

  it("says that clear() failed, and gives nothing kept until one succeeds", async () => {
    const s = setup(json("the last person's"));
    await s.reads.get("/api/a");
    const works = s.store.clear;
    s.store.clear = () => Promise.reject(new Error("the disk is full"));
    await expect(s.reads.clear()).rejects.toThrow("the disk is full");
    expect(await s.reads.last("/api/a")).toBeNull();
    s.next("down");
    await expect(s.reads.get("/api/a")).rejects.toMatchObject({ status: 0 });
    s.store.clear = works;
    await s.reads.clear();
    s.next(json("the next person's"), "down");
    await s.reads.get("/api/a");
    expect(await s.reads.get("/api/a")).toMatchObject({ data: "the next person's", stale: true });
  });

  it("gives nothing kept while clear() runs", async () => {
    const s = setup(json("the last person's"));
    await s.reads.get("/api/a");
    const before = s.reads.last("/api/a");
    const clearing = s.reads.clear();
    expect([await before, await s.reads.last("/api/a")]).toEqual([null, null]);
    await clearing;
  });

  it("holds a change of the page, also over an answer asked before it, but not in the next person's data", async () => {
    const s = slowSetup();
    const add = (n: number) => (data: any) => ({ all: [...data.all, n] });
    const session = await s.reads.session();
    await s.reads.change("/api/a", add(0), session); // nothing is kept yet
    expect(await s.reads.last("/api/a")).toBeNull();
    const first = s.reads.get("/api/a");
    await s.asked(1);
    s.answers[0]!(json({ all: [1] }));
    await first;
    const before = s.reads.get("/api/a");
    await s.asked(2);
    await s.reads.change("/api/a", add(2), session);
    s.answers[1]!(json({ all: [1] }));
    expect((await before).data).toEqual({ all: [1] });
    expect((await s.reads.last("/api/a"))!.data).toEqual({ all: [1, 2] });
    const after = s.reads.get("/api/a");
    await s.asked(3);
    s.answers[2]!(json({ all: [3] }));
    await after;
    expect((await s.reads.last("/api/a"))!.data).toEqual({ all: [3] });
    await s.reads.clear();
    const next = s.reads.get("/api/a");
    await s.asked(4);
    s.answers[3]!(json({ all: ["theirs"] }));
    await next;
    await s.reads.change("/api/a", add(4), session);
    expect((await s.reads.last("/api/a"))!.data).toEqual({ all: ["theirs"] });
  });

  it("changes what is kept in a store of the app's own, without a change", async () => {
    const { change: _, ...store } = memoryReads();
    const reads = createReads({ store, fetch: server(json(1)).fetch });
    await reads.get("/api/a");
    await reads.change("/api/a", (n) => n + 1, await reads.session());
    expect(await reads.last("/api/a")).toMatchObject({ data: 2 });
  });

  it("reads this app's own paths alone", async () => {
    const s = setup(json(1));
    for (const bad of ["https://elsewhere.example/a", "//elsewhere.example/a", "api/a", "", "/\\elsewhere.example", "/\t/elsewhere.example/a", "/\n/elsewhere.example/a"]) {
      await expect(s.reads.get(bad)).rejects.toThrow("a path of this app");
      await expect(s.reads.last(bad)).rejects.toThrow("a path of this app");
    }
    expect(s.asked).toEqual([]);
  });

  it("works with nothing given but the browser's own", () => {
    expect(typeof createReads().get).toBe("function");
  });
});

describe("indexedDbReads", () => {
  const kept = (path: string, data: unknown) => ({ path, at: "2026-12-23T11:00:00.000Z", data });
  const setupDb = () => {
    const idb = fakeIndexedDB();
    return { idb, open: () => indexedDbReads("garden-reads", { indexedDB: idb.factory }) };
  };

  it("keeps the last answer of each path across a reload, and forgets one or all", async () => {
    const { idb, open } = setupDb();
    const store = open();
    const session = await store.session();
    await store.put({ path: "/api/a", at: "2026-12-23T10:00:00.000Z", data: { n: 1 } }, session);
    await store.put(kept("/api/a", { n: 2 }), session);
    await store.put(kept("/api/b", null), session);
    const later = open();
    expect(await later.session()).toBe(session);
    expect(await later.get("/api/a")).toEqual(kept("/api/a", { n: 2 }));
    expect(await later.get("/api/none")).toBeUndefined();
    await later.remove("/api/a");
    expect(await later.get("/api/a")).toBeUndefined();
    expect(await later.get("/api/b")).toMatchObject({ data: null });
    await later.clear();
    expect(await store.get("/api/b")).toBeUndefined();
    expect([...idb.dbs.keys()]).toEqual(["garden-reads"]);
  });

  it("keeps nothing for a session that another tab ended, even in the same instant", async () => {
    const { open } = setupDb();
    const [one, two] = [open(), open()];
    const session = await one.session();
    await two.session();
    await Promise.all([two.clear(), one.put(kept("/api/a", "the last person's"), session)]);
    expect(await two.get("/api/a")).toBeUndefined();
    await one.put(kept("/api/a", "the next person's"), await one.session());
    expect(await two.get("/api/a")).toMatchObject({ data: "the next person's" });
  });

  it("changes what is kept in one go for two tabs, and nothing of a session that ended", async () => {
    const { open } = setupDb();
    const [one, two] = [open(), open()];
    const session = await one.session();
    await one.put(kept("/api/a", ["x"]), session);
    const add = (v: string) => (data: any) => [...data, v];
    await Promise.all([one.change!("/api/a", add("one"), session), two.change!("/api/a", add("two"), session)]);
    expect([...(await one.get("/api/a"))!.data as string[]].sort()).toEqual(["one", "two", "x"]);
    await one.change!("/api/none", add("z"), session);
    expect(await one.get("/api/none")).toBeUndefined();
    await two.clear();
    await two.put(kept("/api/a", ["theirs"]), await two.session());
    await one.change!("/api/a", add("late"), session);
    expect((await two.get("/api/a"))!.data).toEqual(["theirs"]);
  });

  it("lets another tab delete the database, and keeps nothing there for a session of before", async () => {
    const { idb, open } = setupDb();
    const [one, two] = [open(), open()];
    const session = await one.session();
    await two.session();
    await idb.deleteDatabase("garden-reads");
    await one.put(kept("/api/a", "the last person's"), session);
    expect(await two.get("/api/a")).toBeUndefined();
    await one.put(kept("/api/a", "the next person's"), await one.session());
    expect(await two.get("/api/a")).toMatchObject({ data: "the next person's" });
  });

  it("opens the database again once the browser closed it: a clear() then empties it for good", async () => {
    const { idb, open } = setupDb();
    const [one, two] = [open(), open()];
    await one.session();
    await two.put(kept("/api/a", "the last person's"), await two.session());
    idb.loseOldest();
    await one.clear();
    expect(await two.get("/api/a")).toBeUndefined();
  });

  it("says that a clear or a put was undone, and leaves the store as it was", async () => {
    const { idb, open } = setupDb();
    const store = open();
    const session = await store.session();
    await store.put(kept("/api/a", 1), session);
    idb.disk.full = true;
    await expect(store.clear()).rejects.toThrow("QuotaExceededError");
    await expect(store.put(kept("/api/b", 1), session)).rejects.toThrow("QuotaExceededError");
    idb.disk.full = false;
    expect([await store.session(), await store.get("/api/a"), await store.get("/api/b")]).toEqual([session, kept("/api/a", 1), undefined]);
  });

  it("opens again after an opening that failed", async () => {
    const { idb } = setupDb();
    let broken = true;
    const flaky = { open: (name: string, v: number) => (broken ? idb.refuse() : idb.factory.open(name, v)) } as unknown as IDBFactory;
    const store = indexedDbReads("garden-reads", { indexedDB: flaky });
    await expect(store.get("/api/a")).rejects.toThrow("refused");
    broken = false;
    expect(await store.get("/api/a")).toBeUndefined();
  });

  it("keeps nothing where the browser has no IndexedDB: the read goes on, and clear() says it", async () => {
    const reads = createReads({ store: indexedDbReads("garden-reads", { indexedDB: undefined as unknown as IDBFactory }), fetch: server(json(1)).fetch });
    expect(await reads.get("/api/a")).toMatchObject({ data: 1 });
    expect(await reads.last("/api/a")).toBeNull();
    await expect(reads.clear()).rejects.toThrow();
  });
});

describe("ageText", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const age = (ms: number, locale?: string) => ageText(new Date(now.getTime() - ms).toISOString(), { now, ...(locale ? { locale } : {}) });

  it("says it in the largest unit that fits, in French by default", () => {
    expect([age(20_000), age(5 * 60_000), age(59 * 60_000), age(3 * 3_600_000), age(47 * 3_600_000), age(40 * 86_400_000)]).toEqual(["il y a 20 secondes", "il y a 5 minutes", "il y a 59 minutes", "il y a 3 heures", "il y a 1 jour", "il y a 40 jours"]);
    expect(age(5 * 60_000, "en")).toBe("5 minutes ago");
  });

  it("is never in the future, and says nothing of an age it cannot know: a clock set back, a date it cannot read", () => {
    expect(age(-60_000)).toBe("il y a 1 seconde");
    expect(age(-61_000)).toBe("");
    expect(ageText("not a date", { now })).toBe("");
  });
});

// A small IndexedDB, as far as reads.js asks: one store keyed by `path`; transactions one after the other, each written
// whole or undone (`disk.full`), over once nothing more is asked of it; a deletion that waits for the open connections to
// close, and holds the openings after it; `loseOldest` closes a connection as the browser does.
function fakeIndexedDB() {
  type Row = Record<string, unknown>;
  type Request = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };
  type Connection = { closed: boolean; onversionchange?: () => void; onclose?: () => void };
  const dbs = new Map<string, Map<string, Row>>();
  const connections: Connection[] = [];
  const disk = { full: false };
  const task = () => new Promise<void>((r) => setTimeout(r));
  let writing = Promise.resolve();
  let opening = Promise.resolve();

  const transaction = (name: string) => {
    const asked: (() => void)[] = [];
    let error: Error | null = null;
    const rows = () => dbs.get(name)!;
    const request = (produce: () => unknown) => {
      const req: Request = {};
      asked.push(() => {
        try {
          req.result = produce();
          req.onsuccess?.();
        } catch (e) {
          req.error = error = e as Error;
          req.onerror?.();
        }
      });
      return req;
    };
    const store = {
      get: (k: string) => request(() => structuredClone(rows().get(k))),
      put: (v: Row) => request(() => {
        if (disk.full) throw new Error("QuotaExceededError");
        rows().set(String(v["path"]), structuredClone(v));
      }),
      delete: (k: string) => request(() => void rows().delete(k)),
      clear: () => request(() => rows().clear()),
    };
    const tx: { error: Error | null; oncomplete?: () => void; onabort?: () => void; objectStore: () => typeof store } = { error: null, objectStore: () => store };
    writing = writing.then(async () => {
      await task();
      const before = new Map(rows());
      while (asked.length && !error) {
        asked.shift()!();
        await task();
      }
      if (error) dbs.set(name, before);
      tx.error = error;
      if (error) tx.onabort?.();
      else tx.oncomplete?.();
    });
    return tx;
  };

  const factory = {
    open(name: string) {
      const req: Request = {};
      opening = opening.then(async () => {
        await task();
        const connection: Connection = { closed: false };
        req.result = Object.assign(connection, {
          objectStoreNames: { contains: () => dbs.has(name) },
          createObjectStore: (n: string, o: { keyPath: string }) => {
            expect([n, o.keyPath]).toEqual(["reads", "path"]);
            dbs.set(name, new Map());
            return { put: (v: Row) => void dbs.get(name)!.set(String(v["path"]), v) };
          },
          transaction: () => {
            if (connection.closed) throw new Error("InvalidStateError");
            return transaction(name);
          },
          close: () => { connection.closed = true; },
        });
        connections.push(connection);
        if (!dbs.has(name)) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  return {
    factory: factory as unknown as IDBFactory, dbs, disk,
    refuse: () => {
      const req: Request = { error: new Error("refused") };
      setTimeout(() => req.onerror?.());
      return req;
    },
    deleteDatabase: (name: string) => (opening = opening.then(async () => {
      for (const c of connections) if (!c.closed) c.onversionchange?.();
      while (connections.some((c) => !c.closed)) await task();
      await writing;
      dbs.delete(name);
    })),
    loseOldest: () => {
      const first = connections.find((c) => !c.closed)!;
      first.closed = true;
      first.onclose?.();
    },
  };
}

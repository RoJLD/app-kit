import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { ACCESS_MIGRATION, callerOf, createAccess, type Caller, type RefusalCode } from "../src/access/index.ts";
import { familyOf, familyRoutes } from "../src/access/family.ts";
import { randomToken, sha256 } from "../src/accounts/index.ts";
import { d1Db } from "../src/store/db.ts";
import { openSqlite, sqliteDb } from "../src/store/sqlite-node.ts";
import { fakeD1 } from "../src/testing.ts";

const DAY = 86_400_000;

function setup() {
  const raw = openSqlite(":memory:");
  raw.exec(ACCESS_MIGRATION);
  const db = sqliteDb(raw);
  const clock = { at: Date.UTC(2026, 11, 25, 10) };
  return { raw, db, clock, access: createAccess({ db, now: () => new Date(clock.at) }) };
}
const refused = (code: RefusalCode) => expect.objectContaining({ name: "AccessRefused", code });

/** A troupe: Alice organises it, Zoé comes by her link. */
async function troupe() {
  const s = setup();
  const alice = await s.access.found("t1", { userId: "u-alice", name: "Alice" });
  const zoe = await s.access.add("t1", { name: "Zoé" });
  return { ...s, alice, zoe };
}

describe("a space's members", () => {
  it("starts with one organiser, whom nobody can replace by founding it again", async () => {
    const { access, alice } = await troupe();
    expect(alice).toMatchObject({ role: "organiser", userId: "u-alice", heldBy: null });
    await expect(access.found("t1", { userId: "u-eve", name: "Eve" })).rejects.toEqual(refused("taken"));
    expect((await access.members("t1")).map((m) => m.name)).toEqual(["Alice", "Zoé"]);
  });

  it("gives its first organiser to a space that has members and none yet", async () => {
    const { access } = setup();
    await access.add("t1", { name: "Zoé" });
    expect(await access.found("t1", { userId: "u-alice", name: "Alice" })).toMatchObject({ role: "organiser" });
    await expect(access.found("t1", { userId: "u-eve", name: "Eve" })).rejects.toEqual(refused("taken"));
  });

  it("holds a role per space and nothing between spaces", async () => {
    const { access } = await troupe();
    await access.found("t2", { userId: "u-bob", name: "Bob", id: "m-bob" });
    await access.add("t2", { name: "Alice", userId: "u-alice" });
    expect((await access.spacesOf("u-alice")).map((m) => [m.space, m.role])).toEqual([["t1", "organiser"], ["t2", "member"]]);
    expect(await access.of("t1", "u-bob")).toBeNull();
    expect(await access.of("t1", null)).toBeNull();
    for (const act of [access.setRole("t1", "m-bob", "member"), access.remove("t1", "m-bob"), access.rename("t1", "m-bob", "x"), access.drawPersonal("t1", "m-bob"), access.add("t1", { name: "x", heldBy: "m-bob" })]) {
      await expect(act).rejects.toEqual(refused("unknown"));
    }
    expect(await access.of("t2", "u-bob")).toMatchObject({ role: "organiser", name: "Bob" });
  });

  it("takes several organisers, each with an account, and keeps the last one", async () => {
    const { access, alice, zoe } = await troupe();
    await expect(access.setRole("t1", zoe.id, "organiser")).rejects.toEqual(refused("no-account"));
    await expect(access.add("t1", { name: "Max", role: "organiser" })).rejects.toEqual(refused("no-account"));
    await expect(access.setRole("t1", alice.id, "member")).rejects.toEqual(refused("last-organiser"));
    await expect(access.remove("t1", alice.id)).rejects.toEqual(refused("last-organiser"));
    const max = await access.add("t1", { name: "Max", userId: "u-max" });
    await access.setRole("t1", max.id, "organiser");
    // Both leave at once: one of them stays.
    const both = await Promise.allSettled([access.remove("t1", alice.id), access.remove("t1", max.id)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await access.members("t1")).filter((m) => m.role === "organiser")).toHaveLength(1);
  });

  it("has a person once, and lets an organiser step down when another stays", async () => {
    const { access, alice } = await troupe();
    await expect(access.add("t1", { name: "Alice", userId: "u-alice" })).rejects.toEqual(refused("already-member"));
    await access.add("t1", { name: "Max", userId: "u-max", role: "organiser" });
    await access.setRole("t1", alice.id, "member");
    await access.setRole("t1", alice.id, "member"); // already one: nothing refused
    await access.rename("t1", alice.id, "Alice B.");
    expect(await access.of("t1", "u-alice")).toMatchObject({ role: "member", name: "Alice B." });
  });

  it("ends whole, in the app's own batch", async () => {
    const { access, db, zoe } = await troupe();
    const { token } = await access.drawPersonal("t1", zoe.id);
    await db.batch(access.endWrites("t1"));
    expect(await access.members("t1")).toEqual([]);
    expect(await access.open(token)).toBeNull();
  });
});

describe("links", () => {
  it("a personal one stands for its member, whose token is nowhere in the store", async () => {
    const { access, alice, zoe, db } = await troupe();
    const { token, link } = await access.drawPersonal("t1", zoe.id, { by: alice.id, label: "téléphone" });
    expect(await access.open(token)).toEqual({ via: "link", space: "t1", role: "member", member: zoe.id, own: true, link: link.id });
    const row = (await db.first<Record<string, unknown>>("SELECT * FROM links"))!;
    expect(row.token_hash).toBe(await sha256(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(await access.links("t1"))).not.toContain(String(row.token_hash));
    expect(await access.links("t1")).toMatchObject([{ kind: "personal", memberId: zoe.id, label: "téléphone", createdBy: alice.id }]);
  });

  it("an organiser's own link is a member's, no more", async () => {
    const { access, alice } = await troupe();
    const { token } = await access.drawPersonal("t1", alice.id);
    expect(await access.open(token)).toMatchObject({ role: "member", own: true });
  });

  it("a sharing one opens one named thing, as a guest", async () => {
    const { access } = await troupe();
    const { token, link } = await access.drawSharing("t1", "callsheet:42");
    expect(await access.open(token)).toEqual({ via: "link", space: "t1", role: "guest", opens: "callsheet:42", link: link.id });
    await expect(access.drawSharing("t1", "")).rejects.toThrow("one named thing");
  });

  it("ends after thirty days, at the organiser's date, or never when they say so", async () => {
    const { access, zoe, clock } = await troupe();
    const month = await access.drawPersonal("t1", zoe.id);
    const week = await access.drawSharing("t1", "form:1", { days: 7 });
    const kept = await access.drawSharing("t1", "form:2", { days: null });
    expect(kept.link.expiresAt).toBeNull();
    await expect(access.drawSharing("t1", "form:3", { days: 0 })).rejects.toThrow("more than zero days");
    clock.at += 8 * DAY;
    expect(await access.open(week.token)).toBeNull();
    expect(await access.open(month.token)).not.toBeNull();
    clock.at += 23 * DAY;
    expect(await access.open(month.token)).toBeNull();
    expect((await access.links("t1")).map((l) => l.opens)).toEqual(["form:2"]);
  });

  it("is withdrawn, drawn again (the former one ends), and dies with its member", async () => {
    const { access, zoe } = await troupe();
    const first = await access.drawPersonal("t1", zoe.id);
    const second = await access.drawPersonal("t1", zoe.id);
    expect(await access.open(first.token)).toBeNull();
    await expect(access.withdraw("t2", second.link.id)).rejects.toEqual(refused("unknown"));
    await access.withdraw("t1", second.link.id);
    expect(await access.open(second.token)).toBeNull();
    const third = await access.drawPersonal("t1", zoe.id);
    await access.remove("t1", zoe.id);
    expect(await access.open(third.token)).toBeNull();
    for (const nothing of [undefined, null, "", "unknown"]) expect(await access.open(nothing)).toBeNull();
  });

  it("is listed with its last use, written once in five minutes", async () => {
    const { access, zoe, clock } = await troupe();
    const { token } = await access.drawPersonal("t1", zoe.id);
    const used = async () => (await access.links("t1"))[0]!.lastUsedAt;
    expect(await used()).toBeNull();
    await access.open(token);
    const first = await used();
    clock.at += 60_000;
    await access.open(token);
    expect(await used()).toBe(first);
    clock.at += 5 * 60_000;
    await access.open(token);
    expect(await used()).not.toBe(first);
  });

  it("keeps working when an app hands over those it stored in clear", async () => {
    const { access, zoe } = await troupe();
    const inClear = randomToken(16);
    const old = [{ memberId: zoe.id, token: inClear }];
    expect(await access.adoptPersonal("t1", old, { days: null })).toBe(1);
    expect(await access.adoptPersonal("t1", old, { days: null })).toBe(0); // a second start changes nothing
    expect(await access.open(inClear)).toMatchObject({ member: zoe.id });
    expect(await access.adoptPersonal("t1", [])).toBe(0);
    // Withdrawn, then the app starts again and hands over the same link: it stays withdrawn.
    await access.withdraw("t1", (await access.links("t1"))[0]!.id);
    expect(await access.adoptPersonal("t1", old, { days: null })).toBe(0);
    expect(await access.open(inClear)).toBeNull();
    expect(await access.links("t1")).toEqual([]);
  });
});

describe("taking an account", () => {
  it("gives a link's holder that member's place, and ends the link", async () => {
    const { access, zoe } = await troupe();
    const { token } = await access.drawPersonal("t1", zoe.id);
    expect(await access.attach(token, "u-zoe")).toMatchObject({ id: zoe.id, userId: "u-zoe", name: "Zoé" });
    expect(await access.open(token)).toBeNull();
    await expect(access.attach(token, "u-eve")).rejects.toEqual(refused("unknown"));
    await access.setRole("t1", zoe.id, "organiser"); // invited, signed in, then named
    expect(await access.of("t1", "u-zoe")).toMatchObject({ role: "organiser" });
  });

  it("lets back in a person who lost their devices, with their place, and not the lost account", async () => {
    const { access, alice, zoe } = await troupe();
    await access.attach((await access.drawPersonal("t1", zoe.id)).token, "u-zoe");
    await access.setRole("t1", zoe.id, "organiser");
    await access.releaseAccount("t1", zoe.id);
    expect(await access.of("t1", "u-zoe")).toBeNull();
    const { token } = await access.drawPersonal("t1", zoe.id);
    expect(await access.attach(token, "u-zoe-2")).toMatchObject({ id: zoe.id, role: "member", createdAt: zoe.createdAt });
    await expect(access.releaseAccount("t1", alice.id)).rejects.toEqual(refused("last-organiser"));
    await expect(access.releaseAccount("t2", zoe.id)).rejects.toEqual(refused("unknown"));
  });

  it("is refused to someone already there, on a taken place, and to a sharing link", async () => {
    const { access, zoe, alice } = await troupe();
    const { token } = await access.drawPersonal("t1", zoe.id);
    await expect(access.attach(token, "u-alice")).rejects.toEqual(refused("already-member"));
    const own = await access.drawPersonal("t1", alice.id);
    await expect(access.attach(own.token, "u-eve")).rejects.toEqual(refused("taken"));
    expect(await access.of("t1", "u-alice")).toMatchObject({ role: "organiser" });
    const form = await access.drawSharing("t1", "form:1");
    await expect(access.attach(form.token, "u-eve")).rejects.toEqual(refused("unknown"));
    expect(await access.open(token)).not.toBeNull();
  });
});

describe("a managed profile", () => {
  it("is written by who holds it and by an organiser, until its person signs in", async () => {
    const { access, alice, zoe } = await troupe();
    const parent = await access.add("t1", { name: "Paul", userId: "u-paul" });
    const child = await access.add("t1", { name: "Léa", heldBy: parent.id });
    const as = (m: { id: string; userId: string | null; role: "organiser" | "member" }): Caller => ({ via: "account", space: "t1", role: m.role, member: m.id, userId: m.userId! });
    expect(await access.mayActFor(as(parent), child.id)).toBe(true);
    expect(await access.mayActFor(as(parent), parent.id)).toBe(true);
    expect(await access.mayActFor(as(parent), zoe.id)).toBe(false);
    expect(await access.mayActFor(as(alice), child.id)).toBe(true);
    expect(await access.mayActFor(as(alice), "elsewhere")).toBe(false);
    const byLink = (await access.open((await access.drawPersonal("t1", parent.id)).token))!;
    expect(await access.mayActFor(byLink, parent.id)).toBe(true);
    expect(await access.mayActFor(byLink, child.id)).toBe(false);
    expect(await access.mayActFor((await access.open((await access.drawSharing("t1", "form:1")).token))!, child.id)).toBe(false);
    await access.attach((await access.drawPersonal("t1", child.id)).token, "u-lea");
    expect(await access.mayActFor(as(parent), child.id)).toBe(false);
  });

  it("stays when who held it leaves", async () => {
    const { access } = await troupe();
    const parent = await access.add("t1", { name: "Paul", userId: "u-paul" });
    const child = await access.add("t1", { name: "Léa", heldBy: parent.id });
    await access.remove("t1", parent.id);
    expect((await access.members("t1")).find((m) => m.id === child.id)).toMatchObject({ heldBy: null });
  });
});

describe("the guard", () => {
  it("answers 401 signed out, 404 outside the space, 403 to a member where an organiser is asked", async () => {
    const { access } = await troupe();
    await access.add("t1", { name: "Max", userId: "u-max" });
    const app = new Hono();
    const user = (c: { req: { header(n: string): string | undefined } }) => c.req.header("x-user") ?? null;
    const space = (c: { req: { param(n: string): string | undefined } }) => c.req.param("id");
    app.use("/t/:id", access.guard({ user, space }));
    app.use("/t/:id/members", access.guard({ user, space, role: "organiser", texts: { organiser: "organisers only" } }));
    app.get("/t/:id/:rest?", (c) => c.json(callerOf(c.req.raw)));
    const ask = async (path: string, who?: string) => {
      const r = await app.request(path, { headers: who ? { "x-user": who } : {} });
      return [r.status, await r.json()] as [number, Record<string, unknown>];
    };
    expect(await ask("/t/t1")).toEqual([401, { error: "Connectez-vous." }]);
    expect(await ask("/t/t1", "u-eve")).toEqual([404, { error: "Introuvable." }]);
    expect(await ask("/t/none", "u-alice")).toEqual([404, { error: "Introuvable." }]);
    expect(await ask("/t/t1", "u-max")).toMatchObject([200, { role: "member", userId: "u-max", space: "t1" }]);
    expect(await ask("/t/t1/members", "u-max")).toEqual([403, { error: "organisers only" }]);
    expect(await ask("/t/t1/members", "u-alice")).toMatchObject([200, { role: "organiser" }]);
    expect(callerOf(new Request("http://x/"))).toBeNull();
  });
});

describe("a family of apps", () => {
  const ORIGIN = "http://127.0.0.1:8860";
  it("asks the app that holds the spaces who a link's holder is", async () => {
    const { access, zoe } = await troupe();
    const app = familyRoutes(access);
    const family = familyOf(ORIGIN, { fetch: ((url: URL, init: RequestInit) => app.request(url.pathname, init)) as typeof fetch });
    const { token } = await access.drawPersonal("t1", zoe.id);
    expect(await family.open(token)).toMatchObject({ role: "member", member: zoe.id, own: true });
    const form = await access.drawSharing("t1", "form:1");
    expect(await family.open(form.token)).toMatchObject({ role: "guest", opens: "form:1" });
    expect(await family.open("a-link-nobody-ever-drew")).toBeNull();
    expect(await family.open("not a token\r\n")).toBeNull();
    expect((await app.request("/api/access/caller")).status).toBe(401);
  });

  it("never takes an app that is down, or that answers something else, for a link that ended", async () => {
    const answering = (r: Response) => familyOf(ORIGIN, { fetch: (async () => r) as typeof fetch }).open("a-link-nobody-ever-drew");
    await expect(answering(new Response("", { status: 503 }))).rejects.toThrow("answered 503");
    for (const caller of [undefined, { via: "account", space: "t1", role: "organiser", member: "m" }, { via: "link", space: "t1", role: "organiser", member: "m" }, { via: "link", space: "t1", role: "guest" }]) {
      await expect(answering(Response.json({ caller }))).rejects.toThrow("something else");
    }
    expect(() => familyOf(`${ORIGIN}/theatre`)).toThrow("nothing after it");
  });
});

it("runs on D1 too", async () => {
  const raw = openSqlite(":memory:");
  raw.exec(ACCESS_MIGRATION);
  const access = createAccess({ db: d1Db(fakeD1(raw)) });
  const alice = await access.found("t1", { userId: "u-alice", name: "Alice" });
  const { token } = await access.drawPersonal("t1", alice.id);
  expect(await access.open(token)).toMatchObject({ member: alice.id });
  await expect(access.remove("t1", alice.id)).rejects.toEqual(refused("last-organiser"));
});

describe("the form of a link's token", () => {
  const raw = openSqlite(":memory:");
  raw.exec(ACCESS_MIGRATION);

  it("is the app's when it gives one, for both kinds of link", async () => {
    let n = 0;
    const access = createAccess({ db: sqliteDb(raw), newToken: () => String(++n).padStart(32, "0") });
    const alice = await access.found("t1", { userId: "u1", name: "Alice" });
    expect((await access.drawPersonal("t1", alice.id)).token).toBe("1".padStart(32, "0"));
    const { token } = await access.drawSharing("t1", "callsheet:1");
    expect(token).toBe("2".padStart(32, "0"));
    expect(await access.open(token)).toMatchObject({ role: "guest", opens: "callsheet:1" });
  });

  it("is refused when it is too short or cannot travel in an address", async () => {
    for (const bad of ["a".repeat(31), "", `${"a".repeat(32)}/`]) {
      await expect(createAccess({ db: sqliteDb(raw), newToken: () => bad }).drawSharing("t1", "x")).rejects.toThrow("newToken");
    }
  });
});

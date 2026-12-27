// A hub's card (hub/card, ADR-2026-12-26-hub-card): its shape is the contract's, it answers this PC alone, and
// the menu's words come from a card or from nothing.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CARD_PATH, cardRoutes, cardWords, STATE_MAX, type CardOptions } from "../src/hub/card.ts";

// (the contracts' validator is plain JavaScript outside this package: read at run time, with the types used here)
const validator: string = new URL("../../../contracts/tools/schema.mjs", import.meta.url).href;
const { assertSupported, validate } = (await import(validator)) as { assertSupported: (s: unknown) => object; validate: (s: object, v: unknown) => string[] };

const HOST = "127.0.0.1:8941";
const schema = assertSupported(JSON.parse(readFileSync(new URL("../../../contracts/schemas/hub-card-1.schema.json", import.meta.url), "utf8")));
const get = (headers: Record<string, string> = {}) => new Request(`http://${HOST}${CARD_PATH}`, { headers: { host: HOST, ...headers } });
const hub = (more: Partial<CardOptions> = {}) =>
  cardRoutes({ id: "labo", label: "Labo", version: "0.1.0", kitVersion: "0.68.1", now: () => ({ state: { tone: "ok", text: "À jour" }, waiting: 3 }), ...more });
const card = async (more: Partial<CardOptions> = {}) => (await hub(more).request(get())).json();

describe("the card", () => {
  it("says who the hub is, how it is and what waits, in the contract's shape", async () => {
    const r = await hub().request(get());
    expect(r.headers.get("cache-control")).toBe("no-store");
    const doc = await r.json();
    expect(doc).toEqual({ v: "hub-card-1", id: "labo", label: "Labo", module: null, version: "0.1.0", kit_version: "0.68.1", state: { tone: "ok", text: "À jour" }, waiting: 3, search: false });
    expect(validate(schema, doc)).toEqual([]);
    expect(validate(schema, await card({ module: "A9", search: true }))).toEqual([]);
  });

  it("refuses a proxy, another host and another site's page", async () => {
    const refused: Record<string, string>[] = [{ "x-forwarded-for": "10.0.0.1" }, { host: "hub.example" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of refused) expect((await hub().request(get(headers))).status).toBe(403);
  });

  it("does not turn an unknown count into 0, nor a hub that cannot say how it is into a good one", async () => {
    for (const waiting of [undefined, null, -1, 1.5]) expect((await card({ now: () => ({ state: { tone: "ok", text: "À jour" }, waiting }) })).waiting).toBeNull();
    const broken = await card({ now: () => { throw new Error("C:\\private"); } });
    expect(broken).toMatchObject({ state: { tone: "bad", text: "État inconnu" }, waiting: null });
    expect(validate(schema, broken)).toEqual([]);
  });

  it("keeps the state on one short line", async () => {
    const { state } = await card({ now: () => ({ state: { tone: "busy", text: `Lecture\n en cours ${"é".repeat(80)}` } }) });
    expect(state.text).toMatch(/^Lecture en cours é+…$/);
    expect([...state.text]).toHaveLength(STATE_MAX);
  });
});

describe("the menu's words", () => {
  const doc = { v: "hub-card-1", state: { tone: "ok", text: "À jour" }, waiting: 3, later: "a key it does not know" };
  it("gives the state, then what waits when something does", () => {
    expect(cardWords(doc)).toBe("À jour · 3 en attente");
    expect(cardWords({ ...doc, waiting: 0 })).toBe("À jour");
    expect(cardWords({ ...doc, waiting: null })).toBe("À jour");
  });
  it("says nothing of a document that is not this card", () => {
    for (const bad of [null, [], "x", {}, { ...doc, v: "hub-card-2" }, { ...doc, state: "À jour" }, { ...doc, state: { tone: "great", text: "x" } }, { ...doc, state: { tone: "ok", text: " " } }]) expect(cardWords(bad)).toBe("");
  });
});

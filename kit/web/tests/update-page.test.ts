// @vitest-environment happy-dom
// The band of an app's own updates (../src/client/update.js, ADR-2026-12-26-kit-update-notice), over a made-up
// server: what a person sees, sends, and is told before and after the page loads itself again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountUpdate, UPDATE_TEXT } from "../src/client/update.js";
import { fill } from "../src/client/panel.js";

type State = { managed: boolean; offer: { to: string; news: string[]; more: boolean } | null; may: boolean; last: { id: string; state: string; code?: string; detail?: string } | null };
const OFFER = { to: "b".repeat(40), news: ["A pond", "<b>Fish</b>"], more: false };
let state: State | null, post: { status: number; body: object }, sent: unknown[], reloads: number, clock: number;
let kept: Map<string, string>;
let mounted: Awaited<ReturnType<typeof mountUpdate>>[] = [];

const server = (async (_url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    sent.push(JSON.parse(String(init.body)));
    return Response.json(post.body, { status: post.status });
  }
  if (!state) throw new TypeError("no network");
  return Response.json(state);
}) as typeof fetch;
const keep = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
const mount = async (more: object = {}) => {
  const m = await mountUpdate({ app: "Garden", fetch: server, keep, reload: () => { reloads++; }, now: () => clock, pollMs: 5, longMs: 1000, ...more });
  mounted.push(m);
  return m;
};
/** A page loaded again: what the browser kept is all that is left. */
const reloaded = async () => {
  for (const m of mounted) m.stop();
  document.body.innerHTML = "<h1>Garden</h1>";
  return mount();
};
const band = () => document.querySelector<HTMLElement>("section")!;
const words = (k: string) => fill(UPDATE_TEXT[k]!, { app: "Garden" });
const button = (k: string) => [...band().querySelectorAll("button")].find((b) => b.textContent === words(k));
const settle = (ms = 30) => new Promise((ok) => setTimeout(ok, ms));

beforeEach(() => {
  document.body.innerHTML = "<h1>Garden</h1>";
  state = { managed: true, offer: OFFER, may: true, last: null };
  post = { status: 202, body: { ok: true, id: "one" } };
  [sent, reloads, clock, kept] = [[], 0, 1_000_000, new Map()];
});
afterEach(() => {
  for (const m of mounted) m.stop();
  mounted = [];
});

describe("the announcement", () => {
  it("stays hidden with nothing to say, for the hub's apps and for a server that has no such route", async () => {
    const m = await mount();
    for (const s of [{ ...state!, offer: null }, null, {} as State]) {
      state = s;
      m.stop();
      document.body.innerHTML = "<h1>Garden</h1>";
      await mount();
      expect(band().hidden).toBe(true);
    }
  });

  it("goes first in the page, with the news as text", async () => {
    await mount();
    expect(document.body.firstElementChild).toBe(band());
    expect(band().getAttribute("style")!.replaceAll(" ", "")).toMatch(/margin:var\(--ui-space-4,16px\)0/); // clear of the tabs before it, and of what follows
    expect(band().hidden).toBe(false);
    expect([...band().querySelectorAll("li")].map((l) => l.textContent)).toEqual(OFFER.news);
    expect(band().querySelector("li b")).toBeNull();
    expect(band().textContent).toContain(words("promise"));
    expect(band().textContent).not.toContain(words("more"));
  });

  it("says where to go when it cannot be taken from here", async () => {
    state!.may = false;
    await mount();
    expect(button("go")).toBeUndefined();
    expect(button("later")).toBeDefined();
    expect(band().textContent).toMatch(new RegExp(`${words("elsewhere")}|${words("byHand")}`));
  });

  it("goes away for a day with « Plus tard », and comes back for a newer version", async () => {
    const m = await mount();
    button("later")!.click();
    expect(band().hidden).toBe(true);
    await m.look();
    expect(band().hidden).toBe(true);
    state!.offer = { ...OFFER, to: "c".repeat(40) };
    await m.look();
    expect(band().hidden).toBe(false);
    state!.offer = OFFER;
    await m.look();
    expect(band().hidden).toBe(true);
    clock += 24 * 3_600_000;
    await m.look();
    expect(band().hidden).toBe(false);
  });

  it("keeps off the window's edges in a body with no padding, and only there", async () => {
    const side = () => band().style.getPropertyValue("margin-inline") || band().style.getPropertyValue("margin-left");
    for (const [padding, wanted] of [["0px", "var(--ui-space-4,16px)"], ["24px", ""]] as const) {
      document.body.innerHTML = "<h1>Garden</h1>";
      document.body.style.padding = padding;
      const m = await mount();
      if (wanted) expect(side()).toContain("16px");
      else expect(band().style.getPropertyValue("margin-inline")).toBe("");
      m.stop();
    }
    document.body.removeAttribute("style");
  });

  it("keeps the news open while it looks again", async () => {
    const m = await mount();
    band().querySelector("details")!.open = true;
    await m.look();
    expect(band().querySelector("details")!.open).toBe(true);
  });
});

describe("the click", () => {
  const go = async () => { button("go")!.click(); await settle(); };

  it("waits through the server's absence, loads the page again, then says it is up to date, once", async () => {
    await mount();
    state!.last = { id: "one", state: "running" };
    await go();
    expect(sent).toEqual([{ to: OFFER.to }]);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain(words("wait.text"));
    const answer = state!;
    state = null;
    await settle();
    expect(reloads).toBe(0);
    clock += 2000;
    await settle();
    expect(dialog.textContent).toContain(words("wait.long"));
    state = { ...answer, offer: null, last: { id: "one", state: "done" } };
    await settle();
    expect(reloads).toBe(1);
    const m = await reloaded();
    expect(band().textContent).toBe(words("done") + words("close"));
    await m.look();
    expect(band().textContent).toContain(words("done"));
    button("close")!.click();
    await settle();
    expect(band().hidden).toBe(true);
    await reloaded();
    expect(band().hidden).toBe(true);
  });

  it("says that the former version is back, with the reason and its detail, then offers it again", async () => {
    await mount();
    state!.last = { id: "one", state: "back", code: "start", detail: "exit 1" };
    await go();
    expect(reloads).toBe(1);
    await reloaded();
    for (const k of ["back", "why.start"]) expect(band().textContent).toContain(words(k));
    expect(band().querySelector("details code")!.textContent).toBe("exit 1");
    button("close")!.click();
    await settle();
    expect(button("go")).toBeDefined();
  });

  it("says why it did not begin", async () => {
    post = { status: 409, body: { ok: false, code: "changed" } };
    await mount();
    await go();
    for (const k of ["refused", "why.changed"]) expect(band().textContent).toContain(words(k));
    expect(document.querySelector("dialog")!.open).toBe(false);
    post = { status: 403, body: { ok: false, code: "elsewhere" } };
    button("close")!.click();
    await settle();
    await go();
    expect(band().textContent).toContain(words("why.other"));
  });

  it("joins an update another page asked for", async () => {
    post = { status: 409, body: { ok: false, code: "running" } };
    await mount();
    state!.last = { id: "two", state: "running" };
    await go();
    expect(document.querySelector("dialog")!.open).toBe(true);
    state!.last = { id: "two", state: "refused", code: "cut" };
    await settle();
    expect(reloads).toBe(1);
    await reloaded();
    for (const k of ["refused", "why.cut"]) expect(band().textContent).toContain(words(k));
  });

  it("works without a storage, and in a place of the page's own", async () => {
    document.body.innerHTML = '<main id="here"></main>';
    const no = () => { throw new Error("denied"); };
    vi.stubGlobal("localStorage", undefined);
    await mount({ into: "#here", keep: { getItem: no, setItem: no, removeItem: no } });
    expect(document.querySelector("#here section")).not.toBeNull();
    button("later")!.click();
    expect(band().hidden).toBe(true);
    vi.unstubAllGlobals();
  });
});

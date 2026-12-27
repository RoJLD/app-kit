// The hub's name opens the menu of hubs (client/hubs.js, ADR-2026-12-26-hub-template), over the few things it
// asks of a page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubMenu, openHub } from "../src/client/hubs.js";

function page(answers: ("load" | "error")[]) {
  const attrs = new Map([["aria-label", "Labo, changer de hub"]]);
  const clicks = new Set<() => unknown>();
  const button = {
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    hasAttribute: (k: string) => attrs.has(k),
    removeAttribute: (k: string) => void attrs.delete(k),
    addEventListener: (_: string, f: () => unknown) => void clicks.add(f),
    removeEventListener: (_: string, f: () => unknown) => void clicks.delete(f),
  };
  const loaded: string[] = [];
  const showPopover = vi.fn();
  const hubs = vi.fn(() => ({ showPopover }));
  vi.stubGlobal("hubui", {});
  vi.stubGlobal("document", {
    createElement: () => ({ remove: () => undefined }),
    head: {
      append(s: { src: string; onload(): void; onerror(): void }) {
        loaded.push(s.src);
        if (answers.shift() === "error") return s.onerror();
        vi.stubGlobal("hubui", { hubs });
        s.onload();
      },
    },
  });
  hubMenu(button as unknown as HTMLElement, { current: "labo" });
  return { button, attrs, loaded, hubs, showPopover, listeners: clicks, click: () => Promise.all([...clicks].map((f) => f())) };
}

afterEach(() => vi.unstubAllGlobals());

describe("hubMenu", () => {
  it("loads nothing before the first click, then opens the menu once and leaves the button to it", async () => {
    const p = page(["load"]);
    expect(p.loaded).toEqual([]);
    await p.click();
    expect(p.loaded).toEqual(["/ui/hubs.js"]);
    expect(p.hubs).toHaveBeenCalledWith(p.button, { src: "/api/hub/hubs", current: "labo", open: openHub });
    expect(p.showPopover).toHaveBeenCalledOnce();
    expect(p.listeners.size).toBe(0);
    expect(p.attrs.has("aria-busy")).toBe(false);
  });

  it("says a menu that did not load on the button, and tries again at the next click", async () => {
    const p = page(["error", "load"]);
    await p.click();
    expect(p.attrs.get("aria-label")).toBe("Labo, changer de hub : le menu ne s'est pas chargé, clique encore");
    await p.click();
    expect(p.showPopover).toHaveBeenCalledOnce();
    expect(p.attrs.get("aria-label")).toBe("Labo, changer de hub");
  });

  it("does nothing on a page without the button", () => {
    expect(() => hubMenu(null, { current: "labo" })).not.toThrow();
  });
});

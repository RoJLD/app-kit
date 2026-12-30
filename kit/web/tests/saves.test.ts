// A page's changes, saved one after the other (client/saves.js).
import { describe, expect, it } from "vitest";
import { createSaves } from "../src/client/saves.js";

/** A change whose answer the test gives. */
function held<T>() {
  let answer!: (v: T) => void, refuse!: (e: Error) => void;
  const promise = new Promise<T>((ok, ko) => { answer = ok; refuse = ko; });
  return { promise, answer, refuse };
}
const turn = () => new Promise((r) => setTimeout(r, 0));
/** Whether the page, closed now, asks first. */
const asks = (page: EventTarget) => !page.dispatchEvent(new Event("beforeunload", { cancelable: true }));
const made = () => { const page = new EventTarget(); return { page, saves: createSaves({ window: page as Window }) }; };

describe("a page's changes", () => {
  it("go one after the other, each worked out from the last answer", async () => {
    const { saves } = made(), first = held<number>();
    let plan = 1;
    const a = saves.run(async () => { plan = await first.promise; }), b = saves.run(() => plan + 1);
    await turn();
    first.answer(10);
    await a;
    expect(await b).toBe(11);
  });

  it("go on after one that fails, which says so to whoever asked for it", async () => {
    const { saves } = made();
    const failed = saves.run(() => { throw new Error("refused"); }), after = saves.run(() => "saved");
    await expect(failed).rejects.toThrow("refused");
    expect(await after).toBe("saved");
    expect(saves.waiting()).toBe(0);
  });

  it("tell a failure no one looked at to the page, as the bare call does", async () => {
    const { saves } = made(), told: string[] = [], hear = (e: unknown) => { told.push((e as Error).message); };
    const others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection").on("unhandledRejection", hear);
    try {
      void saves.run(() => Promise.reject(new Error("run")));
      void saves.track(Promise.reject(new Error("track")));
      saves.run(() => Promise.reject(new Error("caught"))).catch(() => {});
      await turn(); await turn();
    } finally { process.removeListener("unhandledRejection", hear); for (const l of others) process.on("unhandledRejection", l); }
    expect(told.sort()).toEqual(["run", "track"]);
    expect(saves.waiting()).toBe(0);
  });

  it("have the browser ask before the page is closed, while one waits and no longer", async () => {
    const { page, saves } = made(), one = held<void>(), other = held<void>();
    expect(asks(page)).toBe(false);
    const run = saves.run(() => one.promise), sent = saves.track(other.promise);
    let idle = false;
    const quiet = saves.idle().then(() => { idle = true; });
    expect([saves.waiting(), asks(page)]).toEqual([2, true]);
    one.answer();
    await run;
    expect([saves.waiting(), asks(page), idle]).toEqual([1, true, false]);
    other.refuse(new Error("no answer"));
    await expect(sent).rejects.toThrow("no answer");
    await quiet;
    expect([saves.waiting(), asks(page)]).toEqual([0, false]);
    await saves.idle();
  });
});

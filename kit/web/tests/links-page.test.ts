// @vitest-environment happy-dom
// « Apps reliées » (client/links.js): what a person is asked, sees and cuts, over a made-up server.
import { beforeEach, expect, it } from "vitest";
import { mountLinks } from "../src/client/links.js";

let posts: any[], state: string, trouble: string | null, fails: string | null;
const link = () => ({ from: "garden", to: "kitchen", topic: "garden/harvest", fromName: "Jardin", toName: "Cuisine", what: "les récoltes du mois", state });
const ask = (async (_: string, init: any) => {
  if (init.method === "POST") {
    if (fails) return new Response(JSON.stringify({ ok: false, code: fails }), { status: 409 });
    const body = JSON.parse(init.body);
    posts.push(body);
    state = body.allowed ? "allowed" : "refused";
    trouble = null;
  }
  return new Response(JSON.stringify({ ok: true, trouble, links: [link()] }));
}) as typeof fetch;
const el = (id: string) => document.querySelector<HTMLElement>(id)!;
const press = async (host: string, what: string) => { el(host).querySelector<HTMLButtonElement>(`[data-links^="${what} "]`)!.click(); await new Promise((r) => setTimeout(r, 10)); };
const words = (id: string) => el(id).textContent!.replaceAll("\u00a0", " ");

beforeEach(() => {
  document.body.innerHTML = "<div id=ask></div><div id=all></div>";
  [posts, state, trouble, fails] = [[], "asked", null, null];
});

it("asks once, says what is given, and both places agree", async () => {
  await mountLinks("#ask", { asked: true, ask });
  await mountLinks("#all", { ask });
  expect(words("#ask")).toContain("Cuisine veut lire une partie de Jardin");
  expect(words("#ask")).toContain("Ce qui sera transmis : les récoltes du mois");
  await press("#ask", "allow");
  expect(posts).toEqual([{ from: "garden", to: "kitchen", topic: "garden/harvest", allowed: true }]);
  expect([words("#ask"), words("#all").includes("Autorisé.")]).toEqual(["C'est autorisé.", true]);
  await press("#all", "cut");
  expect([posts.at(-1).allowed, words("#all").includes("C'est coupé."), el("#all").querySelector('[data-links^="allow "]') !== null]).toEqual([false, true, true]);
});

it("is hidden once answered, and where nobody may answer", async () => {
  state = "refused";
  await mountLinks("#ask", { asked: true, ask });
  expect(el("#ask").hidden).toBe(true);
  await mountLinks("#all", { ask: (async () => new Response('{"ok":false,"code":"local"}', { status: 403 })) as typeof fetch });
  expect(el("#all").hidden).toBe(true);
});

it("says what went wrong, and keeps the question", async () => {
  fails = "folder";
  await mountLinks("#ask", { asked: true, ask });
  await press("#ask", "allow");
  expect(words("#ask")).toContain("n'est pas accessible");
  expect(el("#ask").querySelector("[role=status]")!.getAttribute("data-ui-state")).toBe("error");
  expect(el("#ask").querySelector('[data-links^="allow "]')).not.toBeNull();
});

it("offers nothing on answers of a newer version", async () => {
  trouble = "newer-format";
  await mountLinks("#all", { ask });
  expect([words("#all").includes("Mettez cette app à jour"), el("#all").querySelector("button")]).toEqual([true, null]);
});

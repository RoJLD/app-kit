// @vitest-environment happy-dom
// A page's chart with no row (kit/template/ui/page.js): empty axes read as a value, « 0,000000 € ». The drawing itself is
// Vega's, replaced here by a witness.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";

const PAGE = readFileSync(join(import.meta.dirname, "../../template/ui/page.js"), "utf8");
let rows: object[], drawn: unknown[], destroyed: number;

beforeEach(() => {
  document.body.innerHTML = "<div id=page></div>";
  [rows, drawn, destroyed] = [[], [], 0];
  const chart = async (host: HTMLElement, spec: { data?: { values?: unknown[] } }) => {
    drawn.push(spec.data?.values?.length ?? 0);
    host.innerHTML = "<figure></figure>";
    return { update: async (v: unknown[]) => void drawn.push(v.length), destroy: () => { destroyed += 1; host.innerHTML = ""; } };
  };
  Object.assign(window, { hubui: { chart } });
  new Function(PAGE).call(window);
});

const mount = async (panel: object) => {
  const page = (window as any).hubui.page("#page", { v: 1, panels: { worth: { title: "Évolution", kind: "chart", spec: { mark: "line" }, ...panel } } }, { rt: { call: async () => ({ ok: true, out: { rows } }) } });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  await settle();
  return { refresh: async () => { await page.refresh(); await settle(); }, said: () => document.querySelector(".ui-page-body")!.textContent, figure: () => document.querySelector("figure") !== null };
};

it("says that there is no data, draws once there is, and says it again when it is gone", async () => {
  const page = await mount({ rows: { verb: "history", path: "rows" } });
  expect([page.said(), drawn]).toEqual(["Pas encore de donnée.", []]);
  rows = [{ day: "2027-01-02", worth: 10 }];
  await page.refresh();
  expect([page.figure(), drawn]).toEqual([true, [1]]);
  rows = [];
  await page.refresh();
  expect([page.figure(), page.said(), destroyed]).toEqual([false, "Pas encore de donnée.", 1]);
});

it("still draws a chart that carries its own data", async () => {
  const page = await mount({ spec: { mark: "line", data: { values: [{ x: 1 }, { x: 2 }] } } });
  expect([page.figure(), drawn]).toEqual([true, [2]]);
});

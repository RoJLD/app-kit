// @vitest-environment happy-dom
// The setting « Où vont les fichiers » (client/files-setting.js, ADR-2026-12-25-kit-files): what a person sees,
// chooses and is told, over a made-up server.
import { beforeEach, expect, it, vi } from "vitest";
import { mountFilesSetting } from "../src/client/files-setting.js";

// Real files, SQLite and esbuild: a loaded Windows PC took more than the five seconds of a test.
vi.setConfig({ testTimeout: 30_000 });

let host: HTMLElement, calls: any[], v: any;
const place = (name: string, more = {}) => ({ name, label: name.toUpperCase(), notReady: null, images: true, others: name !== "immich", files: 0, bytes: 0, ...more });
const files = {
  setting: async () => structuredClone(v),
  choose: async (c: any) => { calls.push(["choose", c]); v.choice = { files: c.files, images: c.images, by: "app" }; },
  folder: async (f: string) => { calls.push(["folder", f]); if (f === "bad") throw new Error("Le dossier bad n'existe pas."); v.folder = f; v.places[1].notReady = null; },
  reset: async () => { calls.push(["reset"]); v.choice = { files: "app", images: null, by: "none" }; },
  move: async (progress: any) => { progress(1, 2); calls.push(["move"]); v.elsewhere = 0; return { moved: 1, failed: [{ id: "2", name: "b.pdf", why: "absent" }] }; },
};
const at = (name: string) => host.querySelector<HTMLInputElement>(`[data-files="${name}"]`)!;
const click = async (name: string) => { at(name).click(); await new Promise((r) => setTimeout(r, 5)); };
const said = () => host.querySelector("[role=status]")!.textContent;

beforeEach(() => {
  document.body.innerHTML = "<div id=here></div>";
  host = document.querySelector("#here")!;
  calls = [];
  v = { places: [place("app", { files: 3, bytes: 2_500_000 }), place("common", { notReady: "aucun dossier" }), place("immich")], choice: { files: "app", images: null, by: "none" }, elsewhere: 0, mayChoose: true, folder: "" };
});

it("names a folder, then chooses it, the images apart, for every app", async () => {
  await mountFilesSetting(host, { files });
  expect(host.textContent).toContain("Il y a 3 fichiers ici (2,5 Mo).");
  expect([at("files-common").disabled, at("files-immich"), at("save").disabled]).toEqual([true, null, true]);
  at("folder").value = "bad";
  at("folder").dispatchEvent(new Event("input"));
  at("folder").form!.dispatchEvent(new Event("submit", { cancelable: true }));
  await new Promise((r) => setTimeout(r, 5));
  expect([said(), at("folder").value]).toEqual(["Le dossier bad n'existe pas.", "bad"]);
  at("folder").value = "D:\\Fichiers";
  at("folder").dispatchEvent(new Event("input"));
  at("folder").form!.dispatchEvent(new Event("submit", { cancelable: true }));
  await new Promise((r) => setTimeout(r, 5));
  await click("files-common");
  await click("images-immich");
  await click("everywhere");
  await click("save");
  expect(calls.at(-1)).toEqual(["choose", { files: "common", images: "immich", everywhere: true }]);
  expect(said()).toContain("enregistré");
  await click("reset");
  expect(at("files-app").checked).toBe(true);
});

it("moves what is elsewhere, and names what stayed", async () => {
  v.elsewhere = 2;
  await mountFilesSetting(host, { files });
  await click("move");
  expect(said()).toMatch(/Déplacé.: 1 fichier.*Resté où il était.: 1 fichier, b\.pdf \(absent\)/);
  expect(at("move")).toBeNull();
});

it("shows without letting change, and hides where there is nothing to choose", async () => {
  v.mayChoose = false;
  const panel = await mountFilesSetting(host, { files });
  expect([at("save"), at("folder"), host.querySelector("fieldset")!.disabled]).toEqual([null, null, true]);
  v.places.length = 1;
  await panel.refresh();
  expect(host.hidden).toBe(true);
  await mountFilesSetting("#here", { files: { setting: async () => { throw new Error("nowhere"); } } });
  expect(host.hidden).toBe(true);
});

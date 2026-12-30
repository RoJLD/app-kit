// @vitest-environment happy-dom
// A character, how it looks, its gestures (client/characters*.js), and a person's avatar with its outfits (client/avatar*.js).
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { AvatarError, allureOf, apart, dropTenue, eyesOf, FORMAT, keepTenue, MAX_TENUES, readAvatar, wearTenue, wornOf, type Avatar } from "../src/client/avatar.js";
import { AVATAR_TEXT, avatarPanel, firstAvatar } from "../src/client/avatar-panel.js";
import { AIDS, GESTURE_NAMES, GESTURES, gestureAt, gestureOf, gesturesOf, HAIR, LEGS, LOOKS, lookOf, WORN } from "../src/client/characters-core.js";
import { CHARACTER_TEXT, lookPanel, sayFrench } from "../src/client/characters-look.js";
import { createCharacters } from "../src/client/characters.js";

const look = { taille: 1.8, corpulence: 0.2, hanches: 0, peau: "#c98d66", cheveux: { forme: "court", couleur: "#2a1c1c" }, haut: "#2f6fb0", bas: { forme: "pantalon", couleur: "#3c4468" }, chaussures: "#3a2530", porte: ["lunettes", "chapeau"], aide: null };
const me = (): Avatar => readAvatar({ format: FORMAT, ...apart(look), tenues: [] });

describe("a look and the gestures", () => {
  it("nothing kept is a whole look in the figure's colour, and two figures differ", () => {
    expect(lookOf(undefined, "#112233", 1)).toMatchObject({ taille: 1.72, haut: "#112233", aide: null, porte: [] });
    expect(lookOf(undefined, "#112233", 0).cheveux.forme).not.toBe(lookOf(undefined, "#112233", 1).cheveux.forme);
  });
  it("what is unknown or out of bounds reads as the default", () => {
    expect(lookOf({ taille: 9, corpulence: "gros", peau: "red", cheveux: { forme: "crete" }, bas: 4, porte: ["cape", "barbe"], aide: "tapis" }, "#112233", 0))
      .toMatchObject({ taille: 2.1, corpulence: 0, cheveux: { forme: "court" }, bas: { forme: "pantalon" }, porte: ["barbe"], aide: null });
  });
  it("a gesture strikes on its word, takes over and lets go softly", () => {
    for (const nom of GESTURE_NAMES) {
      const g = GESTURES[nom];
      expect(gestureAt(nom, 0)!.w).toBeGreaterThan(0.99);
      expect(gestureAt(nom, -g.avant)).toBe(null);
      expect(gestureAt(nom, g.apres + 0.7)).toBe(null);
      let was = 0;
      for (let s = -g.avant + 0.01; s < g.apres + 0.7; s += 0.02) { const w = gestureAt(nom, s)!.w; expect(Math.abs(w - was)).toBeLessThan(0.12); was = w; }
    }
    expect(gestureAt("inconnu", 0)).toBe(null);
  });
  it("the gestures of a scene, in time and by figure", () => {
    const list = gesturesOf([{ fig: "b", at: 4, nom: "montrer", main: "gauche" }, { fig: "a", at: 1, nom: "saluer" }, { fig: "a", at: NaN, nom: "saluer" }, { fig: "a", at: 2, nom: "crete" }], (at: number) => at);
    expect(list.map((g) => g.t)).toEqual([1, 4]);
    expect(gestureOf(list, "a", 1)).toEqual({ nom: "saluer", main: "droite", s: 0 });
    expect(gestureOf(list, "b", 4)).toMatchObject({ main: "gauche" });
    expect(gestureOf(list, "b", 1)).toBe(null);
    expect(gesturesOf(undefined, () => 0)).toEqual([]);
  });
  it("every choice and every gesture has its words", () => {
    const keys = [...HAIR.map((v) => `cheveux.${v}`), ...LEGS.map((v) => `bas.${v}`), ...WORN.map((v) => `porte.${v}`), ...["sans", ...AIDS].map((v) => `aide.${v}`), ...LOOKS.map((l) => `look.${l.id}`), ...GESTURE_NAMES.map((n) => `geste.${n}`)];
    expect(keys.filter((k) => !CHARACTER_TEXT[k])).toEqual([]);
    expect(sayFrench("metres", { n: "1,72" })).toBe("1,72 m");
  });
});

describe("the character in 3D", () => {
  const all = createCharacters(THREE);
  const at = { x: 1, y: 2, dir: 0, sit: 0, up: 0, seat: 0.45, step: 0, stride: 0 };
  it("wears every ready-made look and takes every gesture, standing, walking or seated, without a lost number", () => {
    for (const l of LOOKS) {
      const one = all.character(l.allure, "#2f6fb0", 0);
      for (const nom of GESTURE_NAMES) for (const q of [at, { ...at, stride: 1, step: 2 }, { ...at, sit: 1 }]) {
        one.poseAt(q, { t: 1, speaking: true, gesture: { nom, main: "gauche", s: 0 } });
        const numbers: number[] = [];
        one.group.traverse((o: THREE.Object3D) => { numbers.push(...o.position.toArray(), ...o.quaternion.toArray()); });
        expect(numbers.every(Number.isFinite), `${l.id} ${nom}`).toBe(true);
      }
      one.dispose();
    }
  });
  it("stands on the ground, as tall as it says", () => {
    const one = all.character({ taille: 1.9, cheveux: { forme: "aucun" } }, "#2f6fb0", 0);
    one.poseAt(at, { t: 0 });
    one.group.updateMatrixWorld(true);
    const mesh = one.group.getObjectByProperty("isSkinnedMesh", true) as THREE.SkinnedMesh;
    mesh.computeBoundingBox();
    const box = mesh.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    expect(Math.abs(box.min.y)).toBeLessThan(0.05);
    expect(Math.abs(box.max.y - 1.9)).toBeLessThan(0.08);
    expect(one.group.position.toArray()).toEqual([1, 0, -2]);
    one.dispose();
  });
  it("a new look changes the body, the same one does not", () => {
    const one = all.character(null, "#2f6fb0", 0), mesh = one.group.getObjectByProperty("isSkinnedMesh", true) as THREE.SkinnedMesh, first = mesh.geometry;
    one.wear(null); expect(mesh.geometry).toBe(first);
    one.wear({ porte: ["barbe"], aide: "canne" }); expect(mesh.geometry).not.toBe(first); expect(one.look.aide).toBe("canne");
    one.dispose();
  });
});

describe("an avatar and its outfits", () => {
  it("a look is cut into a person and an outfit, and is whole again", () => {
    const { corps, tenue } = apart(look), { aide: _, ...whole } = look;
    expect([corps.porte, tenue.porte]).toEqual([["lunettes"], ["chapeau"]]);
    expect(allureOf(me())).toEqual(whole);
    expect(allureOf({ corps: { ...corps, aide: "canne" }, tenue }).aide).toBe("canne");
  });
  it("an outfit is kept, worn again and removed, and the body never changes with it", () => {
    let a = keepTenue(me(), " Répétition ");
    expect(wornOf(a)?.nom).toBe("Répétition");
    a = { ...a, corps: { ...a.corps, taille: 1.6 }, tenue: { ...a.tenue, haut: "#b33a2c", porte: [] } };
    expect(wornOf(a)).toBe(null);
    a = keepTenue(a, "Soirée");
    const back = wearTenue(a, "tenue-1");
    expect(back).toMatchObject({ tenue: { haut: "#2f6fb0", porte: ["chapeau"] }, corps: { taille: 1.6 } });
    expect(wearTenue(a, "tenue-9")).toBe(a);
    a = keepTenue(back, "soirée"); // the same name replaces
    expect(a.tenues.map((x) => [x.id, x.tenue.haut])).toEqual([["tenue-1", "#2f6fb0"], ["tenue-2", "#2f6fb0"]]);
    expect(dropTenue(a, "tenue-1").tenues.map((x) => x.id)).toEqual(["tenue-2"]);
    expect(() => keepTenue(a, "  ")).toThrow(AvatarError);
  });
  it("the eyes follow the height, and the wheelchair", () => {
    const eyes = (taille: number, aide: string | null = null) => Math.round(eyesOf({ taille, aide }) * 100) / 100;
    expect([eyes(1.72), eyes(1.9), eyes(1.72, "fauteuil")]).toEqual([1.62, 1.79, 1.23]);
  });
  it("what is not an avatar is refused, and says where", () => {
    const wrong: [(a: any) => void, RegExp][] = [
      [(a) => { a.format = "avatar/v9"; }, /format/], [(a) => { a.corps.taille = 12; }, /corps\.taille/], [(a) => { a.corps.taille = NaN; }, /corps\.taille/],
      [(a) => { a.tenue.haut = "url(x)"; }, /tenue\.haut/], [(a) => { a.tenue.porte = ["<b>"]; }, /tenue\.porte/], [(a) => { delete a.corps; }, /corps/],
      [(a) => { a.tenues = Array.from({ length: MAX_TENUES + 1 }, () => ({})); }, /tenues/], [(a) => { const x = { id: "t", nom: "T", tenue: a.tenue }; a.tenues = [x, x]; }, /deux fois/],
    ];
    for (const [spoil, says] of wrong) { const a = structuredClone(me()); spoil(a); expect(() => readAvatar(a)).toThrow(says); }
    expect(() => readAvatar(null)).toThrow(AvatarError);
  });
});

describe("the panels", () => {
  const three = () => Promise.reject(new Error("no 3D here"));
  const press = (el: HTMLElement, words: string) => { const b = [...el.querySelectorAll("button")].find((x) => x.textContent === words); if (!b) throw new Error(`no ${words}`); b.click(); };
  it("the look panel gives what was chosen, and nothing for « as at the start »; the settings work without 3D", async () => {
    const onChange = vi.fn(), panel = lookPanel({ own: "#2f6fb0", onChange, three });
    document.body.replaceChildren(panel.el);
    press(panel.el, "Poète");
    expect(onChange).toHaveBeenLastCalledWith(LOOKS.find((l) => l.id === "poete")!.allure);
    const box = panel.el.querySelectorAll(".ch-worn input")[0]; box.checked = true; box.dispatchEvent(new Event("change"));
    expect(onChange.mock.lastCall![0].porte).toEqual(["lunettes", "barbe", "beret"]);
    press(panel.el, "Comme au départ");
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    await vi.waitFor(() => expect(panel.el.querySelector("canvas").hidden).toBe(true));
    panel.stop();
  });
  it("the dressing keeps an outfit under a name, wears it again, removes it, in the app's words", () => {
    const seen: Avatar[] = [], panel = avatarPanel({ own: "#2f6fb0", three, open: true, texts: { keep: "Ranger" }, onChange: (a: Avatar) => { seen.push(a); } });
    document.body.replaceChildren(panel.el);
    const said = () => panel.el.querySelector(".av-said").textContent;
    const keep = (nom: string) => { panel.el.querySelector(".av-keep input").value = nom; panel.el.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true })); };
    expect(panel.el.querySelector(".av-keep button").textContent).toBe("Ranger");
    keep("<b>Répétition</b>");
    expect(panel.el.querySelector(".av-wear").textContent).toBe("<b>Répétition</b>");
    press(panel.el, "Poète");
    expect(panel.el.querySelector(".av-wear").getAttribute("aria-pressed")).toBe("false");
    panel.el.querySelector(".av-wear").click();
    expect(readAvatar(seen.at(-1)).tenue).toEqual(firstAvatar("#2f6fb0").tenue);
    expect(seen.at(-1)!.corps.taille).toBe(1.82); // the outfit alone changed
    keep("   "); expect(said()).toMatch(/60 lettres/);
    press(panel.el, AVATAR_TEXT.drop);
    expect(panel.avatar.tenues).toEqual([]);
    panel.show(null); expect(panel.avatar).toEqual(firstAvatar("#2f6fb0"));
    panel.stop(); expect(panel.el.querySelector(".ch")).toBe(null);
  });
});

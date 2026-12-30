// The characters, without a screen: how one looks, which gestures exist, and which gesture is under way at a given second.
// Pure: no clock, no storage. What is unknown reads as the default, so the lists can grow without breaking a kept scene.

/** @typedef {any} Any */

export const HAIR = ["court", "chignon", "carre", "long", "boucles", "aucun"];
export const LEGS = ["pantalon", "jupe", "longue"];
export const WORN = ["lunettes", "barbe", "moustache", "chapeau", "beret"];
export const AIDS = ["canne", "fauteuil"]; // a walking stick, a wheelchair
/** @type {Any[]} */
export const SKINS = ["#f1c9a5", "#dba57c", "#c98d66", "#a06a45", "#7a4a30", "#56331f"];
/** @type {Any[]} */
export const HAIRS = ["#2a1c1c", "#5a3522", "#a3622f", "#d9b06a", "#8f8a86", "#e9e4dc"];

const RGB = /^#[0-9a-f]{6}$/i;
/** @type {(v: Any, or: string) => string} */
const colour = (v, or) => (typeof v === "string" && RGB.test(v) ? v.toLowerCase() : or);
/** @type {(v: Any, lo: number, hi: number, or: number) => number} */
const num = (v, lo, hi, or) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : or);
/** @type {(v: Any, list: string[], or: Any) => Any} */
const one = (v, list, or) => (list.includes(v) ? v : or);

/** A complete look from what is kept, or from nothing. `own` is the figure's colour, `n` its rank: two figures without a look differ. @param {Any} [kept] */
export function lookOf(kept, own = "#d9822b", n = 0) {
  const k = kept && typeof kept === "object" ? kept : {}, hair = k.cheveux || {}, legs = k.bas || {};
  return {
    taille: num(k.taille, 0.9, 2.1, 1.72), corpulence: num(k.corpulence, 0, 1, 0), hanches: num(k.hanches, 0, 1, 0),
    peau: colour(k.peau, SKINS[(n * 2 + 2) % SKINS.length]),
    cheveux: { forme: one(hair.forme, HAIR, HAIR[(n * 2) % 5]), couleur: colour(hair.couleur, HAIRS[n % 3]) },
    haut: colour(k.haut, own), bas: { forme: one(legs.forme, LEGS, "pantalon"), couleur: colour(legs.couleur, "#3c4468") },
    chaussures: colour(k.chaussures, "#3a2530"),
    porte: WORN.filter((x) => Array.isArray(k.porte) && k.porte.includes(x)),
    aide: one(k.aide, AIDS, null),
  };
}

/** Ready-made looks: one touch, then every setting can still be changed. `haut` is left out, so each keeps its figure's colour. */
export const LOOKS = [
  { id: "simple", allure: { cheveux: { forme: "court", couleur: "#5a3522" }, bas: { forme: "pantalon", couleur: "#3c4468" } } },
  { id: "elegante", allure: { taille: 1.7, hanches: 0.7, cheveux: { forme: "chignon", couleur: "#2a1c1c" }, bas: { forme: "longue", couleur: "#5b2440" }, chaussures: "#2a1c1c" } },
  { id: "bourgeois", allure: { taille: 1.74, corpulence: 0.9, cheveux: { forme: "aucun" }, bas: { forme: "pantalon", couleur: "#2d2a33" }, porte: ["moustache", "chapeau"] } },
  { id: "grand-mere", allure: { taille: 1.56, corpulence: 0.5, hanches: 0.6, cheveux: { forme: "chignon", couleur: "#e9e4dc" }, bas: { forme: "jupe", couleur: "#59506b" }, porte: ["lunettes"], aide: "canne" } },
  { id: "enfant", allure: { taille: 1.22, cheveux: { forme: "boucles", couleur: "#a3622f" }, bas: { forme: "pantalon", couleur: "#47617a" }, chaussures: "#b33a2c" } },
  { id: "poete", allure: { taille: 1.82, cheveux: { forme: "carre", couleur: "#5a3522" }, bas: { forme: "pantalon", couleur: "#4a4038" }, porte: ["barbe", "beret"] } },
  { id: "etudiante", allure: { taille: 1.66, hanches: 0.4, cheveux: { forme: "long", couleur: "#2a1c1c" }, bas: { forme: "jupe", couleur: "#34404f" }, porte: ["lunettes"] } },
  { id: "fauteuil", allure: { taille: 1.72, corpulence: 0.2, cheveux: { forme: "boucles", couleur: "#2a1c1c" }, bas: { forme: "pantalon", couleur: "#3c4468" }, aide: "fauteuil" } },
];

// ---- The gestures. Seconds count from the word the gesture strikes on. A hand is placed from the middle of the chest, in metres:
// p = [out, up, front], d = where the fingers point, n = where the palm looks (both [out, up, front]). "a" is the main hand, "b" the other.
// `buste` and `tete` are degrees: [bow, turn to the main side, lean to the main side].
/** @type {(p: number[], d: number[], n: number[]) => Any} */
const H = (p, d, n) => ({ p, d, n });
/** @type {Record<string, Any>} */
export const GESTURES = {
  refuser: { avant: 0.75, apres: 0.7, cles: [[-0.75, { a: H([0.12, 0.0, 0.2], [-0.5, 0.3, 0.8], [-0.4, -0.9, 0]) }], [-0.25, { a: H([-0.02, 0.13, 0.27], [-0.85, 0.4, 0.3], [0, -1, 0]), tete: [2, -8, 0] }], [0, { a: H([0.36, 0.0, 0.33], [0.55, -0.1, 0.8], [0, -1, 0]), buste: [6, 4, 0], tete: [8, 6, 0] }], [0.7, { a: H([0.34, -0.03, 0.3], [0.5, -0.2, 0.8], [0, -1, 0]), buste: [3, 3, 0] }]] },
  montrer: { avant: 0.6, apres: 1.2, cles: [[-0.6, { a: H([0.2, 0.05, 0.25], [0, 0.2, 1], [-1, 0, 0]) }], [0, { a: H([0.36, 0.2, 0.42], [0.5, 0.1, 0.85], [-0.7, -0.6, 0.3]), tete: [0, 18, 0], buste: [2, 8, 0] }], [1.2, { a: H([0.36, 0.19, 0.42], [0.5, 0.08, 0.85], [-0.7, -0.6, 0.3]), tete: [0, 14, 0], buste: [1, 6, 0] }]] },
  saluer: { avant: 0.6, apres: 1.5, onde: { main: "a", axe: [0.09, 0, 0], tour: 3.2 }, cles: [[-0.6, { a: H([0.26, 0.1, 0.22], [0.1, 1, 0.1], [0, 0, 1]) }], [0, { a: H([0.32, 0.36, 0.17], [0.15, 1, 0], [0, 0, 1]), tete: [0, 6, 4] }], [1.5, { a: H([0.32, 0.35, 0.17], [0.15, 1, 0], [0, 0, 1]) }]] },
  hausser: { avant: 0.45, apres: 0.8, cles: [[-0.45, { a: H([0.2, -0.1, 0.2], [0.4, 0.1, 0.9], [0, 1, 0]), b: H([0.2, -0.1, 0.2], [0.4, 0.1, 0.9], [0, 1, 0]) }], [0, { a: H([0.33, -0.02, 0.2], [0.8, 0.2, 0.5], [0, 1, 0.1]), b: H([0.33, -0.02, 0.2], [0.8, 0.2, 0.5], [0, 1, 0.1]), epaules: 0.035, tete: [-3, 0, 9] }], [0.8, { a: H([0.32, -0.06, 0.2], [0.8, 0.1, 0.5], [0, 1, 0.1]), b: H([0.32, -0.06, 0.2], [0.8, 0.1, 0.5], [0, 1, 0.1]), epaules: 0.02, tete: [0, 0, 6] }]] },
  reflechir: { avant: 0.8, apres: 2.2, cles: [[-0.8, { a: H([0.12, 0.1, 0.22], [-0.3, 0.9, 0], [-0.3, 0.2, -1]), b: H([0.08, -0.1, 0.18], [-1, 0.1, 0.2], [0, 1, 0]) }], [0, { a: H([0.05, 0.2, 0.17], [-0.35, 0.9, -0.05], [-0.3, 0, -1]), b: H([0.0, -0.09, 0.19], [-1, 0.1, 0], [0, 1, 0.2]), tete: [9, 4, 5], buste: [3, 0, 0] }], [2.2, { a: H([0.05, 0.2, 0.17], [-0.35, 0.9, -0.05], [-0.3, 0, -1]), b: H([0.0, -0.09, 0.19], [-1, 0.1, 0], [0, 1, 0.2]), tete: [5, -8, 3], buste: [3, 0, 0] }]] },
  tendre: { avant: 0.7, apres: 1.3, cles: [[-0.7, { a: H([0.17, -0.05, 0.2], [0, 0.1, 1], [0, 1, 0]) }], [0, { a: H([0.13, 0.03, 0.46], [0, 0.12, 1], [0, 1, -0.1]), buste: [9, -4, 0], tete: [-4, 0, 0] }], [1.3, { a: H([0.13, 0.03, 0.45], [0, 0.12, 1], [0, 1, -0.1]), buste: [7, -4, 0] }]] },
  coeur: { avant: 0.6, apres: 1.4, cles: [[-0.6, { a: H([0.14, 0, 0.24], [-0.7, 0.4, 0.3], [0, 0, -1]) }], [0, { a: H([0.06, 0.045, 0.165], [-0.95, 0.3, 0.02], [0, 0, -1]), tete: [5, 0, 5] }], [1.4, { a: H([0.06, 0.045, 0.165], [-0.95, 0.3, 0.02], [0, 0, -1]), tete: [2, 0, 3] }]] },
  taire: { avant: 0.6, apres: 1.1, cles: [[-0.6, { a: H([0.14, 0.1, 0.25], [-0.2, 1, 0], [-0.8, 0, -0.5]) }], [0, { a: H([0.045, 0.235, 0.19], [-0.3, 1, -0.12], [-0.9, 0, -0.4]), tete: [5, 0, 0], buste: [5, 0, 0] }], [1.1, { a: H([0.045, 0.235, 0.19], [-0.3, 1, -0.12], [-0.9, 0, -0.4]), tete: [3, 0, 0], buste: [3, 0, 0] }]] },
  hanches: { avant: 0.6, apres: 2, cles: [[-0.6, { a: H([0.33, -0.15, 0.05], [-0.4, -0.8, 0.3], [-1, 0, 0]), b: H([0.33, -0.15, 0.05], [-0.4, -0.8, 0.3], [-1, 0, 0]) }], [0, { a: H([0.24, -0.2, 0.03], [-0.75, -0.35, 0.55], [-0.5, -0.5, -0.4]), b: H([0.24, -0.2, 0.03], [-0.75, -0.35, 0.55], [-0.5, -0.5, -0.4]), buste: [-3, 0, 0], tete: [2, 0, 4] }], [2, { a: H([0.24, -0.2, 0.03], [-0.75, -0.35, 0.55], [-0.5, -0.5, -0.4]), b: H([0.24, -0.2, 0.03], [-0.75, -0.35, 0.55], [-0.5, -0.5, -0.4]), buste: [-3, 0, 0] }]] },
  supplier: { avant: 0.7, apres: 1.5, cles: [[-0.7, { a: H([0.1, 0, 0.26], [-0.2, 0.8, 0.5], [-1, 0, 0]), b: H([0.1, 0, 0.26], [-0.2, 0.8, 0.5], [-1, 0, 0]) }], [0, { a: H([0.026, 0.05, 0.3], [0, 0.85, 0.5], [-1, 0, 0]), b: H([0.026, 0.05, 0.3], [0, 0.85, 0.5], [-1, 0, 0]), buste: [10, 0, 0], tete: [-8, 0, 0] }], [1.5, { a: H([0.026, 0.05, 0.3], [0, 0.85, 0.5], [-1, 0, 0]), b: H([0.026, 0.05, 0.3], [0, 0.85, 0.5], [-1, 0, 0]), buste: [8, 0, 0], tete: [-5, 0, 0] }]] },
  applaudir: { avant: 0.5, apres: 2, onde: { main: "ab", axe: [0.05, 0, 0], tour: 3.6 }, cles: [[-0.5, { a: H([0.16, 0, 0.28], [-0.1, 0.4, 0.9], [-1, 0, 0]), b: H([0.16, 0, 0.28], [-0.1, 0.4, 0.9], [-1, 0, 0]) }], [0, { a: H([0.075, 0.03, 0.3], [0, 0.5, 0.85], [-1, 0, 0]), b: H([0.075, 0.03, 0.3], [0, 0.5, 0.85], [-1, 0, 0]) }], [2, { a: H([0.075, 0.03, 0.3], [0, 0.5, 0.85], [-1, 0, 0]), b: H([0.075, 0.03, 0.3], [0, 0.5, 0.85], [-1, 0, 0]) }]] },
  reverence: { avant: 0.9, apres: 0.9, cles: [[-0.9, { a: H([0.12, 0, 0.24], [-0.7, 0.4, 0.3], [0, 0, -1]), b: H([0.3, -0.15, -0.05], [0.3, -0.9, -0.2], [-1, 0, 0]) }], [0, { a: H([0.05, 0.02, 0.17], [-0.95, 0.2, 0.05], [0, 0, -1]), b: H([0.42, 0.02, -0.12], [0.8, 0.1, -0.5], [0, -1, 0]), buste: [48, 0, 0], tete: [6, 0, 0] }], [0.9, { a: H([0.05, 0.02, 0.17], [-0.95, 0.2, 0.05], [0, 0, -1]), b: H([0.42, 0.02, -0.12], [0.8, 0.1, -0.5], [0, -1, 0]), buste: [44, 0, 0], tete: [6, 0, 0] }]] },
};
export const GESTURE_NAMES = Object.keys(GESTURES);

/** @type {(k: number) => number} */
const ease = (k) => { const x = Math.max(0, Math.min(1, k)); return x * x * x * (x * (x * 6 - 15) + 10); };
/** @type {(a: number[], b: number[], k: number) => number[]} */
const mix = (a, b, k) => a.map((/** @type {number} */ v, /** @type {number} */ i) => v + (Number(b[i]) - v) * k);
const ZERO = [0, 0, 0];

/** The body's part in a gesture, `s` seconds from its word, or null outside it: `w` 0 to 1 says how much it takes over. @param {string} name @param {number} s */
export function gestureAt(name, s) {
  const g = GESTURES[name];
  if (!g || s <= -g.avant || s >= g.apres + 0.7) return null;
  const w = ease((s + g.avant) / Math.min(0.5, g.avant)) * (1 - ease((s - g.apres) / 0.7));
  let i = 0;
  while (i < g.cles.length - 2 && s > /** @type {Any} */ (g.cles)[i + 1][0]) i += 1;
  const cles = /** @type {Any} */ (g.cles), [a, A] = cles[i], [b, B] = cles[i + 1], k = ease((s - a) / (b - a)), o = g.onde;
  const swing = o && s > -0.15 ? Math.sin(s * o.tour * 2 * Math.PI) * ease((s + 0.15) / 0.2) : 0;
  const hand = (/** @type {string} */ n) => {
    const x = A[n], y = B[n];
    if (!x || !y) return null;
    const p = mix(x.p, y.p, k);
    return { p: o && o.main.includes(n) ? p.map((/** @type {number} */ v, /** @type {number} */ j) => v + o.axe[j] * swing) : p, d: mix(x.d, y.d, k), n: mix(x.n, y.n, k) };
  };
  return { w, a: hand("a"), b: hand("b"), buste: mix(A.buste || ZERO, B.buste || ZERO, k), tete: mix(A.tete || ZERO, B.tete || ZERO, k), epaules: (A.epaules || 0) + ((B.epaules || 0) - (A.epaules || 0)) * k };
}

/** The gestures of a scene, in time. `list` is body.gestes: [{ id, fig, at: { line, word }, nom, main? }]; `at(ref)` gives a word's second. @type {(list: Any, at: (ref: Any) => number) => Any[]} */
export const gesturesOf = (list, at) => (Array.isArray(list) ? list : []).filter((g) => GESTURES[g?.nom]).map((g) => ({ ...g, t: at(g.at) })).filter((g) => Number.isFinite(g.t)).sort((a, b) => a.t - b.t);
/** What this figure is doing with the hands at second `t`: { nom, main, s } or null. The latest one begun wins. @param {Any[]} list @param {string} fig @param {number} t */
export function gestureOf(list, fig, t) {
  const g = list.filter((/** @type {Any} */ x) => x.fig === fig && t > x.t - GESTURES[x.nom].avant && t < x.t + GESTURES[x.nom].apres + 0.7).at(-1);
  return g ? { nom: g.nom, main: g.main === "gauche" ? "gauche" : "droite", s: t - g.t } : null;
}

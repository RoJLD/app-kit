// src/slop/slop.mjs: what each rule finds, and the good sentences close to it that it must leave alone.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { check, checkApp, main, strings, texts } from "../src/slop/slop.mjs";
import { dress } from "../src/look/look.mjs";

const tool = fileURLToPath(new URL("../src/slop/slop.mjs", import.meta.url));
const rules = (text: string) => check("a.js", `x = ${JSON.stringify(text)};`).map((f) => f.rule);

it("each rule finds its own case", () => {
  for (const [rule = "", ...list] of [
    ["pluriel", "Il reste 3 tâche(s) à faire", "2 session(s) fermée(s)", "3 produit(s)"],
    ["technique", "La photo demande la clé (ANTHROPIC_API_KEY).", "Pas encore configuré : voir le README.", "La liste est vide : lance « npm run listes »."],
    ["erreur-vague", "Une erreur est survenue", "Une erreur inattendue s’est produite."],
    ["formule", "N’hésitez pas à nous écrire", "Gérez tout en quelques clics", "A seamless experience"],
    ["enthousiasme", "Super, c'est enregistré !", "Félicitations !"],
    ["emoji", "🚀 Démarrer"],
    ["tiret", "Choisis un domaine — la liste se réordonne ensuite."],
    ["pas-seulement", "Ce n'est pas seulement une liste, c'est un guide"],
    ["contraste", "C'est une estimation, pas une mesure"],
    ["long", "Une phrase. ".repeat(25)],
    ["phrase", "un mot de plus ".repeat(12) + "."],
  ]) for (const t of list) expect(rules(t), `${rule} : ${t}`).toContain(rule);
});

it("good sentences are left alone", () => {
  for (const t of [
    "Hors ligne : réessaie quand la connexion revient", "Rien à vérifier aujourd’hui.", "La photo n'est pas enregistrée. Réessaie.",
    "—", "2019 — 2021", "Réglages — Mon app", "Appelle f(s) puis g(x)", "☀ 3 h de soleil direct", "Prochain rendez-vous demain",
    "Tu n'as pas de tâche", "TVA et SIREN de l'entreprise", "Bravo", "Le bouton Super 8 !",
    "Super U, les courses du jour !", "Parfait pour la salade !", "Garder à portée de main des enfants", "Trace la courbe f(x) sur le graphique",
    "The list keeps your books — nothing leaves this computer at all.",
  ]) expect(rules(t), t).toEqual([]);
});

it("code is not text: comments, regexes, SQL, shaders, word lists, the developer's own lines", () => {
  expect(check("a.js", "// Une erreur est survenue\nconst r = /une erreur est survenue/; /* tâche(s) */")).toEqual([]);
  expect(rules("CREATE TABLE a (b TEXT); -- la clé MON_APP_CLE est ici")).toEqual([]);
  expect(rules("#ifndef FRAGMENT_OUTPUT de la couleur")).toEqual([]);
  expect(rules("alors apres au aucun aussi autre aux avant avec avoir bien car ce cela ces cet cette ceux chez comme comment contre dans de des deux votre vous")).toEqual([]);
  expect(check("a.html", "<p data-dev-only>Mode dev : l'API est sous <code>/api/</code>, là.</p>")).toEqual([]);
});

it("texts: inline tags keep the sentence whole, a template's value is a gap, the line is the right one", () => {
  expect(texts("a.html", "<p>Une <b>erreur</b> est\n survenue</p><p>Fin</p>").map((t) => t.text)).toEqual(["Une erreur est survenue", "Fin"]);
  expect(check("a.js", "\n\nf(`<p>${n > 1 ? `${n} tâche(s) là` : ''}</p>`)").map((f) => [f.rule, f.line, f.text])).toEqual([["pluriel", 3, "… tâche(s) là"]]);
  expect(check("a.html", '<input placeholder="Une erreur est survenue">').length).toBe(1);
});

it("styles: the generated look, and not every gradient", () => {
  const css = (s: string) => check("a.css", s).map((f) => f.rule);
  expect(css("h1 { background: linear-gradient(90deg, #6366f1, #a855f7); -webkit-background-clip: text; }")).toEqual(["titre-degrade", "degrade-violet"]);
  expect(css("p { background: linear-gradient(rgb(1, 2, 3), #a5da74); text-transform: uppercase; }")).toEqual([]);
  expect(css(".a { text-transform: uppercase; letter-spacing: .08em }")).toEqual(["surtitre"]);
});

it("a plain blue gradient is no violet one", () => {
  for (const c of ["#0000ff", "#14145a", "#1d4ed8"]) expect(check("a.css", `p { background: linear-gradient(${c}, #fff) }`), c).toEqual([]);
  expect(check("a.css", "p { backdrop-filter: blur(4px) }").map((f) => f.rule)).toEqual(["verre"]);
});

it("reads a script to its end: a division, an escape, a string left open, Windows lines", () => {
  const said = (src: string) => strings(src).map((s) => s.text);
  expect(said("const r = `${w[0] / 2} / ${h}`; const a = 'là';")).toEqual(["\uFFFC / \uFFFC", "là"]);
  expect(said("a = b.replace(/['`]/g, '') / 2; c = 'fin'")).toEqual(["", "fin"]);
  expect(said("'\\u00e9\\u{e9}\\x41\\n\\q' + String.raw`\\u{ffffff}`")).toEqual(["ééA\nq", ""]);
  for (const open of ["'là", "`là", "`${", "`${'là", "/* là", "// là", "", "x = /là"]) expect(() => strings(open), open).not.toThrow();
  expect(check("a.js", "x;\r\ny = 'Une erreur est survenue';\r\n").map((f) => f.line)).toEqual([2]);
});

it("reads a page's own scripts, not its data", () => {
  expect(check("a.html", "<p>Là</p>\n<script type=module>\nsay('Une erreur est survenue')</script>").map((f) => f.line)).toEqual([3]);
  for (const type of ['type="module"', "type='module'", 'type="text/javascript" defer', ""]) {
    expect(check("a.html", `<script ${type}>say("Une erreur est survenue")</script>`).map((f) => f.rule), type).toEqual(["erreur-vague"]);
  }
  expect(check("a.html", "<script type='application/json'>{\"a\": \"Une erreur est survenue\"}</script>")).toEqual([]);
});

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
/** An invented app, its files by path. */
function appOf(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "slop app-"));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
const found = (files: Record<string, string>) => checkApp(appOf(files)).map((f) => `${f.rule} ${f.file}`);
/** The command's exit code and what it says. */
const run = (...args: string[]) => {
  const lines: string[] = [];
  return { code: main(args, (line) => lines.push(line)), said: lines.join("\n") };
};
const VAGUE = 'a("Une erreur est survenue")';

it("one way to address people: the rarer is to change, a noun or a name is neither", () => {
  expect(checkApp(appOf({ "web/a.js": 'a("Ajoute ta liste"); b("Range tes livres"); c("Ouvrez l\'app"); d("Vous ferez la tournée ensemble")' })).map((f) => [f.rule, f.text])).toEqual([["tu-vous", "Ouvrez l'app"]]);
  expect(checkApp(appOf({ "web/a.js": 'a("Ajoutez une liste"); b("Rangez vos livres"); c("Range tes livres")' })).map((f) => [f.text, f.says])).toEqual([["Range tes livres", "Le reste de l'app dit « vous »."]]);
  expect(found({ "web/a.js": 'a("Ajoute ta liste"); b("Rendez-vous chez le dentiste"); c("Martinez Paul"); d("Gomez & fils")' })).toEqual([]);
  expect(found({ "web/a.js": 'a("Ajoutez une liste"); b("Un ton plus clair")' })).toEqual([]);
  expect(found({ "web/a.js": 'a("Ajoute ta liste"); console.warn("Ouvrez la page"); b("Range tes livres")' })).toEqual([]);
  expect(found({ "web/a.js": 'a("Ajoute ta liste")', "web/a.css": 'p::after { content: "Ouvrez là" }', "src/a.ts": 'a("Ouvrez l\'app")' })).toEqual([]);
});

it("the server's messages by three rules, not its prompts nor its console", () => {
  expect(found({ "src/a.ts": `${VAGUE}; b("Choisis un domaine — la liste se réordonne ensuite."); console.error(e, "La variable MON_APP_CLE manque ici")` })).toEqual(["erreur-vague src/a.ts"]);
});

it("the app's own folders, not the kit's, the tests' nor what is built; a site's pages at its root", () => {
  const others = ["web/tests/a.js", "web/fixtures/a.js", "web/dist/a.js", "web/a.min.js", "web/a.d.ts", "web/a.test.ts", "web/node_modules/a.js", "web/.x/a.js", "ui/a.js"];
  expect(found({ ...Object.fromEntries(others.map((path) => [path, VAGUE])), "web/ui/a.js": VAGUE, "public/a.js": VAGUE })).toEqual(["erreur-vague web/ui/a.js", "erreur-vague public/a.js"]);
  expect(found({ "index.html": "<p>Une erreur est survenue</p>", "ui/a.js": VAGUE, "bus/a.js": VAGUE })).toEqual(["erreur-vague index.html"]);
});

it("an exception has its reason, whatever the apostrophe", () => {
  const app = (slop: string) => appOf({ "web/a.js": 'a("N’hésitez pas à écrire")', "slop.json": slop });
  expect(checkApp(app('\uFEFF{ "allowed": { "N\'hésitez pas": "le texte d\'une autre app, cité" } }'))).toEqual([]);
  for (const [slop, why] of [['{ "allowed": { "N\'hésitez pas": " " } }', "raison"], ['{ "allowed": { "": "tout" } }', "vide"], ["{", "JSON"], ["null", "attend"], ['{ "allowed": ["erreur"] }', "attend"], ['{ "alowed": {} }', "attend"]] as const) {
    expect(run(app(slop))).toEqual({ code: 2, said: expect.stringContaining(why) });
  }
});

it("the command: what is to correct, then what to read again, and its exit code", () => {
  const app = appOf({ "web/a.js": `${VAGUE}; b("C'est une estimation, pas une mesure"); c("${"Encore un mot. ".repeat(20)}une erreur est survenue")` });
  expect(run(app)).toEqual({ code: 1, said: expect.stringMatching(/À corriger : 2\n\n {2}erreur-vague \(2\) .*\n {4}web\/a\.js:1 {2}Une erreur est survenue\n[^]*…\n\nÀ relire : 2 \(--all les montre\)$/) });
  expect(run(app, "--all").said).toMatch(/À relire : 2\n\n {2}contraste/);
  expect(JSON.parse(run(app, "--json").said)).toHaveLength(4);
  expect(run(appOf({ "web/a.js": "b(\"C'est une estimation, pas une mesure\")" })).code).toBe(0);
  expect(run(join(app, "nowhere"))).toEqual({ code: 2, said: expect.stringContaining("Aucun dossier") });
});

it("runs by its path and through a link, and passes over a link that leads nowhere", () => {
  const app = appOf({ "web/a.js": VAGUE });
  expect(spawnSync(process.execPath, [tool, app]).status).toBe(1);
  if (process.platform === "win32") return; // a link asks for a right there
  symlinkSync(dirname(tool), join(app, "linked"));
  symlinkSync(join(app, "nowhere.js"), join(app, "web/broken.js"));
  expect(spawnSync(process.execPath, [join(app, "linked/slop.mjs"), app]).status).toBe(1);
});

const template = fileURLToPath(new URL("../../template-web", import.meta.url));
it("a new app starts with nothing to correct, once it has its colours", () => {
  expect(checkApp(template).filter((f) => f.sure).map((f) => f.rule)).toEqual(["sans-couleur"]);
  const app = appOf({});
  cpSync(join(template, "web"), join(app, "web"), { recursive: true });
  dress(app, { auto: true });
  // Drawn from its name, a colour is nobody's choice.
  expect(checkApp(app).filter((f) => f.sure).map((f) => f.rule)).toEqual(["sans-couleur"]);
  dress(app, { colour: "#b4532a" });
  expect(checkApp(app).filter((f) => f.sure)).toEqual([]);
});

it("a page left in the kit's colours is named, one with its own is not", () => {
  const page = '<link rel="stylesheet" href="/ui/tokens.css"><link rel="stylesheet" href="/look.css">';
  const look = (css: string) => found({ "web/index.html": page, "web/look.css": css });
  expect(found({ "web/index.html": page })).toEqual(["sans-couleur web/index.html"]);
  expect(look(":root { --ui-accent: light-dark(#1B64BE, #6aabf1); }")).toEqual(["sans-couleur web/index.html"]);
  expect(look("/* --ui-accent: #b4532a; */ .card { color: var(--ui-accent); }")).toEqual(["sans-couleur web/index.html"]);
  expect(look(":root { --ui-accent: #b4532a; }")).toEqual(["fond-du-kit web/index.html"]);
  expect(look(":root { --ui-accent: var(--rust); --ui-bg: #fff8f2; }")).toEqual([]);
  // Its colours in the page itself; a page that is not on the kit's tokens; one commented out.
  expect(found({ "web/index.html": `${page}<style>:root{--ui-accent:#b4532a;--ui-bar:#5a2310}</style>` })).toEqual([]);
  expect(found({ "web/index.html": "<p>Bonjour</p>" })).toEqual([]);
  expect(found({ "web/index.html": `<!-- ${page} -->` })).toEqual([]);
});

it("judges the colours a page loads, not the ones of a file beside it", () => {
  const rust = ":root { --ui-accent: #b4532a; --ui-bg: #fff8f2; }", kit = '<link rel="stylesheet" href="/ui/tokens.css">';
  expect(found({ "web/index.html": kit, "web/look.css": rust })).toEqual(["sans-couleur web/index.html"]);
  expect(found({ "web/index.html": `${kit}<!-- <link rel="stylesheet" href="/look.css"> -->`, "web/look.css": rust })).toEqual(["sans-couleur web/index.html"]);
  for (const href of ['"/look.css"', "'look.css?v=2'", "./look.css"]) expect(found({ "web/index.html": `${kit}<link href=${href} rel=stylesheet>`, "web/look.css": rust }), href).toEqual([]);
  // The first page speaks for the app: the one shown without a network keeps the kit's colours, for it loads nothing.
  expect(found({ "web/a.html": kit, "web/index.html": `${kit}<link rel="stylesheet" href="/look.css">`, "web/look.css": rust })).toEqual([]);
});

it("reads an app delivered in one file, the kit's colours written in it", () => {
  const tokens = ":root{--ui-bg:#fafafa;--ui-accent: light-dark(#1b64be, #6aabf1)}";
  expect(found({ "index.html": `<style>${tokens}</style>` })).toEqual(["sans-couleur index.html"]);
  expect(found({ "index.html": `<style>${tokens}</style><style>:root{--ui-accent:#b4532a;--ui-bg:#fff8f2}</style>` })).toEqual([]);
});

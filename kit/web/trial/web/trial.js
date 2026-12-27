// The trial's page: three gestures, each checked against the server, each told to the computer that runs the trial.
import { createSignIn, deviceLabel, passkeyAdvice, passkeysAvailable } from "/kit/passkey.js";

const $ = (id) => document.getElementById(id);
const hash = new URLSearchParams(location.hash.slice(1));
const code = hash.get("code") ?? "";
let link = hash.get("lien") ?? "";
// A phone may load the page again when its person comes back to it: it goes on from the same step.
const KEPT = "essai";
const kept = () => JSON.parse(sessionStorage.getItem(KEPT) ?? "null") ?? { step: "create", link };
const signIn = createSignIn();

async function call(path, body) {
  const res = await fetch(`/api/trial/${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = res.status === 204 ? {} : await res.json();
  return { status: res.status, ...json };
}
const tell = (step, ok, detail = "") => call("line", { step, ok, detail }).catch(() => undefined);
function must(ok, what) {
  if (!ok) throw new Error(what);
}

function show(id) {
  sessionStorage.setItem(KEPT, JSON.stringify({ step: id, link }));
  const order = [...$("steps").children, $("end")].map((e) => e.id);
  for (const li of $("steps").children) li.classList.toggle("done", order.indexOf(li.id) < order.indexOf(id));
  for (const li of $("steps").children) li.toggleAttribute("aria-current", li.id === id);
  $("end").hidden = id !== "end";
}

async function newKey() {
  await signIn.register({ displayName: "Essai", invite: code, deviceLabel: deviceLabel() });
  const joined = await call("join", { token: link });
  must(joined.status === 200, joined.error);
  return call("place");
}

const STEPS = {
  async create() {
    const place = await newKey();
    must(place.visits === 1, "La place n'a pas été retrouvée.");
    const again = await call("open", { token: link });
    must(again.status === 410, "Un lien déjà utilisé s'ouvre encore.");
    const ended = await call("open", { token: (await call("ended-link", {})).token });
    must(ended.status === 410, "Un lien expiré s'ouvre encore.");
    await signIn.signOut();
    must((await signIn.me()) === null, "La déconnexion n'a pas eu lieu.");
    return "back";
  },
  async back() {
    await signIn.signIn();
    const place = await call("place");
    must(place.member === "vous" && place.visits === 1, "La clé n'a pas rendu la bonne place.");
    const lost = await call("lost", {});
    must(lost.status === 200, lost.error);
    must((await call("place")).status === 404, "L'ancien téléphone entre encore.");
    link = lost.token;
    await signIn.signOut();
    return "lost";
  },
  async lost() {
    const place = await newKey();
    must(place.member === "vous" && place.visits === 2, "L'historique n'a pas été retrouvé.");
    await signIn.signOut();
    return "end";
  },
};

for (const [id, run] of Object.entries(STEPS)) {
  const button = $(id).querySelector("button");
  button.addEventListener("click", async () => {
    button.disabled = true;
    $("say").textContent = "";
    const start = Date.now();
    try {
      const next = await run();
      await tell(id, true, `${Date.now() - start} ms`);
      show(next);
    } catch (e) {
      $("say").textContent = e.message;
      await tell(id, false, `${e.name}: ${e.message}`);
    } finally {
      button.disabled = false;
    }
  });
}

const advice = passkeyAdvice();
if (advice) $("say").textContent = advice;
if (passkeysAvailable()) {
  const last = kept();
  link = last.link;
  show(last.step);
}
void tell("open", passkeysAvailable(), `${innerWidth} x ${innerHeight}${advice ? `, ${advice}` : ""}`);

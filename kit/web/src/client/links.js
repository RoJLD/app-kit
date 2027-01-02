// « Apps reliées »: the question asked once before an app gives another one its data, and the setting that shows each exchange
// and cuts it (../links/node.ts). Served under /kit:
//
//   import { mountLinks } from "/kit/links.js";
//   await mountLinks("#links-ask", { asked: true });   // where the person needs it: the questions without an answer, else hidden
//   await mountLinks("#links");                        // in the settings: every exchange
//
// Hidden where there is nothing to say, and on another device: the answer is given on the computer the apps are on. Its words
// are French; `text` replaces any of them.
import { askServer, fill, h, PanelError, spaced, statusLine } from "./panel.js";

const PATH = "/api/app/links";
/** Told to the document after an answer, so that the question and the setting of one page agree. */
const CHANGED = "hubkit:links";

/** @type {Record<string, string>} */
export const LINKS_TEXT = {
  title: "Apps reliées", ask: "{to} veut lire une partie de {from}", what: "Ce qui sera transmis : {what}",
  how: "Cela reste sur cet ordinateur. Vous pourrez couper cet échange dans les réglages.",
  allow: "Autoriser", refuse: "Refuser", cut: "Couper", row: "De {from} vers {to}",
  allowed: "Autorisé.", refused: "Refusé : rien n'est transmis.", asked: "Pas encore de réponse : rien n'est transmis.",
  nowAllowed: "C'est autorisé.", nowRefused: "C'est refusé, rien n'est transmis.", nowCut: "C'est coupé. Le fichier partagé est effacé.", wait: "Un instant…",
  trouble: "Le fichier de vos réponses est illisible : rien n'est transmis. Répondez de nouveau ci-dessous.",
  "trouble.newer": "Vos réponses ont été écrites par une version plus récente : rien n'est transmis. Mettez cette app à jour.",
  "error.folder": "Le dossier commun de vos apps n'est pas accessible. Branchez son disque, puis recommencez.",
  "error.newer-format": "Vos réponses ont été écrites par une version plus récente. Mettez cette app à jour.",
  "error.busy": "Une autre app enregistre une réponse. Recommencez dans un instant.",
  error: "La réponse n'a pas pu être enregistrée. Recommencez.",
};

/**
 * @param {string | Element} el
 * @param {{ asked?: boolean, text?: Record<string, string>, ask?: typeof fetch, onAnswer?: (link: any, allowed: boolean) => void }} [options]
 */
export async function mountLinks(el, { asked = false, text, ask = (...a) => fetch(...a), onAnswer } = {}) {
  const found = typeof el === "string" ? document.querySelector(el) : el;
  if (!found) throw new Error("mountLinks: no element");
  const host = /** @type {HTMLElement} */ (found);
  const words = /** @type {Record<string, string>} */ ({ ...LINKS_TEXT, ...text });
  const t = (/** @type {string} */ k, /** @type {Record<string, unknown>} */ v = {}) => fill(words[k] ?? "", v);
  /** @type {any} */
  let view = null;
  let working = false, note = "", bad = false;
  const load = async () => { view = await askServer(ask, PATH).catch(() => null); };

  /** @param {any} link @param {boolean} allowed */
  async function answer(link, allowed) {
    if (working) return;
    [working, note, bad] = [true, t("wait"), false];
    draw();
    try {
      const { from, to, topic } = link;
      view = await askServer(ask, PATH, { from, to, topic, allowed });
      note = t(allowed ? "nowAllowed" : link.state === "allowed" ? "nowCut" : "nowRefused");
      onAnswer?.({ from, to, topic }, allowed);
    } catch (e) {
      const code = e instanceof PanelError ? e.code : "";
      [note, bad] = [t(`error.${code}` in words ? `error.${code}` : "error"), true];
    }
    working = false;
    draw();
    document.dispatchEvent(new CustomEvent(CHANGED, { detail: host }));
  }

  /** @param {any} l @param {string} what @param {boolean} allowed @param {string} [look] */
  const button = (l, what, allowed, look) =>
    h("button", { type: "button", class: look, disabled: working, "data-links": `${what} ${l.from} ${l.to} ${l.topic}`, on: { click: () => void answer(l, allowed) } }, t(what));
  /** @param {any} l */
  const line = (l) => {
    const names = { from: l.fromName, to: l.toName };
    const open = l.state === "asked";
    return h("section", { "data-state": l.state },
      h(asked ? "h3" : "h4", {}, t(open ? "ask" : "row", names)), h("p", {}, t("what", { what: l.what })),
      h("p", { class: "mute" }, t(open ? "how" : l.state)),
      h("p", {}, spaced(l.state === "allowed" ? [button(l, "cut", false)] : [button(l, "allow", true, open ? "btn primary" : undefined), open ? button(l, "refuse", false) : null])));
  };

  function draw() {
    const newer = view?.trouble === "newer-format";
    const links = (view?.links ?? []).filter((/** @type {any} */ l) => !asked || (l.state === "asked" && !newer));
    host.hidden = !links.length && !(asked && note);
    if (host.hidden) return;
    const at = host.contains(document.activeElement);
    host.replaceChildren(...[
      asked ? "" : h("h3", {}, t("title")),
      view?.trouble ? h("p", { class: "mute" }, t(newer ? "trouble.newer" : "trouble")) : "",
      newer ? "" : links.map(line),
      statusLine(note, bad)].flat().filter(Boolean));
    // The pressed button is gone: the focus stays here, on the next answer to give.
    if (at && !working) /** @type {HTMLElement | null} */ (host.querySelector("button:not(:disabled)"))?.focus({ preventScroll: true });
  }
  const refresh = async () => { await load(); draw(); };
  const heard = (/** @type {any} */ e) => { if (e.detail !== host) void refresh(); };
  document.addEventListener(CHANGED, heard);
  await refresh();
  return { el: host, refresh, destroy: () => { document.removeEventListener(CHANGED, heard); host.replaceChildren(); } };
}

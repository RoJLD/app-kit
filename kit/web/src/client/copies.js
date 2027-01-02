// « Copie de sécurité »: when the app's data was last copied on this computer, and where (../copies/node.ts). Served under
// /kit:
//
//   import("/kit/copies.js").then(({ mountCopies }) => mountCopies("#copies")).catch(() => undefined);
//
// It only says; it makes no copy. Hidden on another device. A copy older than two days, or none, is said as a trouble. Its
// words are French; `text` replaces any of them.
import { askServer, fill, h, PanelError, statusLine } from "./panel.js";

/** @type {Record<string, string>} */
export const COPIES_TEXT = {
  title: "Copie de sécurité", last: "Dernière copie : {when}.", old: "Dernière copie : {when}. Elle a plus de deux jours.",
  none: "Aucune copie trouvée sur cet ordinateur.", "by.app": "Faite par l'app, à son ouverture. Elle est sur cet ordinateur : elle ne protège pas d'une panne ou d'un vol.",
  "by.hub": "Faite par la sauvegarde du hub, qui dit aussi si une copie part ailleurs.", where: "Sur cet ordinateur :",
  unread: "Les copies n'ont pas pu être lues.",
};

const OLD_MS = 2 * 24 * 60 * 60_000;

/**
 * @param {string | Element} el
 * @param {{ text?: Record<string, string>, ask?: typeof fetch, now?: () => number }} [options]
 */
export async function mountCopies(el, { text, ask = (...a) => fetch(...a), now = Date.now } = {}) {
  const found = typeof el === "string" ? document.querySelector(el) : el;
  if (!found) throw new Error("mountCopies: no element");
  const host = /** @type {HTMLElement} */ (found);
  const words = /** @type {Record<string, string>} */ ({ ...COPIES_TEXT, ...text });
  const t = (/** @type {string} */ k, /** @type {Record<string, unknown>} */ v = {}) => fill(words[k] ?? "", v);

  async function refresh() {
    /** @type {{ by: string, at: string, path: string } | null} */
    let last = null;
    let fault = "";
    try {
      last = (await askServer(ask, "/api/app/copies")).last;
    } catch (e) {
      fault = e instanceof PanelError ? e.code : "silent";
    }
    // Another device, or a server of before this piece: there is nothing to say here.
    host.hidden = fault !== "" && fault !== "unread";
    if (host.hidden) return;
    const title = h("h3", {}, t("title"));
    if (!last) return host.replaceChildren(title, statusLine(t(fault ? "unread" : "none"), true));
    const at = new Date(last.at), old = now() - at.getTime() > OLD_MS;
    const when = at.toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" });
    host.replaceChildren(title, statusLine(t(old ? "old" : "last", { when }), old),
      h("p", { class: "mute" }, t(`by.${last.by}`)),
      h("p", { style: "overflow-wrap:anywhere" }, t("where"), " ", h("code", {}, last.path)));
  }
  await refresh();
  return { el: host, refresh };
}

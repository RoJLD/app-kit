// What someone has typed and not saved, kept when a part of the page is drawn again: a button of the same screen may
// redraw it, and innerHTML gives back empty fields. A browser module in plain JavaScript, served as it is.
//
//   const typed = createTyped();                         as the page starts, one for the page: it listens to what is typed
//   typed.redraw(el, () => { el.innerHTML = html; });    what is typed in el, and the focus, are found again after it
//   typed.forget(form);                                  once saved (a form or one field), before or after the drawing;
//                                                        it changes nothing on the screen but a copy drawn since
//   typed.clear();                                       another record, another screen: nothing goes from one to the other
//
// In two steps, when the drawing comes later or elsewhere: typed.keep(root), then typed.restore(root). A field not drawn
// yet waits for the next restore, until clear().
//
// Kept: a field someone changed (its input or change event), unless they put back what it held. One that nobody touched
// takes the page's new value, whether the page wrote it in its HTML or set it by script.
//
// A field is found again by its id, its data-key, or its name with what is around it: a form, or a row with a data-key or
// a data-id, or an element with an id inside what is drawn. A field that has none of these, and two that
// answer to the same words, are left out: give them an id. A password, a file, a slider and data-keep="off" are never kept.
//
// A page that draws at each key leaves its number and date fields out of what it draws: a browser does not say what is
// half typed there (« 12. »).

const FIELDS = "input, select, textarea";
const LEFT_OUT = ["file", "range", "button", "submit", "reset", "image", "hidden", "password"];

const isCheck = (/** @type {any} */ el) => el.type === "checkbox" || el.type === "radio";
// a list of several choices is read as one text
const chosen = (/** @type {any} */ el, /** @type {(o: any) => boolean} */ of) => JSON.stringify(Array.from(el.options).filter(of).map((/** @type {any} */ o) => o.value));
const now = (/** @type {any} */ el) => (isCheck(el) ? el.checked : el.multiple && el.options ? chosen(el, (/** @type {any} */ o) => o.selected) : el.value);

/** False for a choice no longer offered: it stays the page's. @param {any} el @param {any} value */
function put(el, value) {
  if (isCheck(el)) el.checked = value;
  else if (el.multiple && el.options) { const values = JSON.parse(value); for (const o of el.options) o.selected = values.includes(o.value); }
  else if (!el.options || Array.from(el.options).some((o) => o.value === value)) el.value = value;
  else return false;
  return true;
}

// Read as attributes: a form whose field is named « id » answers that field to form.id.
const attr = (/** @type {any} */ el, /** @type {string} */ name) => el.getAttribute(name) || "";

/** The words an element is found by, or "". @param {any} el @returns {string} */
function wordsOf(el) {
  if (attr(el, "id")) return `#${attr(el, "id")}`;
  const names = el.getAttributeNames().filter((/** @type {string} */ n) => n === "data-key" || n === "data-id" || (el.localName === "form" && n.startsWith("data-")));
  return names.sort().map((/** @type {string} */ n) => `[${n}=${JSON.stringify(attr(el, n))}]`).join("");
}

/** A field's own words, or "" when only the place drawn tells it from another screen's. @param {any} el @param {any} [root] @returns {string} */
function keyOf(el, root) {
  if (attr(el, "id")) return `#${attr(el, "id")}`;
  if (attr(el, "data-key")) return `[data-key=${JSON.stringify(attr(el, "data-key"))}]`;
  if (!attr(el, "name")) return "";
  const around = [];
  let sure = !root;
  // up to the first id, which is alone in the page: a row's data-id alone may be met in two lists
  for (let up = el.parentElement; up; up = up.parentElement) {
    const words = wordsOf(up);
    if (words) around.unshift(words);
    if (words && (up.localName === "form" || !attr(up, "id") || (root && up !== root && root.contains(up)))) sure = true;
    if (attr(up, "id")) break;
  }
  return sure ? `${around.join(" ")} ${attr(el, "name")}${isCheck(el) ? `=${el.value}` : ""}` : "";
}

/** @param {{ document?: Document }} [options] */
export function createTyped({ document: page = globalThis.document } = {}) {
  /** What was typed, by its field's words, while its field is away. @type {Map<string, string | boolean>} */
  const held = new Map();
  /** The fields someone changed since the last clear(), and the words each had then. @type {WeakMap<any, string>} */
  let touched = new WeakMap();
  /** What a field showed before anyone changed it. @type {WeakMap<any, string | boolean>} */
  const shown = new WeakMap();
  /** What a form's fields held when it was sent: what is typed since is not saved. @type {WeakMap<any, string | boolean>} */
  const sent = new WeakMap();
  let drawing = 0;

  const isField = (/** @type {any} */ el) => !!el?.matches?.(FIELDS);
  /** @type {[string, (e: any) => void][]} */
  const heard = [
    ["focusin", (e) => { if (isField(e.target) && !touched.has(e.target)) shown.set(e.target, now(e.target)); }],
    ["submit", (e) => { for (const el of e.target.querySelectorAll(FIELDS)) sent.set(el, now(el)); }],
    ...["input", "change"].map((type) => /** @type {[string, (e: any) => void]} */ ([type, (e) => {
      const el = e.target;
      if (!isField(el)) return;
      if (!touched.has(el)) touched.set(el, keyOf(el));
      const key = /** @type {string} */ (touched.get(el));
      if (held.has(key)) held.set(key, now(el)); // typed between keep and restore
    }])),
  ];
  for (const [type, hear] of heard) page.addEventListener(type, hear, true);

  /** The fields of a part of the page, each under its own words. @param {any} root @returns {Map<string, any>} */
  function fields(root) {
    const found = new Map(), twice = new Set();
    for (const el of root ? root.querySelectorAll(FIELDS) : []) {
      if (LEFT_OUT.includes(el.type) || attr(el, "data-keep") === "off") continue;
      const key = keyOf(el, root);
      if (!key) continue;
      if (found.has(key)) twice.add(key);
      found.set(key, el);
    }
    for (const key of twice) found.delete(key);
    return found;
  }

  /** Before a drawing: remembers the fields someone changed. @param {any} root */
  function keep(root) {
    for (const [words, el] of fields(root)) {
      if (!touched.has(el)) continue; // drawn meanwhile: what waits for it still waits
      const key = touched.get(el) || words, value = now(el);
      // of radios, only the chosen one says something
      if (value === shown.get(el) || (el.type === "radio" && !value)) held.delete(key);
      else held.set(key, value);
    }
  }

  /** After it: their values back, each in its field. @param {any} root */
  function restore(root) {
    for (const [key, el] of fields(root)) {
      const value = held.get(key);
      if (value === undefined) continue;
      if (!touched.has(el)) shown.set(el, now(el));
      if (put(el, value)) touched.set(el, key);
      // a drawing inside another one: the outer one may write these fields again
      if (drawing < 2) held.delete(key);
    }
  }

  return {
    keep,
    restore,
    /** Draws root again, at once: what is typed in it stays, and the focus with its cursor. @param {HTMLElement} root @param {() => void} draw */
    redraw(root, draw) {
      const was = /** @type {any} */ (page.activeElement);
      const key = was && was !== root && root.contains(was) ? keyOf(was, root) : "";
      let from = null, to = null;
      try { if (key) { from = was.selectionStart; to = was.selectionEnd; } } catch { from = null; } // some fields have none
      // Some browsers say « change » of the field in use as the drawing takes it away, too late for a page that saves on it:
      // said before, the drawing shows what was saved.
      if (key && touched.has(was)) was.blur();
      drawing++;
      /** @type {any} */
      let answered;
      try { keep(root); answered = draw(); } finally { restore(root); drawing--; }
      if (typeof answered?.then === "function") throw new TypeError("typed.redraw: draw at once, and wait for the data before it (or keep, then restore)");
      if (!key || page.activeElement === was) return;
      if (page.activeElement && page.activeElement !== page.body && page.activeElement !== was) return; // the drawing chose another
      const again = root.contains(was) ? [was] : Array.from(root.querySelectorAll("input, select, textarea, button, a[href], summary")).filter((el) => keyOf(el, root) === key);
      if (again.length !== 1) return;
      const el = /** @type {any} */ (again[0]);
      el.focus({ preventScroll: true });
      try { if (typeof from === "number") el.setSelectionRange(from, to); } catch { /* not a field of text */ }
    },
    /**
     * What was saved is no longer kept: at the next drawing its fields take the page's values. What someone typed since the
     * form was sent stays. A form drawn again meanwhile is found by the words of its fields, and shows the page's values.
     * @param {any} saved a form, a field, a part of the page
     */
    forget(saved) {
      /** @type {Map<string, any> | null} */
      let live = null;
      for (const el of !saved ? [] : isField(saved) ? [saved] : saved.querySelectorAll(FIELDS)) {
        const value = sent.has(el) ? sent.get(el) : now(el);
        sent.delete(el);
        const key = touched.get(el);
        if (key === undefined) continue;
        if (held.get(key) === value) held.delete(key);
        if (now(el) === value) { touched.delete(el); shown.delete(el); }
        if (el.isConnected || !key) continue;
        live ??= fields(page);
        const again = live.get(key);
        if (!again || !touched.has(again) || now(again) !== value) continue;
        touched.delete(again);
        if (again.type !== "radio") put(again, /** @type {any} */ (shown.get(again)));
        else for (const r of /** @type {NodeListOf<HTMLInputElement>} */ (page.querySelectorAll("input[type=radio]"))) if (r.name === again.name && r.form === again.form) r.checked = r.defaultChecked;
      }
    },
    /** Everything given up: another record, another screen. What the screen still shows is no longer kept. */
    clear() { held.clear(); touched = new WeakMap(); },
    /** Listens no more. */
    stop() { for (const [type, hear] of heard) page.removeEventListener(type, hear, true); },
  };
}

// What someone has typed and not saved, kept when a part of the page is drawn again: a button of the same screen may
// redraw it, and innerHTML gives back empty fields. A browser module in plain JavaScript, served as it is.
//
//   const typed = createTyped();                         once, as the page starts: it listens to what is typed
//   typed.redraw(el, () => { el.innerHTML = html; });    what is typed in el, and the focus, are found again after it
//   typed.forget(form);                                  once saved (a form or one field), before or after the drawing
//   typed.clear();                                       another record, another screen: nothing goes from one to the other
//
// In two steps, when the drawing comes later or elsewhere: typed.keep(root), then typed.restore(root). A field not drawn
// yet waits for the next restore, until clear().
//
// Kept: a field someone changed (its input or change event) that no longer holds what the page drew. One that nobody
// touched takes the page's new value, whether the page wrote it in its HTML or set it by script.
//
// A field is found again by its id, its data-key, or its name with what is around it, inside what is drawn: an element
// with an id, a data-key or a data-id, or a form with any data- attribute. A field that has none of these, and two that
// answer to the same words, are left out: give them an id. A password, a file, a slider and data-keep="off" are never kept.
//
// A page that draws at each key leaves its number and date fields out of what it draws: a browser does not say what is
// half typed there (« 12. »).

const FIELDS = "input, select, textarea";
const LEFT_OUT = ["file", "range", "button", "submit", "reset", "image", "hidden", "password"];

const isCheck = (/** @type {any} */ el) => el.type === "checkbox" || el.type === "radio";
const drawnOption = (/** @type {any} */ el) => (Array.from(el.options).find((o) => o.defaultSelected) || Array.from(el.options).find((o) => !o.disabled) || { value: "" }).value;
// a list of several choices is read as one text
const chosen = (/** @type {any} */ el, /** @type {(o: any) => boolean} */ of) => JSON.stringify(Array.from(el.options).filter(of).map((/** @type {any} */ o) => o.value));
const now = (/** @type {any} */ el) => (isCheck(el) ? el.checked : el.multiple && el.options ? chosen(el, (/** @type {any} */ o) => o.selected) : el.value);
const drawn = (/** @type {any} */ el) => (isCheck(el) ? el.defaultChecked : el.options ? (el.multiple ? chosen(el, (/** @type {any} */ o) => o.defaultSelected) : drawnOption(el)) : el.defaultValue);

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

/** A field's own words, or "" when nothing inside root tells it from another screen's. @param {any} el @param {any} [root] @returns {string} */
function keyOf(el, root) {
  if (attr(el, "id")) return `#${attr(el, "id")}`;
  if (attr(el, "data-key")) return `[data-key=${JSON.stringify(attr(el, "data-key"))}]`;
  if (!attr(el, "name")) return "";
  const around = [];
  let inside = !root;
  // up to the first id, which is alone in the page: a row's data-id alone may be met in two lists
  for (let up = el.parentElement; up; up = up.parentElement) {
    const words = wordsOf(up);
    if (words) around.unshift(words);
    if (words && root && root.contains(up) && (up !== root || up.localName === "form")) inside = true;
    if (attr(up, "id")) break;
  }
  return inside ? `${around.join(" ")} ${attr(el, "name")}${isCheck(el) ? `=${el.value}` : ""}` : "";
}

/** @param {{ document?: Document }} [options] */
export function createTyped({ document: page = globalThis.document } = {}) {
  /** What was typed, by its field's words, while its field is away. @type {Map<string, string | boolean>} */
  const held = new Map();
  /** The fields someone changed since the last clear(), and the words each had. @type {WeakMap<any, string>} */
  let touched = new WeakMap();
  let drawing = 0;

  const touch = (/** @type {any} */ e) => { const el = e.target; if (el?.matches?.(FIELDS)) touched.set(el, keyOf(el)); };
  for (const type of ["input", "change"]) page.addEventListener(type, touch, true);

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
    for (const [key, el] of fields(root)) {
      if (!touched.has(el)) continue; // drawn meanwhile: what waits for it still waits
      if (now(el) !== drawn(el)) held.set(key, now(el));
      else held.delete(key);
    }
  }

  /** After it: their values back, each in its field. @param {any} root */
  function restore(root) {
    for (const [key, el] of fields(root)) {
      const value = held.get(key);
      if (value === undefined) continue;
      if (!touched.has(el) && put(el, value)) touched.set(el, key);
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
     * What was saved: nothing of it waits, and its fields take the page's own values. A form drawn again since is found
     * by the words of its fields; what someone typed there meanwhile stays.
     * @param {any} saved a form, a field, a part of the page
     */
    forget(saved) {
      const all = !saved ? [] : saved.matches?.(FIELDS) ? [saved] : saved.querySelectorAll(FIELDS);
      /** @type {Map<string, any> | null} */
      let live = null;
      for (const el of all) {
        const key = el.isConnected ? keyOf(el) : touched.get(el);
        const value = now(el);
        if (key && held.get(key) === value) held.delete(key);
        if (touched.has(el)) { touched.delete(el); put(el, drawn(el)); }
        if (el.isConnected || !key) continue;
        live ??= new Map(Array.from(page.querySelectorAll(FIELDS)).filter((f) => touched.has(f)).map((f) => [keyOf(f), f]));
        const again = live.get(key);
        if (again && now(again) === value) { touched.delete(again); put(again, drawn(again)); }
      }
    },
    /** Everything given up: another record, another screen. What the screen still shows is no longer kept. */
    clear() { held.clear(); touched = new WeakMap(); },
    /** Listens no more. */
    stop() { for (const type of ["input", "change"]) page.removeEventListener(type, touch, true); },
  };
}

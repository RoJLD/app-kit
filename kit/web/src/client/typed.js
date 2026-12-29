// What someone has typed and not saved, kept when a part of the page is drawn again: a button of the same screen may
// redraw it, and innerHTML gives back empty fields. A browser module in plain JavaScript, served as it is.
//
//   const typed = createTyped();
//   typed.redraw(el, () => { el.innerHTML = html; });    what is typed in el, and the focus, are found again after it
//   typed.forget(form);                                  once saved: its fields take the page's own values again
//                                                       (a field alone too: typed.forget(input))
//
// In two steps, when the drawing comes later or elsewhere: typed.keep(root), then typed.restore(root). A field not drawn
// yet waits for the next restore; typed.clear() gives everything up (another record opened in the same screen).
//
// A field is « changed » when its value is no longer the one the page drew (defaultValue, defaultChecked, the option drawn
// selected): one nobody touched takes the new value the server gives. So a page draws its values in its HTML, or sets
// them before anyone types.
//
// A field is found again by its id, else its data-key, else its name with the nearest element around it that has an id, a
// data-key or a data-id (or, for a form, any data- attribute). Two fields that answer to the same words are both left out:
// what is typed never lands in a neighbour's field. A password, a file, a slider and data-keep="off" are never kept.

const FIELDS = "input, select, textarea";
const LEFT_OUT = ["file", "range", "button", "submit", "reset", "image", "hidden", "password"];
const isCheck = (/** @type {any} */ el) => el.type === "checkbox" || el.type === "radio";
const drawnOption = (/** @type {any} */ el) => (Array.from(el.options).find((o) => o.defaultSelected) || Array.from(el.options).find((o) => !o.disabled) || { value: "" }).value;
// a list of several choices is read as one text
const chosen = (/** @type {any} */ el, /** @type {(o: any) => boolean} */ of) => JSON.stringify(Array.from(el.options).filter(of).map((/** @type {any} */ o) => o.value));
const now = (/** @type {any} */ el) => (isCheck(el) ? el.checked : el.multiple && el.options ? chosen(el, (/** @type {any} */ o) => o.selected) : el.value);
const drawn = (/** @type {any} */ el) => (isCheck(el) ? el.defaultChecked : el.options ? (el.multiple ? chosen(el, (/** @type {any} */ o) => o.defaultSelected) : drawnOption(el)) : el.defaultValue);

/** @param {any} el @param {any} value */
function put(el, value) {
  if (isCheck(el)) el.checked = value;
  else if (el.multiple && el.options) { const values = JSON.parse(value); for (const o of el.options) o.selected = values.includes(o.value); }
  else if (!el.options || Array.from(el.options).some((o) => o.value === value)) el.value = value; // a choice no longer offered stays the page's
}

/** The words an element is found by, or "". @param {any} el @returns {string} */
function wordsOf(el) {
  if (el.id) return `#${el.id}`;
  const data = Array.from(el.attributes || []).filter((a) => a.name === "data-key" || a.name === "data-id" || (el.tagName === "FORM" && a.name.startsWith("data-")));
  return data.map((a) => `[${a.name}=${JSON.stringify(a.value)}]`).sort().join("");
}
/** A field's own words, or "". @param {any} el @returns {string} */
function keyOf(el) {
  if (el.id) return `#${el.id}`;
  const key = el.getAttribute?.("data-key");
  if (key) return `[data-key=${JSON.stringify(key)}]`;
  if (!el.name) return "";
  const choice = el.type === "radio" || el.type === "checkbox" ? `=${el.value}` : "";
  const around = [];
  // up to the first id, which is alone in the page: a row's data-id alone may be met in two lists
  for (let up = el.parentElement; up; up = up.parentElement) {
    const words = wordsOf(up);
    if (words) around.unshift(words);
    if (up.id) break;
  }
  return `${around.join(" ")} ${el.name}${choice}`;
}

export function createTyped() {
  /** @type {Map<string, string | boolean>} */
  const held = new Map();

  /** The fields of a part of the page, each under its own words. @param {ParentNode | null} root @returns {Map<string, any>} */
  function fields(root) {
    const found = new Map(), twice = new Set();
    const all = !root ? [] : /** @type {any} */ (root).matches?.(FIELDS) ? [root] : /** @type {any} */ (root).querySelectorAll(FIELDS);
    for (const el of all) {
      if (LEFT_OUT.includes(el.type) || el.getAttribute?.("data-keep") === "off") continue;
      const key = keyOf(el);
      if (!key) continue;
      if (found.has(key)) twice.add(key);
      found.set(key, el);
    }
    for (const key of twice) found.delete(key);
    return found;
  }

  /** Before a drawing: remembers the fields someone changed. @param {ParentNode | null} root */
  function keep(root) {
    for (const [key, el] of fields(root)) {
      if (now(el) !== drawn(el)) held.set(key, now(el));
      else held.delete(key);
    }
  }

  /** After it: their values back, each in its field. @param {ParentNode | null} root */
  function restore(root) {
    for (const [key, el] of fields(root)) {
      if (!held.has(key)) continue;
      put(el, held.get(key));
      held.delete(key);
    }
  }

  return {
    keep,
    restore,
    /** Draws root again; what is typed in it stays, and the focus with its cursor. @param {HTMLElement} root @param {() => void} draw */
    redraw(root, draw) {
      const was = /** @type {any} */ (root.ownerDocument.activeElement);
      const key = was && was !== root && root.contains(was) ? keyOf(was) : "";
      let from = null, to = null;
      try { if (key) { from = was.selectionStart; to = was.selectionEnd; } } catch { from = null; } // some fields have none
      keep(root);
      try { draw(); } finally { restore(root); }
      if (!key || root.contains(was)) return;
      const active = root.ownerDocument.activeElement;
      if (active && active !== root.ownerDocument.body) return; // the drawing chose another
      const again = Array.from(root.querySelectorAll("input, select, textarea, button, a[href], summary")).filter((el) => keyOf(el) === key);
      if (again.length !== 1) return;
      const el = /** @type {any} */ (again[0]);
      el.focus({ preventScroll: true });
      try { if (typeof from === "number") el.setSelectionRange(from, to); } catch { /* not a field of text */ }
    },
    /**
     * What was saved, or given up: the page's own values again, in root's fields and in what waits. With names, only the
     * fields of these ids. @param {any} root a form, a field, a part of the page, or null @param {(string | RegExp)[]} ids
     */
    forget(root, ...ids) {
      const is = (/** @type {string} */ id) => ids.some((x) => (typeof x === "string" ? x === id : x.test(id)));
      const all = fields(root);
      if (ids.length) for (const key of [...held.keys()]) if (key.startsWith("#") && is(key.slice(1))) held.delete(key);
      for (const [key, el] of all) {
        if (ids.length && !is(el.id)) continue;
        held.delete(key);
        put(el, drawn(el));
      }
    },
    /** Everything given up: another record, another screen. */
    clear: () => held.clear(),
  };
}

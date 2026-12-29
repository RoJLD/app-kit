// @vitest-environment happy-dom
// What is typed and not saved survives a redraw (client/typed.js), on an invented page.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTyped } from "../src/client/typed.js";

let root: HTMLElement, typed: ReturnType<typeof createTyped>;
const at = <T extends HTMLElement = HTMLInputElement>(sel: string) => root.querySelector<T>(sel)!;
const draw = (html: string) => { root.innerHTML = html; };
const told = (el: Element, type = "input") => el.dispatchEvent(new Event(type, { bubbles: true }));
/** As someone does: the value, then its event. */
const type = (el: HTMLInputElement, v: string | boolean) => { if (typeof v === "boolean") el.checked = v; else el.value = v; told(el); return el; };
const values = () => [...root.querySelectorAll("input")].map((e) => e.value);

beforeEach(() => { document.body.innerHTML = '<main id="here"></main>'; root = document.querySelector("main")!; typed = createTyped(); });
afterEach(() => typed.stop());

describe("what is typed, drawn again", () => {
  it("comes back: a text, a tick, a choice, several choices, a note", () => {
    const html = `<input id="name" value="Fern"><input id="sun" type="checkbox"><select id="stage"><option>young<option>adult</select>
      <select id="rooms" multiple><option>hall<option>kitchen<option>attic</select><textarea id="note"></textarea>`;
    draw(html);
    type(at("#name"), "Ivy"); type(at("#sun"), true); type(at("#stage"), "adult"); type(at("#note"), "by the door");
    for (const i of [0, 2]) at<HTMLSelectElement>("#rooms").options[i]!.selected = true;
    told(at("#rooms"), "change");
    // again and again: what was put back is still what someone typed
    for (let i = 0; i < 3; i++) typed.redraw(root, () => draw(html));
    expect([at("#name").value, at("#sun").checked, at("#stage").value, at("#note").value]).toEqual(["Ivy", true, "adult", "by the door"]);
    expect([...at<HTMLSelectElement>("#rooms").options].map((o) => o.selected)).toEqual([true, false, true]);
  });

  it("leaves a field nobody touched to the page, though a script set it, and a choice no longer offered", () => {
    const page = (days: string, zones: string) => { draw(`<input id="pot" value="${days}"><input id="days"><select id="zone"><option value="">none${zones}</select>`); at("#days").value = days; };
    page("12", "<option>south");
    type(at("#zone"), "south");
    typed.redraw(root, () => page("15", ""));
    expect([at("#pot").value, at("#days").value, at("#zone").value]).toEqual(["15", "15", ""]);
  });

  it("keeps the radio chosen by hand, and the page's when it is no longer offered", () => {
    const radios = (...of: string[]) => `<form id="f">${of.map((v) => `<input type="radio" name="size" value="${v}"${v === "s" ? " checked" : ""}>`).join("")}</form>`;
    const picked = () => [...root.querySelectorAll<HTMLInputElement>("input")].filter((e) => e.checked).map((e) => e.value);
    draw(radios("s", "m", "l"));
    type(at("[value=m]"), true);
    typed.redraw(root, () => draw(radios("s", "m", "l")));
    expect(picked()).toEqual(["m"]);
    typed.redraw(root, () => draw(radios("s", "l")));
    expect(picked()).toEqual(["s"]);
    draw(radios("m", "s", "l"));
    for (const v of ["l", "m", "l"]) type(at(`[value=${v}]`), true);
    typed.redraw(root, () => draw(radios("m", "s")));
    expect(picked()).toEqual(["s"]);
  });

  it("keeps a field emptied by hand when a script had filled it, and one put back as it was", () => {
    const page = (v: string) => { draw('<input id="a"><input id="b" type="checkbox"><input id="c">'); at("#a").value = v; at("#b").checked = true; at("#c").value = v; };
    page("15");
    type(at("#a"), ""); type(at("#b"), false); type(at("#c"), "16"); type(at("#c"), "15");
    typed.redraw(root, () => page("20"));
    expect([at("#a").value, at("#b").checked, at("#c").value]).toEqual(["", false, "15"]);
  });

  it("keeps what is typed over what a script writes in a field the drawing left there", () => {
    draw('<input id="a">');
    type(at("#a"), "Rinse");
    typed.redraw(root, () => { at("#a").value = "Fern"; });
    expect(at("#a").value).toBe("Rinse");
  });

  it("keeps a row, or a part of a form, drawn alone, and a form a script marks as busy", () => {
    const html = '<form data-dev="7"><div><input name="task"></div></form><p data-id="3"><input name="days"></p>';
    draw(html);
    type(at("[name=task]"), "Rinse"); type(at("[name=days]"), "30");
    const row = at("[data-id]"), part = at("form div");
    typed.redraw(row, () => { row.innerHTML = '<input name="days">'; });
    typed.redraw(part, () => { part.innerHTML = '<input name="task">'; });
    expect(values()).toEqual(["Rinse", "30"]);
    at("form").dataset.busy = "1";
    typed.redraw(root, () => draw(html));
    expect(values()).toEqual(["Rinse", "30"]);
  });

  it("finds a field with no id by its name and what is around it, wherever its row went", () => {
    // a form's own field may be named « id »
    const rows = (...ids: string[]) => ids.map((id) => `<form data-dev="${id}"><input name="task"><input name="id" type="hidden"></form><p data-id="${id}"><input name="days" value="7"></p>`).join("");
    draw(rows("a", "b"));
    type(at('[data-dev=b] [name="task"]'), "Rinse"); type(at('[data-id=b] [name="days"]'), "30");
    typed.redraw(root, () => draw(rows("c", "b", "a")));
    expect(values().filter((_v, i) => i % 3 !== 1)).toEqual(["", "7", "Rinse", "30", "", "7"]);
    typed.redraw(root, () => draw(rows("a", "c")));
    expect(values().filter((_v, i) => i % 3 !== 1)).toEqual(["", "7", "", "7"]);
  });

  it("never gives another field what cannot be told apart, in a row or from another screen", () => {
    const html = '<form id="f"><input name="task"><input name="task"></form><input name="title">';
    draw(html);
    type(root.querySelectorAll("input")[1]!, "Rinse"); type(at("[name=title]"), "One");
    typed.redraw(root, () => draw(html));
    expect(values()).toEqual(["", "", ""]);
  });

  it("leaves out a password and what asks to be", () => {
    const html = '<input id="key" type="password"><input id="q" data-keep="off">';
    draw(html);
    type(at("#key"), "typed"); type(at("#q"), "typed");
    typed.redraw(root, () => draw(html));
    expect(values()).toEqual(["", ""]);
  });

  it("keeps the focus and the cursor, unless the drawing chose another", () => {
    const html = '<form id="add"><input name="task"><button name="go">Go</button></form><input id="other">';
    draw(html);
    type(at("[name=task]"), "Rinse").focus(); at("[name=task]").setSelectionRange(2, 3);
    typed.redraw(root, () => draw(html));
    expect(document.activeElement).toBe(at("[name=task]"));
    expect([at("[name=task]").selectionStart, at("[name=task]").selectionEnd]).toEqual([2, 3]);
    typed.redraw(root, () => { draw(html); at("#other").focus(); });
    expect(document.activeElement).toBe(at("#other"));
  });

  it("says « change » once, as the field is left, however often it was drawn again under the hand", () => {
    const sent: string[] = [], onChange = (e: Event) => sent.push((e.target as HTMLInputElement).value);
    root.addEventListener("change", onChange);
    const page = () => typed.redraw(root, () => draw('<input id="note"><input id="days" value="7">'));
    page();
    at("#days").focus(); type(at("#days"), "3");
    page(); page();
    expect([sent, values(), document.activeElement === at("#days")]).toEqual([[], ["", "3"], true]);
    type(at("#days"), "30");
    page();
    at("#days").blur();
    expect(sent).toEqual(["30"]);
    // the browser said it itself
    at("#days").focus(); type(at("#days"), "31"); page(); type(at("#days"), "32"); told(at("#days"), "change"); at("#days").blur();
    expect(sent).toEqual(["30", "32"]);
    // back to what the page shows: nothing to save
    at("#days").focus(); type(at("#days"), "8"); page(); type(at("#days"), "7"); at("#days").blur();
    expect(sent).toEqual(["30", "32"]);
  });

  it("says it too on Enter, when the drawing gave the focus elsewhere, and when the field comes back later", () => {
    const sent: string[] = [];
    root.addEventListener("change", (e) => sent.push((e.target as HTMLInputElement).value));
    const html = '<input id="days" value="7"><input id="note">', use = (v: string) => { at("#days").focus(); type(at("#days"), v); };
    draw(html); use("30");
    typed.redraw(root, () => draw(html));
    at("#days").dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", bubbles: true }));
    at("#days").blur();
    expect(sent).toEqual(["30"]);
    use("31");
    typed.redraw(root, () => { draw(html); at("#note").focus(); });
    expect(sent).toEqual(["30", "31"]);
    use("32");
    typed.redraw(root, () => draw("<p>Wait</p>"));
    expect(sent).toEqual(["30", "31"]);
    typed.redraw(root, () => draw(html));
    expect([sent, at("#days").value]).toEqual([["30", "31", "32"], "32"]);
    use("33");
    typed.redraw(root, () => { const el = at("#days"); el.remove(); root.append(el); });
    at("#days").blur();
    expect(sent).toEqual(["30", "31", "32", "33"]);
    use("34");
    typed.redraw(at("#note"), () => typed.redraw(root, () => draw(html))); // a part asks for the whole
    at("#days").blur();
    expect(sent).toEqual(["30", "31", "32", "33", "34"]);
  });

  it("holds through a drawing inside another, and two in a row before the return", () => {
    const html = '<input id="a"><section id="in"><input id="b"></section>';
    draw(html);
    type(at("#a"), "1"); type(at("#b"), "2");
    typed.redraw(root, () => { draw(html); typed.redraw(at("#in"), () => { at("#in").innerHTML = '<input id="b">'; }); });
    expect(values()).toEqual(["1", "2"]);
    // a browser says « change » of the field in use as it is taken away: its handler draws, then the first drawing writes over
    typed.redraw(root, () => { typed.redraw(root, () => draw(html)); draw(html); });
    expect(values()).toEqual(["1", "2"]);
  });

  it("is put back even when the drawing fails halfway; a drawing that waits is refused", () => {
    draw('<input id="a">'); type(at("#a"), "1");
    expect(() => typed.redraw(root, () => { draw('<input id="a">'); throw new Error("no"); })).toThrow("no");
    expect(at("#a").value).toBe("1");
    expect(() => typed.redraw(root, async () => {})).toThrow(/draw at once/);
  });
});

describe("what was saved or given up", () => {
  const FORM = '<form id="add"><input name="task"><input id="days" value="7"></form><input id="name" value="Fern"><input id="note">';
  const fill = () => { draw(FORM); type(at("[name=task]"), "Rinse"); type(at("#days"), "30"); type(at("#name"), "Ivy"); type(at("#note"), "spots"); };

  it("is not typed again: a form, a field", () => {
    fill();
    typed.saving(at("#add"))(); typed.saving(at("#note"))();
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["", "7", "Ivy", ""]);
  });

  it("is found again when the page was drawn during the save, but not what someone typed since", () => {
    fill();
    const saved = typed.saving(at("#add"));
    typed.redraw(root, () => draw(FORM));
    type(at("#days"), "31");
    saved();
    expect(values()).toEqual(["", "31", "Ivy", "spots"]);
    // the form gone meanwhile: nothing of it waits
    const again = typed.saving(at("#add"));
    typed.redraw(root, () => draw(""));
    again();
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["", "7", "Ivy", "spots"]);
  });

  it("changes nothing on the screen, whatever the page did there, and keeps what was typed during the save", () => {
    fill();
    let saved = typed.saving(at("#add"));
    told(at("#days"), "change"); // the field is left: nothing more was typed
    at("[name=task]").value = "";  // the page empties its form
    saved();
    expect(values()).toEqual(["", "30", "Ivy", "spots"]);
    type(at("#days"), "30"); type(at("[name=task]"), "Prune");
    saved = typed.saving(at("#add"));
    type(at("#days"), "45");
    saved();
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["", "45", "Ivy", "spots"]);
  });

  it("keeps the old value put back during the save", () => {
    fill();
    const saved = typed.saving(at("#name"));
    type(at("#name"), "Fern");
    saved();
    typed.redraw(root, () => draw(FORM.replace("Fern", "Ivy")));
    expect(at("#name").value).toBe("Fern");
  });

  it("is not typed again when the field is left after its save", () => {
    fill();
    typed.saving(at("#name"))();
    told(at("#name"), "change");
    typed.redraw(root, () => draw(FORM.replace("Fern", "Elm")));
    expect(at("#name").value).toBe("Elm");
  });

  it("goes with the form's own reset", () => {
    fill();
    told(at("#add"), "reset");
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["", "7", "Ivy", "spots"]);
  });

  it("leaves the cursor where it is in a field that saves itself and is still in use", () => {
    draw('<input id="name" value="Fern">');
    const name = type(at("#name"), "Ivy"), saved = typed.saving(name);
    name.focus(); name.setSelectionRange(3, 3);
    typed.redraw(root, () => draw('<input id="name" value="Fern">')); // another answer, during the save
    saved();
    expect([at("#name").value, at("#name").selectionStart]).toEqual(["Ivy", 3]);
    typed.redraw(root, () => draw('<input id="name" value="Ivy">'));
    expect([at("#name").value, document.activeElement === at("#name"), at("#name").selectionStart]).toEqual(["Ivy", true, 3]);
    // no longer kept: the page's next value is taken
    typed.redraw(root, () => draw('<input id="name" value="Moss">'));
    expect(at("#name").value).toBe("Moss");
  });

  it("goes with the reset of its own form, wherever the field is", () => {
    const TIED = '<form id="f"></form><form id="g"></form><input id="mine" form="f"><input id="other" form="g">';
    draw(TIED);
    type(at("#mine"), "typed"); type(at("#other"), "typed");
    told(at("#f"), "reset");
    typed.redraw(root, () => draw(TIED));
    expect(values()).toEqual(["", "typed"]);
  });

  it("is kept when the save failed, and let go by the one that did it", () => {
    fill();
    typed.saving(at("#add")); // it failed: never called
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["Rinse", "30", "Ivy", "spots"]);
    const saved = typed.saving(at("#add"));
    saved();
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["", "7", "Ivy", "spots"]);
  });

  it("does not take the text of the record that came in the same fields meanwhile", () => {
    fill();
    const saved = typed.saving(at("#add"));
    typed.clear();
    type(at("[name=task]"), "Prune");
    saved();
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["Prune", "7", "Fern", ""]);
  });

  it("gives a radio group drawn again since its own choice back", () => {
    const html = '<form id="f"><input type="radio" name="size" value="s" checked><input type="radio" name="size" value="m"></form>';
    draw(html);
    type(at("[value=m]"), true);
    let saved = typed.saving(at("#f"));
    typed.redraw(root, () => draw(html));
    saved();
    expect([at("[value=s]").checked, at("[value=m]").checked]).toEqual([true, false]);
    // chosen by the page's script
    const page = () => { draw(html.replace(" checked", "")); at("[value=s]").checked = true; };
    page(); type(at("[value=m]"), true);
    saved = typed.saving(at("#f"));
    typed.redraw(root, page);
    saved();
    expect([at("[value=s]").checked, at("[value=m]").checked]).toEqual([true, false]);
  });

  it("waits for a field drawn later, unless cleared meanwhile", () => {
    fill();
    typed.redraw(root, () => draw(""));
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["Rinse", "30", "Ivy", "spots"]);
    typed.redraw(root, () => draw(""));
    typed.clear();
    typed.redraw(root, () => draw(FORM));
    expect(values()).toEqual(["", "7", "Fern", ""]);
  });

  it("does not go from a record to another in the same form", () => {
    fill();
    typed.clear();
    typed.redraw(root, () => draw(FORM.replace("Fern", "Moss")));
    expect(values()).toEqual(["", "7", "Moss", ""]);
  });
});

// @vitest-environment happy-dom
// What is typed and not saved survives a redraw (client/typed.js), on an invented page.
import { beforeEach, describe, expect, it } from "vitest";
import { createTyped } from "../src/client/typed.js";

let root: HTMLElement;
const at = <T extends HTMLElement = HTMLInputElement>(sel: string) => root.querySelector<T>(sel)!;
beforeEach(() => { document.body.innerHTML = "<main></main>"; root = document.querySelector("main")!; });
const draw = (html: string) => { root.innerHTML = html; };

describe("what is typed, drawn again", () => {
  it("comes back: a text, a tick, a choice, several choices, a note", () => {
    const html = `<input id="name" value="Fern"><input id="sun" type="checkbox"><select id="stage"><option>young<option>adult</select>
      <select id="rooms" multiple><option>hall<option>kitchen<option>attic</select><textarea id="note"></textarea>`;
    draw(html);
    at("#name").value = "Ivy"; at("#sun").checked = true; at("#stage").value = "adult"; at("#note").value = "by the door";
    for (const i of [0, 2]) at<HTMLSelectElement>("#rooms").options[i]!.selected = true;
    createTyped().redraw(root, () => draw(html));
    expect([at("#name").value, at("#sun").checked, at("#stage").value, at("#note").value]).toEqual(["Ivy", true, "adult", "by the door"]);
    expect([...at<HTMLSelectElement>("#rooms").options].map((o) => o.selected)).toEqual([true, false, true]);
  });

  it("leaves a field nobody touched to the page, and a choice no longer offered", () => {
    draw('<input id="pot" value="12"><select id="zone"><option value="">none<option>south</select>');
    at("#zone").value = "south";
    createTyped().redraw(root, () => draw('<input id="pot" value="15"><select id="zone"><option value="">none</select>'));
    expect([at("#pot").value, at("#zone").value]).toEqual(["15", ""]);
  });

  it("finds a field with no id by its name and what is around it, wherever its row went", () => {
    const rows = (...ids: string[]) => ids.map((id) => `<form data-dev="${id}"><input name="task"></form><p data-id="${id}"><input name="days" value="7"></p>`).join("");
    draw(rows("a", "b"));
    at('[data-dev=b] [name="task"]').value = "Rinse"; at('[data-id=b] [name="days"]').value = "30";
    createTyped().redraw(root, () => draw(rows("c", "b", "a")));
    expect([...root.querySelectorAll("input")].map((e) => e.value)).toEqual(["", "7", "Rinse", "30", "", "7"]);
  });

  it("never gives a neighbour what cannot be told apart", () => {
    const html = '<div><input name="task"></div><div><input name="task"></div>';
    draw(html);
    root.querySelectorAll("input")[1]!.value = "Rinse";
    createTyped().redraw(root, () => draw(html));
    expect([...root.querySelectorAll("input")].map((e) => e.value)).toEqual(["", ""]);
  });

  it("leaves out a password and what asks to be", () => {
    const html = '<input id="key" type="password"><input id="q" data-keep="off">';
    draw(html);
    at("#key").value = "typed"; at("#q").value = "typed";
    createTyped().redraw(root, () => draw(html));
    expect([at("#key").value, at("#q").value]).toEqual(["", ""]);
  });

  it("keeps the focus and the cursor, unless the drawing chose another", () => {
    const html = '<form id="add"><input name="task"><button name="go">Go</button></form><input id="other">';
    const typed = createTyped();
    draw(html);
    at("[name=task]").value = "Rinse"; at("[name=task]").focus(); at("[name=task]").setSelectionRange(2, 3);
    typed.redraw(root, () => draw(html));
    expect(document.activeElement).toBe(at("[name=task]"));
    expect([at("[name=task]").selectionStart, at("[name=task]").selectionEnd]).toEqual([2, 3]);
    typed.redraw(root, () => { draw(html); at("#other").focus(); });
    expect(document.activeElement).toBe(at("#other"));
  });
});

describe("what was saved or given up", () => {
  it("is not typed again: a form, a field", () => {
    const html = '<form id="add"><input name="task"><input id="days" value="7"></form><input id="name" value="Fern"><input id="hl-note">';
    const typed = createTyped();
    draw(html);
    at("[name=task]").value = "Rinse"; at("#days").value = "30"; at("#name").value = "Ivy"; at("#hl-note").value = "spots";
    typed.forget(at("#add"));
    typed.forget(at("#hl-note"));
    typed.redraw(root, () => draw(html));
    expect([at("[name=task]").value, at("#days").value, at("#name").value, at("#hl-note").value]).toEqual(["", "7", "Ivy", ""]);
  });

  it("waits for a field drawn later, unless forgotten or cleared meanwhile", () => {
    const html = '<input id="a"><input id="b">', typed = createTyped();
    const away = () => { draw(html); at("#a").value = "1"; at("#b").value = "2"; typed.keep(root); draw(""); typed.restore(root); typed.keep(root); };
    away(); typed.forget(root, "a"); draw(html); typed.restore(root);
    expect([at("#a").value, at("#b").value]).toEqual(["", "2"]);
    away(); typed.clear(); draw(html); typed.restore(root);
    expect([at("#a").value, at("#b").value]).toEqual(["", ""]);
  });

  it("is put back even when the drawing fails halfway", () => {
    const typed = createTyped();
    draw('<input id="a">'); at("#a").value = "1";
    expect(() => typed.redraw(root, () => { draw('<input id="a">'); throw new Error("no"); })).toThrow("no");
    expect(at("#a").value).toBe("1");
  });
});

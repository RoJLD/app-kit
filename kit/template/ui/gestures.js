/* The hub kit's page gestures: undo instead of asking, a sheet to add or change a record, and where the page is (kit
   0.61.1, ADR-2026-12-25-kit-page-base). A classic script, no build step, no dependency:
   <script src="/ui/gestures.js"></script> adds to globalThis.hubui (created when hubui.js is not there). Load tokens.css
   and base.css first; motion.js, when the page loads it, moves what comes and goes.

   - hubui.toast(text, o): says what was just done, at the bottom of the page. With o.undo (a function, which may answer a
     promise), a button « Annuler »: a deletion is done at once and taken back, rather than asked about first. One toast
     at a time: a new one takes the place of the last, whose undo goes with it. It leaves after o.ms (5 s, 10 s with an
     undo), never while the pointer or the focus is on it. A page with its own bar at the bottom says its height in
     --ui-bottom-bar (:root { --ui-bottom-bar: 56px }), or marks it data-bottom-bar and it is measured: the toast stays above it. Shown inside the open dialog, if there is one, or the
     element shown full screen: the page behind it cannot be clicked. An undo that fails says so. Returns { el, close() }.
   - hubui.sheet(o): a dialog with a title (o.title), what o.body puts in it (a node, or a function given the element to
     fill) and its buttons. With o.submit, it is a form: o.submit(values, form) saves and may answer a promise; the
     button is busy meanwhile, a failure is written in the sheet, which stays open with what was typed; submit throws
     hubui.invalid({ field: "message" }) for what a field gets wrong: each message goes under its field. values: each
     named field's text (a ticked box true or false, a field met several times a list). o.ok names the button, o.cancel
     the one that closes, o.danger colours the first. o.actions: other buttons, [{ text, run(values, form), danger }], for
     what is not saving (« Supprimer » in a record's sheet): run works as submit does, without the browser's own checks
     of the fields. Closing with something typed asks once, in the sheet. o.from: the element it grows from.
     o.body is called with the sheet already in the page. With no field to fill, the closing button has the focus when
     the other one is a danger, so Enter erases nothing. Resolves to what submit or run answered (true when that is undefined), or null when it was closed.
   - hubui.ask(o): a question before what cannot be undone: { title, text, ok, cancel, danger }. Resolves to true or false.
   - hubui.follow(records, o): draws a page from its records (@hub/web-kit/client/records): o.draw() once they are read,
     then at each change. Above o.main (an element or a selector), a line says that they open, that it is long, or why they
     do not, with a button to try again; o.main keeps what it holds, and cannot be used until they are read. Then the
     line is for what did not save, with « Réessayer » and « Abandonner », and for records that nothing keeps. Returns a function that stops.
     A drawing that replaces the element in use gives the focus back to the one of the same id, a field's cursor included:
     give an id to what is redrawn and can be used. route.refresh does the same, and hubui.inPlace(draw) for any other drawing.
     An id that would be too long for each button of a list: data-key, unique in the page too.
     data-keep on a field or a <details> so named: its text, or its being open, goes to the one that replaces it.
   - hubui.undoKeys(records, o): Ctrl+Z (Cmd+Z) takes back the page's last write, step by step, Ctrl+Maj+Z or Ctrl+Y makes
     it again; a toast names the step (the label given to records.put, remove or write), with the opposite button. In a
     field these keys stay the field's own; under an open dialog they do nothing, unless o.dialog(it) says yes (a record shown in a drawer). o.done(label, redone, records) is called after
     each. o.about(): what the keys are limited to, as records.undo takes it ({ list, id } of the open record). Returns { undo(), redo(), stop() }, the first two for the page's own buttons.
   - hubui.route(o): where the page is, in its address: #voyages for a view, #voyages-<id> for a record: the one form
     that a Claude artifact's own address carries too, when the id is made of letters, digits and hyphens. o.views: the
     views' names, the first one the home; o.show(view, id, route) draws, first at once (route is what this returns, for
     the links it draws). An address it does not know shows the home. Links are
     plain links (<a href="#voyages">, or route.href("voyages", id)): those of a view's own address carry
     aria-current="page". A record opens at its top; coming back from it to the view that
     opened it finds that view where it was. o.scroll: false leaves the page where it is, for a record shown beside its
     list. o.title(view,
     id) names the tab, o.main (an element) takes the focus at each change, never at the first. Returns { view(), id(),
     go(view, id, o), href(view, id), refresh(), stop() }. go's o.stay: true, or data-stay on a link: the page stays where it
     is and so does the focus, for a change inside what is shown (a tab, the next week); a redrawn element is found again by its id.
   Every text is written with textContent. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;
  var fr = /^fr\b/i.test((doc.documentElement && doc.documentElement.lang) || "fr");
  var words = fr
    ? { undo: "Annuler", undoFailed: "L'annulation a échoué : ", save: "Enregistrer", cancel: "Annuler", close: "Fermer", ok: "Confirmer",
        failed: "Pas enregistré : ", undone: "Échec : ", unsaved: "La saisie n'est pas enregistrée.", stay: "Continuer la saisie", drop: "Fermer sans enregistrer",
        opening: "Ouverture…", slow: "Ouverture… C'est plus long que d'habitude.", shut: "Les données ne s'ouvrent pas : ", retry: "Réessayer",
        one: "Une modification n'est pas enregistrée : ", many: " modifications ne sont pas enregistrées : ", discard: "Abandonner",
        stale: "Les données ne se mettent plus à jour : ", undid: "Annulé", notUndone: "Impossible d'annuler", notRedone: "Impossible de rétablir", changed: "C'est modifié ailleurs depuis.", redid: "Rétabli", redo: "Rétablir", colon: " : ",
        kept: " Ce qui a changé depuis est resté tel quel.", lost: "Rien n'est gardé dans cette vue : tout s'efface quand elle se ferme." }
    : { undo: "Undo", undoFailed: "The undo failed: ", save: "Save", cancel: "Cancel", close: "Close", ok: "Confirm",
        failed: "Not saved: ", undone: "Failed: ", unsaved: "What you typed is not saved.", stay: "Keep typing", drop: "Close without saving",
        opening: "Opening…", slow: "Opening… This is longer than usual.", shut: "The data does not open: ", retry: "Try again",
        one: "One change is not saved: ", many: " changes are not saved: ", discard: "Give up",
        stale: "The data is no longer kept up to date: ", undid: "Undone", notUndone: "Cannot undo", notRedone: "Cannot redo", changed: "It was changed elsewhere since.", redid: "Done again", redo: "Redo", colon: ": ",
        kept: " What changed since was left as it is.", lost: "Nothing is kept in this view: closing it erases everything." };

  function node(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function button(text, cls) { var b = node("button", cls, text); b.type = "button"; return b; }
  // Draws, then gives the focus back to the element of the same id when the one in use was replaced.
  // An element's name through a drawing: its id, else its data-key, for the same button in each row of a list.
  function nameOf(e) {
    if (!e || e === doc.body) return null;
    var key = e.getAttribute("data-key");
    return e.id ? { id: e.id } : key ? { key: key } : null;
  }
  function named(name) {
    if (name.id) return doc.getElementById(name.id);
    return Array.prototype.filter.call(doc.querySelectorAll("[data-key]"), function (e) { return e.getAttribute("data-key") === name.key; })[0] || null;
  }
  function inPlace(draw) {
    var was = doc.activeElement, id = nameOf(was), from = null, to = null;
    try { if (id) { from = was.selectionStart; to = was.selectionEnd; } } catch (e) { from = null; }   // (some fields have none)
    // What data-keep asks to find again: a text being typed, an open <details>.
    var kept = Array.prototype.map.call(doc.querySelectorAll("[data-keep]"), function (e) {
      return { el: e, id: nameOf(e), value: e.value, open: e.open };
    });
    draw();
    kept.forEach(function (k) {
      var e = k.id && named(k.id);
      if (!e || e === k.el) return;
      if (e.tagName === "DETAILS") e.open = k.open; else if (typeof k.value === "string") e.value = k.value;
    });
    if (!id || doc.activeElement === was && doc.contains(was)) return;
    if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement !== was) return;   // the drawing chose another
    var now = named(id);
    if (!now) return;
    now.focus({ preventScroll: true });
    try { if (typeof from === "number") now.setSelectionRange(from, to); } catch (e) { /* not a field of text */ }
  }
  hubui.inPlace = inPlace;
  function why(e) { return e && e.message ? e.message : String(e); }

  // ---------------------------------------------------------------- the toast

  var toastEl = null, current = null;

  function toast(text, o) {
    o = o || {};
    if (!toastEl) {
      toastEl = node("div", "ui-toast");
      toastEl.setAttribute("role", "status");   // read out by a screen reader, without taking the focus
      toastEl.hidden = true;
    }
    if (current) current.end();
    var home = null;
    // Where it can be seen and clicked: the last open dialog, else what is full screen, else the page.
    function settle() {
      if (home && home !== doc.body) home.removeEventListener("close", settle);
      var dialogs = Array.prototype.filter.call(doc.querySelectorAll("dialog"), function (d) { return d.open; });
      home = dialogs.length ? dialogs[dialogs.length - 1] : doc.fullscreenElement || doc.body;
      if (toastEl.parentNode !== home) home.appendChild(toastEl);
      if (home !== doc.body) home.addEventListener("close", settle);
    }
    settle();

    var ms = o.ms || (o.undo ? 10000 : 5000);
    var timer = null, over = false;
    var watcher = null;
    // How far up the page's own bar goes, from the bottom of the window: a floating one counts with the gap below it.
    function measure() {
      var foot = doc.querySelector("[data-bottom-bar]"), r = foot && foot.getBoundingClientRect();
      var up = r && r.height ? Math.max(0, root.innerHeight - r.top) + "px" : "";
      if (toastEl.style.getPropertyValue("--ui-bottom-bar") === up) return;
      if (up) toastEl.style.setProperty("--ui-bottom-bar", up); else toastEl.style.removeProperty("--ui-bottom-bar");
    }
    function wait() { root.clearTimeout(timer); timer = root.setTimeout(close, ms); }
    function hold() { root.clearTimeout(timer); }
    function end() {
      over = true;
      root.clearTimeout(timer);
      home.removeEventListener("close", settle);
      root.removeEventListener("resize", measure);
      if (watcher) watcher.disconnect();
      doc.removeEventListener("fullscreenchange", settle);
      ["pointerenter", "focusin"].forEach(function (t) { toastEl.removeEventListener(t, hold); });
      ["pointerleave", "focusout"].forEach(function (t) { toastEl.removeEventListener(t, wait); });
      if (current === api) current = null;
    }
    function close() {
      if (over) return;
      end();
      if (typeof hubui.leave === "function") hubui.leave(toastEl); else toastEl.hidden = true;
    }
    var api = { el: toastEl, close: close, end: end };

    while (toastEl.firstChild) toastEl.removeChild(toastEl.firstChild);
    toastEl.appendChild(node("span", null, text));
    if (o.undo) {
      var b = button(o.label || words.undo);
      b.addEventListener("click", function () {
        if (over) return;
        close();
        Promise.resolve().then(o.undo).catch(function (e) { toast(words.undoFailed + why(e)); });
      });
      toastEl.appendChild(b);
    }
    ["pointerenter", "focusin"].forEach(function (t) { toastEl.addEventListener(t, hold); });
    ["pointerleave", "focusout"].forEach(function (t) { toastEl.addEventListener(t, wait); });
    doc.addEventListener("fullscreenchange", settle);
    current = api;
    measure();
    // The bar may come, go or grow while the toast is there.
    if (root.MutationObserver) {
      watcher = new root.MutationObserver(measure);
      watcher.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "data-bottom-bar"] });
    }
    root.addEventListener("resize", measure);
    if (typeof hubui.enter === "function") hubui.enter(toastEl); else toastEl.hidden = false;
    wait();
    return { el: toastEl, close: close };
  }

  hubui.toast = toast;

  // ---------------------------------------------------------------- the sheet

  var seq = 0;

  // Each named field's value: FormData leaves out an unticked box, which is an answer too.
  function values(form) {
    var out = {};
    function put(name, v) {
      if (!Object.prototype.hasOwnProperty.call(out, name)) out[name] = v;
      else out[name] = [].concat(out[name], [v]);
    }
    Array.prototype.forEach.call(form.elements, function (f) {
      if (!f.name || f.disabled || /^(submit|button|reset|image)$/.test(f.type)) return;
      if (f.type === "radio") { if (f.checked) put(f.name, f.value); }
      else if (f.type === "checkbox") put(f.name, !!f.checked);
      else if (f.type === "file") put(f.name, Array.prototype.slice.call(f.files));
      else if (f.type === "select-multiple") out[f.name] = Array.prototype.filter.call(f.options, function (x) { return x.selected; }).map(function (x) { return x.value; });
      else put(f.name, f.value);
    });
    return out;
  }

  // What a field gets wrong, thrown by a sheet's submit: { field: message }.
  hubui.invalid = function (fields) {
    var names = Object.keys(fields), e = new Error(names.map(function (n) { return fields[n]; }).join(" "));
    e.fields = fields;
    return e;
  };

  // The messages of the last try, each under its field; nothing about a name the sheet does not have.
  function fieldErrors(form, id) {
    var shown = [];
    function clear(name) {
      shown = shown.filter(function (s) {
        if (name !== undefined && s.name !== name) return true;
        s.note.parentNode.removeChild(s.note);
        s.fields.forEach(function (f) {
          f.removeAttribute("aria-invalid");
          if (s.described) f.setAttribute("aria-describedby", s.described); else f.removeAttribute("aria-describedby");
        });
        return false;
      });
    }
    function show(errors) {
      var rest = [], first = null;
      Object.keys(errors).forEach(function (name) {
        if (!errors[name]) return;
        var fields = Array.prototype.filter.call(form.elements, function (f) { return f.name === name; });
        if (!fields.length) { rest.push(errors[name]); return; }
        // After the last field of that name, out of its label: the message is not part of its name.
        var after = fields[fields.length - 1];
        for (var up = after.parentNode; up && up !== form; up = up.parentNode) if (up.tagName === "LABEL") after = up;
        var note = node("p", "ui-form-error", errors[name]);
        note.id = id + "-" + shown.length;
        after.parentNode.insertBefore(note, after.nextSibling);
        var described = fields[0].getAttribute("aria-describedby");
        fields.forEach(function (f) {
          f.setAttribute("aria-invalid", "true");
          f.setAttribute("aria-describedby", (described ? described + " " : "") + note.id);
        });
        shown.push({ name: name, note: note, fields: fields, described: described });
        first = first || fields[0];
      });
      if (first) first.focus();
      return rest;
    }
    return { show: show, clear: clear };
  }

  function sheet(o) {
    var dlg = node("dialog", "ui-sheet");
    var box = node(o.submit ? "form" : "div", "ui-sheet-box");
    var title = node("h2", null, o.title);
    title.id = "hubui-sheet-" + (++seq);
    dlg.setAttribute("aria-labelledby", title.id);
    var body = node("div", "ui-sheet-body");
    var note = node("p", "ui-sheet-note");
    note.setAttribute("role", "alert");
    note.hidden = true;
    var bar = node("div", "ui-sheet-bar");
    var cancel = button(o.cancel || (o.submit ? words.cancel : words.close));
    var ok = null;
    var others = (o.actions || []).map(function (a) {
      var b = button(a.text, a.danger ? "btn danger" : "btn");
      bar.appendChild(b);
      return { el: b, run: a.run };
    });
    if (others.length) others[others.length - 1].el.className += " ui-sheet-last";
    bar.appendChild(cancel);
    if (o.submit) {
      ok = node("button", o.danger ? "btn danger" : "btn primary", o.ok || words.save);
      ok.type = "submit";
      bar.appendChild(ok);
    }
    [title, body, note, bar].forEach(function (e) { box.appendChild(e); });
    dlg.appendChild(box);
    doc.body.appendChild(dlg);
    try {
      if (typeof o.body === "function") o.body(body); else if (o.body) body.appendChild(o.body);
    } catch (e) {
      doc.body.removeChild(dlg);
      return Promise.reject(e);
    }
    if (!body.querySelector("input, select, textarea, button, a[href], [tabindex]")) (ok && !o.danger ? ok : cancel).setAttribute("autofocus", "");

    return new Promise(function (resolve) {
      var from = nameOf(doc.activeElement);
      var dirty = false, busy = false, asked = false, closing = false, answer = null;
      var wrong = fieldErrors(box, title.id);

      function shut(value) {
        if (closing) return;
        closing = true;
        answer = value;
        if (typeof hubui.close === "function") hubui.close(dlg); else dlg.close();
      }
      // Closing with something typed asks once, in the sheet itself: no second dialog over the first.
      function leave() {
        if (busy || closing) return;
        if (!dirty || !o.submit) { shut(null); return; }
        if (asked) return;
        asked = true;
        note.textContent = words.unsaved;
        var stay = button(words.stay), drop = button(words.drop);
        stay.addEventListener("click", function () { asked = false; say(""); cancel.focus(); });
        drop.addEventListener("click", function () { shut(null); });
        note.appendChild(stay);
        note.appendChild(drop);
        note.hidden = false;
        stay.focus();
      }
      function say(text) { note.textContent = text; note.hidden = !text; }

      // Escape, before motion.js's own listener on the dialog, which would close it.
      dlg.addEventListener("cancel", function (e) {
        if (e.target !== dlg) return;   // a file field's own cancel bubbles up to here
        e.preventDefault();
        e.stopImmediatePropagation();
        leave();
      });
      dlg.addEventListener("close", function () {
        if (dlg.open) return;
        if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
        // The button that opened it may have been drawn again meanwhile: the browser gives the focus to the old one.
        var now = doc.activeElement, back = from && named(from);
        if (back && (!now || now === doc.body)) back.focus({ preventScroll: true });
        resolve(answer);
      });
      cancel.addEventListener("click", leave);
      function typed(e) { dirty = true; if (e.target && e.target.name) wrong.clear(e.target.name); }
      box.addEventListener("input", typed);
      box.addEventListener("change", typed);
      function run(el, work, failed) {
        if (busy || closing) return;
        busy = true; asked = false;
        say("");
        wrong.clear();
        el.setAttribute("aria-busy", "true");
        Promise.resolve().then(function () { return work(o.submit ? values(box) : {}, box); }).then(function (r) {
          busy = false;
          shut(r === undefined ? true : r);
        }, function (err) {
          busy = false;
          el.removeAttribute("aria-busy");
          var rest = err && err.fields && o.submit ? wrong.show(err.fields) : [why(err)];
          if (rest.length) say(failed + rest.join(" "));
        });
      }
      others.forEach(function (a) { a.el.addEventListener("click", function () { run(a.el, a.run, words.undone); }); });
      if (o.submit) box.addEventListener("submit", function (e) {
        e.preventDefault();
        run(ok, o.submit, words.failed);
      });

      if (typeof hubui.open === "function") hubui.open(dlg, o.from ? { from: o.from } : {}); else dlg.showModal();
    });
  }

  hubui.sheet = sheet;

  hubui.ask = function (o) {
    return sheet({
      title: o.title, ok: o.ok || words.ok, cancel: o.cancel, danger: o.danger, from: o.from,
      body: o.text ? node("p", null, o.text) : null,
      submit: function () { return true; }
    }).then(function (r) { return r === true; });
  };

  // ---------------------------------------------------------------- a page drawn from its records

  hubui.follow = function (records, o) {
    var main = typeof o.main === "string" ? doc.querySelector(o.main) : o.main;
    var band = node("div", "ui-records-note"), open = false, told = null, timer = null;
    band.setAttribute("role", "status");
    band.hidden = true;
    main.parentNode.insertBefore(band, main);
    main.setAttribute("inert", "");
    main.setAttribute("aria-busy", "true");

    function empty(e) { while (e.firstChild) e.removeChild(e.firstChild); }
    function act(text, f) { var b = button(text); b.addEventListener("click", f); return b; }
    // Said again only when it changes: a screen reader reads each new line out.
    function note(text, buttons) {
      if (told === text) return;
      told = text;
      empty(band);
      if (text) {
        band.appendChild(node("span", null, text));
        buttons.forEach(function (b) { band.appendChild(b); });
        // Before main, so outside its own side padding: lined up with it, at the width it has now.
        var at = root.getComputedStyle(main);
        band.style.setProperty("--ui-note-start", at.paddingInlineStart);
        band.style.setProperty("--ui-note-end", at.paddingInlineEnd);
      }
      band.hidden = !text;
    }
    function use() { open = true; root.clearTimeout(timer); main.removeAttribute("inert"); main.removeAttribute("aria-busy"); }

    function tell() {
      var s = records.status();
      if (!open && (s.state === "saved" || s.state === "saving" || s.failed)) use();
      if (!open) {
        root.clearTimeout(timer);
        if (s.state === "error") note(words.shut + why(s.error), [act(words.retry, function () { records.retry(); })]);
        else if (s.slow) note(words.slow, []);
        // A list read at once shows no waiting at all.
        else timer = root.setTimeout(function () { note(words.opening, []); }, 300);
        return;
      }
      if (s.failed) {
        note((s.failed === 1 ? words.one : s.failed + words.many) + why(s.error), [
          act(words.retry, function () { records.retry(); }),
          act(words.discard, function () { records.discard(); })
        ]);
      } else if (s.state === "error") note(words.stale + why(s.error), [act(words.retry, function () { records.retry(); })]);
      else note(s.keeps ? "" : words.lost, []);
      inPlace(o.draw);
    }

    var stop = records.subscribe(tell);
    return function () {
      stop();
      use();
      if (band.parentNode) band.parentNode.removeChild(band);
    };
  };

  // ---------------------------------------------------------------- taking back, step by step

  hubui.undoKeys = function (records, o) {
    o = o || {};
    function step(redo) {
      var about = o.about ? o.about() : undefined;
      var made = redo ? records.redo(about) : records.undo(about);
      if (!made) return false;
      made.label = made.label && made.label.replace(/\.$/, "");
      if (made.done === 0) {
        toast((redo ? words.notRedone : words.notUndone) + (made.label ? words.colon + made.label : "") + ". " + words.changed);
        return true;
      }
      toast((redo ? words.redid : words.undid) + (made.label ? words.colon + made.label : "") + "." + (made.kept ? words.kept : ""),
        { label: redo ? words.undo : words.redo, undo: function () { step(!redo); } });
      if (o.done) o.done(made.label, redo, made.records || []);
      return true;
    }
    function onKey(e) {
      if (e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey)) return;
      var key = String(e.key).toLowerCase(), t = e.target;
      if (key !== "z" && !(key === "y" && e.ctrlKey && !e.shiftKey)) return;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      var open = Array.prototype.filter.call(doc.querySelectorAll("dialog"), function (d) { return d.open; });
      if (open.length && !(o.dialog && o.dialog(open[open.length - 1]))) return;
      if (step(key === "y" || e.shiftKey)) e.preventDefault();
    }
    doc.addEventListener("keydown", onKey);
    return {
      undo: function () { return step(false); },
      redo: function () { return step(true); },
      stop: function () { doc.removeEventListener("keydown", onKey); }
    };
  };

  // ---------------------------------------------------------------- where the page is

  function route(o) {
    var views = o.views, at = null, places = {}, opener = null, asked = null, stays = {}, group = 0;

    function read() {
      var h = String(root.location.hash || "").replace(/^#/, ""), view = null;
      if (views.indexOf(h) >= 0) return { view: h, id: null };
      // A view's name may hold a hyphen too: the longest one that fits.
      views.forEach(function (v) { if (h.indexOf(v + "-") === 0 && (view === null || v.length > view.length)) view = v; });
      if (view === null) return { view: views[0], id: null };
      var id = h.slice(view.length + 1);
      try { id = decodeURIComponent(id); } catch (e) { id = ""; }   // an address cut half way
      return { view: view, id: id || null };
    }
    function href(view, id) {
      if (views.indexOf(view) < 0) throw new Error("hubui.route: no view " + String(view));
      return "#" + view + (id === undefined || id === null || id === "" ? "" : "-" + encodeURIComponent(id));
    }

    function mark() {
      Array.prototype.forEach.call(doc.querySelectorAll('a[href^="#"]'), function (a) {
        var h = a.getAttribute("href").slice(1);
        if (h === at.view) a.setAttribute("aria-current", "page");
        else if (views.indexOf(h) >= 0) a.removeAttribute("aria-current");
      });
    }
    function draw() {
      o.show(at.view, at.id, api);
      mark();
      if (o.title) doc.title = o.title(at.view, at.id);
    }

    function onHash() {
      var next = read(), last = at;
      if (next.view === last.view && next.id === last.id) return;
      at = next;
      var here = href(last.view, last.id), there = href(next.view, next.id);
      // Back and forward between addresses of one stay are a stay too.
      var told = asked && asked.to === there ? asked : null;
      var stay = told ? told.stay : stays[here] && stays[here] === stays[there];
      if (told && stay) stays[there] = stays[here] = stays[here] || ++group;
      asked = null;
      if (stay) {
        var was = doc.activeElement;
        inPlace(draw);
        // The link followed may not be drawn again (the last week).
        if (was && was !== doc.body && (!doc.activeElement || doc.activeElement === doc.body)) focusMain();
        return;
      }
      draw();
      // A list left for one of its records is found again where it was; everything else opens at its top.
      if (last.id === null) opener = last.view;
      var back = last.id !== null && next.id === null && next.view === opener;
      if (o.scroll !== false) root.scrollTo(0, back ? places[next.view] || 0 : 0);
      focusMain();
    }
    function focusMain() {
      var main = typeof o.main === "string" ? doc.querySelector(o.main) : o.main;
      if (!main) return;
      if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
      main.focus({ preventScroll: true });
    }
    function onClick(e) {
      if (e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      for (var a = e.target; a && a !== doc; a = a.parentNode) if (a.tagName === "A") break;
      if (a && a !== doc) asked = { to: a.getAttribute("href"), stay: a.hasAttribute("data-stay") };
    }
    // Kept as the page scrolls: by the time the address has changed, the browser may have moved the page already.
    function onScroll() { if (at.id === null && read().id === null) places[at.view] = root.scrollY || 0; }

    at = read();
    root.addEventListener("hashchange", onHash);
    doc.addEventListener("click", onClick);
    root.addEventListener("scroll", onScroll, { passive: true });
    var api = {
      view: function () { return at.view; },
      id: function () { return at.id; },
      href: href,
      go: function (view, id, how) {
        var to = href(view, id);
        asked = { to: to, stay: !!(how && how.stay) };
        root.location.hash = to;
      },
      refresh: function () { inPlace(draw); },
      stop: function () {
        root.removeEventListener("hashchange", onHash);
        doc.removeEventListener("click", onClick);
        root.removeEventListener("scroll", onScroll);
      }
    };
    draw();
    return api;
  }

  hubui.route = route;
})(typeof globalThis !== "undefined" ? globalThis : this);

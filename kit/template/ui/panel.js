/* The hub kit's side panel that folds (kit 0.29.0, ADR-2026-12-11-kit-side-panels). The atlas's two panels were its first form (ADR-2026-12-11-atlas-panels-fold). A classic
   script, no build step, no dependency: <script src="/ui/panel.js"></script> adds hubui.panel to globalThis.hubui
   (created when hubui.js is not there). Load tokens.css and base.css first (the handle's classes); motion.js, when the
   page loads it, slides the panel from its edge.

   const left = hubui.panel("#left", { side: "left", key: "[", label: "le point", store: "atlas:folded", name: "left" });
   left.show();   // the page's own opening: it never undoes a fold the reader chose, it marks the handle ready

   - A handle on the panel's inner edge: a <button class="ui-side-handle"> laid right after the panel (o.handle names
     one of the page's own), aria-controls the panel's id (one is given when it has none), aria-expanded, a French
     label (« Replier le point ( [ ) », « Déplier le point ( [ ) »). It stands on the panel's inner edge while it is
     open, at the view's edge while it is folded (o.place: false leaves its place to the page's CSS).
   - Its key (o.key, "[" or "]" say), on a wide screen, outside a field; AltGr types it on a French keyboard (Ctrl and
     Alt at once on Windows), so that pair of modifiers is let through, Ctrl or Alt alone are not.
   - The reader's choice (a click on the handle or a switch, the key, or fold(), unfold(), toggle()) is kept in this
     browser: localStorage under o.store ("hubui:panels" by default), an object keyed by o.name (the panel's id by
     default), true for folded; where the page has no storage (an artifact's sandbox), it lasts the visit. A panel the
     reader folded opens folded; one the reader unfolded opens as the page says (o.open, else its hidden).
   - The page's own openings go through show(): a panel the reader folded stays folded on a wide screen, its handle
     and switches marked ready (the class ui-ready, « : du nouveau à lire » in their labels); one click shows it, and
     unfolding it gives the page its openings back. hide() is the page's own fold, not kept; it clears the mark.
   - The handle is absolute beside the panel, or fixed beside a fixed panel (its layout box, in the view).
   - A panel that folds with the focus inside it gives the focus to its handle, never to the page's body.
   - On a narrow screen (o.narrow, 900 px by default; false for never) the panels are lists under the page's main
     view: the handle and the key are off, and a folded panel is still listed (data-ui-narrow on both, which base.css
     reads), unless o.list is false; there the reader's fold (a switch) is neither made nor kept.
   o.switches: the page's other buttons for the same panel (a header's « Le point »): a click is the reader's gesture,
   aria-pressed says whether it is open, ui-ready whether something waits. o.change(open, by) after each change (by
   "reader" or "page"), o.ready(on) when the ready mark changes. Returns { el, handle, side, isOpen(), isReady(),
   chosen(), show(), hide(), fold(), unfold(), toggle(), place(), destroy() }. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;
  var STORE = "hubui:panels";
  var FIELDS = "input, textarea, select, [contenteditable]";
  var memory = {};   // store key -> the choices of this visit, where the page has no storage
  var seq = 0;

  function readStore(key) {
    try {
      var raw = root.localStorage.getItem(key);
      if (raw !== null) { var v = JSON.parse(raw); if (v && typeof v === "object") return v; }
    } catch (e) { /* no storage, or a value that is not ours: the visit's memory */ }
    return memory[key] || {};
  }

  function writeStore(key, name, folded) {
    var all = readStore(key);
    all[name] = folded;
    memory[key] = all;
    try { root.localStorage.setItem(key, JSON.stringify(all)); return true; } catch (e) { return false; }
  }

  function resolve(x) {
    var el = typeof x === "string" ? doc.querySelector(x) : x;
    if (!el) throw new Error("hubui.panel: no element " + String(x));
    return el;
  }

  function toggleClass(el, name, on) {
    if (el.classList) { el.classList.toggle(name, !!on); return; }
    var cls = (" " + (el.className || "") + " ").replace(" " + name + " ", " ");
    el.className = (on ? cls + name : cls).trim();
  }

  function panel(target, o) {
    o = o || {};
    var el = resolve(target);
    var side = o.side || (el.getAttribute && el.getAttribute("data-side")) || "left";
    if (!el.id) el.id = "hubui-panel-" + (++seq);
    var name = o.name || el.id;
    var key = o.key || null;
    var label = o.label || "le panneau";
    var readyWords = o.readyLabel || "du nouveau à lire";
    var store = o.store || STORE;
    var narrowQuery = o.narrow === false ? null : "(max-width: " + (o.narrow || 900) + "px)";
    var list = o.list !== false;
    var moves = o.motion !== false;
    var handle = o.handle ? resolve(o.handle) : made();
    var switches = (o.switches || []).map(resolve);
    var mql = narrowQuery && root.matchMedia ? root.matchMedia(narrowQuery) : null;

    var stored = readStore(store)[name];
    var chosen = typeof stored === "boolean" ? stored : null;   // true: the reader folded it; false: unfolded it
    // A fold the reader chose holds at load; an unfold only gives the page its openings back (the atlas's rule): the
    // panel then opens as the page says (o.open, else its hidden).
    var open = chosen === true ? false : (o.open !== undefined ? !!o.open : !el.hidden);
    var ready = false;
    // The switches' own names, the ready words added to them while something waits.
    var names = switches.map(function (sw) { return sw.getAttribute("aria-label"); });

    function made() {
      var b = doc.createElement("button");
      b.type = "button";
      b.className = "ui-side-handle";
      el.parentNode.insertBefore(b, el.nextSibling);
      return b;
    }

    function narrow() { return !!(mql && mql.matches); }

    function mark(node, on) { if (on) node.setAttribute("data-ui-narrow", ""); else node.removeAttribute("data-ui-narrow"); }

    function place() {
      if (o.place === false) return api;
      var s = handle.style;
      // Beside a fixed panel the handle is fixed too, measured in the view; beside any other, absolute in the panel's
      // offset parent (base.css).
      var cs = null;
      try { cs = root.getComputedStyle ? root.getComputedStyle(el) : null; } catch (e) { cs = null; }
      var fixed = !!(cs && cs.position === "fixed");
      s.position = fixed ? "fixed" : "";
      if (!open || el.hidden) { s[side] = "0px"; return api; }
      if (fixed) {
        // The layout box, not the drawn one: a slide in progress (a transform) moves neither. A fixed element's right
        // is measured from the view without its scrollbar (the root's clientWidth).
        var view = doc.documentElement && doc.documentElement.clientWidth ? doc.documentElement.clientWidth : root.innerWidth;
        if (side === "left") s.left = (el.offsetLeft + el.offsetWidth) + "px";
        else s.right = Math.max(0, view - el.offsetLeft) + "px";
      } else if (side === "left") s.left = (el.offsetLeft + el.offsetWidth) + "px";
      else {
        var box = el.offsetParent ? el.offsetParent.clientWidth : root.innerWidth;
        s.right = Math.max(0, box - el.offsetLeft) + "px";
      }
      return api;
    }

    function render() {
      handle.setAttribute("aria-controls", el.id);
      handle.setAttribute("aria-expanded", String(open));
      handle.setAttribute("aria-label", (open ? "Replier " : "Déplier ") + label + (key ? " ( " + key + " )" : "") + (ready ? " : " + readyWords : ""));
      handle.setAttribute("data-side", side);
      handle.textContent = (side === "left") === open ? "‹" : "›";
      toggleClass(handle, "ui-ready", ready);
      for (var i = 0; i < switches.length; i++) {
        switches[i].setAttribute("aria-pressed", String(open));
        switches[i].setAttribute("aria-controls", el.id);
        toggleClass(switches[i], "ui-ready", ready);
        // The dot is not alone: the switch's name says it too, as the handle's does.
        var own = names[i] || String(switches[i].textContent || "").trim();
        if (ready && own) switches[i].setAttribute("aria-label", own + " : " + readyWords);
        else if (names[i]) switches[i].setAttribute("aria-label", names[i]);
        else switches[i].removeAttribute("aria-label");
      }
      var n = narrow();
      mark(handle, n);
      mark(el, n && list);
      place();
    }

    function setReady(on) {
      if (ready === !!on) return;
      ready = !!on;
      render();
      if (o.ready) o.ready(ready);
    }

    function set(next, by) {
      next = !!next;
      // On a narrow screen a listed panel stays shown whatever its state: the reader's fold there would change nothing
      // they see, so it is neither made nor kept (an unfold is). The page's own fold is made: it shows on a wide screen.
      if (!next && by === "reader" && list && narrow()) { render(); return api; }
      if (by === "reader") { chosen = !next; writeStore(store, name, chosen); }
      // Shown, or folded by the page itself: nothing waits behind the handle any more.
      if ((next || by === "page") && ready) { ready = false; if (o.ready) o.ready(false); }
      if (next === open) { render(); return api; }
      // A panel that folds around the focus gives it to its handle, never to the page's body.
      if (!next && el.contains && el.contains(doc.activeElement) && typeof handle.focus === "function") handle.focus();
      open = next;
      var slide = moves && !narrow() && typeof hubui.enter === "function" && typeof hubui.leave === "function";
      if (open) { if (slide) hubui.enter(el, { side: side }); else el.hidden = false; }
      else if (slide) hubui.leave(el, { side: side }); else el.hidden = true;
      render();
      if (o.change) o.change(open, by);
      return api;
    }

    function show() {
      if (open) { setReady(false); return api; }
      // The page's own opening never undoes the reader's fold on a wide screen: the handle says something waits.
      if (chosen === true && !narrow()) { setReady(true); return api; }
      return set(true, "page");
    }

    function onClick() { set(!open, "reader"); }

    function onKey(e) {
      if (!key || e.key !== key || e.defaultPrevented || e.metaKey || e.ctrlKey !== e.altKey || narrow()) return;
      var t = e.target;
      if (t && typeof t.closest === "function" && t.closest(FIELDS)) return;
      e.preventDefault();
      set(!open, "reader");
    }

    function onResize() { render(); }

    var api = {
      el: el, handle: handle, side: side,
      isOpen: function () { return open; },
      isReady: function () { return ready; },
      chosen: function () { return chosen; },
      show: show,
      hide: function () { return set(false, "page"); },
      fold: function () { return set(false, "reader"); },
      unfold: function () { return set(true, "reader"); },
      toggle: function () { return set(!open, "reader"); },
      place: place,
      destroy: function () {
        handle.removeEventListener("click", onClick);
        for (var i = 0; i < switches.length; i++) switches[i].removeEventListener("click", onClick);
        root.removeEventListener("keydown", onKey);
        root.removeEventListener("resize", onResize);
        if (mql && mql.removeEventListener) mql.removeEventListener("change", onResize);
      }
    };

    toggleClass(el, "ui-side", true);
    el.setAttribute("data-side", side);
    el.hidden = !open;
    handle.addEventListener("click", onClick);
    for (var i = 0; i < switches.length; i++) switches[i].addEventListener("click", onClick);
    root.addEventListener("keydown", onKey);
    root.addEventListener("resize", onResize);
    if (mql && mql.addEventListener) mql.addEventListener("change", onResize);
    render();
    return api;
  }

  panel.STORE = STORE;
  hubui.panel = panel;
})(typeof globalThis !== "undefined" ? globalThis : this);

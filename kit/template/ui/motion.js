/* The hub kit's motion (ADR-072; the owner's note of 2026-12-07 on UI
   choreography, spatial continuity and haptics). A classic script, no build step, no dependency:
   <script src="/ui/motion.js"></script> adds to globalThis.hubui (created when hubui.js is not there). Load
   tokens.css, base.css and motion.css first. The same action moves the same way in every app and on the hub page:
   - hubui.enter(el, o), hubui.leave(el, o): nothing appears or goes cold. Opacity and a small rise (--ui-shift) by
     default; o.from (an element, a rect or a point) grows the box from that origin and o.to shrinks it back there;
     o.side ("right", "left", "bottom", "top") slides a drawer from its edge; o.rise: false fades only. leave hides the
     element at the end (o.hide: false keeps it, o.remove: true removes it). Each resolves to the element.
   - hubui.open(el, o), hubui.close(el, o): a <dialog> (showModal, or show with o.modal: false), a [popover] or any
     element, opened from its origin (o.from, else the element that has the focus: the button that opened it) and closed
     back to it; Escape on such a dialog closes it the same way. A .drawer slides from its data-side.
   - hubui.morph(update, o): the View Transitions API where the browser has it (o.from becomes o.to: a tile becomes its
     card), else update() then a grow from o.from.
   - hubui.skeleton(el, shape): placeholders the size of what comes ({lines}, {rows, cols}, {height}, {like: el}),
     aria-busy on el; its done(fill) puts the content in and fades it in place.
   - hubui.haptic(level): "selection", "confirmation" or "error" through navigator.vibrate; off until the person turns it
     on (hubui.haptic.set(true), kept per browser under localStorage "hubui:haptics"), a no-op where the browser has no
     vibration (Windows, iOS): it returns whether it vibrated.
   - hubui.motion.reduced(), hubui.motion.tokens(): prefers-reduced-motion, and the motion tokens as the page has them.
   Under prefers-reduced-motion nothing moves: the element shows or hides at once and every promise resolves; so in a
   hidden page (a tab in the background), which draws no frame. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;

  // The tokens' values when a page has not loaded tokens.css (the hub page has its own palette).
  var DEFAULTS = {
    fast: 120, base: 200, slow: 250, shift: 6,
    enter: "cubic-bezier(0.2, 0, 0, 1)", leave: "cubic-bezier(0.4, 0, 1, 1)", move: "cubic-bezier(0.4, 0, 0.2, 1)"
  };

  function reduced() {
    try { return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches); }
    catch (e) { return false; }
  }

  function tokens() {
    var t = {}, style = null;
    for (var k in DEFAULTS) if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) t[k] = DEFAULTS[k];
    try { style = root.getComputedStyle && doc ? root.getComputedStyle(doc.documentElement) : null; } catch (e) { style = null; }
    if (!style || typeof style.getPropertyValue !== "function") return t;
    function ms(name, fallback) {
      var m = /^\s*(-?[\d.]+)(ms|s)\s*$/.exec(style.getPropertyValue(name) || "");
      return m ? Number(m[1]) * (m[2] === "s" ? 1000 : 1) : fallback;
    }
    function str(name, fallback) { var v = (style.getPropertyValue(name) || "").trim(); return v || fallback; }
    t.fast = ms("--ui-dur-fast", t.fast);
    t.base = ms("--ui-dur-base", t.base);
    t.slow = ms("--ui-dur-slow", t.slow);
    var px = /^\s*(-?[\d.]+)px\s*$/.exec(style.getPropertyValue("--ui-shift") || "");
    if (px) t.shift = Number(px[1]);
    t.enter = str("--ui-ease-enter", t.enter);
    t.leave = str("--ui-ease-leave", t.leave);
    t.move = str("--ui-ease-move", t.move);
    return t;
  }

  hubui.motion = { reduced: reduced, tokens: tokens, defaults: DEFAULTS };

  function target(el) {
    var t = typeof el === "string" ? doc.querySelector(el) : el;
    if (!t) throw new Error("hubui: no element " + String(el));
    return t;
  }

  // ---------------------------------------------------------------- one animation per element

  var running = new WeakMap();   // el -> the Animation playing on it
  var turns = new WeakMap();     // el -> how many enters and leaves it has had: a later one wins
  var state = new WeakMap();     // el -> { from, side } of its last enter or open, for the way back

  // Plays frames on el; resolves to "done", "skipped" (reduced motion, no Web Animations) or "cancelled" (a newer
  // enter or leave on the same element took over, even in the same tick).
  function play(el, frames, duration, easing, fill) {
    var turn = (turns.get(el) || 0) + 1;
    turns.set(el, turn);
    var prev = running.get(el);
    if (prev) { running.delete(el); try { prev.cancel(); } catch (e) { /* already gone */ } }
    var latest = function (r) { return turns.get(el) === turn ? r : { status: "cancelled" }; };
    // A hidden page draws no frame, so its animations would wait for it to come back: it shows or hides at once.
    if (reduced() || doc.hidden || typeof el.animate !== "function") return Promise.resolve({ status: "skipped" }).then(latest);
    var a = el.animate(frames, { duration: duration, easing: easing, fill: fill || "none" });
    running.set(el, a);
    return a.finished.then(function () {
      if (running.get(el) === a) running.delete(el);
      return latest({ status: "done", animation: a });
    }, function () { return { status: "cancelled" }; });
  }

  function rectOf(x) {
    if (!x) return null;
    if (typeof x.getBoundingClientRect === "function") return x.getBoundingClientRect();
    if (typeof x.x === "number" && typeof x.y === "number") {
      return { left: x.left !== undefined ? x.left : x.x, top: x.top !== undefined ? x.top : x.y, width: x.width || 0, height: x.height || 0 };
    }
    return null;
  }

  // The frame where el stands at its origin: the box of the element it comes from (FLIP: translate and scale from
  // that box), or a point it grows from.
  function originFrame(el, from) {
    var o = rectOf(from), r = el.getBoundingClientRect();
    if (!o || !r.width || !r.height) return null;
    if (typeof from.getBoundingClientRect === "function" && !o.width && !o.height && !o.left && !o.top) return null;   // gone or hidden
    if (o.width > 0 && o.height > 0) {
      var sx = Math.max(0.05, Math.min(1, o.width / r.width)), sy = Math.max(0.05, Math.min(1, o.height / r.height));
      var dx = o.left - r.left, dy = o.top - r.top;
      return { transformOrigin: "0 0", transform: "translate(" + round(dx) + "px, " + round(dy) + "px) scale(" + round(sx, 3) + ", " + round(sy, 3) + ")" };
    }
    return { transformOrigin: round(o.left - r.left) + "px " + round(o.top - r.top) + "px", transform: "scale(0.92)" };
  }

  function round(n, d) { var p = Math.pow(10, d || 1); return Math.round(n * p) / p; }

  var SIDES = { right: "translateX(100%)", left: "translateX(-100%)", bottom: "translateY(100%)", top: "translateY(-100%)" };

  // The frames of an entry, from where the element comes to where it stands; a leave plays them backwards.
  function frames(el, o, t) {
    if (o.side && SIDES[o.side]) return { kind: "side", from: { transform: SIDES[o.side] }, to: { transform: "none" } };
    if (o.from) {
      var f = originFrame(el, o.from);
      if (f) return { kind: "grow", from: { opacity: 0, transform: f.transform, transformOrigin: f.transformOrigin }, to: { opacity: 1, transform: "none", transformOrigin: f.transformOrigin } };
    }
    if (o.rise === false) return { kind: "fade", from: { opacity: 0 }, to: { opacity: 1 } };
    return { kind: "rise", from: { opacity: 0, transform: "translateY(" + t.shift + "px)" }, to: { opacity: 1, transform: "none" } };
  }

  // The box measured where it stands, not where a running animation has moved it.
  function stop(el) {
    var a = running.get(el);
    if (a) { running.delete(el); try { a.cancel(); } catch (e) { /* already gone */ } }
  }

  function enter(el, o) {
    el = target(el); o = o || {};
    stop(el);
    if (el.hidden) el.hidden = false;
    var t = tokens(), f = frames(el, o, t);
    state.set(el, { from: o.from || null, side: o.side || null });
    var dur = f.kind === "grow" || f.kind === "side" ? t.slow : t.base;
    return play(el, [f.from, f.to], o.duration || dur, t.enter).then(function () { return el; });
  }

  // The way out; resolves to the status of play, and does o.then() at its end unless an enter came back meanwhile.
  function out(el, o) {
    stop(el);
    var t = tokens(), last = state.get(el) || {};
    var f = frames(el, { from: o.to !== undefined ? o.to : last.from, side: o.side !== undefined ? o.side : last.side, rise: o.rise }, t);
    var dur = f.kind === "side" ? t.base : t.fast;
    return play(el, [f.to, f.from], o.duration || dur, t.leave, "forwards").then(function (r) {
      if (r.status === "cancelled") return r;
      if (o.remove) { if (el.parentNode) el.parentNode.removeChild(el); }
      else if (o.hide !== false) el.hidden = true;
      if (o.then) o.then();
      if (r.animation) { try { r.animation.cancel(); } catch (e) { /* already gone */ } }
      return r;
    });
  }

  function leave(el, o) {
    el = target(el);
    return out(el, o || {}).then(function () { return el; });
  }

  hubui.enter = enter;
  hubui.leave = leave;

  // ---------------------------------------------------------------- dialogs, popovers, drawers

  var escapes = new WeakSet();   // the dialogs whose Escape hubui.open already animates

  function isDialog(el) { return String(el.tagName).toUpperCase() === "DIALOG" && typeof el.showModal === "function"; }
  function isPopover(el) { return typeof el.showPopover === "function" && el.hasAttribute && el.hasAttribute("popover"); }
  function sideOf(el, o) {
    if (o.side) return o.side;
    var cls = " " + (el.className || "") + " ";
    if (cls.indexOf(" drawer ") < 0) return null;
    return (el.getAttribute && el.getAttribute("data-side")) || "right";
  }

  function open(el, o) {
    el = target(el); o = o || {};
    var from = o.from;
    if (from === undefined) {
      var a = doc.activeElement;
      from = a && a !== doc.body && a !== el && !(el.contains && el.contains(a)) ? a : null;
    }
    if (el.setAttribute) el.setAttribute("data-ui-motion", "");
    if (isDialog(el)) {
      if (!el.open) { if (o.modal === false) el.show(); else el.showModal(); }
      if (!escapes.has(el)) {
        escapes.add(el);
        el.addEventListener("cancel", function (e) { e.preventDefault(); close(el); });
      }
    } else if (isPopover(el)) {
      try { el.showPopover(); } catch (e) { /* already open */ }
    }
    return enter(el, { from: from, side: sideOf(el, o), rise: o.rise, duration: o.duration });
  }

  function close(el, o) {
    el = target(el); o = o || {};
    var last = state.get(el) || {};
    // Shut when the way out ends, not at all when an open came back in the meantime.
    var shut = function () {
      if (isDialog(el)) { if (el.open) el.close(o.value); }
      else if (isPopover(el)) { try { el.hidePopover(); } catch (e) { /* already closed */ } }
      else el.hidden = true;
    };
    return out(el, { to: o.to !== undefined ? o.to : last.from, side: last.side, hide: false, duration: o.duration, then: shut })
      .then(function () { return el; });
  }

  hubui.open = open;
  hubui.close = close;

  // ---------------------------------------------------------------- a tile that becomes its card

  function resolveTo(to) { return typeof to === "function" ? to() : to ? target(to) : null; }

  function morph(update, o) {
    o = o || {};
    var from = o.from ? target(o.from) : null, name = o.name || "ui-morph";
    if (reduced() || typeof doc.startViewTransition !== "function") {
      return Promise.resolve(update ? update() : null).then(function () {
        var to = resolveTo(o.to);
        return to ? enter(to, from ? { from: from } : {}) : to;
      });
    }
    if (from) from.style.viewTransitionName = name;
    var vt = doc.startViewTransition(function () {
      if (from) from.style.viewTransitionName = "";
      return Promise.resolve(update ? update() : null).then(function () {
        var to = resolveTo(o.to);
        if (to) to.style.viewTransitionName = name;
      });
    });
    return vt.finished.then(function () {
      var to = resolveTo(o.to);
      if (to) to.style.viewTransitionName = "";
      return to;
    });
  }

  hubui.morph = morph;

  // ---------------------------------------------------------------- skeletons

  function skelLine() { var s = doc.createElement("span"); s.className = "ui-skel ui-skel-line"; return s; }

  // Placeholders the size of what comes: the caller gives the shape of the content it will show.
  function skeleton(el, shape) {
    el = target(el); shape = shape || { lines: 3 };
    var h = shape.like ? target(shape.like).getBoundingClientRect().height : shape.height;   // measured before clearing
    var wrap, i, j;
    if (shape.rows) {
      wrap = doc.createElement("table");
      wrap.className = "tbl ui-skel-table";
      var body = doc.createElement("tbody");
      for (i = 0; i < shape.rows; i++) {
        var tr = doc.createElement("tr");
        for (j = 0; j < (shape.cols || 1); j++) { var td = doc.createElement("td"); td.appendChild(skelLine()); tr.appendChild(td); }
        body.appendChild(tr);
      }
      wrap.appendChild(body);
    } else if (shape.like || shape.height) {
      wrap = doc.createElement("span");
      wrap.className = "ui-skel ui-skel-block";
      wrap.style.setProperty("--ui-skel-h", typeof h === "number" ? h + "px" : String(h));
    } else {
      wrap = doc.createElement("div");
      wrap.className = "ui-skel-para";
      for (i = 0; i < (shape.lines || 3); i++) wrap.appendChild(skelLine());
    }
    wrap.setAttribute("aria-hidden", "true");
    while (el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(wrap);
    el.setAttribute("aria-busy", "true");
    return {
      el: el,
      done: function (fill) {
        if (wrap.parentNode === el) el.removeChild(wrap);
        if (typeof fill === "function") fill(el);
        el.removeAttribute("aria-busy");
        return enter(el, { rise: false });
      }
    };
  }

  hubui.skeleton = skeleton;

  // ---------------------------------------------------------------- haptics

  var HAPTICS = { selection: [10], confirmation: [15, 60, 15], error: [40, 50, 40, 50, 40] };
  var KEY = "hubui:haptics";

  function supported() { return !!(root.navigator && typeof root.navigator.vibrate === "function"); }
  function enabled() {
    try { return !!root.localStorage && root.localStorage.getItem(KEY) === "on"; } catch (e) { return false; }
  }

  function haptic(level) {
    var pattern = HAPTICS[level];
    if (!pattern) throw new Error("hubui.haptic: level " + String(level) + " (selection, confirmation or error)");
    if (!supported() || !enabled()) return false;
    try { return !!root.navigator.vibrate(pattern.slice()); } catch (e) { return false; }
  }
  haptic.levels = HAPTICS;
  haptic.supported = supported;
  haptic.enabled = enabled;
  haptic.set = function (on) {
    try { if (on) root.localStorage.setItem(KEY, "on"); else root.localStorage.removeItem(KEY); } catch (e) { /* storage refused */ }
    return enabled();
  };

  hubui.haptic = haptic;
})(typeof globalThis !== "undefined" ? globalThis : this);

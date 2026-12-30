/* What moves in a page whose content fills the window (kit 0.98.0; its frame and its markup: stage.css). A classic script, no
   build step, no dependency: <script src="/ui/stage.js"></script> adds to globalThis.hubui.

   - hubui.parts(nav): the links of .ui-parts go to their part and say which one is being read (aria-current). A link whose
     part is hidden goes with it. Returns { el, reading(), destroy() }.
   - hubui.portrait(name, src): the picture of a thing for .ui-portraits, its first letter while there is no picture or when it
     cannot be read. Returns the element; picture(src) on it changes the picture. It is decoration: the name is written beside it.
   - hubui.stage(change): what the plate, the commands and the sheet hide of the content, { top, right, bottom, left } in
     px, for a canvas that centres what it draws in what is left to see. change(room) at the start and each time it differs.
     Returns { room(), destroy() }.
   The colours that follow the content are look.js': hubui.look.follow(palette). */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;

  function resolve(x, who) {
    var el = typeof x === "string" ? doc.querySelector(x) : x;
    if (!el) throw new Error("hubui." + who + ": no element " + String(x));
    return el;
  }
  function calm() { return !!(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches); }
  function drawn(el) { return !!el && el.getClientRects().length > 0; }

  hubui.parts = function (nav) {
    var el = resolve(nav, "parts"), box = el.parentElement, now = null, waits = 0;
    var parts = [].slice.call(el.querySelectorAll('a[href^="#"]')).map(function (a) {
      var head = doc.getElementById(decodeURIComponent(a.getAttribute("href").slice(1)));
      return { a: a, head: head, part: head && (head.closest("section") || head) };
    }).filter(function (p) { return p.head; });
    function read() {
      waits = 0;
      var line = el.getBoundingClientRect().bottom + 40, last = null, seen = [];
      parts.forEach(function (p) {
        var on = drawn(p.part);
        if (p.a.hidden === on) p.a.hidden = !on;
        if (on) seen.push(p);
      });
      seen.forEach(function (p, i) { if (i === 0 || p.head.getBoundingClientRect().top <= line) last = p; });
      // At the end of the box, a last part shorter than it never reaches the line: it is the one being read.
      var own = root.getComputedStyle(box).overflowY !== "visible", b = own ? box : doc.scrollingElement;
      if (seen.length && b.scrollTop > 0 && b.scrollTop + b.clientHeight >= b.scrollHeight - 2) last = seen[seen.length - 1];
      now = last;
      parts.forEach(function (p) { if (p === last) p.a.setAttribute("aria-current", "true"); else p.a.removeAttribute("aria-current"); });
    }
    function soon() { if (!waits) waits = root.requestAnimationFrame(read); }
    function go(e) {
      var p = parts.filter(function (x) { return x.a.contains(e.target); })[0];
      if (!p || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      e.preventDefault();
      p.head.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
      // The next Tab goes on from the part, as after a plain link.
      if (!p.head.hasAttribute("tabindex")) p.head.setAttribute("tabindex", "-1");
      p.head.focus({ preventScroll: true });
    }
    var watch = root.MutationObserver ? new root.MutationObserver(soon) : null;
    if (watch) parts.forEach(function (p) { watch.observe(p.part, { attributes: true, attributeFilter: ["hidden"] }); });
    el.addEventListener("click", go);
    box.addEventListener("scroll", soon, { passive: true });
    root.addEventListener("scroll", soon, { passive: true });
    root.addEventListener("resize", soon);
    read();
    return {
      el: el,
      reading: function () { return now ? now.head.id : ""; },
      destroy: function () {
        if (watch) watch.disconnect();
        if (waits) root.cancelAnimationFrame(waits);
        el.removeEventListener("click", go);
        box.removeEventListener("scroll", soon);
        root.removeEventListener("scroll", soon);
        root.removeEventListener("resize", soon);
      }
    };
  };

  hubui.portrait = function (name, src) {
    var el = doc.createElement("span"), letter = (/[\p{L}\p{N}]/u.exec(String(name)) || [""])[0].toUpperCase();
    el.className = "ui-portrait";
    el.setAttribute("aria-hidden", "true");
    el.picture = function (to) {
      el.textContent = letter;
      el.next = null; // a picture asked before and still on its way is no longer wanted
      if (!to) return el;
      var img = new root.Image();
      img.alt = "";
      // The letter stays until the picture is there: nothing empties, nothing moves.
      img.onload = function () { if (el.next === img) el.replaceChildren(img); };
      el.next = img;
      img.src = to;
      return el;
    };
    return el.picture(src);
  };

  hubui.stage = function (change) {
    var view = resolve(".ui-stage-view", "stage"), told = "";
    function room() {
      var v = view.getBoundingClientRect(), r = { top: 0, right: 0, bottom: 0, left: 0 };
      function over(name, side) {
        var el = doc.querySelector(name), b = drawn(el) ? el.getBoundingClientRect() : null;
        if (!b || b.right <= v.left || b.left >= v.right || b.bottom <= v.top || b.top >= v.bottom) return;
        r[side] = Math.round(side === "top" ? b.bottom - v.top : side === "right" ? v.right - b.left : v.bottom - b.top);
      }
      over(".ui-stage-plate", "top");
      over(".ui-stage-dock", "bottom");
      // Beside the content on a wide screen; under it on a narrow one, where it laps its bottom edge.
      var sheet = doc.querySelector(".ui-stage-sheet");
      if (drawn(sheet) && sheet.getBoundingClientRect().left > v.left + 1) over(".ui-stage-sheet", "right");
      return r;
    }
    function tell() {
      var r = room(), s = JSON.stringify(r);
      if (s === told) return;
      told = s;
      if (change) change(r);
    }
    var watch = root.ResizeObserver ? new root.ResizeObserver(tell) : null;
    if (watch) [].forEach.call(doc.querySelectorAll(".ui-stage-view, .ui-stage-plate, .ui-stage-dock, .ui-stage-sheet"), function (el) { watch.observe(el); });
    root.addEventListener("resize", tell);
    tell();
    return { room: room, destroy: function () { if (watch) watch.disconnect(); root.removeEventListener("resize", tell); } };
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

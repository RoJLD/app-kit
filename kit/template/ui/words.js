/* The hub kit's words: days, counts and the search as people write them (kit 0.61.1, 
   ADR-2026-12-25-kit-page-base). A classic script, no build step, no dependency: <script src="/ui/words.js"></script>
   adds to globalThis.hubui (created when hubui.js is not there). In French or in English, after the page's lang.

   Days. A day is the text « 2026-12-25 », never a moment: nothing here goes through UTC, so a day never moves with the
   time zone. Each function takes such a text, or a Date (its day here).
   - hubui.day(x): the day as « 2026-12-25 », or "" when x is not one (« 2026-02-30 » is not, nor a field left out).
     hubui.day(), with nothing between the brackets, is today: the only call here that answers today.
   - hubui.addMonths(day, n): the same day n months later, or the month's last when it has no such day (one month after
     31 January is 28 February; twelve after 29 February, the 28th). Count from the first day each time, not from the
     last answer: the 31st would be lost on the way.
   - hubui.addDays(day, n), hubui.daysBetween(a, b): b minus a, in calendar days (a change of hour counts for nothing).
   - hubui.date(day, style): « 25 déc. 2026 » (medium, the default), « 25 décembre 2026 » (long), « 25 déc. » (short),
     « ven. 25 déc. » (weekday), « vendredi 25 décembre » (full), « vendredi » (dayname), « 25 décembre » (monthday),
     « décembre 2026 » (month); the first of a month is « 1er » in French. "" for no day.
   - hubui.when(day, o): « aujourd'hui », « demain », « hier », « dans 3 jours », « il y a 3 jours », and the date past
     o.days (30). o.today gives another day to count from.

   Counts. hubui.count(n, one, many): « 0 tâche », « 1 tâche », « 2 tâches », « 1 250 tâches »; many is one + "s" when it
   is left out.

   Search. Neither case, accents nor ligatures count: « ete » finds « Été », « oeuvre » finds « œuvre ».
   - hubui.fold(text): the text as the search compares it.
   - hubui.matches(query, text, ...): every word of the query is in one of the texts, in any order; an empty query
     matches everything.
   - hubui.search(rows, query, textOf): the rows that match, in their order; textOf(row) answers a text or several.
   - hubui.mark(text, query): the text to put in a page, what the search found in <mark>, as it was written: « ete » marks
     « Été ». hubui.pieces(text, query): the same cut into [{ text, hit }], for a page that draws it otherwise.
     hubui.markHtml(text, query): the same as escaped HTML, for a page drawn from strings. */
(function (root) {
  "use strict";
  var hubui = root.hubui || (root.hubui = {});
  var doc = root.document;

  function lang() {
    return (doc && doc.documentElement && doc.documentElement.lang) || (root.navigator && root.navigator.language) || "fr";
  }
  function french() { return /^fr\b/i.test(lang()); }

  // ---------------------------------------------------------------- days

  function two(n) { return (n < 10 ? "0" : "") + n; }
  function text(y, m, d) { return ("000" + y).slice(-4) + "-" + two(m) + "-" + two(d); }

  // The day as a count of days, or NaN. UTC serves as a plain calendar here: no change of hour in it.
  function serial(day) {
    var p = day.split("-");
    return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) / 86400000;
  }

  function day(x) {
    if (!arguments.length) x = new Date();
    if (x instanceof Date) return isNaN(x.getTime()) ? "" : text(x.getFullYear(), x.getMonth() + 1, x.getDate());
    var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(x === null || x === undefined ? "" : x).trim());
    if (!m || Number(m[1]) < 100) return "";
    var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? m[0] : "";
  }

  function addDays(from, n) {
    var d = day(from);
    if (!d) return "";
    var t = new Date((serial(d) + n) * 86400000);
    return text(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }

  function addMonths(from, n) {
    var d = day(from);
    if (!d) return "";
    var p = d.split("-"), months = Number(p[0]) * 12 + Number(p[1]) - 1 + n;
    var y = Math.floor(months / 12), m = months - y * 12;
    var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return text(y, m + 1, Math.min(Number(p[2]), last));
  }

  function daysBetween(a, b) {
    var from = day(a), to = day(b);
    return from && to ? serial(to) - serial(from) : NaN;
  }

  var STYLES = {
    medium: { day: "numeric", month: "short", year: "numeric" },
    long: { day: "numeric", month: "long", year: "numeric" },
    short: { day: "numeric", month: "short" },
    weekday: { weekday: "short", day: "numeric", month: "short" },
    full: { weekday: "long", day: "numeric", month: "long" },
    dayname: { weekday: "long" },
    monthday: { day: "numeric", month: "long" },
    month: { month: "long", year: "numeric" }
  };

  function date(x, style) {
    var o = STYLES[style || "medium"], d = day(x);
    if (!o) throw new Error("hubui.date: style " + String(style) + " (" + Object.keys(STYLES).join(", ") + ")");
    if (!d) return "";
    var parts = new Intl.DateTimeFormat(lang(), Object.assign({ timeZone: "UTC" }, o)).formatToParts(new Date(serial(d) * 86400000));
    var first = french();
    return parts.map(function (p) { return first && p.type === "day" && p.value === "1" ? "1er" : p.value; }).join("");
  }

  function when(x, o) {
    o = o || {};
    var n = daysBetween(o.today === undefined ? day() : o.today, x);
    if (isNaN(n)) return "";
    if (Math.abs(n) > (o.days === undefined ? 30 : o.days)) return date(x, o.style);
    // « après-demain » and « avant-hier » are left to the count: « dans 2 jours » is read faster in a list.
    return new Intl.RelativeTimeFormat(lang(), { numeric: Math.abs(n) < 2 ? "auto" : "always" }).format(n, "day").replace(/\u2019/g, "'");
  }

  hubui.day = day;
  hubui.addDays = addDays;
  hubui.addMonths = addMonths;
  hubui.daysBetween = daysBetween;
  hubui.date = date;
  hubui.when = when;

  // ---------------------------------------------------------------- counts

  hubui.count = function (n, one, many) {
    // French says « 0 tâche » and « 1,5 tâche »; the browser's own rules know it for each language.
    var single = new Intl.PluralRules(lang()).select(n) === "one";
    return new Intl.NumberFormat(lang()).format(n) + " " + (single ? one : many === undefined ? one + "s" : many);
  };

  // ---------------------------------------------------------------- the search

  function fold(s) {
    return String(s === null || s === undefined ? "" : s).toLowerCase()
      .replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/\u2019/g, "'")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function matcher(query) {
    var words = fold(query).split(/\s+/).filter(Boolean);
    return function (texts) {
      // A line break between two texts: a word never matches across them.
      var all = texts.map(fold).join("\n");
      return words.every(function (w) { return all.indexOf(w) >= 0; });
    };
  }

  // Folded letter by letter, each keeping its place in the text: an « œ » is two letters found, one to mark.
  function pieces(s, query) {
    s = String(s === null || s === undefined ? "" : s);
    var folded = "", from = [], to = [], at = 0;
    Array.from(s).forEach(function (c) {
      var f = fold(c);
      for (var i = 0; i < f.length; i++) { from.push(at); to.push(at + c.length); }
      at += c.length;
      // An accent written apart goes with the letter before it.
      if (!f && to.length) for (var k = to.length - 1, end = to[k]; k >= 0 && to[k] === end; k--) to[k] = at;
      folded += f;
    });
    var hits = [];
    fold(query).split(/\s+/).filter(Boolean).forEach(function (w) {
      for (var i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + 1)) hits.push([from[i], to[i + w.length - 1]]);
    });
    hits.sort(function (a, b) { return a[0] - b[0]; });
    var out = [], done = 0;
    function add(end, hit) {
      if (end <= done) return;
      var last = out[out.length - 1], t = s.slice(done, end);
      if (last && last.hit === hit) last.text += t; else out.push({ text: t, hit: hit });
      done = end;
    }
    hits.forEach(function (h) { add(h[0], false); add(h[1], true); });
    add(s.length, false);
    return out;
  }

  hubui.pieces = pieces;
  hubui.markHtml = function (s, query) {
    return pieces(s, query).map(function (p) {
      var t = p.text.replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; });
      return p.hit ? "<mark>" + t + "</mark>" : t;
    }).join("");
  };
  hubui.mark = function (s, query) {
    var out = doc.createDocumentFragment();
    pieces(s, query).forEach(function (p) {
      var n = p.hit ? doc.createElement("mark") : doc.createTextNode(p.text);
      if (p.hit) n.textContent = p.text;
      out.appendChild(n);
    });
    return out;
  };
  hubui.fold = fold;
  hubui.matches = function (query) { return matcher(query)(Array.prototype.slice.call(arguments, 1)); };
  hubui.search = function (rows, query, textOf) {
    var match = matcher(query);
    return rows.filter(function (row) { return match([].concat(textOf(row))); });
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

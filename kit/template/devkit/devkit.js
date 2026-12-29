/* The hub kit's dev switch and review layer (hub kit, ADR-006). Load it last in any web page of an app:
 *   <script src="devkit/devkit.js" data-app="{id}" data-version="{kit_version}"><\/script>
 *   (the closing tag is escaped in this comment so the file can be inlined into a one-file page, an artifact's)
 * - The use face is the default. The dev switch (bottom right) turns the dev face on: <html data-dev="on"> and a
 *   "hubkit:dev" event, so the app shows its dev panels ([data-dev-only] elements are hidden otherwise).
 * - The hub decides where the switch lives (machine file dev.switch): the hub's parameter =hub hides it in the app, the hub's parameter =on
 *   opens the app with the dev face on, the hub's parameter =apps shows it again. The choice is kept per browser.
 * - Review: pin any frame or object, comment it, then "Send to Claude" builds a review record. A click on a pinned
 *   element unpins it (one with a comment is focused instead), each pin of the list has a × that removes it, and an
 *   element is never pinned twice (kit 0.13.0). The app sends it with
 *   window.hubKit.sendReview(record) when it defines one (its backend drops it in the bucket's inbox); in a Claude
 *   artifact that declares the db capability, data-reviews="<collection>" on this script tag adds the record to that
 *   collection of the artifact's database (Claude reads it with the artifact's db tools); otherwise the record is
 *   copied to the clipboard and kept in this browser. Nothing is sent without the button.
 * - Day/night (ADR-008): a button beside the dev switch sets <html data-theme="light|dark"> and its color-scheme,
 *   and sends a "hubkit:theme" event. With no choice, the page follows the system (no data-theme). The hub passes the
 *   machine's ui.theme as ?hubtheme=light|dark (the default until the user chooses) and hides the button with
 *   ?hubthemetoggle=hide. The user's choice is kept per browser; window.hubKit.setTheme('auto') forgets it.
 *   Style the app with :root[data-theme=dark] (or light-dark() under color-scheme) so the button takes effect.
 *   In a page that loads ui/look.js (kit 0.44.0, ADR-2026-12-25-kit-look), the button and setTheme go through it: the
 *   choice is shared by the kit apps of this host; window.hubKit.setPalette(id) chooses one of the app's palettes
 *   ('auto' forgets it), a "hubkit:palette" event telling it; without look.js it does nothing and answers false.
 * - Backlog (kit 0.13.0, ADR-032): on the dev face, a "Backlog" button opens the app's open items, what waits on
 *   the owner and its docs, read from the app's own server (GET /api/hub/dev, @hub/web-kit/dev/node: the brain's reads,
 *   on 127.0.0.1 only, never a write). data-backlog="<path>" on this script tag names another same-origin path,
 *   data-backlog="off" reads none; data-project names the brain project when it is not data-app. Without that
 *   route (a file, an artifact, another host), the panel says why and points to the hub page's dev face: a link when
 *   the hub passed its page as ?hubpage=http://127.0.0.1:<port>/ (kept per browser), else the command to open it.
 * - Layout (kit 0.17.0, ADR-049): on the dev face, a "Layout" button checks every view the app declares
 *   (window.hubKit.views: hashes or { id, label, show }; else data-views="#a #b" on this tag) for an element passing
 *   its parent's edge by more than 2 px while the parent does not scroll, a text passing its box, a control cut by a
 *   parent that clips, and the page scrolling sideways; it outlines each offender and lists it, copyable as text.
 *   window.hubKit.layoutScan(opts) (the view on screen, synchronous) and layoutScanAll(opts) (every view, async)
 *   return the same JSON ({ kind: 'hubkit.layout/v1', views, count, offenders }) for tests and sessions;
 *   layoutText(result) is its text. window.HubKit is the same object.
 * - Layout shifts (kit 0.21.0, ADR-064): on the dev face, the devkit observes the browser's layout-shift entries
 *   (PerformanceObserver, the page's load included) and shows the page's CLS beside the Dev switch: the largest
 *   session window of the shifts no input explains (gaps under 1 s, 5 s at most), green up to 0.1, amber up to 0.25,
 *   red above. A shift that starts within 500 ms of a click on the page is not counted: it becomes a review pin of
 *   its own (the element that moved, its value and the click it followed), removed like any pin. A browser without
 *   layout-shift entries (Firefox, Safari) shows "CLS n/a". window.hubKit.layoutShifts() returns the same as JSON
 *   ({ kind: 'hubkit.shifts/v1', supported, cls, count, pinned, shifts }).
 * - Accessibility (kit 0.23.0, ADR-071): on the dev face, an "A11y" button runs axe-core on the page, its rules those
 *   of WCAG 2 A and AA, the kit's own bar and panels left out. axe-core is the kit's vendored copy, loaded on the first
 *   click only: ui/vendor/axe-core/axe.js beside the devkit's folder, or the same-origin path data-axe="<path>" on
 *   this tag names. Each element it finds is pinned for review, its rules in the pin (pins[].a11y in the record: rule,
 *   impact, help, url), removed like any pin; a new pass replaces the last pass's pins that hold no comment, and pins
 *   at most 60 elements. window.hubKit.a11yScan() returns the pass as JSON ({ kind: 'hubkit.a11y/v1', axe, tags,
 *   count, violations }) without pinning; hub.ps1 check -Ui -A11y runs the same rules headless.
 * - Room (kit 0.83.0, ADR-2026-12-26-kit-floating-room): while its bar shows, the page ends 76 px lower
 *   (--ui-float-room on html, the same name as ui/base.css), so the bar never covers the last line; an app sets that
 *   name and --ui-float-room-top, the bar's room when it is moved to the top, to 0px on :root to do without.
 * - Place (kit 0.83.0, ADR-2026-12-26-kit-movable-pieces): the bar and the status chip (ui/status.js) are dragged from
 *   corner to corner, by mouse, finger or pen; Shift and an arrow move the one that has the focus; a right click, a
 *   long press or the menu key opens « Place des boutons », a button per corner and the way back to the default. The
 *   corners are kept per browser and per app (hubkit:place-bar, hubkit:place-chip), told by a "hubkit:place" event;
 *   window.hubKit.floats(), setFloat('bar' or 'chip', 'tl', 'tr', 'bl', 'br' or 'auto') and resetFloats() do the same.
 * - Feedback on every action (kit 0.25.0, ADR-074): the actions (A11y, and the panels' Refresh, Check again, Copy,
 *   Send to Claude) are busy from the click (aria-busy) until they end, their outcome in their panel's status line, ✓
 *   or ✕ before it (data-ui-state), the convention of the kit's ui/hubui.js; Close, Clear and a pin's × are
 *   data-ui-instant.
 */
(() => {
  const me = document.currentScript;
  const APP = (me && me.dataset.app) || document.title || 'app';
  const VERSION = (me && me.dataset.version) || '';
  const REVIEWS = (me && me.dataset.reviews) || '';
  const PROJECT = (me && me.dataset.project) || APP;
  // The backlog's route: a same-origin path only (never another host), or off.
  const logAttr = (me && me.dataset.backlog) || '/api/hub/dev';
  const BACKLOG = /^\/(?!\/)[A-Za-z0-9/_.-]*$/.test(logAttr) ? logAttr : null;
  // The artifact database's review collection (kit 0.4.0): null when the page is not an artifact with db.
  // (kit/web/scripts/page-bundle.mjs leaves this function out of devkit.local.js)
  const artifactReviews = async () => {
    if (!REVIEWS || !window.claude || typeof window.claude.use !== 'function') return null;
    const db = await window.claude.use('db');
    return db ? db.collection(REVIEWS) : null;
  };
  const store = { get: k => { try { return localStorage.getItem('hubkit:' + k) } catch (_) { return null } },
                  set: (k, v) => { try { localStorage.setItem('hubkit:' + k, v) } catch (_) {} } };
  const param = new URLSearchParams(location.search).get('hub' + 'dev');
  if (param === 'hub' || param === 'apps') store.set('switch', param);
  if (param === 'on') store.set('dev', '1');
  const switchHere = store.get('switch') !== 'hub';
  let dev = store.get('dev') === '1';
  const qs = new URLSearchParams(location.search);
  const tParam = qs.get('hubtheme'), tgParam = qs.get('hubthemetoggle');
  if (tParam === 'light' || tParam === 'dark' || tParam === 'auto') store.set('theme-default', tParam);
  if (tgParam === 'show' || tgParam === 'hide') store.set('theme-toggle', tgParam);
  const themeHere = store.get('theme-toggle') !== 'hide';
  const hubPage = qs.get('hubpage');
  if (hubPage && /^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(hubPage)) store.set('hubpage', hubPage);
  const loopback = /^https?:$/.test(location.protocol) && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
  const dark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let reviewing = false;
  const pins = [];
  // The spans of time in which what moves the page is the kit's own doing (its views shown in turn, its pieces moved).
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()), scans = [];

  const css = `
  [data-dev-only]{display:none!important}
  html[data-dev=on] [data-dev-only]{display:revert!important}
  :where(html:has(.hk-bar:not([hidden])):not([data-float-bar^=t])){--ui-float-room:76px}
  :where(html[data-float-bar^=t]:has(.hk-bar:not([hidden]))){--ui-float-room-top:76px}
  :where(html){padding-block:var(--ui-float-room-top,0px) var(--ui-float-room,0px);scroll-padding-block:var(--ui-float-room-top,0px) var(--ui-float-room,0px)}
  @media print{:where(html){padding-block:0}}
  .hk-bar{position:fixed;right:16px;bottom:16px;z-index:2147483000;direction:ltr;display:flex;gap:8px;font:600 14px/1.2 system-ui,sans-serif}
  .hk-bar button{min-height:44px;padding:0 14px;border-radius:999px;border:2px solid #111;background:#fff;color:#111;cursor:pointer}
  .hk-bar button[aria-pressed=true]{background:#111;color:#fff}
  .hk-bar button:focus-visible{outline:3px solid #0a5cff;outline-offset:2px}
  .hk-hover{outline:2px dashed #0a5cff!important;outline-offset:2px!important;cursor:crosshair!important}
  .hk-pin{outline:3px solid #e6261f!important;outline-offset:2px!important}
  .hk-overflow{outline:3px dashed #d4009b!important;outline-offset:-1px!important}
  .hk-panel{position:fixed;right:16px;bottom:72px;z-index:2147483000;width:min(380px,calc(100vw - 32px));max-height:60vh;overflow:auto;background:#fff;color:#111;border:2px solid #111;border-radius:12px;padding:12px;font:14px/1.45 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.18)}
  html[data-float-bar^=t] .hk-bar{top:16px;bottom:auto}
  html[data-float-bar$=l] .hk-bar{left:16px;right:auto;flex-direction:row-reverse}
  html[data-float-bar^=t] .hk-panel{top:72px;bottom:auto}
  html[data-float-bar$=l] .hk-panel{left:16px;right:auto}
  html[data-float-chip^=t] .ui-status{top:16px;bottom:auto}
  html[data-float-chip$=r] .ui-status{left:auto;right:16px}
  html[data-float-chip$=l] .ui-status,html[data-float-chip$=l] .ui-status-panel{left:16px;right:auto}
  :where(html:not([data-float-chip])) :where(.ui-status,.ui-status-panel):where(:dir(rtl)){left:16px;right:auto}
  :where(html:not([data-float-chip])) :where(.ui-status:dir(rtl)){width:max-content}
  html[data-float-chip^=t] .ui-status-panel{top:54px;bottom:auto}
  html[data-float-chip$=r] .ui-status-panel{left:auto;right:16px}
  .hk-bar,.ui-status{touch-action:none;user-select:none;-webkit-user-select:none}
  .ui-status{cursor:grab}
  .hk-moving,.hk-moving button{cursor:grabbing!important}
  .hk-place .hk-actions button{min-width:44px;min-height:44px}
  .hk-said{position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  .hk-panel h2{font-size:16px;margin:0 0 8px}
  .hk-panel ol{margin:0 0 10px;padding-left:20px}
  .hk-panel li{margin-bottom:8px}
  .hk-panel code{font-size:12px;overflow-wrap:anywhere;background:#f2f2f2;padding:0 4px;border-radius:4px}
  .hk-panel textarea{box-sizing:border-box;width:100%;min-height:52px;font:inherit;font-size:16px;margin-top:4px;border:1px solid #999;border-radius:6px;padding:6px}
  .hk-panel .hk-actions{display:flex;gap:8px;flex-wrap:wrap}
  .hk-panel .hk-actions button{min-height:44px;padding:0 12px;border-radius:8px;border:2px solid #111;background:#111;color:#fff;font:inherit;font-weight:600;cursor:pointer}
  .hk-panel .hk-actions button.hk-ghost{background:#fff;color:#111}
  .hk-msg{margin-top:8px;font-weight:600}
  .hk-msg[data-ui-state=ok]::before,.hk-a11y-said[data-ui-state=ok]::before{content:"✓\\a0";color:#0a7a2f}
  .hk-msg[data-ui-state=error]::before,.hk-a11y-said[data-ui-state=error]::before{content:"✕\\a0";color:#c2141c}
  .hk-bar button[aria-busy=true]{cursor:progress;position:relative;overflow:hidden}
  .hk-bar button[aria-busy=true]::after{content:"";position:absolute;left:30%;bottom:0;width:40%;height:3px;border-radius:2px;background:currentColor;pointer-events:none;animation:hk-busy 1s ease-in-out infinite}
  .hk-panel button[aria-busy=true]{cursor:progress;position:relative;overflow:hidden}
  .hk-panel button[aria-busy=true]::after{content:"";position:absolute;left:30%;bottom:0;width:40%;height:3px;border-radius:2px;background:currentColor;pointer-events:none;animation:hk-busy 1s ease-in-out infinite}
  @keyframes hk-busy{from{transform:translateX(-175%)}to{transform:translateX(175%)}}
  @media (prefers-reduced-motion:reduce){.hk-panel button[aria-busy=true]::after,.hk-bar button[aria-busy=true]::after{animation:none}}
  .hk-panel h3{font-size:14px;margin:10px 0 4px}
  .hk-panel .hk-x{float:right;min-width:32px;min-height:32px;margin-left:6px;border:1px solid #999;border-radius:6px;background:#fff;color:#111;font:600 16px/1 system-ui,sans-serif;cursor:pointer}
  .hk-panel .hk-x:focus-visible{outline:3px solid #0a5cff;outline-offset:2px}
  .hk-panel .hk-meta{margin:0 0 6px;color:#555;font-size:13px}
  .hk-panel .hk-why{color:#555;font-size:13px}
  .hk-panel a{color:#0a4fd6}
  .hk-bar button.hk-theme{min-width:44px;padding:0 10px;font-size:17px;line-height:1}
  .hk-bar .hk-cls{display:flex;align-items:center;min-height:44px;box-sizing:border-box;padding:0 12px;border-radius:999px;border:2px solid #111;background:#fff;color:#111;font-variant-numeric:tabular-nums;white-space:nowrap}
  .hk-bar .hk-cls[hidden]{display:none}
  .hk-bar .hk-cls[data-level=good]{border-color:#0a7a2f;color:#0a5a22}
  .hk-bar .hk-cls[data-level=warn]{border-color:#a35c00;color:#7a4500}
  .hk-bar .hk-cls[data-level=poor]{border-color:#c2141c;background:#c2141c;color:#fff}
  .hk-panel .hk-shift{color:#7a4500;font-size:13px}
  .hk-panel .hk-a11y{color:#8a1c14;font-size:13px}
  html[data-theme=dark] .hk-bar button{border-color:#eee;background:#111;color:#eee}
  html[data-theme=dark] .hk-bar button[aria-pressed=true]{background:#eee;color:#111}`;
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  const bar = document.createElement('div'); bar.className = 'hk-bar';
  const bDev = button('Dev', () => setDev(!dev));
  const bRev = button('Review', () => setReview(!reviewing));
  const bLog = button('Backlog', () => setBacklog(logPanel.hidden));
  const bLay = button('Layout', () => setLayout(layPanel.hidden));
  bLay.title = 'Check the layout: what passes its box, in every view';
  const bA11y = button('A11y', () => { if (bA11y.getAttribute('aria-busy') !== 'true') runA11y(); });
  bA11y.setAttribute('data-ui-act', '');
  bA11y.removeAttribute('aria-pressed'); bA11y.title = 'Check accessibility (axe-core, WCAG 2 A and AA): each finding pinned for review';
  const bTheme = button('', () => setTheme(resolved() === 'dark' ? 'light' : 'dark'));
  bTheme.className = 'hk-theme'; bTheme.hidden = !themeHere;
  const bCls = document.createElement('span'); bCls.className = 'hk-cls'; bCls.hidden = true;
  bar.append(bTheme, bLay, bA11y, bLog, bRev, bCls, bDev);
  const panel = document.createElement('div'); panel.className = 'hk-panel'; panel.hidden = true;
  const logPanel = document.createElement('div'); logPanel.className = 'hk-panel hk-log'; logPanel.hidden = true;
  logPanel.setAttribute('role', 'region'); logPanel.setAttribute('aria-label', 'Backlog of ' + APP);
  const layPanel = document.createElement('div'); layPanel.className = 'hk-panel hk-layout'; layPanel.hidden = true;
  layPanel.setAttribute('role', 'region'); layPanel.setAttribute('aria-label', 'Layout of ' + APP);
  document.body.append(panel, logPanel, layPanel, bar);

  function button(label, onClick) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.setAttribute('aria-pressed', 'false'); b.addEventListener('click', onClick); return b;
  }
  function setDev(on) {
    dev = on; store.set('dev', on ? '1' : '0');
    document.documentElement.dataset.dev = on ? 'on' : 'off';
    bDev.setAttribute('aria-pressed', String(on));
    bDev.hidden = !switchHere && !on;
    bRev.hidden = !on; if (!on) setReview(false);
    bLog.hidden = !on; if (!on) setBacklog(false);
    bLay.hidden = !on; if (!on) setLayout(false);
    bA11y.hidden = !on;
    bCls.hidden = !on; if (on) watchShifts();
    bar.hidden = bDev.hidden && bTheme.hidden;
    document.dispatchEvent(new CustomEvent('hubkit:dev', { detail: { on } }));
  }
  // The theme: the user's choice, else the machine's default (?hubtheme), else the system.
  // The page's look (ui/look.js) when it loads one: it keeps the choice and dresses the page; here only the button.
  const look = window.hubui && window.hubui.look && window.hubui.look.setTheme ? window.hubui.look : null;
  function setPalette(id) { return look ? look.setPalette(id) : false; }
  function chosen() { if (look) return look.theme().theme; const t = store.get('theme') || store.get('theme-default'); return t === 'light' || t === 'dark' ? t : 'auto'; }
  function resolved() { const t = chosen(); return t !== 'auto' ? t : (dark && dark.matches ? 'dark' : 'light'); }
  function setTheme(t) {
    if (look) { look.setTheme(t); return; }
    if (t === 'light' || t === 'dark') store.set('theme', t);
    else { try { localStorage.removeItem('hubkit:theme') } catch (_) {} }
    applyTheme();
  }
  function applyTheme() {
    const t = chosen(), r = resolved(), root = document.documentElement;
    if (look) { /* already on the page */ }
    else if (t === 'auto') { delete root.dataset.theme; root.style.colorScheme = ''; }
    else { root.dataset.theme = t; root.style.colorScheme = t; }
    drawTheme(r);
    if (!look) document.dispatchEvent(new CustomEvent('hubkit:theme', { detail: { theme: t, resolved: r } }));
  }
  function drawTheme(r) {
    bTheme.textContent = r === 'dark' ? '☀' : '☾';
    const label = r === 'dark' ? 'Switch to day (light theme)' : 'Switch to night (dark theme)';
    bTheme.setAttribute('aria-label', label); bTheme.title = label;
    bTheme.setAttribute('aria-pressed', String(r === 'dark'));
  }
  if (look) document.addEventListener('hubkit:theme', () => drawTheme(resolved()));
  else if (dark && dark.addEventListener) dark.addEventListener('change', () => { if (chosen() === 'auto') applyTheme(); });
  function setReview(on) {
    reviewing = on; bRev.setAttribute('aria-pressed', String(on));
    if (on) placePanel.hidden = true;
    if (on && !logPanel.hidden) setBacklog(false);
    if (on) setLayout(false);
    panel.hidden = (!on && pins.length === 0) || !logPanel.hidden || !layPanel.hidden || !placePanel.hidden; draw();
  }
  // The backlog panel: one read when it opens (the server keeps its answer a while), Refresh reads again.
  let logData = null, logSeq = 0, logSaid = null;
  function setBacklog(on) {
    if (!on && logPanel.hidden) return;
    logPanel.hidden = !on; bLog.setAttribute('aria-pressed', String(on));
    if (on) { if (reviewing) setReview(false); setLayout(false); panel.hidden = placePanel.hidden = true; loadBacklog(false); }
    else { panel.hidden = (!reviewing && pins.length === 0) || !layPanel.hidden || !placePanel.hidden; draw(); }
  }
  async function readBacklog(refresh) {
    if (!BACKLOG) return { ok: false, why: logAttr === 'off' ? 'this page reads no backlog (data-backlog="off")' : 'data-backlog is not a path of this page\'s own server' };
    if (!loopback) return { ok: false, why: 'the backlog is read from the app\'s own server on this PC (127.0.0.1); this page is not served by it' };
    let r = null, j = null;
    try { r = await fetch(BACKLOG + (refresh ? '?refresh=1' : ''), { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } }); } catch (_) { r = null; }
    if (!r) return { ok: false, why: 'the app\'s server did not answer' };
    try { j = await r.json(); } catch (_) { j = null; }
    if (j && typeof j.ok === 'boolean') return j;
    return { ok: false, why: r.status === 404 ? 'the app\'s server has no backlog route (@hub/web-kit/dev/node, kit 0.13.0)' : 'the app\'s server answered ' + r.status };
  }
  async function loadBacklog(refresh, keep) {
    const seq = ++logSeq; logSaid = null;
    if (!keep) { logData = null; drawLog(); }
    const d = await readBacklog(refresh);
    if (seq !== logSeq) return;
    logData = d; logSaid = keep ? (d.ok ? { state: 'ok', text: 'Read again.' } : { state: 'error', text: 'Not read: ' + (d.why || 'unknown') + '.' }) : null;
    drawLog();
    document.dispatchEvent(new CustomEvent('hubkit:backlog', { detail: d }));
  }
  function el(tag, text, cls) { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; }
  // Feedback on every action (the convention of the kit's ui/hubui.js, which the devkit
  // does without): a button that starts an action is busy from the click (aria-busy) until the action ends, then its
  // outcome is written in its panel's status line, ✓ or ✕ before it (data-ui-state); a click while it runs starts
  // nothing. work returns the words of success; fail turns an error into words. Close, Clear and a pin's x change the
  // view at once: they are marked data-ui-instant.
  function act(b, msg, work, fail) {
    b.setAttribute('data-ui-act', '');
    b.addEventListener('click', async () => {
      if (b.getAttribute('aria-busy') === 'true') return;
      b.setAttribute('aria-busy', 'true'); msg.setAttribute('data-ui-state', 'busy'); msg.textContent = '';
      let state = 'ok', text;
      try { text = await work(); } catch (err) { state = 'error'; text = fail ? fail(err) : 'Failed: ' + err.message + '.'; }
      b.setAttribute('aria-busy', 'false'); b.setAttribute('data-ui-state', state); msg.setAttribute('data-ui-state', state);
      if (typeof text === 'string') msg.textContent = text;
    });
    return b;
  }
  // A button whose action redraws its own panel (Refresh, Check again): busy at once, the panel kept until the answer,
  // which the redrawn panel's status line then gives.
  function reload(b, run) {
    b.setAttribute('data-ui-act', '');
    b.addEventListener('click', () => { if (b.getAttribute('aria-busy') === 'true') return; b.setAttribute('aria-busy', 'true'); run(); });
    return b;
  }
  function told(msg, outcome) { if (outcome) { msg.setAttribute('data-ui-state', outcome.state); msg.textContent = outcome.text; } }
  function instant(b) { b.setAttribute('data-ui-instant', ''); return b; }
  function drawLog() {
    if (logPanel.hidden) return;
    logPanel.textContent = '';
    const d = logData;
    logPanel.append(el('h2', 'Backlog of ' + APP));
    if (!d) { logPanel.append(el('p', 'Reading the brain…', 'hk-meta')); }
    else if (!d.ok) { logPanel.append(el('p', 'No backlog here: ' + (d.why || 'unknown') + '.')); }
    else {
      logPanel.append(el('p', 'Project ' + d.project + (d.at ? ', read ' + new Date(d.at).toLocaleString() : ''), 'hk-meta'));
      const list = (title, rows, line) => {
        logPanel.append(el('h3', title + ' (' + rows.length + ')'));
        if (!rows.length) { logPanel.append(el('p', 'None.', 'hk-why')); return; }
        const ol = el('ol');
        rows.slice(0, 40).forEach(x => { const li = el('li'); line(li, x); ol.append(li); });
        logPanel.append(ol);
        if (rows.length > 40) logPanel.append(el('p', (rows.length - 40) + ' more: brain --project ' + d.project + ' items', 'hk-why'));
      };
      list('Waiting on the owner', d.waiting || [], (li, w) => {
        li.append(el('b', w.kind + ': '), document.createTextNode(w.title || w.id));
        if (w.why) li.append(el('div', w.why, 'hk-why'));
        li.append(el('code', w.id));
      });
      list('Open items', d.items || [], (li, i) => {
        li.append(el('b', i.status + (i.priority ? ' ' + i.priority : '') + ': '), document.createTextNode(i.title || i.id), document.createTextNode(' '), el('code', i.id));
      });
    }
    const docs = (d && d.docs) || [];
    if (docs.length) {
      logPanel.append(el('h3', 'Docs'));
      const ul = el('ul');
      docs.forEach(x => {
        const li = el('li');
        if (x.url && /^https:\/\//.test(x.url)) { const a = el('a', x.title || x.url); a.href = x.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.append(a); }
        else { li.append(el('code', x.path || '')); if (x.exists === false) li.append(el('span', ' (missing)', 'hk-why')); }
        ul.append(li);
      });
      logPanel.append(ul);
    }
    // The hub page's dev face holds the same backlog, with its docs opened: a link when the hub said where it is.
    const way = el('p', '', 'hk-why'), page = store.get('hubpage'), anchor = '#dev-' + PROJECT;
    if (page && /^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(page)) {
      const a = el('a', 'the hub page\'s dev face'); a.href = page + anchor; a.target = '_blank'; a.rel = 'noopener';
      way.append(document.createTextNode('Also on '), a, document.createTextNode('.'));
    } else way.textContent = 'Also on the hub page\'s dev face: .\\hub.ps1 open in hub, then Dev, ' + PROJECT + ' (' + anchor + ').';
    logPanel.append(way);
    const actions = el('div', '', 'hk-actions');
    const refresh = el('button', 'Refresh'); refresh.type = 'button'; refresh.disabled = !d;
    reload(refresh, () => loadBacklog(true, true));
    const copy = el('button', 'Copy brain command', 'hk-ghost'); copy.type = 'button';
    const msg = el('div', '', 'hk-msg'); msg.setAttribute('role', 'status');
    act(copy, msg, async () => { await navigator.clipboard.writeText('brain --project ' + PROJECT + ' next'); return 'Copied.'; },
      err => 'Copy refused (' + err.message + ').');
    const close = instant(el('button', 'Close', 'hk-ghost')); close.type = 'button'; close.addEventListener('click', () => setBacklog(false));
    actions.append(refresh, copy, close);
    logPanel.append(actions, msg);
    told(msg, logSaid);
  }
  function inKit(n) { return n.closest && (n.closest('.hk-bar') || n.closest('.hk-panel')); }
  function selector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 6; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break; }
      const sibs = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [];
      parts.unshift(n.tagName.toLowerCase() + (sibs.length > 1 ? `:nth-of-type(${sibs.indexOf(n) + 1})` : ''));
    }
    return parts.join(' > ');
  }
  // The floating pieces' place (kit 0.83.0, ADR-2026-12-26-kit-movable-pieces): the bar and the status chip (ui/status.js)
  // each sit in a corner. The chosen corners are written on <html>, so a chip mounted later is born in its own; the
  // default corner writes nothing. Two pieces never share a corner: the other one takes the place that was left.
  const HOME = { bar: 'br', chip: 'bl' }, CORNERS = ['tl', 'tr', 'bl', 'br'], PIECES = { bar: '.hk-bar', chip: '.ui-status' };
  const place = Object.assign({}, HOME), html = document.documentElement, FR = /^fr/i.test(html.lang || '');
  const WORDS = FR
    ? { title: 'Place des boutons', bar: 'Dev, jour et nuit', chip: 'État de l\'app', tl: 'en haut à gauche', tr: 'en haut à droite', bl: 'en bas à gauche', br: 'en bas à droite',
      help: 'Ils se glissent aussi d\'un coin à l\'autre, ou se déplacent avec Maj et les flèches.', home: 'Place par défaut', close: 'Fermer', hint: 'Glisser pour déplacer, clic droit pour choisir la place' }
    : { title: 'Place of the buttons', bar: 'Dev, day and night', chip: 'State of the app', tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right',
      help: 'They can also be dragged from corner to corner, or moved with Shift and the arrows.', home: 'Default place', close: 'Close', hint: 'Drag to move, right click to choose the place' };
  bar.title = WORDS.hint;
  const placePanel = document.createElement('div'); placePanel.className = 'hk-panel hk-place'; placePanel.hidden = true;
  placePanel.setAttribute('role', 'region'); placePanel.setAttribute('aria-label', WORDS.title);
  const placeSaid = document.createElement('div'); placeSaid.className = 'hk-said'; placeSaid.setAttribute('role', 'status');
  document.body.append(placePanel, placeSaid);
  for (const p of Object.keys(HOME)) { const c = store.get('place-' + p); if (CORNERS.includes(c)) place[p] = c; }
  if (place.bar === place.chip) Object.assign(place, HOME);
  // A corner kept from another visit may move a page already drawn: the kit's doing, not a shift of the page's own.
  if (Object.keys(HOME).some(p => place[p] !== HOME[p])) excuse(true);
  writePlace();
  /** The shifts of the next 300 ms are the kit's; at the load, those of the next two frames alone, since the page still draws its own. */
  function excuse(load) {
    const span = [now(), Infinity]; scans.push(span);
    const end = () => { if (span[1] === Infinity) { span[1] = now(); if (scans.length > 20) scans.shift(); } };
    if (load && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(end));
    setTimeout(end, 300);
  }
  function writePlace() {
    for (const [p, key] of [['bar', 'floatBar'], ['chip', 'floatChip']]) {
      if (place[p] === HOME[p]) delete html.dataset[key]; else html.dataset[key] = place[p];
    }
  }
  function pieceNode(p) { return p === 'bar' ? bar : document.querySelector(PIECES.chip); }
  function pieceOf(n) { return n && n.closest ? Object.keys(PIECES).find(p => n.closest(PIECES[p])) || null : null; }
  /** Puts the pieces where next says; from: a piece's box when it was let go, so that it glides from there. */
  function setPlace(next, from) {
    const nodes = ['bar', 'chip'].map(pieceNode), was = nodes.map((n, i) => (from && from.i === i ? from.box : n && n.getBoundingClientRect ? n.getBoundingClientRect() : null));
    const changed = Object.keys(HOME).some(p => next[p] !== place[p]);
    if (changed) {
      // The page's room moves with them, on purpose: not a shift of the page's own (ADR-064).
      excuse();
      Object.assign(place, next);
      for (const p of Object.keys(HOME)) store.set('place-' + p, place[p] === HOME[p] ? '' : place[p]);
      writePlace();
    }
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    nodes.forEach((n, i) => {
      if (still || !n || !was[i] || typeof n.animate !== 'function') return;
      const r = n.getBoundingClientRect(), x = was[i].left - r.left, y = was[i].top - r.top;
      if (x || y) n.animate([{ translate: x + 'px ' + y + 'px' }, { translate: '0px 0px' }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    });
    if (changed) document.dispatchEvent(new CustomEvent('hubkit:place', { detail: floats() }));
    drawPlace();
    return changed;
  }
  function floats() { return { bar: place.bar, chip: place.chip }; }
  function movePiece(p, corner, from) {
    const to = corner === 'auto' ? HOME[p] : corner;
    if (!HOME[p] || !CORNERS.includes(to)) return false;
    // A piece that is not on this page gives its corner up for a bottom one: the top's room is kept for a chip that comes.
    const other = p === 'bar' ? 'chip' : 'bar', left = pieceNode(other) ? place[p] : to === 'bl' ? 'br' : 'bl';
    const next = { [p]: to, [other]: place[other] === to ? left : place[other] };
    if (setPlace(next, from)) placeSaid.textContent = WORDS[p] + ' : ' + WORDS[to];
    return true;
  }
  let placeFor = null, placeBack = null;
  function openPlace(p, back) {
    setBacklog(false); setLayout(false); panel.hidden = true;
    placeFor = p; placeBack = back; placePanel.hidden = false; drawPlace();
    const first = placePanel.querySelector ? placePanel.querySelector('[data-place="' + p + '-' + place[p] + '"]') : null;
    if (first) first.focus();
  }
  function closePlace() {
    if (placePanel.hidden) return;
    placePanel.hidden = true;
    if (placeBack && placeBack.focus) placeBack.focus();
    panel.hidden = !reviewing && pins.length === 0; draw();
  }
  function drawPlace() {
    if (placePanel.hidden) return;
    const c = place[placeFor], s = placePanel.style, held = document.activeElement, had = held && held.dataset ? held.dataset.place : null;
    s.top = c[0] === 't' ? '72px' : 'auto'; s.bottom = c[0] === 't' ? 'auto' : '72px';
    s.left = c[1] === 'l' ? '16px' : 'auto'; s.right = c[1] === 'l' ? 'auto' : '16px';
    placePanel.textContent = '';
    placePanel.append(el('h2', WORDS.title));
    for (const p of ['chip', 'bar']) {
      const n = pieceNode(p); if (!n || n.hidden) continue;
      const row = el('div', '', 'hk-actions'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', WORDS[p]);
      CORNERS.forEach((k, i) => {
        const b = instant(el('button', '↖↗↙↘'[i], place[p] === k ? '' : 'hk-ghost')); b.type = 'button'; b.dataset.place = p + '-' + k;
        b.setAttribute('aria-label', WORDS[p] + ', ' + WORDS[k]); b.title = WORDS[k]; b.setAttribute('aria-pressed', String(place[p] === k));
        b.addEventListener('click', () => movePiece(p, k)); row.append(b);
      });
      placePanel.append(el('h3', WORDS[p]), row);
    }
    placePanel.append(el('p', WORDS.help, 'hk-why'));
    const actions = el('div', '', 'hk-actions'), home = instant(el('button', WORDS.home)), close = instant(el('button', WORDS.close, 'hk-ghost'));
    home.type = close.type = 'button'; home.dataset.place = 'home';
    home.addEventListener('click', () => { if (setPlace(Object.assign({}, HOME))) placeSaid.textContent = WORDS.home; });
    close.addEventListener('click', closePlace);
    actions.append(home, close); placePanel.append(actions);
    // Drawn again under the focus: the button that had it gets it back.
    if (had) { const b = placePanel.querySelector('[data-place="' + had + '"]'); if (b) b.focus(); }
  }
  // The drag, by mouse, finger or pen: nothing moves before 8 px, so a tap stays a tap; the piece goes to the corner
  // the pointer is let go in; Escape, or a pointer the browser takes back, leaves it where it was.
  let drag = null, swallow = false;
  document.addEventListener('pointerdown', e => {
    // Another finger while a piece is held: the first one keeps it.
    if (drag && drag.moved) { if (e.pointerId !== drag.id) return; endDrag(e, false); }
    const p = e.button === 0 && e.isPrimary !== false ? pieceOf(e.target) : null;
    drag = p ? { p, node: pieceNode(p), id: e.pointerId, x: e.clientX, y: e.clientY, moved: false } : null;
  }, true);
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const x = e.clientX - drag.x, y = e.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(x, y) < 8) return;
      drag.moved = true; drag.node.classList.add('hk-moving');
      try { drag.node.setPointerCapture(e.pointerId); } catch (_) { /* the pointer is gone: its end comes */ }
    }
    drag.node.style.translate = x + 'px ' + y + 'px';
  }, true);
  function endDrag(e, keep) {
    const d = drag; drag = null;
    if (!d || !d.moved) return;
    const from = { i: d.p === 'bar' ? 0 : 1, box: d.node.getBoundingClientRect() };
    d.node.style.translate = ''; d.node.classList.remove('hk-moving');
    // The click that ends a drag presses no button.
    swallow = true; setTimeout(() => { swallow = false; }, 50);
    movePiece(d.p, keep ? (e.clientY < innerHeight / 2 ? 't' : 'b') + (e.clientX < innerWidth / 2 ? 'l' : 'r') : place[d.p], from);
  }
  document.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.id) endDrag(e, true); }, true);
  document.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.id) endDrag(e, false); }, true);
  document.addEventListener('click', e => { if (!swallow) return; swallow = false; e.preventDefault(); e.stopImmediatePropagation(); }, true);
  document.addEventListener('contextmenu', e => {
    const p = pieceOf(e.target); if (!p) return;
    e.preventDefault(); if (drag && drag.moved) return;
    drag = null; openPlace(p, e.target.closest('button, [tabindex]'));
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drag && drag.moved) { endDrag(e, false); return; }
    if (e.key === 'Escape' && placePanel.contains && placePanel.contains(e.target)) { closePlace(); return; }
    const p = e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey ? pieceOf(e.target) : null, at = p && place[p];
    const to = at && { ArrowUp: 't' + at[1], ArrowDown: 'b' + at[1], ArrowLeft: at[0] + 'l', ArrowRight: at[0] + 'r' }[e.key];
    if (to) { e.preventDefault(); movePiece(p, to); }
  }, true);
  let hovered = null;
  document.addEventListener('mouseover', e => {
    if (!reviewing || inKit(e.target)) return;
    if (hovered) hovered.classList.remove('hk-hover');
    hovered = e.target; hovered.classList.add('hk-hover');
  }, true);
  document.addEventListener('click', e => {
    if (!reviewing || inKit(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.target, sel = selector(el); el.classList.remove('hk-hover');
    // One pin per element (kit 0.13.0): a click on a pinned element unpins it, unless it holds a comment, which is
    // then focused (its x removes it); another element with the same selector focuses the pin it already has.
    const same = pins.find(p => p.el === el), twin = same || pins.find(p => p.selector === sel);
    if (same && !same.comment.trim()) { unpin(same); return; }
    if (twin) { draw(); if (twin.ta) twin.ta.focus(); return; }
    el.classList.add('hk-pin');
    pins.push({ el, selector: sel, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 200), comment: '' });
    draw();
  }, true);
  function unpin(p) {
    const i = pins.indexOf(p); if (i < 0) return;
    pins.splice(i, 1); p.el.classList.remove('hk-pin');
    if (!reviewing && !pins.length) { panel.hidden = true; return; }
    draw();
    const next = pins[Math.min(i, pins.length - 1)];
    if (next && next.x) next.x.focus();
  }
  function draw() {
    if (panel.hidden) return;
    panel.textContent = '';
    const h = document.createElement('h2'); h.textContent = `Review of ${APP} (${pins.length} pin${pins.length === 1 ? '' : 's'})`;
    const ol = document.createElement('ol');
    pins.forEach((p, i) => {
      const li = document.createElement('li');
      const c = document.createElement('code'); c.textContent = p.selector;
      const t = document.createElement('div'); t.textContent = p.text ? '« ' + p.text.slice(0, 80) + ' »' : '';
      const ta = document.createElement('textarea'); ta.value = p.comment; ta.placeholder = 'Comment';
      ta.id = 'hk-comment-' + i; ta.addEventListener('input', () => { p.comment = ta.value; });
      const x = instant(document.createElement('button')); x.type = 'button'; x.className = 'hk-x'; x.textContent = '×';
      x.setAttribute('aria-label', 'Remove pin ' + (i + 1) + ' (' + p.selector + ')'); x.title = 'Remove this pin';
      x.addEventListener('click', () => unpin(p));
      p.ta = ta; p.x = x;
      li.append(x, c, t);
      if (p.shift) li.append(el('div', shiftWhat(p.shift), 'hk-shift'));
      if (p.a11y) li.append(el('div', p.a11y.map(a => a.rule + (a.impact ? ' (' + a.impact + ')' : '') + ': ' + a.help).join('; '), 'hk-a11y'));
      li.append(ta); ol.append(li);
    });
    const help = document.createElement('p'); help.textContent = pins.length ? '' : 'Click any frame or object of the page to pin it.';
    const a11yMeta = a11yData ? [el('p', a11yWhat(a11yData), 'hk-meta hk-a11y-said')] : [];
    // The A11y pass's outcome line (ADR-074): a live region, ✓ once it ran, ✕ when it could not.
    a11yMeta.forEach(m => { m.setAttribute('role', 'status'); m.setAttribute('data-ui-state', a11yData.running ? 'busy' : a11yData.error ? 'error' : 'ok'); });
    const actions = document.createElement('div'); actions.className = 'hk-actions';
    const send = document.createElement('button'); send.type = 'button'; send.textContent = 'Send to Claude'; send.disabled = pins.length === 0;
    const clear = instant(document.createElement('button')); clear.type = 'button'; clear.className = 'hk-ghost'; clear.textContent = 'Clear';
    const msg = document.createElement('div'); msg.className = 'hk-msg'; msg.setAttribute('role', 'status');
    act(send, msg, async () => {
      const record = { kind: 'hubkit.review/v1', app: APP, kit_version: VERSION, url: location.href, title: document.title,
        created: new Date().toISOString(), viewport: { w: innerWidth, h: innerHeight },
        pins: pins.map(p => Object.assign({ selector: p.selector, text: p.text, comment: p.comment }, p.shift ? { shift: p.shift } : {}, p.a11y ? { a11y: p.a11y } : {})) };
      store.set('last-review', JSON.stringify(record));
      const col = (window.hubKit && typeof window.hubKit.sendReview === 'function') ? null : await artifactReviews();
      if (!col && window.hubKit && typeof window.hubKit.sendReview === 'function') { await window.hubKit.sendReview(record); return 'Sent to the app\'s inbox.'; }
      if (col) { await col.add(JSON.parse(JSON.stringify(Object.assign({}, record, { status: 'open' })))); return 'Sent to the artifact\'s ' + REVIEWS + ' collection.'; }
      await navigator.clipboard.writeText(JSON.stringify(record, null, 2)); return 'Copied: paste it to Claude, or drop it in the bucket\'s inbox.';
    }, err => 'Kept in this browser; copy refused (' + err.message + ').');
    clear.addEventListener('click', () => { pins.splice(0).forEach(p => p.el.classList.remove('hk-pin')); a11yData = null; setReview(false); });
    actions.append(send, clear);
    panel.append(h, ...a11yMeta, help, ol, actions, msg);
  }
  // The layout check (kit 0.17.0, ADR-049): an element whose box passes its parent's edge by more than the tolerance
  // (2 px) while the parent does not scroll, a text that passes its element's box, an element cut by a parent that
  // clips, and the page scrolling sideways. layoutScan() measures the view on screen, synchronously, and returns
  // plain JSON; layoutScanAll() shows each view the app declares (window.hubKit.views, set before or after this
  // script: hashes such as '#roadmap', or { id, label, show } with an async show; else data-views="#a #b" on this
  // tag), scans it, then shows the first view again (or the one window.hubKit.currentView() names).
  const LAYOUT_SKIP = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|OPTION|OPTGROUP|HEAD|META|LINK|TITLE|BR|WBR|svg|SVG)$/;
  const LAYOUT_LEAF = /^(IMG|VIDEO|CANVAS|IFRAME|PICTURE|OBJECT|EMBED|INPUT|SELECT|TEXTAREA)$/;
  const LAYOUT_MEDIA = /^(IMG|VIDEO|CANVAS|PICTURE|svg|SVG)$/;
  const scrolls = v => v === 'auto' || v === 'scroll';
  const clips = v => v === 'hidden' || v === 'clip';
  function squash(t, n) { return String(t || '').replace(/\s+/g, ' ').trim().slice(0, n); }
  function layoutScan(opts) {
    const o = opts || {}, tol = typeof o.tolerance === 'number' ? o.tolerance : 2, max = o.max || 200;
    // Up and down, a few pixels are a line height or a margin, not a cut: 8 px by default.
    const tolY = typeof o.toleranceY === 'number' ? o.toleranceY : 8;
    const root = o.root || document.body, view = o.view == null ? null : String(o.view);
    const offenders = [], nodes = [];
    const add = (node, entry) => { if (offenders.length < max) { offenders.push(Object.assign({ view }, entry)); nodes.push(node); } };
    // How far the box r passes the box p on each side the host lets it pass without scrolling.
    // A text is measured sideways only: its glyphs pass its line box up and down by design.
    function passes(r, host, isText) {
      const p = host.rect, s = host.style, out = {};
      const d = { left: p.left - r.left, right: r.right - p.right, top: p.top - r.top, bottom: r.bottom - p.bottom };
      for (const side of ['left', 'right', 'top', 'bottom']) {
        const x = side === 'left' || side === 'right', flow = x ? s.overflowX : s.overflowY;
        if ((x || !isText) && d[side] > (x ? tol : tolY) && !scrolls(flow)) out[side] = Math.round(d[side]);
      }
      return out;
    }
    function measure(node, r, host, isText) {
      const sides = passes(r, host, isText), keys = Object.keys(sides);
      if (!keys.length) return;
      const cut = keys.some(k => clips(k === 'left' || k === 'right' ? host.style.overflowX : host.style.overflowY));
      // A clipped text is an ellipsis, a clipped picture a crop: both meant. A clipped control or block is not.
      if (cut && (isText || LAYOUT_MEDIA.test(node.tagName))) return;
      const el = isText ? host.el : node;
      add(el, { kind: isText ? 'text' : (cut ? 'clipped' : 'element'), selector: selector(el), parent: isText ? null : selector(host.el),
        text: squash(isText ? node.textContent : (node.innerText || node.textContent || node.getAttribute('aria-label')), 80),
        sides, px: Math.max(...keys.map(k => sides[k])) });
    }
    function walk(el, host) {
      for (const n of el.childNodes || []) {
        if (n.nodeType === 3) {
          if (!host || !/\S/.test(n.textContent)) continue;
          const range = document.createRange(); range.selectNodeContents(n);
          const r = range.getBoundingClientRect();
          if (r.width || r.height) measure(n, r, host, true);
          continue;
        }
        if (n.nodeType !== 1 || LAYOUT_SKIP.test(n.tagName) || inKit(n)) continue;
        const s = getComputedStyle(n);
        if (s.display === 'none') continue;
        if (s.display === 'contents') { walk(n, host); continue; }
        if (!n.getClientRects().length) continue;
        const r = n.getBoundingClientRect();
        // A fixed or absolute box is placed on purpose (a badge, a menu, a tooltip): its children are still measured.
        if (host && s.visibility === 'visible' && s.position !== 'fixed' && s.position !== 'absolute' && (r.width || r.height)) measure(n, r, host, false);
        // A closed <details> shows its summary only.
        if (n.tagName === 'DETAILS' && !n.open) { for (const c of n.children) if (c.tagName === 'SUMMARY') walk({ childNodes: [c] }, { el: n, rect: r, style: s }); }
        else if (!LAYOUT_LEAF.test(n.tagName)) walk(n, { el: n, rect: r, style: s });
      }
    }
    walk(root, root === document.body || root === document.documentElement ? null : { el: root, rect: root.getBoundingClientRect(), style: getComputedStyle(root) });
    const de = document.documentElement, side = Math.round(de.scrollWidth - de.clientWidth);
    if (side > tol) { offenders.unshift({ view, kind: 'page', selector: 'html', parent: null, text: '', sides: { right: side }, px: side }); nodes.unshift(null); }
    const result = { kind: 'hubkit.layout/v1', app: APP, kit_version: VERSION, url: location.href, at: new Date().toISOString(),
      viewport: { w: innerWidth, h: innerHeight }, tolerance: tol, tolerance_y: tolY, views: [view], count: offenders.length, offenders };
    Object.defineProperty(result, 'nodes', { value: nodes, enumerable: false });
    return result;
  }
  // The views the app declares: hashes, or { id, label, show }; window.hubKit.views may be a list or a function.
  function layoutViews() {
    let v = window.hubKit && window.hubKit.views;
    if (typeof v === 'function') v = v();
    if (!Array.isArray(v) || !v.length) v = ((me && me.dataset.views) || '').split(/[\s,]+/).filter(Boolean);
    return v.map(x => typeof x === 'string'
      ? { id: x, label: x, show: () => { location.hash = x.replace(/^#?/, '#'); } }
      : { id: String(x.id), label: x.label || String(x.id), show: typeof x.show === 'function' ? x.show : () => {} });
  }
  async function layoutScanAll(opts) {
    const o = opts || {}, list = layoutViews(), wait = typeof o.settle === 'number' ? o.settle : 80;
    const pause = () => new Promise(r => setTimeout(r, wait));
    if (!list.length) return layoutScan(o);
    const cur = window.hubKit && typeof window.hubKit.currentView === 'function' ? window.hubKit.currentView() : null;
    const back = list.find(v => v.id === cur) || list[0];
    const all = [], nodes = [];
    // The views it shows in turn move the page on purpose: their shifts are not the page's (ADR-064).
    const span = [now(), Infinity]; scans.push(span);
    try {
      for (const v of list) {
        await v.show(); await pause();
        const r = layoutScan(Object.assign({}, o, { view: v.id }));
        all.push(...r.offenders); nodes.push(...r.nodes);
      }
      await back.show(); await pause();
    } finally { span[1] = now(); if (scans.length > 20) scans.shift(); }
    const result = { kind: 'hubkit.layout/v1', app: APP, kit_version: VERSION, url: location.href, at: new Date().toISOString(),
      viewport: { w: innerWidth, h: innerHeight }, tolerance: typeof o.tolerance === 'number' ? o.tolerance : 2, tolerance_y: typeof o.toleranceY === 'number' ? o.toleranceY : 8,
      views: list.map(v => v.id), count: all.length, offenders: all };
    Object.defineProperty(result, 'nodes', { value: nodes, enumerable: false });
    return result;
  }
  // The scan as text, one line per offender, to paste in a pull request.
  function layoutText(r) {
    const head = 'Layout of ' + r.app + ' at ' + r.viewport.w + 'x' + r.viewport.h + ' px, ' + r.views.length + ' view' + (r.views.length === 1 ? '' : 's') + ': ' + (r.count ? r.count + ' offender' + (r.count === 1 ? '' : 's') : 'no offender');
    return [head].concat(r.offenders.map(x => '- ' + (x.view ? '[' + x.view + '] ' : '') + layoutLine(x))).join('\n');
  }
  function layoutLine(x) { return x.kind === 'page' ? layoutWhat(x) : x.selector + ' ' + layoutWhat(x); }
  function layoutWhat(x) {
    const sides = Object.keys(x.sides).map(k => k + ' ' + x.sides[k] + ' px').join(', ');
    const said = x.text ? '« ' + squash(x.text, 60) + ' » ' : '';
    if (x.kind === 'page') return 'the page scrolls sideways by ' + x.px + ' px';
    if (x.kind === 'text') return said + 'its text passes its box (' + sides + ')';
    return said + (x.kind === 'clipped' ? 'is cut by ' : 'passes ') + x.parent + ' (' + sides + ')';
  }
  // The dev face's Layout button: every view scanned, each offender outlined and listed, the list copyable.
  let layData = null, laySeq = 0, outlined = [], laySaid = null;
  function unmark() { outlined.forEach(n => n.classList.remove('hk-overflow')); outlined = []; }
  function setLayout(on) {
    if (!on && layPanel.hidden) return;
    layPanel.hidden = !on; bLay.setAttribute('aria-pressed', String(on));
    if (on) { if (reviewing) setReview(false); setBacklog(false); panel.hidden = placePanel.hidden = true; runLayout(); }
    else { unmark(); panel.hidden = (!reviewing && pins.length === 0) || !placePanel.hidden; draw(); }
  }
  async function runLayout(keep) {
    const seq = ++laySeq; unmark(); laySaid = null;
    if (keep !== true) { layData = null; drawLayout(); }
    let r;
    try { r = await layoutScanAll(); } catch (err) { r = { error: err.message }; }
    if (seq !== laySeq || layPanel.hidden) return;
    layData = r;
    laySaid = keep === true ? (r.error ? { state: 'error', text: 'The check failed: ' + r.error + '.' } : { state: 'ok', text: 'Checked again: ' + (r.count ? r.count + ' offender' + (r.count === 1 ? '' : 's') : 'no offender') + '.' }) : null;
    if (r.nodes) r.nodes.forEach(n => { if (n && n.classList) { n.classList.add('hk-overflow'); outlined.push(n); } });
    drawLayout();
    document.dispatchEvent(new CustomEvent('hubkit:layout', { detail: r }));
  }
  function drawLayout() {
    if (layPanel.hidden) return;
    layPanel.textContent = '';
    const r = layData;
    layPanel.append(el('h2', 'Layout of ' + APP));
    if (!r) layPanel.append(el('p', 'Checking every view…', 'hk-meta'));
    else if (r.error) layPanel.append(el('p', 'The check failed: ' + r.error + '.'));
    else {
      layPanel.append(el('p', r.views.length + ' view' + (r.views.length === 1 ? '' : 's') + ' at ' + r.viewport.w + 'x' + r.viewport.h + ' px, tolerance ' + r.tolerance + ' px (' + r.tolerance_y + ' px up and down): ' + (r.count ? r.count + ' offender' + (r.count === 1 ? '' : 's') + ', outlined in magenta' : 'nothing passes its box') + '.', 'hk-meta'));
      if (r.count) {
        const ol = el('ol');
        r.offenders.forEach(x => { const li = el('li'); if (x.view) li.append(el('b', x.view + ' ')); li.append(el('code', x.selector), el('div', layoutWhat(x), 'hk-why')); ol.append(li); });
        layPanel.append(ol);
      }
    }
    const actions = el('div', '', 'hk-actions'), msg = el('div', '', 'hk-msg'); msg.setAttribute('role', 'status');
    const again = el('button', 'Check again'); again.type = 'button'; again.disabled = !r; reload(again, () => runLayout(true));
    const copy = el('button', 'Copy as text', 'hk-ghost'); copy.type = 'button'; copy.disabled = !r || !!r.error;
    act(copy, msg, async () => { await navigator.clipboard.writeText(layoutText(r)); return 'Copied.'; }, err => 'Copy refused (' + err.message + ').');
    const close = instant(el('button', 'Close', 'hk-ghost')); close.type = 'button'; close.addEventListener('click', () => setLayout(false));
    actions.append(again, copy, close);
    layPanel.append(actions, msg);
    told(msg, laySaid);
  }
  // Layout shifts (kit 0.21.0, ADR-064): the browser's layout-shift entries, read on the dev face only (the page's
  // load included, buffered). The counter is the CLS: the largest session window (gaps under 1 s, 5 s at most) of
  // the shifts no input explains. A shift within 500 ms of a click on the page is the click's: not counted, it is
  // pinned for review on the element that moved (else the clicked one), once per element.
  const shiftsOn = typeof PerformanceObserver === 'function' && Array.isArray(PerformanceObserver.supportedEntryTypes) && PerformanceObserver.supportedEntryTypes.includes('layout-shift');
  const SHIFT_AFTER_CLICK = 500, shifts = [];
  let shiftObs = null, lastClick = null, cls = 0, win = 0, winFirst = 0, winLast = 0, counted = 0, pinnedShifts = 0;
  document.addEventListener('click', e => {
    if (reviewing || !e.target || inKit(e.target)) return;
    const at = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : now();
    lastClick = { at, el: e.target.nodeType === 1 ? e.target : e.target.parentElement, selector: e.target.nodeType === 1 ? selector(e.target) : '' };
  }, true);
  function watchShifts() {
    drawCls();
    if (shiftObs || !shiftsOn) return;
    try { shiftObs = new PerformanceObserver(list => onShifts(list.getEntries())); shiftObs.observe({ type: 'layout-shift', buffered: true }); }
    catch (_) { shiftObs = null; }
  }
  const box = r => (r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null);
  function onShifts(entries) {
    if (!dev) return;
    for (const e of entries) {
      const t = e.startTime;
      if (scans.some(s => t >= s[0] && t <= s[1])) continue;
      const click = lastClick && t >= lastClick.at && t - lastClick.at <= SHIFT_AFTER_CLICK ? lastClick : null;
      const srcs = [...(e.sources || [])].map(s => ({ node: s.node && s.node.nodeType !== 1 ? s.node.parentElement : s.node, from: box(s.previousRect), to: box(s.currentRect) }))
        .filter(s => s.node && s.node !== document.body && s.node !== document.documentElement && !inKit(s.node));
      const rec = { value: Math.round(e.value * 10000) / 10000, at: Math.round(t), after_click_ms: click ? Math.round(t - click.at) : null,
        click: click ? click.selector : null, sources: srcs.map(s => selector(s.node)), counted: false, pinned: false };
      if (click) rec.pinned = pinShift(srcs[0] ? srcs[0].node : click.el, rec, srcs[0]);
      else if (!e.hadRecentInput) {
        rec.counted = true; counted++;
        if (win && t - winLast < 1000 && t - winFirst < 5000) { win += e.value; winLast = t; } else { win = e.value; winFirst = winLast = t; }
        cls = Math.max(cls, win);
      }
      shifts.push(rec); if (shifts.length > 200) shifts.shift();
      document.dispatchEvent(new CustomEvent('hubkit:shift', { detail: rec }));
    }
    drawCls();
  }
  function pinShift(node, rec, src) {
    if (!node || !node.classList || pins.some(p => p.el === node)) return false;
    const sel = selector(node);
    if (pins.some(p => p.selector === sel)) return false;
    node.classList.add('hk-pin');
    pins.push({ el: node, selector: sel, text: (node.innerText || node.getAttribute('aria-label') || '').trim().slice(0, 200), comment: '',
      shift: { value: rec.value, after_click_ms: rec.after_click_ms, click: rec.click, from: src ? src.from : null, to: src ? src.to : null } });
    pinnedShifts++;
    if (logPanel.hidden && layPanel.hidden && placePanel.hidden) panel.hidden = false;
    draw();
    return true;
  }
  function shiftWhat(s) {
    const r = b => b.x + ',' + b.y + ' ' + b.w + 'x' + b.h;
    return 'Shifted ' + s.value + ', ' + s.after_click_ms + ' ms after a click' + (s.click ? ' on ' + s.click : '') + (s.from && s.to ? ' (' + r(s.from) + ' to ' + r(s.to) + ')' : '');
  }
  function clsLevel() { return cls <= 0.1 ? 'good' : cls <= 0.25 ? 'warn' : 'poor'; }
  function drawCls() {
    if (!shiftsOn) {
      bCls.textContent = 'CLS n/a'; delete bCls.dataset.level;
      bCls.title = 'This browser reports no layout shift (Chromium does)';
    } else {
      bCls.textContent = 'CLS ' + cls.toFixed(3); bCls.dataset.level = clsLevel();
      bCls.title = counted + ' shift' + (counted === 1 ? '' : 's') + ' counted, ' + pinnedShifts + ' after a click pinned for review';
    }
    bCls.setAttribute('aria-label', 'Layout shift: ' + bCls.textContent + '. ' + bCls.title);
  }
  // Accessibility (kit 0.23.0, ADR-071): axe-core, the kit's vendored copy, loaded on the first pass, run on the page
  // with the WCAG 2 A and AA rules (lib/a11y.mjs runs the same headless for hub.ps1 check -Ui -A11y); the kit's bar
  // and panels left out. The dev face's A11y button pins each element it finds for review.
  const A11Y_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'], A11Y_PINS = 60;
  const axeAttr = (me && me.dataset.axe) || '';
  function axeUrl() {
    try {
      const u = axeAttr ? new URL(axeAttr, location.href) : (me && me.src ? new URL('../ui/vendor/axe-core/axe.js', me.src) : null);
      if (!u) return null;
      return u.origin === location.origin || (u.protocol === 'file:' && location.protocol === 'file:') ? u.href : null;
    } catch (_) { return null; }
  }
  let axeLoad = null;
  function loadAxe() {
    if (window.axe && typeof window.axe.run === 'function') return Promise.resolve(window.axe);
    if (axeLoad) return axeLoad;
    const src = axeUrl();
    if (!src) return Promise.reject(new Error('this page has no same-origin path to axe-core (data-axe on the devkit\'s tag)'));
    axeLoad = new Promise((ok, ko) => {
      const s = document.createElement('script'); s.src = src;
      s.onload = () => (window.axe && typeof window.axe.run === 'function' ? ok(window.axe) : ko(new Error('axe-core did not start from ' + src)));
      s.onerror = () => ko(new Error('axe-core is not at ' + src + ' (the kit\'s ui/vendor: adopt brings it)'));
      document.head.appendChild(s);
    }).catch(err => { axeLoad = null; throw err; });
    return axeLoad;
  }
  async function a11yScan(opts) {
    const o = opts || {}, tags = o.tags || A11Y_TAGS;
    const axe = await loadAxe();
    const r = await axe.run({ exclude: [['.hk-bar'], ['.hk-panel']] }, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'], elementRef: true });
    const found = [];
    const violations = (r.violations || []).map(v => ({ id: v.id, impact: v.impact || null, help: v.help, url: v.helpUrl,
      nodes: (v.nodes || []).map(n => {
        if (n.element) found.push({ node: n.element, info: { rule: v.id, impact: v.impact || null, help: v.help, url: v.helpUrl } });
        return { target: [].concat(n.target || []).map(String).join(' '), selector: n.element ? selector(n.element) : null, html: String(n.html || '').slice(0, 160) };
      }) }));
    const result = { kind: 'hubkit.a11y/v1', app: APP, kit_version: VERSION, url: location.href, at: new Date().toISOString(),
      axe: axe.version || null, tags, count: violations.reduce((s, v) => s + v.nodes.length, 0), violations, incomplete: (r.incomplete || []).length };
    Object.defineProperty(result, 'found', { value: found, enumerable: false });
    return result;
  }
  // The dev face's pass: the last pass's pins with no comment go, then each element found is pinned once (its rules
  // added to a pin it already has), 60 at most; the review panel shows them.
  let a11yData = null, a11ySeq = 0;
  async function runA11y() {
    const seq = ++a11ySeq;
    a11yData = { running: true }; bA11y.setAttribute('aria-busy', 'true'); showA11y();
    let r;
    try { r = await a11yScan(); } catch (err) { r = { error: err.message }; }
    bA11y.setAttribute('aria-busy', 'false');
    if (seq !== a11ySeq) return a11yData;
    pins.filter(p => p.byA11y && !p.comment.trim()).forEach(p => { pins.splice(pins.indexOf(p), 1); p.el.classList.remove('hk-pin'); });
    pins.forEach(p => { p.a11y = null; });
    r.pinned = 0; r.unpinned = 0;
    for (const f of r.found || []) {
      const node = f.node;
      if (!node || !node.classList) continue;
      const sel = selector(node), have = pins.find(p => p.el === node) || pins.find(p => p.selector === sel);
      if (have) { have.a11y = have.a11y || []; if (!have.a11y.some(a => a.rule === f.info.rule)) have.a11y.push(f.info); continue; }
      if (r.pinned >= A11Y_PINS) { r.unpinned++; continue; }
      node.classList.add('hk-pin');
      pins.push({ el: node, selector: sel, text: (node.innerText || node.getAttribute('aria-label') || '').trim().slice(0, 200), comment: '', a11y: [f.info], byA11y: true });
      r.pinned++;
    }
    a11yData = r; showA11y();
    document.dispatchEvent(new CustomEvent('hubkit:a11y', { detail: r }));
    return r;
  }
  function showA11y() {
    if (!logPanel.hidden) setBacklog(false);
    setLayout(false); placePanel.hidden = true;
    panel.hidden = false; draw();
  }
  function a11yWhat(r) {
    if (r.running) return 'Checking accessibility (axe-core)…';
    if (r.error) return 'The accessibility check did not run: ' + r.error + '.';
    const rules = r.violations.length, more = r.unpinned ? ', ' + r.unpinned + ' more not pinned' : '';
    return 'Accessibility (axe ' + (r.axe || '?') + ', WCAG 2 A and AA): ' + (rules ? rules + ' rule' + (rules === 1 ? '' : 's') + ' broken on ' + r.count + ' element' + (r.count === 1 ? '' : 's') + ', ' + r.pinned + ' pinned' + more : 'nothing found') + (r.incomplete ? '; ' + r.incomplete + ' to check by hand' : '') + '.';
  }
  function layoutShifts() {
    return JSON.parse(JSON.stringify({ kind: 'hubkit.shifts/v1', app: APP, kit_version: VERSION, url: location.href, supported: shiftsOn,
      cls: Math.round(cls * 10000) / 10000, level: shiftsOn ? clsLevel() : null, count: counted, pinned: pinnedShifts, shifts }));
  }
  window.hubKit = Object.assign(window.hubKit || {}, { setDev, setTheme, setPalette, floats, setFloat: movePiece, resetFloats: () => setPlace(Object.assign({}, HOME)), setBacklog, setLayout, layoutScan, layoutScanAll, layoutText, layoutShifts, a11yScan, a11yCheck: runA11y, a11y: () => (a11yData && !a11yData.running ? JSON.parse(JSON.stringify(a11yData)) : null), theme: () => ({ theme: chosen(), resolved: resolved() }), backlog: () => logData, layout: () => layData, version: VERSION, app: APP });
  window.HubKit = window.hubKit;
  applyTheme();
  setDev(dev);
})();

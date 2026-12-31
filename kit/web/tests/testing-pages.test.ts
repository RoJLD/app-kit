// An app's pages tried by its own tests (src/testing/pages.ts), on an invented app written in a temporary folder: a
// garden whose « Water » button draws its page again. The probe itself is held by the hub's tests (tests/typing.test.mjs,
// tests/clicks.test.mjs). Without a browser on the machine the live tests are skipped.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { typingPass } from "../src/testing/typing.ts";
import { findBrowser, linesOf, probeApp, removeStaleStores, startApp, withoutComments } from "../src/testing/pages.ts";
import { lostBetween } from "../src/testing/slow.ts";

const PAGE = (keep: boolean) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Garden</title></head><body><main></main><script>
const main = document.querySelector("main");
const draw = () => { const v = ${keep} && document.getElementById("name") ? document.getElementById("name").value : ""; main.innerHTML = '<input id="name" aria-label="name"><button>Water</button>'; if (v) document.getElementById("name").value = v; };
main.addEventListener("click", (e) => { if (e.target.closest("button")) draw(); });
draw();
</script></body></html>`;
const SERVER = (writes: boolean) => `import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const store: string = process.env.GARDEN_DB || "real.json";
if (${writes} && !existsSync(store)) writeFileSync(store, "[]");
createServer((req, res) => {
  if (req.method === "POST") { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { writeFileSync(store, JSON.stringify([...JSON.parse(readFileSync(store, "utf8")), JSON.parse(b)])); res.writeHead(201); res.end(); }); return; }
  if (req.url === "/plants") { res.end(readFileSync(store, "utf8")); return; }
  res.writeHead(200, { "content-type": "text/html" }); res.end(${JSON.stringify("PAGE")});
}).listen(Number(process.argv[process.argv.indexOf("--port") + 1]), "127.0.0.1");
`;

// Each test starts a server, some a browser: the 5 s of vitest are short on a busy machine.
vi.setConfig({ testTimeout: 60_000 });
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }); // Windows holds a folder a moment after its app ends
function garden({ keep = true, writes = true, kit = {} } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "garden-"));
  made.push(root);
  mkdirSync(join(root, "src", "node"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{ "type": "module" }');
  writeFileSync(join(root, "kit.json"), JSON.stringify(kit));
  writeFileSync(join(root, "plant.json"), '{ "name": "Fern" }');
  writeFileSync(join(root, "src", "node", "server.ts"), SERVER(writes).replace('"PAGE"', () => JSON.stringify(PAGE(keep))));
  return root;
}
const ENV = { GARDEN_DB: "{tmp}/plants.json" };
// Running still: not gone, nor dead and not yet taken off by the system (a container's first process may never do it).
const alive = (pid: number) => { try { process.kill(pid, 0); } catch { return false; } try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return true; } };
const live = it.skipIf(!findBrowser());

describe("an app started for its tests", () => {
  it("runs on a throwaway store, removed at its end, and never on its owner's", async () => {
    const root = garden();
    const app = await startApp({ root, env: ENV });
    try {
      await fetch(`${app.origin}/plants`, { method: "POST", body: '{ "name": "Ivy" }' });
      expect(await (await fetch(`${app.origin}/plants`)).json()).toEqual([{ name: "Ivy" }]);
    } finally {
      await app.stop();
    }
    await expect(fetch(app.origin)).rejects.toThrow();
    expect(existsSync(join(root, "real.json"))).toBe(false);
  });

  it("is not started when nothing says where its store goes, or when it never reads what says it", async () => {
    await expect(startApp({ root: garden() })).rejects.toThrow(/^not started: nothing says where/);
    await expect(startApp({ root: garden(), env: { OTHER_DB: "{tmp}/x" } })).rejects.toThrow(/^not started: the app's sources never read OTHER_DB/);
    // one store misnamed beside a right one, and a name that only a comment holds
    await expect(startApp({ root: garden(), env: { ...ENV, GARDEN_FILE: "{tmp}/files" } })).rejects.toThrow(/^not started: the app's sources never read GARDEN_FILE,/);
    const root = garden();
    writeFileSync(join(root, "src", "node", "server.ts"), `// GARDEN_DB\n/* GARDEN_DB */\n${SERVER(true).replace("process.env.GARDEN_DB || ", "")}`);
    await expect(startApp({ root, env: ENV })).rejects.toThrow(/never read GARDEN_DB/);
    expect(existsSync(join(root, "real.json"))).toBe(false);
  });

  it("is stopped when its start or its examples write in its own data/", async () => {
    const root = garden();
    mkdirSync(join(root, "data"));
    writeFileSync(join(root, "data", "files.json"), "[]");
    const file = join(root, "src", "node", "server.ts"), server = readFileSync(file, "utf8");
    writeFileSync(file, `${server}\nwriteFileSync("data/files.json", "[1]");`);
    await expect(startApp({ root, env: ENV })).rejects.toThrow(/^stopped before any click: data\/files\.json was written while the app started/);
    const photo = join(root, "data", "photo.jpg");
    writeFileSync(photo, "x");
    writeFileSync(file, `import { rmSync } from "node:fs";\n${server}\nrmSync("data/photo.jpg", { force: true });`);
    await expect(startApp({ root, env: ENV })).rejects.toThrow(/data\/photo\.jpg \(removed\) was written/);
    writeFileSync(file, server.replace("res.writeHead(201)", 'writeFileSync("data/photo.txt", b); res.writeHead(201)'));
    if (findBrowser()) await expect(probeApp({ root, env: ENV, examples: [{ path: "/plants", body: { name: "Ivy" } }] })).rejects.toThrow(/^stopped before any click: data\/photo\.txt was written by the app's examples/);
  });

  it("is started whatever its sources look like: a route's star, a worker, a fork", async () => {
    const root = garden(), dir = join(root, "src", "node");
    writeFileSync(join(dir, "worker.ts"), 'import { writeFileSync } from "node:fs"; import { isMainThread } from "node:worker_threads"; setTimeout(() => writeFileSync(isMainThread ? "forked" : "worked", ""), 600);');
    writeFileSync(join(dir, "server.ts"), `import { Worker } from "node:worker_threads"; import { fork } from "node:child_process";
const route = "/api/*";
${SERVER(true)}
/** Water. */
new Worker(new URL("./worker.ts", import.meta.url));
fork(new URL("./worker.ts", import.meta.url), { stdio: ["ignore", "ignore", "ignore", "ipc"] });`);
    const app = await startApp({ root, env: ENV });
    try {
      const done = () => ["forked", "worked"].filter((n) => existsSync(join(root, n)));
      for (let i = 0; i < 150 && done().length < 2; i++) await new Promise((r) => setTimeout(r, 100));
      expect(done()).toEqual(["forked", "worked"]);
      expect(await (await fetch(`${app.origin}/plants`)).json()).toEqual([]);
    } finally { await app.stop(); }
  }, 30_000);

  it("tells a comment from code, and names nothing when it cannot", () => {
    const kept = (code: string) => withoutComments(code)?.includes("A_DB") ?? null;
    for (const code of ['env.A_DB // x', 'const r = "/api/*"; env.A_DB; /** x */', 'if (/^\\/\\//.test(u)) env.A_DB', 'x.replace(/[/`"]/g, ""); env.A_DB', '`${a ? `${"}"}` : "//"}`; env.A_DB', "a / b; env.A_DB / 2", "if (!/^https?:\\/\\//.test(u)) env.A_DB"])
      expect(kept(code), code).toBe(true);
    for (const code of ["// env.A_DB", "/* env.A_DB */", "const r = /`/;\n// env.A_DB `", "x.split(/'/); /* env.A_DB ' */", "`${a}`; // env.A_DB", "return /`/ // A_DB", "i++ / 2; // env.A_DB / 2", "x! / 2; /* env.A_DB / */ 1"]) expect(kept(code), code).toBe(false);
    for (const code of ["if (x) /`/.test(y);\n// env.A_DB `", "const a = 'x\nenv.A_DB", "`env.A_DB"]) expect(kept(code), code).toBe(null);
  });

  live("is not clicked when the running app never read where its store goes", async () => {
    const root = garden(), file = join(root, "src", "node", "server.ts"), server = readFileSync(file, "utf8");
    writeFileSync(file, `${server}\nconsole.log("GARDEN_LOG is not set", { ...process.env }, Object.entries(process.env).length, JSON.stringify(process.env).length);
process.env.SEEN = "1"; process.env.SEEN = "2"; if (process.env.SEEN !== "2") throw new Error("not set");`);
    await expect(probeApp({ root, env: { ...ENV, GARDEN_LOG: "{tmp}/log" }, examples: [{ path: "/plants", body: {} }] })).rejects.toThrow(/^stopped before its examples: .* without reading GARDEN_LOG in/);
    writeFileSync(file, `import { env } from "node:process";\n${server}\nconsole.log(Object.keys(env).length, Object.hasOwn(env, "GARDEN_LOG") && env.GARDEN_LOG);`);
    expect(await probeApp({ root, env: { ...ENV, GARDEN_LOG: "{tmp}/log" } })).toEqual([]);
  }, 300_000);

  it("gets the system's variables and the test's, and a home of its own", async () => {
    const root = garden();
    writeFileSync(join(root, "src", "node", "server.ts"), `import { writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { createServer } from "node:http";
writeFileSync(process.env.GARDEN_DB!, "x");
createServer((_q, s) => s.end(JSON.stringify({ home: homedir(), port: process.env.SAID, names: Object.keys(process.env) }))).listen(Number(process.argv.at(-1)), "127.0.0.1");`);
    Object.assign(process.env, { HUB_BUS_URL: "mqtt://real", BRAIN_SECRET_X: "s", GARDEN_FILES: "/real" });
    const app = await startApp({ root, env: { ...ENV, SAID: "{port}" } });
    try {
      const said = (await (await fetch(app.origin)).json()) as { home: string; port: string; names: string[] };
      expect(said.names.filter((n) => /^(HUB_BUS|BRAIN_SECRET|GARDEN_FILES)/.test(n))).toEqual([]);
      expect(said.home).toMatch(/app-pages-/);
      expect(app.origin.endsWith(`:${said.port}`)).toBe(true);
    } finally {
      for (const k of ["HUB_BUS_URL", "BRAIN_SECRET_X", "GARDEN_FILES"]) delete process.env[k];
      await app.stop();
    }
  });

  it("is ended with what it started, even when it does not want to", async () => {
    const root = garden(), pids = join(root, "pids");
    writeFileSync(join(root, "src", "node", "server.ts"), `import { spawn } from "node:child_process";
process.on("SIGTERM", () => {});
const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.pid, c.pid]));
${SERVER(true)}`);
    const app = await startApp({ root, env: ENV });
    await app.stop();
    await new Promise((r) => setTimeout(r, 300));
    expect((JSON.parse(readFileSync(pids, "utf8")) as number[]).filter(alive)).toEqual([]);
  }, 20_000);

  it("is stopped when it wrote nothing where it was sent", async () => {
    await expect(startApp({ root: garden({ writes: false }), env: ENV })).rejects.toThrow(/^stopped before any click/);
    const app = await startApp({ root: garden({ writes: false }), env: {}, stateless: true });
    await app.stop();
  });

  it("removes the folder an earlier run left, and not a recent one", async () => {
    const [old, recent] = ["old000", "new000"].map((n) => join(tmpdir(), `app-pages-${n}`)) as [string, string];
    for (const d of [old, recent]) { mkdirSync(d, { recursive: true }); made.push(d); }
    utimesSync(old, 0, 0);
    await (await startApp({ root: garden(), env: ENV })).stop();
    expect([existsSync(old), existsSync(recent)]).toEqual([false, true]);
  });

  it("says why it did not start", async () => {
    const root = garden();
    writeFileSync(join(root, "src", "node", "server.ts"), 'if (process.env.GARDEN_DB) throw new Error("no water");');
    await expect(startApp({ root, env: ENV })).rejects.toThrow(/the app did not start: [\s\S]*no water/);
  });

  it("waits for a slow server as long as it is told", async () => {
    const root = garden(), file = join(root, "src", "node", "server.ts"), server = readFileSync(file, "utf8");
    writeFileSync(file, `await new Promise((ok) => setTimeout(ok, 1500));\n${server}`);
    await expect(startApp({ root, env: ENV, startMs: 500 })).rejects.toThrow(/did not answer in 0.5 s/);
    await (await startApp({ root, env: ENV, startMs: 60_000 })).stop();
  }, 300_000);

  it("ends by itself, its folder with it, when its test is killed", async () => {
    const root = garden(), said = join(root, "said"), pages = pathToFileURL(join(import.meta.dirname, "..", "src", "testing", "pages.ts")).href;
    writeFileSync(join(root, "src", "node", "server.ts"), `writeFileSync(${JSON.stringify(said)}, JSON.stringify([process.pid, process.env.GARDEN_DB]));\n${SERVER(true)}`);
    const runner = spawn(process.execPath, ["--input-type=module", "-e", `const { startApp } = await import(${JSON.stringify(pages)}); await startApp(${JSON.stringify({ root, env: ENV })}); console.log("up"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((r) => runner.stdout!.once("data", r));
    runner.kill("SIGKILL");
    const [pid, store] = JSON.parse(readFileSync(said, "utf8")) as [number, string];
    const left = () => process.platform !== "win32" && existsSync(store);
    for (let i = 0; i < 50 && (alive(pid) || left()); i++) await new Promise((r) => setTimeout(r, 100));
    if (existsSync(dirname(store))) { utimesSync(dirname(store), 0, 0); removeStaleStores(); } // Windows ends the app with its test, before it can clean: a later run does
    expect([alive(pid), existsSync(store)]).toEqual([false, false]);
  }, 20_000);
});

// A record of two fields and a list, kept by a server that answers each change with the whole of it.
const RECORD = `import { createServer } from "node:http"; import { readFileSync, writeFileSync } from "node:fs";
const store: string = process.env.GARDEN_DB!, read = () => JSON.parse(readFileSync(store, "utf8")), write = (v: unknown) => writeFileSync(store, JSON.stringify(v));
write({ name: "Fern", pot: "4", list: [] });
createServer((q, s) => {
  if (q.method === "POST") { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => { const { add, ...rest } = JSON.parse(b), v = { ...read(), ...rest }; if (add) v.list.push(add); write(v); s.end(JSON.stringify(v)); }); return; }
  if (q.url === "/record") { s.end(JSON.stringify(read())); return; }
  s.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }); s.end("PAGE");
}).listen(Number(process.argv.at(-1)), "127.0.0.1");`;
const FIELDS = `const draw = () => { main.innerHTML = '<input id="name" aria-label="name" value="' + v.name + '"><input id="pot" type="number" aria-label="pot" value="' + v.pot + '"><button id="water">Water</button>'; };`;
const slowly = (script: string, more: object = {}) => {
  const root = garden();
  const page = `<!DOCTYPE html><html lang="en"><title>G</title><main></main><script>const main = document.querySelector("main"); let v;
const post = async (b) => (await fetch("/record", { method: "POST", body: JSON.stringify(b) })).json();
${script}
fetch("/record").then((r) => r.json()).then((x) => { v = x; draw(); });</script></html>`;
  writeFileSync(join(root, "src", "node", "server.ts"), RECORD.replace('"PAGE"', () => JSON.stringify(page)));
  return probeApp({ root, env: ENV, slow: true, ...more });
};
// Each field saved as it is left, one after the other: what is sent is worked out from the last answer.
const QUEUE = `${FIELDS} let turn = Promise.resolve(); const save = (change) => { turn = turn.then(async () => { v = await post({ ...v, ...change }); draw(); }); };
main.onchange = (e) => save({ [e.target.id]: e.target.value }); main.onclick = (e) => { if (e.target.id === "water") save({ watered: 1 }); };`;

describe("its pages tried on a slow server", () => {
  live("names what a change made before the last answer takes back, and nothing once the changes wait for each other", async () => {
    // the whole record sent again, as the last answer gave it
    const [stale, queued] = await Promise.all([slowly(`${FIELDS} main.onchange = async (e) => { v = await post({ ...v, [e.target.id]: e.target.value }); draw(); };
main.onclick = async (e) => { if (e.target.id === "water") { v = await post({ ...v, watered: 1 }); draw(); } };`, { totalMs: 280_000 }), slowly(QUEUE, { totalMs: 280_000 })]);
    expect(stale).toEqual(["/: on a slow server, what is typed in #pot is not saved", ...["before", "after"].map((w) => `/: on a slow server, what is typed in #name just ${w} a click on "Water" is not saved`)]);
    expect(queued).toEqual([]);
  }, 300_000);

  live("sees the same losses in a page, or on a machine, too slow for the gestures to end before the first answer", async () => {
    const page = `${FIELDS} const long = () => { for (const t0 = Date.now(); Date.now() - t0 < 300;); };
main.onchange = async (e) => { const sent = post({ ...v, [e.target.id]: e.target.value }); long(); v = await sent; draw(); };
main.onclick = async (e) => { if (e.target.id === "water") { v = await post({ ...v, watered: 1 }); draw(); } };`;
    expect(await slowly(page, { totalMs: 280_000 })).toEqual(["/: on a slow server, what is typed in #pot is not saved", ...["before", "after"].map((w) => `/: on a slow server, what is typed in #name just ${w} a click on "Water" is not saved`)]);
  }, 300_000);

  live("names a form's text taken away by the answer to what was sent before it, and not a form cleared as it is sent", async () => {
    const [cleared, kept] = await Promise.all([slowly(`const draw = () => { main.innerHTML = '<input id="add" aria-label="add"><button id="go">Add</button><ul>' + v.list.map((x) => "<li>" + x + "</li>").join("") + "</ul>"; };
main.onclick = async (e) => { if (e.target.id === "go") { v = await post({ add: document.getElementById("add").value }); draw(); } };`),
    slowly(`main.innerHTML = '<input id="add" aria-label="add"><button id="go">Add</button><ul></ul>'; const draw = () => { main.querySelector("ul").innerHTML = v.list.map((x) => "<li>" + x + "</li>").join(""); };
main.onclick = async (e) => { if (e.target.id === "go") { const f = document.getElementById("add"), add = f.value; f.value = ""; if (add) v = await post({ add }); draw(); } };`)]);
    expect(cleared).toEqual(['/: on a slow server, what is typed in #add just after a click on "Add" goes from the page']);
    expect(kept).toEqual([]);
  }, 300_000);

  live("closes the page at once when asked to: the changes still waiting are lost, unless the page asks first", async () => {
    const guard = "let busy = 0; window.addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });";
    // a form that nothing saves yet stands beside: closed, the page takes its text at any speed
    const beside = `main.insertAdjacentHTML("afterend", '<input id="note" aria-label="note" style="min-height:44px">'); ${QUEUE}`;
    const [silent, asks] = await Promise.all([slowly(beside, { leaves: true }), slowly(`${guard} ${QUEUE.replace("turn = turn.then(async () => { v = await post({ ...v, ...change }); draw(); });", "busy++; turn = turn.then(async () => { v = await post({ ...v, ...change }); busy--; draw(); });")}`, { leaves: true })]);
    expect(silent).toEqual(["/: on a slow server, what is typed in #pot when the page is closed at once is not saved"]);
    expect(asks).toEqual([]);
  }, 300_000);

  live("sees a loss that the page still shows, or whose button turns, and names none that the wait alone explains", async () => {
    const own = (then: string) => `${FIELDS} ${then}`;
    const [save, turns, late, sent] = await Promise.all([
      // two whole records at once, the second one there first
      slowly(own('main.onclick = (e) => { if (e.target.id === "water") for (const k of ["name", "pot"]) void post({ ...v, [k]: document.getElementById(k).value }); };')),
      slowly(`const draw = () => { main.innerHTML = '<input id="name" aria-label="name" value="' + v.name + '"><button>' + (v.dry ? "Water" : "Dry") + "</button>"; };
main.onchange = async (e) => { v = await post({ ...v, name: e.target.value }); draw(); }; main.onclick = async (e) => { if (e.target.closest("button")) { v = await post({ ...v, dry: !v.dry }); draw(); } };`),
      // saved a while after the last letter, whatever the server
      slowly(own("let t, p = {}; main.oninput = (e) => { p[e.target.id] = e.target.value; clearTimeout(t); t = setTimeout(() => { void post(p); p = {}; }, 1300); };")),
      // already sent when the page is closed
      slowly(own("main.onchange = (e) => { void post({ [e.target.id]: e.target.value }); };"), { leaves: true })]);
    expect(save).toEqual(['/: on a slow server, what is typed in #pot just before a click on "Water" is not saved']);
    expect(turns).toEqual([expect.stringMatching(/what is typed in #name just after a click on "(Dry|Water)" is not saved$/)]);
    expect([late, sent]).toEqual([[], []]);
  }, 300_000);

  live("does not take what another page saved for what this one lost, and says so when a page could not be tried", async () => {
    const list = `const draw = () => { main.innerHTML = '<input id="add" aria-label="add"><button id="water">Water</button><ul>' + v.list.map((x) => "<li>" + x + "</li>").join("") + "</ul>"; };
main.onchange = async (e) => { v = await post({ add: e.target.value }); draw(); };
main.onclick = async (e) => { if (e.target.id === "water") { v = await post(location.pathname === "/b" ? { ...v, watered: 1 } : { watered: 1 }); draw(); } };`;
    const again = (button: string) => slowly(`const draw = () => { main.innerHTML = '<input id="name" aria-label="name" value="' + v.name + '"><input id="pot" type="number" aria-label="pot" value="' + v.pot + '">${button}'; };
main.onchange = async (e) => { await post({ ...v, [e.target.id]: e.target.value }); location.reload(); }; main.onclick = () => {};`);
    const [closed, reloads, clicked, both, gone] = await Promise.all([slowly(`${QUEUE.replace("draw(); }); };", "location.reload(); }); };")}`, { leaves: true }), again(""), again('<button id="water">Water</button>'), slowly(list, { pages: ["/", "/b"] }),
      slowly(`const draw = () => { main.innerHTML = '<input id="name" aria-label="name" value="' + v.name + '">'; }; main.onchange = async (e) => { await post({ name: e.target.value }); };
main.oninput = () => { location.href = "/elsewhere?" + Math.random(); };`)]);
    expect(closed).toContainEqual(expect.stringMatching(/^\/: (nothing was|its fields alone could not be) tried on a slow server: /));
    expect([reloads, clicked]).toEqual([[expect.stringMatching(/^\/: nothing was tried on a slow server: .* the page goes elsewhere/)], [expect.stringMatching(/^\/: nothing was tried on a slow server: .*"Water" cannot be clicked/)]]);
    expect(both).toEqual(['/b: on a slow server, what is typed in #add just after a click on "Water" is not saved']);
    expect(gone).toEqual(["/: nothing was tried on a slow server: once its fields are filled, the page goes elsewhere or never stops sending"]);
  }, 300_000);

  live("says so when the app answers from another process, that nothing slows", async () => {
    const root = garden(), dir = join(root, "src", "node");
    writeFileSync(join(dir, "real.ts"), readFileSync(join(dir, "server.ts"), "utf8"));
    writeFileSync(join(dir, "server.ts"), `import { fork } from "node:child_process"; void process.env.GARDEN_DB; fork(new URL("./real.ts", import.meta.url), process.argv.slice(2));`);
    expect(await probeApp({ root, env: ENV, slow: true })).toEqual([expect.stringContaining("this app's server cannot be slowed")]);
  }, 300_000);

  it("holds a loss for sure only when every hurried run loses what every calm one keeps", () => {
    const run = (stored: boolean, shown = false) => new Map([["a", { name: "#a", stored, shown }]]);
    expect(lostBetween([run(false), run(false)], [run(true), run(true)])).toEqual({ stored: ["#a"], shown: [] });
    expect(lostBetween([run(false), run(false)], [run(false, true), run(false, true)])).toEqual({ stored: [], shown: ["#a"] });
    for (const [hurried, calm] of [[[run(false), run(true)], [run(true)]], [[run(false)], [run(true), run(false)]], [[run(false)], []], [[run(false)], [new Map()]], [[run(false, true)], [run(false, true)]]] as const)
      expect(lostBetween(hurried, calm)).toEqual({ stored: [], shown: [] });
  });
});

describe("its pages tried", () => {
  live("names the button that empties what was typed, and nothing once the page keeps it", async () => {
    expect(await probeApp({ root: garden({ keep: false }), env: ENV })).toEqual(['/: a click on "Water" empties what was typed in #name']);
    expect(await probeApp({ root: garden(), env: ENV, clicks: true })).toEqual([]);
  }, 300_000);

  live("takes its store and its examples from kit.json when the test gives none", async () => {
    const root = garden({ kit: { artifact: { record: { env: ENV, seed: [{ post: "/plants", file: "plant.json" }] } } } });
    expect(await probeApp({ root })).toEqual([]);
    expect(readdirSync(root)).not.toContain("real.json");
    expect(readFileSync(join(root, "plant.json"), "utf8")).toContain("Fern");
  }, 300_000);

  live("reads the page again after a click that loads it anew, and tries on a page that asks before it is left", async () => {
    const page = (script: string) => {
      const root = garden(), file = join(root, "src", "node", "server.ts");
      writeFileSync(file, readFileSync(file, "utf8").replace(/res\.end\("<!DOCTYPE.*\);/, () => `res.end(${JSON.stringify(`<!DOCTYPE html><title>G</title><input id="name" name="name" aria-label="name"><button id="b">Go</button><script>${script}</script>`)});`));
      return probeApp({ root, env: ENV });
    };
    const lost = ['/: a click on "Go" empties what was typed in #name'];
    expect(await page("b.onclick = () => location.reload()")).toEqual(lost);
    expect(await page("b.onclick = () => { location.search = '?name=' + name.value; }".replace("name.value", "document.getElementById('name').value"))).toEqual([]);
    expect(await page("window.onbeforeunload = (e) => { e.preventDefault(); return 'x'; }; b.onclick = () => { document.getElementById('name').value = ''; }")).toEqual(lost);
  }, 300_000);

  live("types in the field on the screen, one at a time: what a page keeps while it draws again is not said lost", async () => {
    // each change is taken a moment later, as a record's write is, and draws both fields again from what is kept
    const page = `<!DOCTYPE html><html lang="en"><title>G</title><main></main><script>
let kept = { a: "", b: "" };
const draw = () => { document.querySelector("main").innerHTML = ["a", "b"].map((k) => '<input id="' + k + '" aria-label="' + k + '" value="' + kept[k] + '">').join("") + "<button>Next</button>"; };
document.addEventListener("input", (e) => { const next = { ...kept, [e.target.id]: e.target.value }; queueMicrotask(() => { kept = next; draw(); }); });
document.addEventListener("click", (e) => { if (e.target.closest("button")) draw(); }); draw();</script></html>`;
    const root = garden(), file = join(root, "src", "node", "server.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace(/res\.end\("<!DOCTYPE.*\);/, () => `res.end(${JSON.stringify(page)});`));
    expect(await probeApp({ root, env: ENV })).toEqual([]);
  }, 300_000);

  live("fills each row of a list whose fields share a name, though each change draws the rows again, or moves them", async () => {
    const page = (keep: boolean) => `<!DOCTYPE html><html lang="en"><title>G</title><main></main><button id="turn">Turn</button><script>
let kept = [{ done: false, note: "" }, { done: false, note: "" }]; const main = document.querySelector("main");
const draw = () => { main.innerHTML = kept.map((r, i) => '<p data-id="' + i + '"><input type="checkbox" name="done" aria-label="done"' + (r.done ? " checked" : "") + '><input name="note" aria-label="note" value="' + r.note + '"></p>').join("") + "<button>Next</button>"; };
document.addEventListener("change", (e) => { const r = kept[e.target.parentNode.dataset.id]; r.done = e.target.type === "checkbox" ? e.target.checked : r.done; if (e.target.name === "note") r.note = e.target.value; draw(); });
document.addEventListener("click", (e) => { if (e.target.closest("button")) { if (!${keep} && e.target.id !== "turn") kept[1].note = ""; draw(); if (e.target.id === "turn") main.prepend(main.children[1]); } }); draw();</script></html>`;
    const tried = (keep: boolean) => {
      const root = garden(), file = join(root, "src", "node", "server.ts");
      writeFileSync(file, readFileSync(file, "utf8").replace(/res\.end\("<!DOCTYPE.*\);/, () => `res.end(${JSON.stringify(page(keep))});`));
      return probeApp({ root, env: ENV });
    };
    expect(await tried(true)).toEqual([]);
    expect(await tried(false)).toEqual(['/: a click on "Next" empties what was typed in input[name="note"]']);
  }, 300_000);

  live("types a number as someone would, so that a page that saves it gives the same one back", async () => {
    const root = garden(), file = join(root, "src", "node", "server.ts");
    const page = `<!DOCTYPE html><html lang="en"><title>G</title><main></main><script>
let w = "3.3"; const draw = () => { document.querySelector("main").innerHTML = '<input id="w" aria-label="w" type="number" step=".1" min=".2" value="' + w + '"><button>Next</button>'; };
document.addEventListener("change", (e) => { w = String(Math.round(e.target.value * 100) / 100); draw(); });
document.addEventListener("click", (e) => { if (e.target.closest("button")) draw(); }); draw();</script></html>`;
    writeFileSync(file, readFileSync(file, "utf8").replace(/res\.end\("<!DOCTYPE.*\);/, () => `res.end(${JSON.stringify(page)});`));
    expect(await probeApp({ root, env: ENV })).toEqual([]);
  }, 300_000);

  live("still names a field with an id when what is around it changes at each drawing", async () => {
    const root = garden(), file = join(root, "src", "node", "server.ts");
    const page = `<!DOCTYPE html><html lang="en"><title>G</title><main></main><script>
let n = 0; const draw = () => { n++; document.querySelector("main").innerHTML = '<div id="w' + n + '"><form data-rev="' + n + '"><input id="note" aria-label="note"><button type="button">Next</button></form></div>'; };
document.addEventListener("click", (e) => { if (e.target.closest("button")) draw(); }); draw();</script></html>`;
    writeFileSync(file, readFileSync(file, "utf8").replace(/res\.end\("<!DOCTYPE.*\);/, () => `res.end(${JSON.stringify(page)});`));
    expect(await probeApp({ root, env: ENV })).toEqual(['/: a click on "Next" empties what was typed in #note']);
  }, 300_000);

  // A page of the garden's, its server answering a write after `ms`.
  const answering = (page: string, ms = 0) => {
    const root = garden(), file = join(root, "src", "node", "server.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace(/res\.end\("<!DOCTYPE.*\);/, () => `res.end(${JSON.stringify(`<!DOCTYPE html><html lang="en"><title>G</title><main></main><script>${page}</script></html>`)});`)
      .replace("res.writeHead(201); res.end();", () => `setTimeout(() => { res.writeHead(201); res.end(); }, ${ms});`));
    return root;
  };

  live("waits for a slow server, and for what the page sends next, before it says that a form cleared at once is lost", async () => {
    // the form is cleared at the click, kept on the device, and sent after what was already waiting, as a queue does
    const page = (kept: boolean) => `document.querySelector("main").innerHTML = '<input id="name" aria-label="name"><button>Add</button>'; const f = document.getElementById("name");
document.querySelector("button").onclick = async () => { const name = f.value; f.value = ""; const send = (b) => fetch("/plants", { method: "POST", body: JSON.stringify(b) });
await send({ name: "first" }); await new Promise((r) => setTimeout(r, 300)); if (${kept}) await send({ name }); };`;
    expect(await probeApp({ root: answering(page(true), 4000), env: ENV })).toEqual([]);
    expect(await probeApp({ root: answering(page(false), 1000), env: ENV })).toEqual(['/: a click on "Add" empties what was typed in #name']);
  }, 300_000);

  live("keeps a loss it has seen when the field goes away for a moment, or the page loads again", async () => {
    const page = (then: string) => `const main = document.querySelector("main"), draw = () => { main.innerHTML = '<input id="name" aria-label="name"><button>Go</button>'; }; draw(); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
main.onclick = async (e) => { if (!e.target.closest("button")) return; draw(); ${then} };`;
    const lost = ['/: a click on "Go" empties what was typed in #name'];
    expect(await probeApp({ root: answering(page('await wait(700); main.textContent = "Loading"; await wait(150); draw();')), env: ENV })).toEqual(lost);
    const t0 = Date.now();
    expect(await probeApp({ root: answering(page('await fetch("/plants", { method: "POST", body: "{}" }); await wait(600); location.reload();')), env: ENV })).toEqual(lost);
    expect(await probeApp({ root: answering(page('setInterval(() => fetch("/plants", { method: "POST", body: "{}" }), 300);')), env: ENV })).toEqual([expect.stringMatching(/^\/: a click on "Go" empties what was typed in #name/)]);
    expect(Date.now() - t0).toBeLessThan(150_000);
  }, 300_000);

  live("sees a loss while a slow server has not answered, whatever the page does next, and tries on after a late reload", async () => {
    const page = (first: string, then: string) => `const main = document.querySelector("main"), draw = () => { main.innerHTML = '<input id="name" aria-label="name"><button>Go</button><button>On</button>'; }; draw(); const f = () => document.getElementById("name");
f().value = sessionStorage.kept || ""; main.oninput = () => { sessionStorage.kept = f().value; }; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
main.onclick = async (e) => { if (!e.target.closest("button")) return; ${first} await fetch("/plants", { method: "POST", body: "{}" }); ${then} };`;
    const tried = (first: string, then: string) => probeApp({ root: answering(page(first, then), 4000), env: ENV });
    const lost = ["Go", "On"].map((b) => `/: a click on "${b}" empties what was typed in #name`);
    const [said, left, kept, reloaded] = await Promise.all([tried("draw();", 'main.textContent = "Saved";'), tried("draw();", 'location.href = "/plants";'),
      tried("", 'main.append("Saved"); await wait(100); location.reload();'), tried("sessionStorage.clear();", "location.reload();")]);
    expect([said, left, kept, reloaded]).toEqual([lost, lost, [], lost]);
  }, 300_000);

  live("sees a field emptied at the click, though the answer comes before the pass has waited for it and the page then draws something else", async () => {
    const page = (then: string) => `const main = document.querySelector("main"), draw = () => { main.innerHTML = '<input id="name" aria-label="name"><button>Go</button>'; }; draw();
main.onclick = async (e) => { if (!e.target.closest("button")) return; draw(); await fetch("/plants", { method: "POST", body: "{}" }); ${then} };`;
    const tried = (then: string) => probeApp({ root: answering(page(then), 1500), env: ENV });
    const lost = ['/: a click on "Go" empties what was typed in #name'];
    expect(await Promise.all([tried('main.textContent = "Saved";'), tried('location.href = "/plants";')])).toEqual([lost, lost]);
  }, 300_000);

  it("waits in the page's own time: a page that a busy machine has not run yet is not taken for one that is done", async () => {
    // Each reading takes longer than the pass waits for a page to draw, and this page empties its field two turns after the answer.
    const field = { name: "#name", type: "text", was: "", v: "typed" }, sent: { body: string; ok: boolean; done: boolean }[] = [];
    let turns = 0;
    const ev = async (expression: string): Promise<unknown> => {
      if (expression.includes("new Map()")) return { fields: 1, buttons: [{ action: "go", text: "Go", path: "button", givesUp: false }] };
      if (expression.includes("__hubClicks.units")) return { found: true, typed: [field], emptied: [] };
      if (expression.includes("bridged")) { await new Promise((r) => setTimeout(r, 300)); if (sent[0]) sent[0].done = true; return turns > 2 ? { bridged: [], emptied: [field], held: [] } : { bridged: [], emptied: [], held: [field] }; }
      if (expression.startsWith("new Promise")) turns++;
      return 1;
    };
    const nothing = () => Promise.resolve();
    const said = await typingPass({ ev, load: nothing, rest: nothing, where: () => Promise.resolve("same"), click: () => { sent.push({ body: "{}", ok: true, done: false }); return Promise.resolve(true); }, sent, scope: undefined, resets: undefined, budgetMs: 30_000 });
    expect(said.lost).toEqual([{ button: "Go", path: "button", fields: ["#name"] }]);
  }, 30_000);

  live("says what it found when the time runs out", async () => {
    const page = `const main = document.querySelector("main"), draw = () => { main.innerHTML = '<input id="name" aria-label="name">' + Array.from({ length: 16 }, (_, i) => "<button>B" + String.fromCharCode(65 + i) + "</button>").join(""); }; draw();
main.onclick = (e) => { if (e.target.closest("button")) { draw(); fetch("/plants", { method: "POST", body: "{}" }); } };`;
    // A slow machine needs more time to see its first loss, and never enough to try all the buttons.
    const within = async (times: number[], found: string, tried: (totalMs: number) => Promise<string[]>) => {
      let lines: string[] = [];
      for (const ms of times) { lines = await tried(ms); if (lines.some((l) => l.includes(found))) break; }
      return lines;
    };
    const lines = await within([20_000, 60_000, 120_000], '"BA" empties', (totalMs) => probeApp({ root: answering(page, 3600_000), env: ENV, totalMs }));
    expect(lines[0]).toMatch(/^\/: a click on "BA" empties what was typed in #name, and the app had not answered/);
    expect(lines.at(-1)).toMatch(/ran out|cut short|not finished/);
    // cut while the other clicks are tried, after the typing pass
    const many = `const draw = () => { document.querySelector("main").innerHTML = '<input id="name" aria-label="name"><button>Go</button>'; }; draw(); document.querySelector("main").onclick = draw;
document.body.insertAdjacentHTML("beforeend", Array.from({ length: 200 }, (_, i) => '<a class="c' + i + '" href="#x' + i + '">Link</a> ').join(""));`;
    const cut = await within([12_000, 30_000, 60_000], '"Go" empties', (totalMs) => probeApp({ root: answering(many), env: ENV, clicks: true, totalMs }));
    expect(cut.filter((l) => l.includes('"Go" empties'))).toHaveLength(1);
    expect(cut.at(-1)).toMatch(/^not finished/);
  }, 600_000);

  live("a page that saves, then loads again, costs no wait", async () => {
    const page = (save: string) => `document.querySelector("main").innerHTML = '<input id="name" aria-label="name">' + ["A", "B", "C", "D"].map((n) => '<button id="b' + n + '">' + n + '</button>').join(""); const f = document.getElementById("name"); f.value = sessionStorage.kept || "";
f.oninput = () => { sessionStorage.kept = f.value; }; document.querySelector("main").onclick = async (e) => { if (!e.target.closest("button")) return; ${save} location.reload(); };`;
    const took = async (save: string) => { const t0 = Date.now(); expect(await probeApp({ root: answering(page(save)), env: ENV })).toEqual([]); return Date.now() - t0; };
    // held to this machine's own time without the save: a request thought unanswered costs ten seconds a button
    const without = await took("");
    expect(await took('await fetch("/plants", { method: "POST", body: "{}" });')).toBeLessThan(1.5 * without + 10_000);
  }, 300_000);

  live("waits for a page drawn from a late answer", async () => {
    const page = `setTimeout(() => { document.querySelector("main").innerHTML = '<input id="note" aria-label="note"><button>Go</button>'; document.querySelector("button").onclick = () => { document.getElementById("note").value = ""; }; }, 1500);`;
    expect(await probeApp({ root: answering(page), env: ENV })).toEqual(['/: a click on "Go" empties what was typed in #note']);
  }, 300_000);

  live("sees a loss at any button of a page that saves as one types, each load filled anew", async () => {
    // kept on the server at each change: loaded again, the page shows what the last round typed
    const page = `const main = document.querySelector("main"); fetch("/plants").then((r) => r.json()).then((all) => { main.innerHTML = '<input id="note" maxlength="1" aria-label="note"><button id="one">One</button><button id="two">Two</button>';
const note = document.getElementById("note"); note.value = all.length ? all.at(-1).note : ""; note.onchange = () => fetch("/plants", { method: "POST", body: JSON.stringify({ note: note.value }) });
document.getElementById("two").onclick = () => { note.value = ""; }; });`;
    expect(await probeApp({ root: answering(page), env: ENV })).toEqual(['/: a click on "Two" empties what was typed in #note']);
  }, 300_000);

  live("says a page where nothing could be tried, and clicks the element shown when a hidden screen holds one too", async () => {
    const page = `const main = document.querySelector("main"), row = '<button class="open">Fern</button>'; main.innerHTML = '<div hidden>' + row + '</div><input id="find" aria-label="find"><div id="list">' + row + '</div><p id="card"></p>';
document.getElementById("find").oninput = (e) => { document.getElementById("list").innerHTML = e.target.value ? "" : row; };
const card = () => { document.getElementById("card").innerHTML = '<input id="name" aria-label="name"><button>Water</button>'; };
main.onclick = (e) => { if (e.target.closest("button")) card(); };`;
    expect(await probeApp({ root: answering(page), env: ENV, pages: ["/", { url: "/", label: "card", scope: "#card", steps: [{ click: ".open" }] }] }))
      .toEqual([expect.stringMatching(/^\/: nothing was tried: .*"Fern"/), 'card: a click on "Water" empties what was typed in #name']);
  }, 300_000);

  live("never passes over a page it could not try", async () => {
    const lines = await probeApp({ root: garden(), env: ENV, pages: [{ url: "/", label: "card", steps: [{ click: ".none" }] }] });
    expect(lines).toEqual([expect.stringMatching(/^card: not tried: .*no element \.none/)]);
  }, 300_000);

  it("reads a row cut short as a line", () => {
    const row = { page: "/", label: "/", units: 0, kinds: 0, clicked: 0, dead: [], bare: [], live: [], unclicked: [] };
    expect(linesOf({ ...row, typing: { fields: 2, clicked: 1, lost: [], by_typing: ["#w"], skipped: [], partial: "cut" } })).toEqual(["/: changing another field empties #w", "/: cut"]);
    expect(linesOf(row, true)).toEqual([]);
  });
});

describe("a step that writes", () => {
  live("is still there for the clicks after the phone's reading, which has a store of its own", async () => {
    const root = garden();
    const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Trip</title></head><body><main></main><script>
const main = document.querySelector("main");
const draw = async () => { const home = (await (await fetch("/plants")).json()).length; main.innerHTML = '<input id="note" aria-label="note" style="min-height:44px">' + (home ? "<p>Home</p>" : '<button id="back" style="min-height:44px">Back home</button>'); };
main.addEventListener("click", async (e) => { if (e.target.closest("#back")) { await fetch("/plants", { method: "POST", body: '{ "name": "home" }' }); await draw(); } });
draw();
</script></body></html>`;
    writeFileSync(join(root, "src", "node", "server.ts"), SERVER(true).replace('"PAGE"', () => JSON.stringify(page)));
    expect(await probeApp({ root, env: ENV, examples: [], phone: true, pages: [{ url: "/", label: "home", steps: [{ click: "#back" }] }] })).toEqual([]);
  }, 300_000);
});

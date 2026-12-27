// What the trial's app answers, asked from outside as a person's browser would, wherever it runs. Used on this computer,
// on Cloudflare's local runtime and on a Linux server, so that the three are compared by the same questions.
//
//   node ask.mjs <base> <answers.json> [--origin <https address> --key <key>] [--compare] [--add <text>]
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";

/** One request to `base`, as it comes through the proxy of `origin` when there is one. */
function call(base, path, { origin, cookie, method = "GET", body } = {}) {
  const url = new URL(path, base);
  const headers = {
    ...(origin ? { host: new URL(origin).host, "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.7" } : {}),
    ...(cookie ? { cookie } : {}),
    ...(body === undefined ? {} : { "content-type": "application/json", origin: origin ?? url.origin }),
  };
  return new Promise((ok, no) => {
    const q = request(url, { method, headers, agent: false }, /* a server started again keeps no connection */ (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d)).on("end", () => ok({ status: res.statusCode, text: Buffer.concat(parts).toString("utf8"), cookies: (res.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]) }));
    });
    q.on("error", no);
    q.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** Signs in with a key once; answers a function that asks as that person. */
export async function visitor(base, { origin, key } = {}) {
  let cookie = "";
  if (key) {
    const closed = await call(base, "/api/notes", { origin });
    if (closed.status !== 401) throw new Error(`a stranger is answered ${closed.status}, not 401`);
    const entered = await call(base, "/auth/key", { origin, method: "POST", body: { key } });
    if (entered.status !== 200) throw new Error(`the key is refused: ${entered.status} ${entered.text}`);
    const again = await call(base, "/auth/key", { origin, method: "POST", body: { key } });
    if (again.status !== 401) throw new Error(`the key serves twice: ${again.status}`);
    cookie = entered.cookies.join("; ");
  }
  return (path, more = {}) => call(base, path, { origin, cookie, ...more });
}

/** Every answer the app gives about its data. */
export async function answers(ask) {
  const out = {};
  const keep = async (path) => {
    const r = await ask(path);
    out[path] = `${r.status} ${r.text}`;
    return r;
  };
  const list = await keep("/api/notes");
  if (list.status !== 200) throw new Error(`the notes are not read: ${list.status} ${list.text}`);
  // The numbers of the deleted ones too: they must stay unknown.
  const last = Math.max(0, ...JSON.parse(list.text).notes.map((n) => n.id));
  for (let id = 1; id <= last + 1; id++) {
    await keep(`/api/notes/${id}`);
    await keep(`/api/notes/${id}/picture`);
  }
  return out;
}

export function compare(before, now) {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(now)])];
  const other = paths.filter((p) => before[p] !== now[p]);
  if (other.length) throw new Error(`${other.length} answers of ${paths.length} differ: ${other.slice(0, 5).join(", ")}`);
  return paths.length;
}

if (import.meta.main) {
  const [base, file, ...rest] = process.argv.slice(2);
  const after = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const ask = await visitor(base, { origin: after("--origin"), key: after("--key") });
  if (rest.includes("--compare")) console.log(`${compare(JSON.parse(readFileSync(file, "utf8")), await answers(ask))} answers, all the same`);
  if (after("--add")) {
    const added = await ask("/api/notes", { method: "POST", body: { text: after("--add"), labels: ["ajout"] } });
    if (added.status !== 201) throw new Error(`not added: ${added.status} ${added.text}`);
  }
  if (!rest.includes("--compare") || after("--add")) writeFileSync(file, JSON.stringify(await answers(ask)));
}

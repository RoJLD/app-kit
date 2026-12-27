// A made-up AI on this computer, for the tests: it speaks the three ways of src/ai/providers.ts and answers what it is told
// to. No model, no account, nothing leaves. From an app's own code.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
export interface Asked { path: string; headers: IncomingMessage["headers"]; body: Json }
/** What to answer: a text; a status with a body; a text and why it ended ("nothing": cut); raw rows. */
export type Answer = string | { status: number; body: Json } | { text: string; ended: string } | { raw: string };

export async function fakeAi(answer: (asked: Asked, n: number) => Answer) {
  const seen: Asked[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const x of req) raw += String(x);
    const path = req.url ?? "", asked: Asked = { path, headers: req.headers, body: raw ? JSON.parse(raw) : null };
    const json = (status: number, body: Json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    seen.push(asked);
    if (path.endsWith("/api/tags")) return json(200, { models: ["qwen3.5:4b", "nomic-embed-text:latest", "ministral-3:8b"].map((model) => ({ name: model, model })) });
    const a = answer(asked, seen.filter((x) => x.body).length);
    if (typeof a !== "string" && "status" in a) return json(a.status, a.body);
    if (path.includes("/models")) return json(200, { data: [{ id: "models/small" }, { id: "claude-opus-5-6", display_name: "Claude Opus 5.6" }, { id: "text-embedding-9" }] });
    if (typeof a !== "string" && "raw" in a) { res.writeHead(200); res.end(a.raw); return; }
    const text = typeof a === "string" ? a : a.text, ended = typeof a === "string" ? "stop" : a.ended;
    if (path.endsWith("/v1/messages")) return json(200, { content: [{ type: "text", text }], stop_reason: ended });
    const ollama = path.endsWith("/api/chat"), row = (x: Json) => res.write(ollama ? `${JSON.stringify(x)}\n\n` : `data: ${JSON.stringify(x)}\n\n`);
    res.writeHead(200, { "content-type": ollama ? "application/x-ndjson" : "text/event-stream" });
    for (let k = 0; k < text.length; k += 7) row(ollama ? { message: { content: text.slice(k, k + 7) }, done: false } : { choices: [{ delta: { content: text.slice(k, k + 7) }, finish_reason: null }] });
    if (ended !== "nothing") {
      if (ollama) res.write(JSON.stringify({ message: { content: "" }, done: true, done_reason: ended }));
      else { row({ choices: [{ delta: {}, finish_reason: ended }] }); row({ choices: [], usage: {} }); res.write("data: [DONE]\n\n"); }
    }
    res.end();
  });
  await new Promise<void>((ok) => { server.listen(0, "127.0.0.1", ok); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }) };
}

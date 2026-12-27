// The notebook on Cloudflare: the same routes over D1, then the page's files. Closed (`place here`), it answers nobody.
import { Hono } from "hono";
import { workerEntry } from "@hub/web-kit/server/worker";
import type { D1Like } from "@hub/web-kit/store";
import { createCarnet } from "./app.ts";

interface Env {
  DB: D1Like;
  CARNET_ESSAI_ORIGIN: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default workerEntry<Env>({
  originVar: "CARNET_ESSAI_ORIGIN",
  create({ db, env }) {
    // No port of this computer's here: only the address in the store is answered.
    const { app, opening } = createCarnet({ db, port: 0 });
    const root = new Hono();
    root.use("*", async (c, next) => ((await opening.admit(c.req.raw)) ? next() : c.json({ error: "closed" }, 403)));
    root.route("/", app);
    root.all("*", (c) => env.ASSETS.fetch(c.req.raw));
    return root;
  },
});

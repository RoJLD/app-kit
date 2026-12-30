// A port for an app started by a test, whose https door (doorPort) can be listened on too: Windows keeps ranges of ports
// for itself, and the door of a free port may fall in one.
import { createServer, type AddressInfo } from "node:net";
import { doorPort } from "../src/alone/certificate.ts";

const listen = (port: number) => new Promise<{ port: number; close: () => Promise<void> } | null>((ok) => {
  const s = createServer();
  s.once("error", () => ok(null));
  s.listen(port, "127.0.0.1", () => ok({ port: (s.address() as AddressInfo).port, close: () => new Promise((r) => s.close(() => r())) }));
});

export async function freePort(): Promise<number> {
  for (let tries = 0; tries < 50; tries++) {
    const app = await listen(0);
    if (!app) continue;
    const door = await listen(doorPort(app.port));
    await Promise.all([app.close(), door?.close()]);
    if (door) return app.port;
  }
  throw new Error("no port is free with its door's after 50 tries");
}

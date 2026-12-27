import { describe, expect, it, vi } from "vitest";
import { currentSubscription, keyBytes, permission, PushError, pushState, pushSupported, sendTest, subscribe, unsubscribe, type PushEnv } from "../src/client/push.js";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc";
const KEYS = { p256dh: "BPdh", auth: "auth" };

/** A browser played by fakes: a service worker with a push manager, the permission, the app's server. */
function browser({ perm = "granted" as NotificationPermission, registered = true, ready = true, subscribed = false, server = {} as Record<string, { status: number; body: unknown } | "down"> } = {}) {
  let sub: { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => unknown } | null = null;
  const make = () => ({ endpoint: ENDPOINT, unsubscribe: vi.fn(async () => ((sub = null), true)), toJSON: () => ({ endpoint: ENDPOINT, keys: KEYS }) });
  if (subscribed) sub = make();
  const pushManager = {
    getSubscription: vi.fn(async () => sub),
    subscribe: vi.fn(async (_o: unknown) => (sub = make())),
  };
  const reg = { pushManager };
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const env: PushEnv = {
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const answer = server[url] ?? { status: 200, body: url === "/api/push" ? { publicKey: "AQID", sending: true, devices: 0 } : { ok: true } };
      if (answer === "down") throw new TypeError("Failed to fetch");
      return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body), { status: answer.status });
    }) as typeof fetch,
    serviceWorker: {
      getRegistration: async () => (registered ? reg : undefined),
      ready: ready ? Promise.resolve(reg) : new Promise(() => {}),
    } as unknown as ServiceWorkerContainer,
    Notification: { permission: perm, requestPermission: vi.fn(async () => perm) },
    secure: true,
    hasPushManager: true,
    waitMs: 5,
  };
  return { env, calls, pushManager, current: () => sub };
}

describe("the page's push helper", () => {
  it("says whether this browser can receive notifications, and the permission", () => {
    const { env } = browser({ perm: "default" });
    expect(pushSupported(env)).toBe(true);
    expect(permission(env)).toBe("default");
    expect(pushSupported({ ...env, secure: false })).toBe(false);
    expect(pushSupported({ ...env, hasPushManager: false })).toBe(false);
    expect(permission({ ...env, Notification: undefined })).toBe("denied");
    expect([...keyBytes("AQID")]).toEqual([1, 2, 3]);
    expect([...keyBytes("-_8")]).toEqual([251, 255]);
  });

  it("subscribes with the server's key, replacing an older subscription, and gives it to the server", async () => {
    const b = browser({ subscribed: true });
    const old = b.current()!;
    await subscribe({ env: b.env, label: "Pixel" });
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(b.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) });
    const post = b.calls.find((c) => c.url === "/api/push/subscribe")!;
    expect(post.init).toMatchObject({ method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" } });
    expect(JSON.parse(String(post.init!.body))).toEqual({ endpoint: ENDPOINT, keys: KEYS, label: "Pixel" });
  });

  it("refuses, with a code the page can show, what cannot work", async () => {
    const code = (p: Promise<unknown>) => p.then(() => "none", (e: PushError) => `${e.name}:${e.code}`);
    expect(await code(subscribe({ env: { ...browser().env, secure: false } }))).toBe("PushError:unsupported");
    expect(await code(subscribe({ env: browser({ perm: "denied" }).env }))).toBe("PushError:refused");
    expect(await code(subscribe({ env: browser({ registered: false }).env }))).toBe("PushError:no-worker");
    expect(await code(subscribe({ env: browser({ ready: false }).env }))).toBe("PushError:no-worker");
    expect(await code(subscribe({ env: browser({ server: { "/api/push": { status: 200, body: { publicKey: null, sending: false, why: "no VAPID keys" } } } }).env }))).toBe("PushError:off");
    expect(await code(subscribe({ env: browser({ server: { "/api/push": { status: 200, body: { publicKey: null } } } }).env }))).toBe("PushError:off");
    expect(await code(subscribe({ env: browser({ server: { "/api/push": "down" } }).env }))).toBe("PushError:server");
    expect(await code(subscribe({ env: browser({ server: { "/api/push/subscribe": { status: 400, body: { why: "endpoint" } } } }).env }))).toBe("PushError:server");
    expect(await code(sendTest({ env: browser({ server: { "/api/push/test": { status: 503, body: "not json" } } }).env }))).toBe("PushError:off");
  });

  it("reads the server's state and this device's subscription", async () => {
    expect(await pushState({ env: browser().env })).toEqual({ publicKey: "AQID", sending: true, devices: 0 });
    expect(await currentSubscription(browser({ subscribed: true }).env)).toMatchObject({ endpoint: ENDPOINT });
    expect(await currentSubscription(browser().env)).toBeNull();
    expect(await currentSubscription(browser({ registered: false }).env)).toBeNull();
    expect(await currentSubscription({ ...browser().env, hasPushManager: false })).toBeNull();
  });

  it("unsubscribes at the server, then in the browser", async () => {
    const b = browser({ subscribed: true });
    const sub = b.current()!;
    expect(await unsubscribe({ env: b.env })).toBe(true);
    expect(JSON.parse(String(b.calls.find((c) => c.url === "/api/push/unsubscribe")!.init!.body))).toEqual({ endpoint: ENDPOINT });
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(await unsubscribe({ env: browser().env })).toBe(false);
  });

  it("asks the server for its test message", async () => {
    const b = browser({ server: { "/api/push/test": { status: 200, body: { ok: true, sent: 1, gone: 0, failed: [] } } } });
    expect(await sendTest({ env: b.env })).toMatchObject({ sent: 1 });
  });

  it("finds the browser's own objects by default", async () => {
    // Node has no service worker: unsupported, and the state call goes to the global fetch.
    expect(pushSupported()).toBe(false);
    expect(permission()).toBe("denied");
    expect(await currentSubscription()).toBeNull();
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ publicKey: null, sending: false, devices: 0 })));
    try {
      expect(await pushState()).toMatchObject({ publicKey: null });
      expect(spy).toHaveBeenCalledWith("/api/push", { credentials: "same-origin" });
    } finally {
      spy.mockRestore();
    }
  });
});

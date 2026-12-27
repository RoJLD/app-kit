// The daily reminder (src/reminders, ADR-2026-12-25-kit-reminders), over an app's own list of people and devices.
import { describe, expect, it } from "vitest";
import type { AlertReport } from "../src/alerts/index.ts";
import { createReminders, dayIn, reminderDue, timeIn, type ReminderMember, type RemindersOptions } from "../src/reminders/index.ts";

const AT = new Date("2026-12-07T07:10:00Z"); // 08:10 in Paris, 02:10 in New York
type Device = { id: string; endpoint: string; p256dh: string; auth: string };
const device = (id: string): Device => ({ id, endpoint: `https://push.example/${id}`, p256dh: "k", auth: "a" });
const told = (sent: number, failed: number) => ({ sent: Array(sent).fill("ntfy"), failed: Array(failed).fill("mail"), push: null, reached: sent > 0 }) as unknown as AlertReport;

/** An app: its people, their devices, what the push service answers by device (201 by default), and what was sent. */
function app(people: Partial<ReminderMember>[], answers: Record<string, number | Error> = {}, more: Partial<RemindersOptions<ReminderMember, Device>> = {}) {
  const members = people.map((p, i) => ({ userId: `u${i + 1}`, timeZone: "Europe/Paris", reminderTime: "08:00", lastReminded: null, ...p }));
  const devices = new Map(members.map((m) => [m.userId, [device(`${m.userId}-a`)]]));
  const sent: string[] = [], log: string[] = [];
  const reminders = createReminders<ReminderMember, Device>({
    name: "garden", now: () => AT, log: (l) => log.push(l),
    members: async () => members,
    message: async () => ({ title: "Garden", body: "Water" }),
    handled: async (m, today) => { m.lastReminded = today; },
    devices: {
      of: async (u) => devices.get(u) ?? [],
      answered: async (d, gone) => { if (gone) for (const [u, all] of devices) devices.set(u, all.filter((x) => x.id !== d.id)); },
    },
    send: async (to) => {
      const id = (to as Device).id, a = answers[id] ?? 201;
      if (a instanceof Error) throw a;
      if (a < 300) sent.push(id);
      return a;
    },
    ...more,
  });
  return { reminders, members, devices, sent, log, answers };
}

describe("whose hour has come", () => {
  it("reads the hour and the day in the person's zone", () => {
    expect([timeIn("Europe/Paris", AT), timeIn("America/New_York", new Date("2026-12-07T04:30:00Z"))]).toEqual(["08:10", "23:30"]);
    expect([dayIn("Europe/Paris", new Date("2026-12-07T23:30:00Z")), dayIn("America/New_York", new Date("2026-12-07T04:30:00Z"))]).toEqual(["2026-12-08", "2026-12-06"]);
    expect(timeIn("Europe/Paris", new Date("2026-12-06T23:05:00Z"))).toBe("00:05"); // never 24:05
  });

  it("is due from the hour on, once a day", () => {
    const at = (time: string, lastReminded: string | null) => reminderDue({ reminderTime: "08:00", lastReminded, today: "2026-12-07", time });
    expect([at("07:59", null), at("08:00", null), at("21:40", "2026-12-06"), at("08:15", "2026-12-07")]).toEqual([false, true, true, false]);
  });
});

describe("a pass", () => {
  it("tells the people whose hour has come, once a day", async () => {
    const a = app([{}, { timeZone: "America/New_York" }, { reminderTime: "12:00" }]);
    expect(await a.reminders.run()).toEqual({ members: 1, sent: 1, dropped: 0, failed: 0 });
    expect(await a.reminders.run()).toEqual({ members: 0, sent: 0, dropped: 0, failed: 0 });
    expect(a.sent).toEqual(["u1-a"]);
    expect(a.members.map((m) => m.lastReminded)).toEqual(["2026-12-07", null, null]);
  });

  it("says nothing when there is nothing, and counts the day as handled", async () => {
    const a = app([{}], {}, { message: async () => null });
    expect(await a.reminders.run()).toEqual({ members: 1, sent: 0, dropped: 0, failed: 0 });
    expect(a.sent).toEqual([]);
  });

  it("forgets a device that is gone, and handles the day when no device is left", async () => {
    const a = app([{}], { "u1-a": 410 });
    expect(await a.reminders.run()).toEqual({ members: 1, sent: 0, dropped: 1, failed: 0 });
    expect(a.devices.get("u1")).toEqual([]);
  });

  it("tries again at the next pass when nobody was reached, not when one device was", async () => {
    const down = app([{}], { "u1-a": 503 });
    expect(await down.reminders.run()).toEqual({ members: 0, sent: 0, dropped: 0, failed: 1 });
    down.answers["u1-a"] = new Error("no network");
    expect((await down.reminders.run()).failed).toBe(1);
    down.answers["u1-a"] = 201;
    expect(await down.reminders.run()).toEqual({ members: 1, sent: 1, dropped: 0, failed: 0 });
    expect(down.log).toEqual(["garden reminders: push service answered 503", "garden reminders: send failed (no network)"]);

    const half = app([{}], { "u1-b": 503 });
    half.devices.set("u1", [device("u1-a"), device("u1-b")]);
    expect(await half.reminders.run()).toEqual({ members: 1, sent: 1, dropped: 0, failed: 1 });
  });

  it("goes by the other ways too, alone when the browser's notifications are off", async () => {
    const asked: string[] = [];
    const tell = async (user: string) => { asked.push(user); return told(1, 0); };
    expect(await app([{}], {}, { alerts: { tell } }).reminders.run()).toEqual({ members: 1, sent: 2, dropped: 0, failed: 0 });
    expect(await app([{}], {}, { alerts: { tell }, send: null }).reminders.run()).toEqual({ members: 1, sent: 1, dropped: 0, failed: 0 });
    expect(asked).toEqual(["u1", "u1"]);
    // One way worked: the day is handled, whatever the device did.
    expect((await app([{}], { "u1-a": 503 }, { alerts: { tell } }).reminders.run()).members).toBe(1);
    expect((await app([{}], {}, { alerts: { tell: async () => told(0, 1) }, send: null }).reminders.run()).members).toBe(0);
  });

  it("goes on with the next person when one's own data cannot be read", async () => {
    const zone = app([{ timeZone: "Mars/Olympus" }, {}]);
    expect(await zone.reminders.run()).toEqual({ members: 1, sent: 1, dropped: 0, failed: 1 });
    expect(zone.sent).toEqual(["u2-a"]);
    expect(zone.log[0]).toMatch(/one person skipped/);
    const plan = app([{}, {}], {}, { message: async (m) => { if (m.userId === "u1") throw new Error("no plan"); return { title: "Garden" }; } });
    expect((await plan.reminders.run()).members).toBe(1);
    expect(plan.members[0]!.lastReminded).toBeNull(); // their day stays open
  });

  it("sends a try now, whatever the hour, and leaves the day as it was", async () => {
    const a = app([{ reminderTime: "23:00" }]);
    expect((await a.reminders.toDevices("u1", { title: "Garden", body: "A try" })).sent).toBe(1);
    expect(a.members[0]!.lastReminded).toBeNull();
  });
});

describe("the rhythm", () => {
  it("runs a pass at once, never two at once, and stops", async () => {
    let open = 0, most = 0, passes = 0;
    const a = app([], {}, { members: async () => { passes++; most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 25)); open--; return []; } });
    const stop = a.reminders.start(5);
    await new Promise((r) => setTimeout(r, 90));
    stop();
    const then = passes;
    expect([most, passes > 1]).toEqual([1, true]);
    await new Promise((r) => setTimeout(r, 50));
    expect(passes).toBe(then);
  });

  it("survives a pass that fails, and says it", async () => {
    const a = app([], {}, { members: async () => { throw new Error("no store"); } });
    a.reminders.start(1000)();
    await new Promise((r) => setTimeout(r, 5));
    expect(a.log).toEqual(["garden reminders: pass failed (no store)"]);
  });
});

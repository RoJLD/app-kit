// A photo made small before it leaves the device. The browser's drawing is played here: what is asked of it, and what is done
// with its answer.
import { describe, expect, it } from "vitest";
import { fitted, PictureError, smallPicture } from "../src/client/pictures.js";

/** A browser that opens a photo of this size and weighs what `weigh` says. */
function browser({ width = 4000, height = 3000, weigh = () => 1000 as number | null, pen = true, opens = (_: unknown): boolean => true } = {}) {
  const asked: { width: number; height: number; quality: number }[] = [];
  const did: unknown[] = [];
  const how: unknown[] = [];
  let closed = 0;
  const window = {
    File,
    createImageBitmap: async (_file: Blob, asks?: unknown) => {
      how.push(asks);
      if (!opens(asks)) throw new TypeError("no");
      return { width, height, close: () => { closed += 1; } };
    },
    document: {
      createElement: () => {
        const canvas = {
          width: 0, height: 0,
          getContext: () => (pen ? { set fillStyle(c: string) { did.push(c); }, fillRect: (...a: number[]) => did.push(a), drawImage: (_: unknown, ...a: number[]) => did.push(a) } : null),
          toBlob: (done: (b: Blob | null) => void, type: string, quality: number) => {
            if (type !== "image/jpeg") throw new Error(`a JPEG is asked for, not ${type}`);
            asked.push({ width: canvas.width, height: canvas.height, quality: Math.round(quality * 100) / 100 });
            const bytes = weigh();
            done(bytes === null ? null : new Blob([new Uint8Array(bytes)], { type }));
          },
        };
        return canvas;
      },
    },
  };
  return { window, asked, did, how, closed: () => closed };
}
const photo = (name = "IMG_1.PNG") => new File([new Uint8Array(9000)], name, { type: "image/png" });

describe("a small picture", () => {
  it("fits its longest side, never larger, never empty", () => {
    expect(fitted(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitted(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitted(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitted(9000, 1, 1600)).toEqual({ width: 1600, height: 1 });
    expect(fitted(1, 9000, 1600)).toEqual({ width: 1, height: 1600 });
  });

  it("is a JPEG file on white, with the photo's name", async () => {
    const b = browser();
    const small = await smallPicture(photo(), { window: b.window });
    expect([small.name, small.type, small.size]).toEqual(["IMG_1.jpg", "image/jpeg", 1000]);
    expect(b.asked).toEqual([{ width: 1600, height: 1200, quality: 0.82 }]);
    expect(b.did).toEqual(["#fff", [0, 0, 1600, 1200], [0, 0, 1600, 1200]]);
    expect(b.how).toEqual([{ imageOrientation: "from-image" }]);
    expect(b.closed()).toBe(1);
    expect((await smallPicture(new Blob(["x"]), { window: b.window })).name).toBe("photo.jpg");
    expect((await smallPicture(photo("toit. côté rue"), { window: b.window })).name).toBe("toit. côté rue.jpg");
    expect((await smallPicture(photo("Facture 12.2026"), { window: b.window })).name).toBe("Facture 12.2026.jpg");
  });

  it("draws a small photo again: that is what takes its position off", async () => {
    const b = browser({ width: 100, height: 50 });
    await smallPicture(photo(), { window: b.window });
    expect(b.asked).toEqual([{ width: 100, height: 50, quality: 0.82 }]);
  });

  it("tries smaller and coarser until it weighs `most` at most, and says when it never does", async () => {
    const weights = [900, 700, 400];
    const b = browser({ weigh: () => weights.shift() ?? 0 });
    expect((await smallPicture(photo(), { window: b.window, most: 400, side: 1000, quality: 0.8 })).size).toBe(400);
    expect(b.asked).toEqual([{ width: 1000, height: 750, quality: 0.8 }, { width: 1000, height: 750, quality: 0.64 }, { width: 750, height: 563, quality: 0.6 }]);
    const never = browser();
    await expect(smallPicture(photo(), { window: never.window, most: 10 })).rejects.toMatchObject({ code: "heavy" });
    expect(never.asked[3]).toEqual({ width: 800, height: 600, quality: 0.49 });
    expect([never.asked.length, never.closed()]).toEqual([4, 1]);
  });

  it("opens a photo where the browser does not know « from-image », and says which photo it cannot open", async () => {
    const older = browser({ opens: (how) => how === undefined });
    expect((await smallPicture(photo(), { window: older.window })).type).toBe("image/jpeg");
    const none = browser({ opens: () => false });
    const error = await smallPicture(photo("toit.heic"), { window: none.window }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PictureError);
    expect(error).toMatchObject({ code: "unread", message: expect.stringContaining("toit.heic") });
    await expect(smallPicture(photo(), { window: { ...none.window, createImageBitmap: undefined } })).rejects.toMatchObject({ code: "unread" });
  });

  it("says when the drawing gives nothing, and lets the photo go", async () => {
    const b = browser({ weigh: () => null });
    await expect(smallPicture(photo(), { window: b.window })).rejects.toMatchObject({ code: "failed" });
    expect(b.closed()).toBe(1);
    await expect(smallPicture(photo(), { window: browser({ pen: false }).window })).rejects.toMatchObject({ code: "failed" });
  });
});

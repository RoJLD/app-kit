// The terminal's QR code, square by square against uqr (the trial's encoder, a development dependency).
import { encode } from "uqr";
import { describe, expect, it } from "vitest";
import { qrLines, qrOf } from "../src/alone/qr.ts";

const theirs = (text: string) => encode(text, { ecc: "L", boostEcc: false, maskPattern: 0, border: 0 }).data;
// Small letters: uqr would pack capitals and digits alone in another mode.
const text = (bytes: number) => "a#é".padEnd(bytes - 1, "https://pc.example.ts.net:8980/#key=x_");

describe("qrOf", () => {
  it("draws what a published encoder draws, at every version, full and one byte over", () => {
    const sizes = new Set<number>();
    for (const bytes of [8, 17, 18, 32, 33, 53, 54, 78, 79, 106, 107, 134, 135, 154, 155, 192, 193, 230]) {
      const code = qrOf(text(bytes))!;
      sizes.add(code.length);
      expect(code).toEqual(theirs(text(bytes)));
    }
    expect(sizes.size).toBe(9);
  });

  it("refuses a text past the ninth version", () => {
    expect(qrOf(text(231))).toBeNull();
    expect(qrLines(text(231))).toEqual([]);
  });

  it("prints two rows a line, with its light margin", () => {
    const lines = qrLines("https://pc.example.ts.net");
    const plain = lines.map((l) => l.replace(/\u001b\[[\d;]*m/g, ""));
    expect(plain).toHaveLength(Math.ceil(plain[0]!.length / 2));
    expect(plain[0]!.trim()).toBe("");
  });
});

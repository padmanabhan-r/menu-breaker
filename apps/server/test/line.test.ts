import { describe, expect, it } from "vitest";
import { FRAME_BYTES, Utterances, isSilent, levelDb } from "../src/line/audio";
import { dialable } from "../src/line/dial-rules";
import { untilQuiet } from "../src/line/keys";

const SILENT = 0xff; // μ-law for 0
const LOUD = 0x00; // μ-law for full scale

function frames(byte: number, n: number): string {
  return Buffer.alloc(FRAME_BYTES * n, byte).toString("base64");
}

describe("utterances", () => {
  it("sends nothing for silence", () => {
    let sent = 0;
    let ends = 0;
    const u = new Utterances({ audio: () => sent++, end: () => ends++ });
    u.push(frames(SILENT, 500));
    expect(sent).toBe(0);
    expect(ends).toBe(0);
  });

  it("sends speech with a little before it, and ends after a pause", () => {
    let sent = 0;
    let ends = 0;
    const u = new Utterances({ audio: () => sent++, end: () => ends++ });
    u.push(frames(SILENT, 20));
    u.push(frames(LOUD, 50));
    u.push(frames(SILENT, 50));
    expect(ends).toBe(1);
    expect(sent).toBe(5 + 50 + 45); // pre-roll, speech, the quiet that closed it
  });

  it("cuts frames correctly when payloads do not line up with frames", () => {
    let sent = 0;
    const u = new Utterances({ audio: () => sent++, end: () => {} });
    const all = Buffer.alloc(FRAME_BYTES * 10, LOUD);
    for (let i = 0; i < all.length; i += 70) u.push(all.subarray(i, i + 70).toString("base64"));
    expect(sent).toBe(10);
  });

  it("ends a line that waits in a steady hiss instead of silence", () => {
    // A μ-law byte whose level sits a little above the fixed silence level, like a line's hiss while it waits for keys.
    let hiss = 0;
    for (let b = 0; b < 256; b++) {
      const db = levelDb(new Uint8Array(FRAME_BYTES).fill(b));
      if (db > -42 && db < -36) {
        hiss = b;
        break;
      }
    }
    expect(levelDb(new Uint8Array(FRAME_BYTES).fill(hiss))).toBeGreaterThan(-45);
    let ends = 0;
    const u = new Utterances({ audio: () => {}, end: () => ends++ });
    u.push(frames(hiss, 100)); // the line's background
    ends = 0;
    u.push(frames(LOUD, 100)); // the prompt
    u.push(frames(hiss, 60)); // then the hiss again, well short of the 15 s cap
    expect(ends).toBe(1);
  });

  it("says when an utterance was cut at the length limit, and how long the line has been quiet", () => {
    const ends: boolean[] = [];
    const u = new Utterances({ audio: () => {}, end: (capped) => ends.push(capped) });
    u.push(frames(LOUD, 760)); // a menu longer than 15 s
    expect(ends).toEqual([true]);
    expect(u.quietMs()).toBe(0);
    u.push(frames(SILENT, 50));
    expect(ends).toEqual([true, false]); // the rest, ended by a pause
    expect(u.quietMs()).toBe(1000);
  });

  it("knows silence from sound", () => {
    expect(isSilent(new Uint8Array(FRAME_BYTES).fill(SILENT))).toBe(true);
    expect(isSilent(new Uint8Array(FRAME_BYTES).fill(LOUD))).toBe(false);
  });
});

describe("dial rules", () => {
  const never = new Set(["+18005550000"]);
  const test = new Set(["+15551234567"]);
  it("allows US and Canadian toll-free numbers", () => {
    expect(dialable("+18002211212", never, test)).toBe(true);
    expect(dialable("+18885550199", never, test)).toBe(true);
  });
  it("refuses blocked, ordinary and foreign numbers", () => {
    expect(dialable("+18005550000", never, test)).toBe(false);
    expect(dialable("+14155550100", never, test)).toBe(false);
    expect(dialable("+919876543210", never, test)).toBe(false);
    expect(dialable("911", never, test)).toBe(false);
  });
  it("allows listed test numbers", () => {
    expect(dialable("+15551234567", never, test)).toBe(true);
  });
});

describe("pressing keys when the line goes quiet", () => {
  it("waits for the gap", async () => {
    const quietFrom = Date.now() + 60;
    const t0 = Date.now();
    const quiet = await untilQuiet(() => Math.max(0, Date.now() - quietFrom), () => false, 40, 1000);
    expect(quiet).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(95);
  });

  it("goes anyway after the longest wait", async () => {
    const t0 = Date.now();
    const quiet = await untilQuiet(() => 0, () => false, 40, 120);
    expect(quiet).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(115);
  });
});

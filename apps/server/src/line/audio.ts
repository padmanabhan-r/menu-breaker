/**
 * The company's side of the call arrives as 8 kHz μ-law audio in 20 ms frames. Silence is dropped here, for free,
 * and the rest is cut into utterances: one starts at the first loud frame (with a little audio before it) and ends
 * after a pause or when it gets too long. Only utterances are sent to speech-to-text.
 */
export const FRAME_BYTES = 160; // 20 ms at 8000 samples a second
const SILENCE_DBFS = -45;
/**
 * Some lines are never quite silent: while they wait for keys there is a steady hiss above the fixed level. Quiet is
 * judged against the line's own floor too: the quietest frames of the last few seconds, plus a margin. The
 * threshold never rises past a level where speech would count as quiet.
 */
const FLOOR_FRAMES = 250; // 5 s of history
const FLOOR_PERCENTILE = 0.1;
const FLOOR_MARGIN_DB = 10;
const QUIET_CAP_DBFS = -28;
const PRE_ROLL = 5; // 100 ms kept from before the speech starts
const PAUSE_FRAMES = 45; // 900 ms of quiet ends an utterance
const MAX_FRAMES = 750; // 15 s at most, so hold music is still read now and then

/** G.711 μ-law byte to a 16-bit sample. */
function ulawToPcm(byte: number): number {
  const u = ~byte & 0xff;
  const exponent = (u >> 4) & 0x07;
  const magnitude = ((((u & 0x0f) << 3) + 0x84) << exponent) - 0x84;
  return u & 0x80 ? -magnitude : magnitude;
}
const PCM = Int16Array.from({ length: 256 }, (_, b) => ulawToPcm(b));

/** A frame's level in dB below full scale; -120 for digital silence. */
export function levelDb(frame: Uint8Array): number {
  let sum = 0;
  for (const b of frame) {
    const s = PCM[b] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / Math.max(1, frame.length));
  return rms === 0 ? -120 : 20 * Math.log10(rms / 32768);
}

export function isSilent(frame: Uint8Array): boolean {
  return levelDb(frame) < SILENCE_DBFS;
}

export interface UtteranceSink {
  /** A new utterance begins. */
  start?(): void;
  /** Audio for the open utterance, base64 μ-law. */
  audio(ulawBase64: string): void;
  /** The utterance is over; `capped` when it was cut at the length limit while the line was still talking. */
  end(capped: boolean): void;
}

/** Feeds raw media payloads in; calls the sink with utterances only. */
export class Utterances {
  private rest = new Uint8Array(0);
  private open = false;
  private frames = 0;
  private quiet = 0;
  /** Quiet frames in a row, counted whether or not an utterance is open. */
  private quietRun = 0;
  private preRoll: Uint8Array[] = [];
  private levels: number[] = [];

  constructor(private readonly sink: UtteranceSink) {}

  push(payloadBase64: string): void {
    const bytes = Buffer.from(payloadBase64, "base64");
    const all = new Uint8Array(this.rest.length + bytes.length);
    all.set(this.rest, 0);
    all.set(bytes, this.rest.length);
    let at = 0;
    for (; at + FRAME_BYTES <= all.length; at += FRAME_BYTES) this.frame(all.slice(at, at + FRAME_BYTES));
    this.rest = all.slice(at);
  }

  /** How long the line has been quiet, in ms. */
  quietMs(): number {
    return this.quietRun * 20;
  }

  /** Quiet for this line: below the fixed level, or close to the line's own background. */
  private quietThreshold(): number {
    if (this.levels.length < 25) return SILENCE_DBFS;
    const sorted = [...this.levels].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * FLOOR_PERCENTILE)] ?? -120;
    return Math.max(SILENCE_DBFS, Math.min(floor + FLOOR_MARGIN_DB, QUIET_CAP_DBFS));
  }

  private frame(f: Uint8Array): void {
    const db = levelDb(f);
    this.levels.push(db);
    if (this.levels.length > FLOOR_FRAMES) this.levels.shift();
    const silent = db < this.quietThreshold();
    this.quietRun = silent ? this.quietRun + 1 : 0;
    if (!this.open) {
      if (silent) {
        this.preRoll = [...this.preRoll, f].slice(-PRE_ROLL);
        return;
      }
      this.open = true;
      this.frames = 0;
      this.quiet = 0;
      this.sink.start?.();
      for (const p of this.preRoll) this.sink.audio(Buffer.from(p).toString("base64"));
      this.preRoll = [];
    }
    this.sink.audio(Buffer.from(f).toString("base64"));
    this.frames++;
    this.quiet = silent ? this.quiet + 1 : 0;
    if (this.quiet >= PAUSE_FRAMES || this.frames >= MAX_FRAMES) {
      this.open = false;
      this.sink.end(this.quiet < PAUSE_FRAMES);
    }
  }

  /** Ends an utterance still open, e.g. when the stream stops. */
  flush(): void {
    if (this.open) {
      this.open = false;
      this.sink.end(false);
    }
  }
}

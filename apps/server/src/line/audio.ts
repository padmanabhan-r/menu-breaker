/**
 * The company's side of the call arrives as 8 kHz μ-law audio in 20 ms frames. Silence is dropped here, for free,
 * and the rest is cut into utterances: one starts at the first loud frame (with a little audio before it) and ends
 * after a pause or when it gets too long. Only utterances are sent to speech-to-text.
 */
export const FRAME_BYTES = 160; // 20 ms at 8000 samples a second
const SILENCE_DBFS = -45;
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

export function isSilent(frame: Uint8Array): boolean {
  let sum = 0;
  for (const b of frame) {
    const s = PCM[b] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / Math.max(1, frame.length));
  return rms === 0 || 20 * Math.log10(rms / 32768) < SILENCE_DBFS;
}

export interface UtteranceSink {
  /** Audio for the open utterance, base64 μ-law. */
  audio(ulawBase64: string): void;
  /** The utterance is over. */
  end(): void;
}

/** Feeds raw media payloads in; calls the sink with utterances only. */
export class Utterances {
  private rest = new Uint8Array(0);
  private open = false;
  private frames = 0;
  private quiet = 0;
  private preRoll: Uint8Array[] = [];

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

  private frame(f: Uint8Array): void {
    const silent = isSilent(f);
    if (!this.open) {
      if (silent) {
        this.preRoll = [...this.preRoll, f].slice(-PRE_ROLL);
        return;
      }
      this.open = true;
      this.frames = 0;
      this.quiet = 0;
      for (const p of this.preRoll) this.sink.audio(Buffer.from(p).toString("base64"));
      this.preRoll = [];
    }
    this.sink.audio(Buffer.from(f).toString("base64"));
    this.frames++;
    this.quiet = silent ? this.quiet + 1 : 0;
    if (this.quiet >= PAUSE_FRAMES || this.frames >= MAX_FRAMES) {
      this.open = false;
      this.sink.end();
    }
  }

  /** Ends an utterance still open, e.g. when the stream stops. */
  flush(): void {
    if (this.open) {
      this.open = false;
      this.sink.end();
    }
  }
}

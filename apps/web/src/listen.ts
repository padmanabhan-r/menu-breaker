/**
 * Listening in on a call from the page.
 *
 * A real call sends its audio as it happens (8 kHz μ-law, 100 ms pieces, the company and the assistant apart), and
 * each side is queued on its own timeline so the two play over each other the way they happened. The practice line
 * and the sample have no real audio, so the browser reads their words aloud and plays the key tones itself.
 */
import type { AudioTrack } from "@mb/protocol";

/** μ-law byte to a sample between -1 and 1 (ITU-T G.711). */
const ULAW = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const exponent = (u >> 4) & 0x07;
  const magnitude = (((u & 0x0f) << 3) + 0x84) << exponent;
  ULAW[i] = ((u & 0x80 ? 0x84 - magnitude : magnitude - 0x84) / 32768) * 1.0;
}

/** Plays the call's own audio. Created from a tap, since browsers only start sound after one. */
export class CallAudio {
  private readonly ctx = new AudioContext();
  private readonly next: Record<AudioTrack, number> = { company: 0, assistant: 0 };
  private readonly out: Record<AudioTrack, GainNode>;

  constructor() {
    const gain = (v: number) => {
      const g = this.ctx.createGain();
      g.gain.value = v;
      g.connect(this.ctx.destination);
      return g;
    };
    this.out = { company: gain(1), assistant: gain(0.7) };
  }

  play(track: AudioTrack, base64: string): void {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    if (!bytes.length) return;
    const buffer = this.ctx.createBuffer(1, bytes.length, 8000);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < bytes.length; i++) samples[i] = ULAW[bytes[i]!]!;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.out[track]);
    const now = this.ctx.currentTime;
    // A small cushion absorbs network jitter; if playback falls more than a second behind, it catches up.
    let at = Math.max(this.next[track], now + 0.15);
    if (at - now > 1) at = now + 0.15;
    src.start(at);
    this.next[track] = at + buffer.duration;
  }

  close(): void {
    void this.ctx.close();
  }
}

const DTMF: Record<string, [number, number]> = {
  "1": [697, 1209], "2": [697, 1336], "3": [697, 1477],
  "4": [770, 1209], "5": [770, 1336], "6": [770, 1477],
  "7": [852, 1209], "8": [852, 1336], "9": [852, 1477],
  "*": [941, 1209], "0": [941, 1336], "#": [941, 1477],
};

/** Reads a made-up call aloud: the line in one voice, the assistant in another, key presses as their tones. */
export class SpokenCall {
  private ctx: AudioContext | null = null;
  private voices: SpeechSynthesisVoice[] = [];

  constructor() {
    const load = () => (this.voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en")));
    load();
    speechSynthesis.addEventListener?.("voiceschanged", load);
  }

  say(text: string, who: "line" | "person" | "assistant"): void {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    // Two different voices when the browser has them, so the line and the assistant are easy to tell apart.
    const voice = who === "assistant" ? this.voices[1] : this.voices[0];
    if (voice) u.voice = voice;
    u.pitch = who === "assistant" ? 1.15 : 1;
    speechSynthesis.speak(u);
  }

  keys(keys: string): void {
    this.ctx ??= new AudioContext();
    const ctx = this.ctx;
    let t = ctx.currentTime + 0.05;
    for (const k of keys) {
      const pair = DTMF[k];
      if (!pair) continue;
      const g = ctx.createGain();
      g.gain.value = 0.12;
      g.connect(ctx.destination);
      for (const f of pair) {
        const o = ctx.createOscillator();
        o.frequency.value = f;
        o.connect(g);
        o.start(t);
        o.stop(t + 0.14);
      }
      t += 0.22;
    }
  }

  close(): void {
    speechSynthesis.cancel();
    void this.ctx?.close();
  }
}

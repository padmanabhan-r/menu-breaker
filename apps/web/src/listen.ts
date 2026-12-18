/**
 * Listening in on a call from the page.
 *
 * A real call sends its audio as it happens (8 kHz μ-law, 100 ms pieces, the company and the assistant apart), and
 * each side is queued on its own timeline so the two play over each other the way they happened. The practice line
 * and the sample have no real audio, so the browser reads their words aloud and plays the key tones itself.
 */
import type { AudioTrack, CallEvent } from "@mb/protocol";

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

/** English voices the browser has, the natural-sounding ones first and the novelty ones left out. */
const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|grandma|grandpa|rocko|shelley|flo\b|eddy|reed|sandy/i;
function goodVoices(): SpeechSynthesisVoice[] {
  const rank = (v: SpeechSynthesisVoice) =>
    (/premium|enhanced|natural|neural/i.test(v.name) ? 0 : /google|samantha|daniel|karen|moira|serena|ava|allison|susan/i.test(v.name) ? 1 : 2) +
    (v.lang === "en-US" ? 0 : 0.5);
  return speechSynthesis
    .getVoices()
    .filter((v) => v.lang.startsWith("en") && !NOVELTY.test(v.name))
    .sort((a, b) => rank(a) - rank(b));
}

/** The sounds of a call that has no audio of its own: what each side says, key tones, ringing and hold music. */
export interface CallSound {
  event(e: CallEvent): void;
  close(): void;
}

function tones(ctx: AudioContext, keys: string): void {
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

/** Reads a practice call aloud: the line in one voice, the assistant in another, key presses as their tones. */
export class SpokenCall implements CallSound {
  private ctx: AudioContext | null = null;
  private voices: SpeechSynthesisVoice[] = [];

  constructor() {
    const load = () => (this.voices = goodVoices());
    load();
    speechSynthesis.addEventListener?.("voiceschanged", load);
  }

  event(e: CallEvent): void {
    if (e.type === "line_said") this.say(e.text, e.speaker);
    else if (e.type === "key_pressed") tones((this.ctx ??= new AudioContext()), e.keys);
  }

  private say(text: string, who: "line" | "person" | "assistant"): void {
    const u = new SpeechSynthesisUtterance(text);
    // Two different voices when the browser has them, so the line and the assistant are easy to tell apart.
    const voice = who === "assistant" ? (this.voices[1] ?? this.voices[0]) : this.voices[0];
    if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  }

  close(): void {
    speechSynthesis.cancel();
    void this.ctx?.close();
  }
}

/**
 * Plays the sample call's recorded sound: each line in its speaker's voice, the ringing, the key tones, and hold
 * music under the queue, the way the call would sound on the phone.
 */
export class RecordedCall implements CallSound {
  private readonly ctx = new AudioContext();
  private readonly clips = new Map<string, Promise<AudioBuffer | null>>();
  private readonly byText: Map<string, string>;
  private ring: { stop(): void } | null = null;
  private music: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private speech: AudioBufferSourceNode | null = null;

  /** lines: each clip's name (public/sample/<name>.mp3) and the words it says. */
  constructor(lines: Record<string, { text: string }>, sofar: CallEvent[]) {
    this.byText = new Map(Object.entries(lines).map(([name, l]) => [l.text, name]));
    for (const name of [...this.byText.values(), "hold"]) this.clips.set(name, this.load(name));
    // Turned on part-way through: pick up the ringing or the hold music where the call is.
    const last = [...sofar].reverse().find((e) => ["dialling", "answered", "on_hold", "person_detected", "line_said"].includes(e.type));
    if (last?.type === "dialling") this.startRing();
    if (sofar.some((e) => e.type === "on_hold") && !sofar.some((e) => e.type === "line_said" && e.speaker === "person")) void this.startMusic(0);
  }

  private async load(name: string): Promise<AudioBuffer | null> {
    try {
      const r = await fetch(`/sample/${name}.mp3`);
      return await this.ctx.decodeAudioData(await r.arrayBuffer());
    } catch {
      return null;
    }
  }

  event(e: CallEvent): void {
    switch (e.type) {
      case "dialling":
        this.startRing();
        break;
      case "answered":
        this.ring?.stop();
        this.ring = null;
        break;
      case "key_pressed":
        tones(this.ctx, e.keys);
        break;
      case "on_hold":
        // The queue message first, then the music.
        void this.speak(e.announcement ?? "").then((ms) => this.startMusic(ms));
        break;
      case "line_said":
        if (e.speaker === "person") this.stopMusic();
        void this.speak(e.text);
        break;
    }
  }

  /** Plays the clip that says this text, if there is one, and returns how long it runs in ms. */
  private async speak(text: string): Promise<number> {
    const name = this.byText.get(text);
    const buffer = name ? await this.clips.get(name) : null;
    if (!buffer || this.ctx.state === "closed") return 0;
    this.speech?.stop();
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);
    src.start();
    this.speech = src;
    // Announcements play over quieter music, as a real queue does.
    if (this.music) {
      const g = this.music.gain.gain;
      g.setTargetAtTime(0.08, this.ctx.currentTime, 0.15);
      g.setTargetAtTime(0.35, this.ctx.currentTime + buffer.duration, 0.4);
    }
    return buffer.duration * 1000;
  }

  /** North American ringback: 440 and 480 Hz together, two seconds on, four off. */
  private startRing(): void {
    if (this.ring) return;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.ctx.destination);
    const oscs = [440, 480].map((f) => {
      const o = this.ctx.createOscillator();
      o.frequency.value = f;
      o.connect(gain);
      o.start();
      return o;
    });
    const t0 = this.ctx.currentTime + 0.05;
    for (let i = 0; i < 10; i++) {
      gain.gain.setValueAtTime(0.06, t0 + i * 6);
      gain.gain.setValueAtTime(0, t0 + i * 6 + 2);
    }
    this.ring = { stop: () => oscs.forEach((o) => o.stop()) };
  }

  private async startMusic(afterMs: number): Promise<void> {
    const buffer = await this.clips.get("hold");
    if (!buffer || this.music || this.ctx.state === "closed") return;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.35;
    gain.connect(this.ctx.destination);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(gain);
    src.start(this.ctx.currentTime + afterMs / 1000);
    this.music = { src, gain };
  }

  private stopMusic(): void {
    if (!this.music) return;
    const { src, gain } = this.music;
    gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2);
    src.stop(this.ctx.currentTime + 1);
    this.music = null;
  }

  close(): void {
    this.ring?.stop();
    void this.ctx.close();
  }
}

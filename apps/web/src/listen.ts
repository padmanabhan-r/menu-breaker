/**
 * Listening in on a call from the page.
 *
 * A real call and the practice line send their audio as it happens (8 kHz μ-law, 100 ms pieces, the company and the
 * assistant apart), and each side is queued on its own timeline so the two play over each other the way they
 * happened. The sample plays its own recordings.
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

/**
 * The player, in the audio thread: each side of the call has its own queue of samples, and both are mixed into one
 * steady stream. It starts once a quarter second is waiting, so network jitter never leaves a gap, and if a side
 * runs dry it waits for that cushion again rather than clicking in and out.
 */
const WORKLET = `
class CallPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = { company: [], assistant: [] };
    this.at = { company: 0, assistant: 0 };
    this.held = { company: 0, assistant: 0 };
    this.on = { company: false, assistant: false };
    this.gain = { company: 1, assistant: 0.7 };
    this.port.onmessage = (e) => {
      const { track, samples } = e.data;
      this.q[track].push(samples);
      this.held[track] += samples.length;
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    out.fill(0);
    for (const track of ["company", "assistant"]) {
      if (!this.on[track]) {
        if (this.held[track] < 2000) continue;
        this.on[track] = true;
      }
      const q = this.q[track];
      for (let i = 0; i < out.length; i++) {
        const head = q[0];
        if (!head) { this.on[track] = false; break; }
        out[i] += head[this.at[track]++] * this.gain[track];
        this.held[track]--;
        if (this.at[track] >= head.length) { q.shift(); this.at[track] = 0; }
      }
    }
    return true;
  }
}
registerProcessor("call-player", CallPlayer);
`;

/**
 * Plays the call's own audio. Created from a tap, since browsers only start sound after one. The page runs at the
 * phone line's own rate (8 kHz), so the call is converted for the speakers once, as one continuous stream: pieces
 * converted one by one click at every joint.
 */
export class CallAudio {
  private readonly ctx = new AudioContext({ sampleRate: 8000 });
  private node: AudioWorkletNode | null = null;
  private readonly early: { track: AudioTrack; samples: Float32Array }[] = [];

  constructor() {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    void this.ctx.audioWorklet
      .addModule(url)
      .then(() => {
        if (this.ctx.state === "closed") return;
        this.node = new AudioWorkletNode(this.ctx, "call-player", { outputChannelCount: [1] });
        this.node.connect(this.ctx.destination);
        for (const m of this.early.splice(0)) this.node.port.postMessage(m, [m.samples.buffer]);
      })
      .finally(() => URL.revokeObjectURL(url));
  }

  play(track: AudioTrack, base64: string): void {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    if (!bytes.length) return;
    const samples = new Float32Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) samples[i] = ULAW[bytes[i]!]!;
    if (this.node) this.node.port.postMessage({ track, samples }, [samples.buffer]);
    else this.early.push({ track, samples });
  }

  close(): void {
    this.node?.disconnect();
    void this.ctx.close();
  }
}

const DTMF: Record<string, [number, number]> = {
  "1": [697, 1209], "2": [697, 1336], "3": [697, 1477],
  "4": [770, 1209], "5": [770, 1336], "6": [770, 1477],
  "7": [852, 1209], "8": [852, 1336], "9": [852, 1477],
  "*": [941, 1209], "0": [941, 1336], "#": [941, 1477],
};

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

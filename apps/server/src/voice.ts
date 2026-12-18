/**
 * Voices for the call: the words a speaker says, made into 8 kHz μ-law audio (a phone line's own format) by
 * ElevenLabs. Each line is made once and kept on disk, so a menu the practice line says on every call costs nothing
 * after the first time. Also the sounds a phone makes: key tones, ringing, and the hold music.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Speaker = "menu" | "person" | "assistant";

/** The company's phone menu, the person who answers, and the assistant: the sample call's three voices. */
const VOICES: Record<Speaker, string> = {
  menu: "BHf91PCMVcVwq6r1ku7L",
  person: "rJ9XoWu8gbUhVKZnKY8X",
  assistant: "uqRQuLyo4h6AC5pFOkH1",
};
/** The low-latency model, so a line made during a call is ready in well under a second. */
const MODEL = "eleven_flash_v2_5";
const CACHE = fileURLToPath(new URL("../.cache/voice/", import.meta.url));
const ASSETS = fileURLToPath(new URL("../assets/", import.meta.url));

export const SAMPLE_RATE = 8000;

export function voiceAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ELEVENLABS_API_KEY);
}

const pending = new Map<string, Promise<Buffer | null>>();

/** A line's file name: from its voice, model and words, so the same line is never made twice. */
export const speechName = (text: string, who: Speaker) =>
  createHash("sha256").update(`${VOICES[who]}\n${MODEL}\n${text}`).digest("hex").slice(0, 24);

/** A made line as a μ-law WAV file, for Twilio's <Play>: null if it has not been made. */
export function speechWav(name: string): Buffer | null {
  if (!/^[0-9a-f]{24}$/.test(name)) return null;
  const file = `${CACHE}${name}.ulaw`;
  if (!existsSync(file)) return null;
  const data = readFileSync(file);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(7, 20); // μ-law
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE, 28);
  h.writeUInt16LE(1, 32);
  h.writeUInt16LE(8, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** The words in this speaker's voice as μ-law audio, or null when no voice is set up or the request failed. */
export function speech(text: string, who: Speaker, env: NodeJS.ProcessEnv = process.env): Promise<Buffer | null> {
  const key = env.ELEVENLABS_API_KEY;
  if (!key || !text.trim()) return Promise.resolve(null);
  const name = speechName(text, who);
  const file = `${CACHE}${name}.ulaw`;
  if (existsSync(file)) return Promise.resolve(readFileSync(file));
  const already = pending.get(name);
  if (already) return already;
  const made = (async () => {
    try {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[who]}?output_format=ulaw_8000`, {
        method: "POST",
        headers: { "xi-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({ text, model_id: MODEL, voice_settings: { stability: 0.55, similarity_boost: 0.8 } }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return null;
      const audio = Buffer.from(await r.arrayBuffer());
      try {
        mkdirSync(CACHE, { recursive: true });
        writeFileSync(file, audio);
      } catch {
        // A cache that cannot be written only costs another request next time.
      }
      return audio;
    } catch {
      return null;
    } finally {
      pending.delete(name);
    }
  })();
  pending.set(name, made);
  return made;
}

/** 16-bit sample to a G.711 μ-law byte. */
export function pcmToUlaw(sample: number): number {
  const BIAS = 0x84;
  let s = Math.max(-32635, Math.min(32635, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** Tones summed and played for a time, then silence: the building block of key tones and ringing. */
function tone(freqs: number[], onMs: number, offMs: number, level = 0.18): Buffer {
  const on = Math.round((onMs / 1000) * SAMPLE_RATE);
  const off = Math.round((offMs / 1000) * SAMPLE_RATE);
  const out = Buffer.alloc(on + off, pcmToUlaw(0));
  for (let i = 0; i < on; i++) {
    const t = i / SAMPLE_RATE;
    const v = freqs.reduce((sum, f) => sum + Math.sin(2 * Math.PI * f * t), 0) / freqs.length;
    out[i] = pcmToUlaw(v * level * 32767);
  }
  return out;
}

const DTMF: Record<string, [number, number]> = {
  "1": [697, 1209], "2": [697, 1336], "3": [697, 1477],
  "4": [770, 1209], "5": [770, 1336], "6": [770, 1477],
  "7": [852, 1209], "8": [852, 1336], "9": [852, 1477],
  "*": [941, 1209], "0": [941, 1336], "#": [941, 1477],
};

/** The tones for a key sequence, 140 ms each with a short gap. */
export function keyTones(keys: string): Buffer {
  return Buffer.concat([...keys].filter((k) => DTMF[k]).map((k) => tone(DTMF[k]!, 140, 80)));
}

/** One North American ring: 440 and 480 Hz for two seconds, then four quiet. */
export const RING = tone([440, 480], 2000, 4000, 0.1);

let music: Buffer | null | undefined;
/** The hold music as μ-law, made from the sample's own track. */
export function holdMusic(): Buffer | null {
  if (music === undefined) {
    try {
      music = readFileSync(`${ASSETS}hold.ulaw`);
    } catch {
      music = null;
    }
  }
  return music;
}

/** How long μ-law audio runs, in ms. */
export const lengthMs = (audio: Buffer) => (audio.length / SAMPLE_RATE) * 1000;

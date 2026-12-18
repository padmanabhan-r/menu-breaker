/**
 * Makes the sample call's sound in public/sample: each line in its speaker's voice and the hold music, shaped like a
 * phone line (300–3400 Hz, mono). Run once by hand when a line changes; the files are committed, so the sample needs
 * no key. Needs ELEVENLABS_API_KEY and ffmpeg. Existing files are kept: delete one to make it again.
 *
 *   pnpm tsx --env-file=.env scripts/sample-sound.ts
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAMPLE_LINES } from "../apps/web/src/sample/replay";

const OUT = join(import.meta.dirname, "../apps/web/public/sample");
const KEY = process.env.ELEVENLABS_API_KEY;
if (!KEY) throw new Error("Set ELEVENLABS_API_KEY");

/** The company's phone menu, the assistant, and the person who answers. */
const VOICES = { menu: "BHf91PCMVcVwq6r1ku7L", assistant: "uqRQuLyo4h6AC5pFOkH1", person: "rJ9XoWu8gbUhVKZnKY8X" } as const;
const SPEAKER: Record<keyof typeof SAMPLE_LINES, keyof typeof VOICES> = {
  welcome: "menu",
  billing: "menu",
  queue: "menu",
  patience: "menu",
  dana: "person",
  disclosure: "assistant",
};
const MUSIC_PROMPT =
  "Instrumental telephone hold music for a utility company's customer line: gentle, bright soft-jazz electric piano and light brushed drums, mid tempo, pleasant and a little bland, steady from start to end with no intro or ending so it loops, no vocals.";

const PHONE_SPEECH = "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,highpass=f=300,lowpass=f=3400,loudnorm=I=-18:TP=-2";
const PHONE_MUSIC = "highpass=f=250,lowpass=f=3600,loudnorm=I=-24:TP=-3,afade=t=in:d=0.3";

async function post(url: string, body: unknown): Promise<Buffer> {
  const r = await fetch(url, { method: "POST", headers: { "xi-api-key": KEY!, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer());
}

function shape(raw: Buffer, filter: string, out: string): void {
  const tmp = join(tmpdir(), `mb-${Date.now()}.mp3`);
  writeFileSync(tmp, raw);
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", tmp, "-af", filter, "-ac", "1", "-ar", "44100", "-b:a", "64k", out]);
}

mkdirSync(OUT, { recursive: true });
for (const [name, line] of Object.entries(SAMPLE_LINES) as [keyof typeof SAMPLE_LINES, { text: string }][]) {
  const out = join(OUT, `${name}.mp3`);
  if (existsSync(out)) continue;
  const who = SPEAKER[name];
  const raw = await post(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[who]}?output_format=mp3_44100_128`, {
    text: line.text,
    model_id: "eleven_v4",
    voice_settings: { stability: 0.55, similarity_boost: 0.8, style: who === "menu" ? 0.1 : 0.35 },
  });
  shape(raw, PHONE_SPEECH, out);
  console.log(`made ${name}: update its ms in SAMPLE_LINES to the clip's length`);
}
const music = join(OUT, "hold.mp3");
if (!existsSync(music)) {
  shape(await post("https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128", { prompt: MUSIC_PROMPT, music_length_ms: 30000, force_instrumental: true }), PHONE_MUSIC, music);
  console.log("made hold music");
}

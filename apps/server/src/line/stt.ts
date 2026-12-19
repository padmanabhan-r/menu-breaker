/**
 * ElevenLabs realtime speech-to-text for one call: μ-law 8 kHz straight from Twilio, committed by hand at the end
 * of each utterance. Each commit gives back the text heard, or "" if nothing came in time.
 * https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
 */
import WebSocket from "ws";
import type { Heard } from "./types";

/** What is known about an utterance besides its words, handed back with them. */
export type UtteranceInfo = Omit<Heard, "text">;

const URL_BASE = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
const COMMIT_TIMEOUT_MS = 4000;

export interface Transcriber {
  audio(ulawBase64: string): void;
  commit(info?: UtteranceInfo): void;
  close(): void;
  /** Closes once the transcripts still on their way are in, or after ms at most. */
  closeSoon(ms: number): void;
  /** Resolves once the transcripts still on their way are in, or after ms at most. */
  settled(ms: number): Promise<void>;
}

export function openTranscriber(
  apiKey: string,
  onText: (text: string, info: UtteranceInfo) => void,
  log: (m: string) => void,
  /** A committed stretch of sound had no words in it. */
  onEmpty?: () => void,
): Transcriber {
  const query = new URLSearchParams({
    model_id: process.env.MB_STT_MODEL ?? "scribe_v3_live",
    audio_format: "ulaw_8000",
    commit_strategy: "manual",
    language_code: "en",
    enable_logging: "false",
  });
  let socket: WebSocket | null = null;
  let ready = false;
  let closed = false;
  const queued: string[] = [];
  /** Commits still waiting for their transcript, oldest first. */
  const pending: { timer: ReturnType<typeof setTimeout>; info: UtteranceInfo }[] = [];

  const settle = (text: string) => {
    const p = pending.shift();
    if (p) clearTimeout(p.timer);
    // A transcript that comes back after its wait ran out is still what the line said: pass it on, late.
    if (text) onText(text, p?.info ?? {});
    else if (p) onEmpty?.();
  };

  const connect = () => {
    if (closed) return;
    ready = false;
    const s = new WebSocket(`${URL_BASE}?${query}`, { headers: { "xi-api-key": apiKey } });
    socket = s;
    s.on("message", (data) => {
      let m: { message_type?: string; text?: string; error?: string; warning?: string };
      try {
        m = JSON.parse(String(data));
      } catch {
        return;
      }
      if (m.message_type === "session_started") {
        ready = true;
        for (const q of queued.splice(0)) s.send(q);
      } else if (m.message_type === "committed_transcript") {
        settle((m.text ?? "").trim());
      } else if (m.message_type && /error/i.test(m.message_type)) {
        log(`stt ${m.message_type}: ${m.error ?? ""}`);
      }
    });
    s.on("error", (e) => log(`stt socket error: ${e.message}`));
    s.on("close", () => {
      if (socket === s) socket = null;
      for (const p of pending.splice(0)) clearTimeout(p.timer);
    });
  };

  const write = (msg: object) => {
    const data = JSON.stringify(msg);
    if (!socket) connect();
    if (ready && socket) socket.send(data);
    else queued.push(data);
  };

  return {
    audio(b64) {
      if (!closed) write({ message_type: "input_audio_chunk", audio_base_64: b64, commit: false, sample_rate: 8000 });
    },
    commit(info = {}) {
      if (closed) return;
      const entry = {
        info,
        timer: setTimeout(() => {
          const i = pending.indexOf(entry);
          if (i >= 0) pending.splice(i, 1);
          log("stt: a transcript is late");
        }, COMMIT_TIMEOUT_MS),
      };
      pending.push(entry);
      write({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 8000 });
    },
    close() {
      closed = true;
      queued.length = 0;
      socket?.close();
      socket = null;
    },
    settled(ms: number) {
      const end = Date.now() + ms;
      return new Promise<void>((resolve) => {
        const check = () => (!pending.length || closed || Date.now() >= end ? resolve() : setTimeout(check, 50));
        check();
      });
    },
    closeSoon(ms: number) {
      if (closed) return;
      if (!pending.length) return this.close();
      setTimeout(() => this.close(), ms);
    },
  };
}

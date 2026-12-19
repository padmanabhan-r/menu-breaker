/** A phone line the call engine drives: a real Twilio call, or a simulated company for development and tests. */
import type { AudioTrack, FailDetail } from "@mb/protocol";
import type { PressOptions } from "./keys";

export interface Heard {
  text: string;
  /** The words ran into the length limit while the line was still talking: more is coming. */
  capped?: boolean;
  /** When the line began saying these words (ms since the epoch), on lines that know. */
  startedAt?: number;
  /** Said just before the line ended, transcribed after: kept for the end of the call, never acted on. */
  late?: boolean;
}

export interface LineHandlers {
  answered(): void;
  heard(h: Heard): void;
  /** A stretch of sound came back from speech-to-text with no words: music or tones, not speech. */
  heardNothing?(): void;
  /** The user's own phone (or browser) is now on the call. */
  userConnected(): void;
  ended(reason: "hung_up" | "company_hung_up" | "failed", detail?: FailDetail): void;
}

export interface Line {
  dial(handlers: LineHandlers): Promise<void>;
  /** Sends keys once the company's side goes quiet (see keys.ts), or at once with `now`. */
  pressKeys(keys: string, opts?: PressOptions): Promise<void>;
  say(text: string): Promise<void>;
  /** How long the company's side has been quiet, in ms, on lines that can tell. Hold music is not quiet. */
  quietMs?(): number;
  /** Ring the user in and stop listening once they are connected. */
  connectUser(): Promise<void>;
  hangUp(): Promise<void>;
  /** Live audio of the call while the assistant is on it, for listening in. Lines with no real audio leave it out. */
  listen?(fn: (track: AudioTrack, ulawBase64: string) => void): () => void;
}

/** A phone line the call engine drives: a real Twilio call, or a simulated company for development and tests. */
import type { AudioTrack, FailDetail } from "@mb/protocol";

export interface Heard {
  text: string;
}

export interface LineHandlers {
  answered(): void;
  heard(h: Heard): void;
  /** The user's own phone (or browser) is now on the call. */
  userConnected(): void;
  ended(reason: "hung_up" | "company_hung_up" | "failed", detail?: FailDetail): void;
}

export interface Line {
  dial(handlers: LineHandlers): Promise<void>;
  pressKeys(keys: string): Promise<void>;
  say(text: string): Promise<void>;
  /** Ring the user in and stop listening once they are connected. */
  connectUser(): Promise<void>;
  hangUp(): Promise<void>;
  /** Live audio of the call while the assistant is on it, for listening in. Lines with no real audio leave it out. */
  listen?(fn: (track: AudioTrack, ulawBase64: string) => void): () => void;
}

/**
 * Past calls, kept in this browser only: each finished practice or real call's events and its last screen, so its
 * map, transcript and outcome can be opened again. Nothing is sent anywhere.
 */
import type { CallEvent, CallMoment, ServerMessage } from "@mb/protocol";
import type { CallSource } from "./sample/replay";

export interface PastCall {
  id: string;
  kind: "practice" | "phone";
  company: string;
  goal: string;
  at: number;
  events: CallEvent[];
  screen: { moment: CallMoment; text: string } | null;
}

const KEY = "mb-past-calls";
const KEEP = 20;

export function pastCalls(): PastCall[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as PastCall[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function savePastCall(call: PastCall): void {
  const list = [call, ...pastCalls().filter((c) => c.id !== call.id)].slice(0, KEEP);
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage full or off: the call just isn't kept.
  }
}

export function forgetPastCalls(): void {
  localStorage.removeItem(KEY);
}

/** Opens a past call on the call page, all at once and read only. */
export function pastCallSource(call: PastCall): CallSource {
  return {
    past: true,
    start(onMessage: (m: ServerMessage) => void) {
      for (const event of call.events) onMessage({ kind: "event", event });
      if (call.screen) {
        const screenId = "past";
        onMessage({ kind: "screen_start", screenId, moment: call.screen.moment, at: call.at });
        onMessage({ kind: "screen_chunk", screenId, text: call.screen.text });
        onMessage({ kind: "screen_end", screenId, at: call.at, valid: true });
      }
    },
    act() {},
    stop() {},
  };
}

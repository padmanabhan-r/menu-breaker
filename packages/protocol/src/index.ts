/**
 * What happens on a call, as the server sees it, and what the page receives.
 *
 * The server turns the phone line into CallEvents. For the moments that matter it also asks the model for a
 * screen, written in OpenUI Lang, and streams it to the page as ScreenChunks. The sample call replays the same
 * messages from a recording, so the page cannot tell the two apart.
 */

/** Said once to a voice assistant that asks for the caller's own details the user has not given on the page. */
export const ON_BEHALF = "I'm an automated assistant calling on behalf of a customer. They'll give their details when they join. Could you connect me to an agent, please?";

export interface Company {
  name: string;
  /** E.164, toll-free US or Canada. */
  number: string;
  hours?: string;
}

export interface MenuOption {
  keys: string;
  label: string;
}

export type CallOutcome = "joined" | "missed" | "hung_up" | "failed";
/** Why a call that never reached anyone ended. */
export type FailDetail = "busy" | "no_answer" | "not_placed";

export type CallEventBody =
  | { type: "call_planned"; company: Company; goal: string; department?: string; haveReady?: string[] }
  | { type: "dialling" }
  | { type: "answered" }
  | { type: "line_said"; text: string; speaker: "line" | "assistant" | "person" }
  | { type: "menu_heard"; prompt: string; options: MenuOption[] }
  | { type: "key_pressed"; keys: string; reason: string; by: "assistant" | "user" }
  /**
   * `field` and `answerBySec` mark a voice assistant asking for the caller's own details (name, date of birth, account
   * number): the page asks the user to answer within that many seconds, or the assistant asks for an agent instead.
   */
  | { type: "question_asked"; text: string; kind: "account_number" | "spoken_answer" | "other"; field?: string; answerBySec?: number }
  | { type: "on_hold"; announcement?: string }
  | { type: "hold_update"; waitedSec: number; announcement?: string }
  | { type: "person_detected" }
  | { type: "user_joined" }
  | { type: "call_ended"; outcome: CallOutcome; durationSec: number; detail?: FailDetail }
  | { type: "summary"; text: string; reference?: string; promises: string[] };

export type CallEvent = CallEventBody & { callId: string; seq: number; at: number };

export type CallMoment = "plan" | "menu" | "question" | "hold" | "person" | "ended";

/** Server → page. */
export type ServerMessage =
  | { kind: "event"; event: CallEvent }
  | { kind: "screen_start"; screenId: string; moment: CallMoment; at: number }
  | { kind: "screen_chunk"; screenId: string; text: string }
  | { kind: "screen_end"; screenId: string; at: number; valid: boolean }
  /** Live call audio for a page that asked to listen in: 8 kHz μ-law, base64. Never stored or replayed. */
  | { kind: "audio"; track: AudioTrack; data: string };

/** Whose voice: the company's side of the call, or what the assistant plays into it (speech, key tones). */
export type AudioTrack = "company" | "assistant";

/** Page → server, beside PageAction: turn listening in on or off for this page only. */
export type PageControl = { kind: "listen"; on: boolean };

/** Page → server: what the user tapped on a generated screen. */
export type PageAction =
  | { kind: "press_key"; keys: string }
  /** private: an answer such as a confirmation number, said on the call but never stored or shown to the model. */
  | { kind: "say"; text: string; private?: boolean }
  | { kind: "join" }
  | { kind: "take_over" }
  | { kind: "hang_up" };

export function isTollFreeNanp(e164: string): boolean {
  return /^\+18(00|33|44|55|66|77|88)\d{7}$/.test(e164);
}

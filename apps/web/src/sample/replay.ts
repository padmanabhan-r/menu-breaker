/**
 * Plays the sample call in the browser: the same ServerMessages a live call sends, on timers, with no server and
 * no key. Taps on a screen steer it the way they would steer a real call.
 */
import type { CallEventBody, CallMoment, PageAction, ServerMessage, AudioTrack } from "@mb/protocol";
import { HOLD, MENU_ONE, MENU_TWO, PERSON, PLAN, SUMMARY } from "./screens";

type Step = { wait: number } & ({ event: CallEventBody } | { screen: string; moment: CallMoment });

const COMPANY = { name: "Larkspur Energy", number: "+18005550142", hours: "Mon–Fri, 8am–8pm Eastern" };

const TO_PERSON: Step[] = [
  { wait: 0, event: { type: "call_planned", company: COMPANY, goal: "Double charge on the November bill", department: "Billing" } },
  { wait: 0, screen: PLAN, moment: "plan" },
  { wait: 2200, event: { type: "dialling" } },
  { wait: 2000, event: { type: "answered" } },
  { wait: 900, event: { type: "line_said", speaker: "assistant", text: "Hi, I'm an automated assistant calling for a customer. This call may be transcribed." } },
  { wait: 1800, event: { type: "line_said", speaker: "line", text: "Thank you for calling Larkspur Energy. For billing, press 2. To report an outage, press 3. For anything else, press 0." } },
  { wait: 300, event: { type: "menu_heard", prompt: "For billing, press 2…", options: [{ keys: "2", label: "Billing" }, { keys: "3", label: "Report an outage" }, { keys: "0", label: "Anything else" }] } },
  // A menu's screen says which key was pressed, so it follows the press: the map and the screen never disagree.
  { wait: 1400, event: { type: "key_pressed", keys: "2", reason: "Billing question", by: "assistant" } },
  { wait: 0, screen: MENU_ONE, moment: "menu" },
  { wait: 3400, event: { type: "line_said", speaker: "line", text: "For a refund or a charge you don't recognise, press 1. To make a payment, press 2. To hear your balance, press 3." } },
  { wait: 300, event: { type: "menu_heard", prompt: "For a refund…", options: [{ keys: "1", label: "Refunds" }, { keys: "2", label: "Make a payment" }, { keys: "3", label: "Hear your balance" }] } },
  { wait: 1400, event: { type: "key_pressed", keys: "1", reason: "A double charge is a refund", by: "assistant" } },
  { wait: 0, screen: MENU_TWO, moment: "menu" },
  { wait: 3200, event: { type: "on_hold", announcement: "Your call is important to us. Current wait time is about 15 minutes." } },
  // The sample skips ahead through the hold, so it reports the time the way a long call would have counted it.
  { wait: 0, event: { type: "hold_update", waitedSec: 312 } },
  { wait: 0, screen: HOLD, moment: "hold" },
  { wait: 7000, event: { type: "hold_update", waitedSec: 1320 } },
  { wait: 2500, event: { type: "line_said", speaker: "person", text: "Thanks for holding, this is Dana in refunds, how can I help?" } },
  { wait: 200, event: { type: "person_detected" } },
  { wait: 0, screen: PERSON, moment: "person" },
];

const AFTER_JOIN: Step[] = [
  { wait: 0, event: { type: "user_joined" } },
  { wait: 2500, event: { type: "call_ended", outcome: "joined", durationSec: 1710 } },
  { wait: 300, event: { type: "summary", text: "Refund agreed.", reference: "LK-48213", promises: ["Refund of $86.40 within 5 to 7 business days"] } },
  { wait: 0, screen: SUMMARY, moment: "ended" },
];

/** How the page's connection to a live call is doing. The sample is always "live". */
export type Connection = "live" | "reconnecting" | "lost";

export interface CallSource {
  /** onMessage may be sent { kind: "reset" } before a reconnection replays the call from the start. */
  start(onMessage: (m: ServerMessage | { kind: "reset" }) => void, onConnection?: (c: Connection) => void): void;
  act(action: PageAction): void;
  /** Real call audio for listening in, when the call has any. The sample and the practice line leave it out. */
  listen?(sink: ((track: AudioTrack, data: string) => void) | null): void;
  stop(): void;
}

export function sampleCall(): CallSource {
  const callId = "sample";
  let seq = 0;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let emit: (m: ServerMessage) => void = () => {};
  let screenCount = 0;
  let clock = 0;

  const streamScreen = (text: string, moment: CallMoment, startAt: number) => {
    const screenId = `s${++screenCount}`;
    const chunks = text.match(/[\s\S]{1,14}/g) ?? [];
    timers.push(setTimeout(() => emit({ kind: "screen_start", screenId, moment, at: Date.now() }), startAt));
    chunks.forEach((chunk, i) =>
      timers.push(setTimeout(() => emit({ kind: "screen_chunk", screenId, text: chunk }), startAt + 20 + i * 18)),
    );
    const end = startAt + 40 + chunks.length * 18;
    timers.push(setTimeout(() => emit({ kind: "screen_end", screenId, at: Date.now(), valid: true }), end));
    return end;
  };

  const play = (steps: Step[]) => {
    clock = 0;
    for (const step of steps) {
      clock += step.wait;
      if ("event" in step) {
        const body = step.event;
        const at = clock;
        timers.push(setTimeout(() => emit({ kind: "event", event: { ...body, callId, seq: ++seq, at: Date.now() } }), at));
      } else {
        streamScreen(step.screen, step.moment, clock);
      }
    }
  };

  return {
    start(onMessage) {
      emit = onMessage;
      play(TO_PERSON);
    },
    act(action) {
      if (action.kind === "join") {
        timers.forEach(clearTimeout);
        timers = [];
        play(AFTER_JOIN);
      } else if (action.kind === "hang_up") {
        timers.forEach(clearTimeout);
        timers = [];
        play([
          { wait: 0, event: { type: "call_ended", outcome: "hung_up", durationSec: 0 } },
        ]);
      }
    },
    stop() {
      timers.forEach(clearTimeout);
      timers = [];
    },
  };
}

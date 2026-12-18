/**
 * One call: drives the line, reads what it says, presses keys, and asks for a screen at each moment that matters.
 * Every message is kept, so a page that connects late (or reconnects) gets the whole call so far.
 */
import type { ModelConfig } from "@mb/model";
import type { CallEvent, CallEventBody, CallMoment, Company, FailDetail, MenuOption, PageAction, ServerMessage } from "@mb/protocol";

const FAIL_TEXT: Record<FailDetail, string> = {
  busy: "the company's line was busy",
  no_answer: "the company's line did not answer",
  not_placed: "the call could not be placed",
};
import { readLine, summarise, type Reading } from "./brain";
import { generateScreen } from "./screens";
import type { Heard, Line } from "./line/types";

/** Said to the person who answers, never over a recording: an automated voice system would take it as the caller's answer. */
export const DISCLOSURE = "Hi, thanks for waiting. I'm an automated assistant calling for a customer. One moment please, I'm connecting them now.";
/** Outside a hold queue, a person is only believed from a whole sentence of at least this many words. */
const MIN_PERSON_WORDS = 5;
const MAX_PRESSES = 12;
/** The line says it did not get the key, or did not take it. */
const MISSED = /\b(did not|didn't|did n't) (receive|get|hear|catch|understand)\b|\binvalid\b|\bnot a valid\b|\btry again\b|\bno (response|input|selection)\b/i;

type Phase = "planned" | "dialling" | "menus" | "hold" | "person" | "joined" | "ended";

export interface SessionOptions {
  id: string;
  company: Company;
  goal: string;
  line: Line;
  /** What is known about this company's line, as advice for the reader. */
  hint?: string;
  model: ModelConfig;
  log?: (msg: string) => void;
}

export class CallSession {
  readonly id: string;
  private readonly messages: ServerMessage[] = [];
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  private readonly events: CallEvent[] = [];
  private phase: Phase = "planned";
  private pressed: string[] = [];
  /** The latest menu's options, so a later line can be read against them ("for any other queries, press 6"). */
  private lastMenu: MenuOption[] = [];
  /** What the line last asked for, so an answer is keyed in the way it asked. */
  private lastQuestion = "";
  /** The last thing the line said, for the end of the call. */
  private lastLine = "";
  /** The key pressed last, and whether it was already pressed a second time because the line missed it. */
  private lastKey: { keys: string; retried: boolean } | null = null;
  /** When the last key went in: words the line began before then belong to the menu it answered. */
  private lastKeyAt = 0;
  /** The line said it missed or refused a key, and no key has gone in since. */
  private lineMissed = false;
  /** The last words heard were cut off by length, so the next ones carry on from them. */
  private lastCapped = false;
  private seq = 0;
  private screens = 0;
  private reading: Promise<void> = Promise.resolve();
  private holdStartedAt = 0;
  private startedAt = 0;
  private joinedAt = 0;
  private readonly log: (msg: string) => void;

  constructor(private readonly o: SessionOptions) {
    this.id = o.id;
    this.log = o.log ?? (() => {});
    // Fallbacks are logged against this call.
    this.o = { ...o, model: { ...o.model, log: this.log } };
  }

  subscribe(fn: (m: ServerMessage) => void): () => void {
    for (const m of this.messages) fn(m);
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get history(): readonly ServerMessage[] {
    return this.messages;
  }

  get done(): boolean {
    return this.phase === "ended";
  }

  private send(m: ServerMessage) {
    this.messages.push(m);
    for (const fn of this.listeners) fn(m);
  }

  private emit(body: CallEventBody) {
    const event = { ...body, callId: this.id, seq: ++this.seq, at: Date.now() } as CallEvent;
    this.events.push(event);
    this.send({ kind: "event", event });
  }

  /** Draws the screen for a moment. Screens never cancel each other: each moment's screen finishes, the newest on top. */
  private screen(moment: CallMoment, note?: string): Promise<void> {
    const screenId = `${this.id}-s${++this.screens}`;
    this.send({ kind: "screen_start", screenId, moment, at: Date.now() });
    return generateScreen(
      this.o.model,
      { goal: this.o.goal, companyName: this.o.company.name, events: [...this.events], moment, note },
      (text) => this.send({ kind: "screen_chunk", screenId, text }),
    )
      .then((r) => {
        this.log(`screen ${moment} valid=${r.valid} first=${Math.round(r.firstChunkMs)}ms total=${Math.round(r.totalMs)}ms`);
        this.send({ kind: "screen_end", screenId, at: Date.now(), valid: r.valid });
      })
      .catch((err: unknown) => {
        this.log(`screen ${moment} failed: ${String(err)}`);
        this.send({ kind: "screen_end", screenId, at: Date.now(), valid: false });
      });
  }

  async start(): Promise<void> {
    this.startedAt = Date.now();
    this.emit({ type: "call_planned", company: this.o.company, goal: this.o.goal });
    void this.screen("plan", "The call is about to be placed: show who we are calling, about what, and what to have ready.");
    this.phase = "dialling";
    this.emit({ type: "dialling" });
    await this.o.line.dial({
      answered: () => {
        this.emit({ type: "answered" });
        this.phase = "menus";
      },
      heard: (h) => {
        // Listening stops for good once the user is on the call.
        if (this.phase === "joined" || this.phase === "ended") return;
        this.reading = this.reading.then(() => this.onHeard(h)).catch((e) => this.log(`read failed: ${String(e)}`));
      },
      userConnected: () => {
        if (this.phase === "ended") return;
        this.phase = "joined";
        this.joinedAt = this.joinedAt || Date.now();
        this.emit({ type: "user_joined" });
      },
      ended: (reason, detail) => void this.finish(reason, detail),
    });
  }

  /** Sends keys and remembers when they went in. */
  private async press(keys: string, now = false): Promise<void> {
    await this.o.line.pressKeys(keys, { now });
    this.lastKeyAt = Date.now();
    this.lineMissed = false;
    // Words begun before this key are caught by lastKeyAt; anything after it is new.
    this.lastCapped = false;
  }

  private async onHeard(h: Heard): Promise<void> {
    if (this.phase === "joined" || this.phase === "ended" || this.phase === "person") return;
    const text = h.text;
    // Words the line began before our last key went in are the rest of the menu that key answered.
    const before = h.startedAt !== undefined && h.startedAt < this.lastKeyAt;
    const carriesOn = before || this.lastCapped;
    this.lastCapped = Boolean(h.capped);
    if (!before && MISSED.test(text)) this.lineMissed = true;
    let reading: Reading = await readLine(this.o.model, {
      goal: this.o.goal,
      companyName: this.o.company.name,
      heard: text,
      pressedSoFar: this.pressed,
      lastMenu: this.lastMenu,
      lastKey: this.lastKey?.keys,
      cutOff: h.capped,
      hint: this.o.hint,
    });
    if ((this.phase as Phase) === "joined" || (this.phase as Phase) === "ended") return;
    // Ringing the user on a mistake costs them a call, so outside hold a person needs a whole sentence.
    if (reading.kind === "person" && this.phase !== "hold") {
      const words = text.split(/\s+/).filter(Boolean).length;
      if (words < MIN_PERSON_WORDS || /[-–—]$/.test(text.trim()) || /virtual|automated|assistant/i.test(text)) {
        reading = { kind: "other", why: "Not sure yet that a person answered" };
      }
    }
    this.log(`heard (${reading.kind}${reading.kind === "menu" ? ` press ${reading.press}` : reading.kind === "voice" ? ` say "${reading.say}"` : ""}${h.capped ? ", cut off" : ""}${before ? ", said before our key" : ""}): ${text.slice(0, 160)}`);
    this.emit({ type: "line_said", speaker: reading.kind === "person" ? "person" : "line", text });
    this.lastLine = text;
    switch (reading.kind) {
      case "menu": {
        if (reading.options.length) this.lastMenu = carriesOn ? addOptions(this.lastMenu, reading.options) : reading.options;
        this.emit({ type: "menu_heard", prompt: reading.prompt || text, options: reading.options });
        const choice = this.choose(reading.press, reading.why, before);
        if (choice.keys) {
          // The key waits for the line to go quiet: many menus ignore keys pressed while they talk.
          await this.press(choice.keys);
          if ((this.phase as Phase) === "ended" || (this.phase as Phase) === "joined") return;
          this.lastKey = { keys: choice.keys, retried: choice.retry };
          this.pressed.push(choice.keys);
          this.emit({ type: "key_pressed", keys: choice.keys, reason: choice.reason, by: "assistant" });
        }
        void this.screen("menu", choice.keys ? `The assistant pressed ${choice.keys}.` : choice.reason);
        break;
      }
      case "voice": {
        if (!reading.say || this.pressed.length >= MAX_PRESSES) break;
        // A voice menu: no keys to list, the answer is spoken.
        this.emit({ type: "menu_heard", prompt: reading.prompt || text, options: [] });
        await this.o.line.say(reading.say);
        this.pressed.push(`"${reading.say}"`);
        this.emit({ type: "line_said", speaker: "assistant", text: reading.say });
        void this.screen("menu", `An automated assistant asked what the call is about; the assistant said "${reading.say}".`);
        break;
      }
      case "hold": {
        if (this.phase !== "hold") {
          this.phase = "hold";
          this.holdStartedAt = Date.now();
          this.emit({ type: "on_hold", announcement: reading.announcement ?? undefined });
          void this.screen("hold", "Just placed on hold.");
        } else {
          this.emit({
            type: "hold_update",
            waitedSec: Math.round((Date.now() - this.holdStartedAt) / 1000),
            announcement: reading.announcement ?? undefined,
          });
        }
        break;
      }
      case "question": {
        this.lastQuestion = reading.question || text;
        this.emit({ type: "question_asked", text: reading.question, kind: reading.answerKind });
        void this.screen("question", "The line asked something only the user can answer.");
        break;
      }
      case "person": {
        this.phase = "person";
        this.joinedAt = this.joinedAt || Date.now();
        // The line says DISCLOSURE as it rings the user in, before anything else happens on the call.
        this.emit({ type: "line_said", speaker: "assistant", text: DISCLOSURE });
        this.emit({ type: "person_detected" });
        void this.screen("person", "A person answered. The user should join now.");
        void this.o.line.connectUser();
        break;
      }
      case "other":
        break;
    }
  }

  /**
   * Whether to press the key the reader chose. A menu the line says it missed gets the same key once more, never
   * twice; words said before our last key went in get no new key.
   */
  private choose(press: string | null, why: string, before: boolean): { keys: string | null; reason: string; retry: boolean } {
    const none = (reason: string) => ({ keys: null, reason, retry: false });
    if (!press) return none("Nothing fits; let the user choose.");
    if (this.pressed.length >= MAX_PRESSES) return none("Enough keys pressed; let the user choose.");
    if (before) return none("The line was finishing the menu the last key answered; no new key.");
    if (this.lineMissed && this.lastKey?.keys === press) {
      if (this.lastKey.retried) return none(`The line did not take ${press} twice; let the user choose.`);
      return { keys: press, reason: "The line missed it; pressed again", retry: true };
    }
    return { keys: press, reason: why, retry: false };
  }

  async act(action: PageAction): Promise<void> {
    if (this.phase === "ended") return;
    switch (action.kind) {
      case "press_key":
        if (!/^[0-9*#]{1,6}$/.test(action.keys) || this.pressed.length >= MAX_PRESSES) return;
        // The user chose the moment, so the key goes at once.
        await this.press(action.keys, true);
        this.lastKey = { keys: action.keys, retried: false };
        this.pressed.push(action.keys);
        this.emit({ type: "key_pressed", keys: action.keys, reason: "You chose it", by: "user" });
        return;
      case "say": {
        const text = action.text.trim().slice(0, 200);
        if (!text) return;
        const digits = text.replace(/[\s-]+/g, "");
        if (action.private && /^[0-9*#]{2,30}$/.test(digits)) {
          // A number is keyed in as tones, the way the line asked for it, with the # it asked to end on.
          const hash = /hash|pound|#/i.test(this.lastQuestion) && !digits.endsWith("#") ? "#" : "";
          // Keyed in once the line has finished asking.
          await this.press(digits + hash);
          this.emit({ type: "line_said", speaker: "assistant", text: "(your answer, keyed in)" });
        } else if (action.private) {
          // Codes are read one character at a time, and only the fact that an answer was given is kept.
          await this.o.line.say(text.replace(/\s+/g, "").split("").join(", "));
          this.emit({ type: "line_said", speaker: "assistant", text: "(your answer)" });
        } else {
          await this.o.line.say(text);
          this.emit({ type: "line_said", speaker: "assistant", text });
        }
        return;
      }
      case "join":
      case "take_over":
        await this.o.line.connectUser();
        return;
      case "hang_up":
        await this.o.line.hangUp();
        return;
    }
  }

  private async finish(reason: "hung_up" | "company_hung_up" | "failed", detail?: FailDetail): Promise<void> {
    if (this.phase === "ended") return;
    const joined = this.phase === "joined";
    const wasPerson = this.phase === "person";
    this.phase = "ended";
    await this.reading.catch(() => {});
    const outcome = joined ? "joined" : reason === "failed" ? "failed" : reason === "hung_up" ? "hung_up" : "missed";
    this.emit({
      type: "call_ended",
      outcome,
      durationSec: Math.round((Date.now() - this.startedAt) / 1000),
      ...(outcome === "failed" ? { detail: detail ?? "not_placed" } : {}),
    });
    const transcript = this.events
      .flatMap((e) => (e.type === "line_said" ? [`${e.speaker}: ${e.text}`] : e.type === "key_pressed" ? [`(pressed ${e.keys})`] : []))
      .join("\n");
    // The summary runs beside the ended screen, so the user is not kept waiting for it.
    void summarise(this.o.model, { goal: this.o.goal, companyName: this.o.company.name, transcript })
      .then((s) => this.emit({ type: "summary", text: s.text, reference: s.reference, promises: s.promises }))
      .catch((e) => this.log(`summary failed: ${String(e)}`));
    const holdSec = this.holdStartedAt ? Math.round(((this.joinedAt || Date.now()) - this.holdStartedAt) / 1000) : 0;
    const facts = [
      this.pressed.length ? `keys and answers given: ${this.pressed.join(", ")}` : "no keys pressed",
      holdSec ? `time on hold: ${Math.floor(holdSec / 60)}:${String(holdSec % 60).padStart(2, "0")}` : "never on hold",
      `call length: ${Math.floor((Date.now() - this.startedAt) / 60000)}:${String(Math.floor(((Date.now() - this.startedAt) / 1000) % 60)).padStart(2, "0")}`,
      `outcome: ${
        outcome === "failed"
          ? FAIL_TEXT[detail ?? "not_placed"]
          : outcome === "joined"
            ? "the user joined the call"
            : outcome === "hung_up"
              ? "the user ended the call"
              : wasPerson
                ? "a person answered, but nobody joined in time"
                : `${this.o.company.name}'s line hung up before a person answered${this.lastLine ? `; the last thing it said: "${this.lastLine.slice(0, 200)}"` : ""}`
      }`,
    ].join("; ");
    await this.screen(
      "ended",
      `The call is over. Use exactly these facts, never others: ${facts}. Listening stopped when the user was rung in, so nothing said after that is known: never say what was agreed then.`,
    );
  }
}

/** A menu heard in parts: the options so far plus new ones, each key once. */
function addOptions(known: MenuOption[], more: MenuOption[]): MenuOption[] {
  return [...known, ...more.filter((o) => !known.some((k) => k.keys === o.keys))];
}

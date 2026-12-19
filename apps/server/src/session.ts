/**
 * One call: drives the line, reads what it says, presses keys, and asks for a screen at each moment that matters.
 * Every message is kept, so a page that connects late (or reconnects) gets the whole call so far.
 */
import type { ModelConfig } from "@mb/model";
import { ON_BEHALF, type CallEvent, type CallEventBody, type CallMoment, type Company, type FailDetail, type MenuOption, type PageAction, type ServerMessage } from "@mb/protocol";

const FAIL_TEXT: Record<FailDetail, string> = {
  busy: "the company's line was busy",
  no_answer: "the company's line did not answer",
  not_placed: "the call could not be placed",
};
import { readLine, summarise, type Reading } from "./brain";
import { generateScreen } from "./screens";
import type { Heard, Line } from "./line/types";
import { LANGUAGE_GAP_MS, untilQuiet } from "./line/keys";

/** Said to the person who answers, never over a recording: an automated voice system would take it as the caller's answer. */
export const DISCLOSURE = "Hi, thanks for waiting. I'm an automated assistant calling for a customer. One moment please, I'm connecting them now.";
/** Said instead on test runs, which never ring the user: who is calling, an apology, and the call ends. */
export const ENDING_NOTICE = "Hi, I'm an automated assistant calling for a customer. I'm sorry, I have to end this call now. Goodbye.";
export { ON_BEHALF };
/** The answer when a line asks whether it is talking to a bot. */
export const BOT_ANSWER = "I'm an automated assistant calling for a customer.";
/** Outside a hold queue, a person is only believed from a whole sentence of at least this many words. */
const MIN_PERSON_WORDS = 5;
const MAX_PRESSES = 20;
/** A short answer may be given this many times in a call; a longer sentence once. */
const SHORT_ANSWER_WORDS = 3;
const SHORT_ANSWER_TIMES = 3;
/** Words kept from what the line said since the last key or spoken phrase. */
const HEARD_SINCE_CHARS = 1200;

/** How long the call engine waits for things on the line, in ms. Tests shorten them. */
export const WAITS = {
  /** A menu that got no key, then this much quiet: the line is waiting for one. */
  keyQuiet: 1500,
  /** Asked for a number the user has not given on the page: 0 goes in after this. */
  number: 5000,
  /** No words this long after a key or a phrase, with sound still on the line: that is hold music. */
  music: 20000,
  /** Sound this recent counts as the line making noise. */
  sound: 3000,
  /** Hold music plays nearly all the time: at least this share of the wait must be sound, not a quiet line's odd noise. */
  musicShare: 0.6,
  /** A voice assistant asked for the caller's own details: the user has this long to answer on the page. */
  identity: 7000,
  /** Speech waits for the line to be quiet this long, and goes anyway after the longest wait. */
  speakGap: 700,
  speakMax: 6000,
};

/** The line says it did not get the key, or did not take it. */
const MISSED = /\b(did not|didn't|did n't) (receive|get|hear|catch|understand)\b|\binvalid\b|\bnot a valid\b|\btry again\b|\bno (response|input|selection)\b|\bplease (provide|make|enter) (a |your )?(response|selection|choice)\b/i;
/** The line asks the caller to enter or say a number: a new question, even after "we did not receive any response". */
const ASKS_NUMBER = /\b(enter|say|key in|type|provide|tell us)\b[^.?!]{0,40}\b(number|ticket|code|digits|pin|account|reference|confirmation)\b/i;
/** The line calls itself a bot. */
const BOT_LINE = /\b(virtual|automated|digital|ai)\s+(assistant|agent)\b/i;
/** The line moves the call towards people: after this, a name is a person's. */
const TRANSFER = /\b(transferr?ing|connecting) (you|your call)\b|\b(transfer|connect) you to\b|\bnext available (agent|representative|associate|advisor|specialist|executive)\b|\b(estimated )?wait time\b/i;
/** Recordings a hold queue plays over and over. */
const RECORDING = /your call is important|please continue to hold|calls? (may|will) be (recorded|monitored)|all (of )?our (agents|representatives|associates|advisors|executives)\b[^.]*\bbusy|thank you for your patience|please stay on the line|next available (agent|representative|associate|advisor|specialist|executive)/i;
/** A voice assistant busy with the caller's request, not putting them in the queue. */
const WORKING = /\b(let me (check|look|see|get|find|pull)|while I (get|check|look|pull|find|sort)|hold on while I|one moment while I)\b/i;
/** "My name is Nidhi", "this is James": someone giving their own name. */
const OWN_NAME = /\b(?:[Mm]y name is|[Tt]his is|[Yy]ou'?re speaking (?:with|to))\s+([A-Z][a-z]+)\b/;
const NOT_NAMES = /^(The|A|An|Your|Our|It|Not|Just|Only|To|For|Welcome|Customer|Flight|Air)$/;
/** "To continue in English, press 1". */
const ENGLISH_KEY = /\benglish\b[^.!?]{0,30}?\bpress\s+([0-9]|zero|one|two|three|four|five|six|seven|eight|nine)\b/i;
const DIGIT_WORDS: Record<string, string> = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
/** An option for another language, or an optional extra that only ends or lengthens the call. */
const OTHER_LANGUAGE = /espa[nñ]ol|spanish|oprima|appuyez|\bpara\b|fran[cç]ais|french|marque/i;
/** "If you need a minute to look it up, press star": a pause that brings the same question back. */
const PAUSE_OPTION = /\bneed (a |some |more )?(minute|moment|time)\b|\bwhen you'?re ready\b|\btime to find\b|\bmore time\b/i;
/** The key a pause offer names: "If you need more time, press star". */
const PAUSE_KEY = /(?:need (?:a |some |more )?(?:minute|moment|time)|when you'?re ready|time to find|more time)[^.!?]{0,60}?\bpress (star|pound|hash|zero|one|two|three|four|five|six|seven|eight|nine|[0-9*#])\b/gi;
const KEY_WORDS: Record<string, string> = { star: "*", pound: "#", hash: "#" };
const OPTIONAL_EXTRA = /survey|call ?back|text message|receive a text|\bsms\b|send you a (text|link)/i;
const BOT_QUESTION = /\b(am i|are you)\s+(talking|speaking) (to|with) (a |an )?(bot|robot|machine|computer|real person|human|automated)|\bare you (a |an )?(bot|robot|real person|human|machine|automated)\b/i;
/** "To continue without a membership, please say continue": a way past a number that is spoken, not keyed. */
const SPOKEN_WAY_ROUND = /\bsay\s+["“']?(continue|skip|next|none|other|agent|representative|operator)["”']?(?=[\s.,!?]|$)/i;
const ASKS_FOR_PERSON = /\b(agent|representative|a person|a human|someone|operator|customer (service|care))\b/i;
/** Never said for the caller unless they typed it on the page. */
/** A voice assistant asking for the caller's own details, and what the page calls each one. */
const IDENTITY_FIELDS: [RegExp, string][] = [
  [/\b(first and last name|full name|last name|first name|your name|the name on)\b/i, "name"],
  [/\b(date of birth|birth ?date|birthday|when were you born)\b/i, "date of birth"],
  [/\b(last (four|4)( digits)?|card number)\b/i, "card's last four digits"],
  [/\b(confirmation (number|code)|record locator|reservation (number|code)|booking (number|reference|code)|ticket number)\b/i, "confirmation number"],
  [/\b(account|membership|member|loyalty|mileage plan|rewards|frequent flyer)( plan)? (number|id)\b/i, "account number"],
  [/\b(phone|telephone|mobile|cell) number\b/i, "phone number"],
  [/\b(e-?mail)( address)?\b/i, "email"],
  [/\b(home |mailing |billing |street )?address\b|\b(zip|postal) code\b/i, "address"],
];
/** Asking, not telling: "Could I get your name?", "Please say your date of birth". */
const ASKING = /\?|\b(could|can|may) (i|you|we) (get|have|please|tell|give|confirm)|\b(please )?(say|tell me|give me|provide|confirm|spell|enter)\b|\bwhat(?:'s| is) (your|the)\b/i;
/** A short answer that goes round a question for details: never a detail itself. */
const WAY_ROUND_SAY = /^(i don'?t have (it|one|that|them)|i don'?t know( it)?|i'?m not sure|skip|agent|an agent|representative|a representative|operator|continue|none|no|no, thank you|more options|something else|yes)\.?$/i;
/** The line's own offer of a way round a details question: "if you don't have it, say skip". */
const IDENTITY_WAY_ROUND = /\b(?:say|saying|just say)\s+["“']?(i don'?t have (?:it|one|that|them)|i don'?t know|skip|agent|representative|operator|continue|none|more options|something else)\b/i;
const IDENTITY_WAY_ROUND_BARE = /\b(i don'?t have (?:it|one|that|them)|skip)\b/i;

/** The detail a voice assistant is asking the caller for, if it is asking for one. */
export function identityField(text: string): string | null {
  if (!ASKING.test(text)) return null;
  for (const [re, field] of IDENTITY_FIELDS) if (re.test(text)) return field;
  return null;
}

const PRIVATE_WORDS = /\b(card|date of birth|birthday|pin|password|cvv|security code|social security|expir\w*|payment details)\b/i;

const WAITING_FOR_KEY =
  'The line is waiting for a key now and will hang up soon: "press" must not be null. Choose the closest option — "any other queries", "general inquiries", an agent, the option nearest the goal even if imperfect — or 0.';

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
  waits?: Partial<typeof WAITS>;
  /** Test runs: a person who answers hears ENDING_NOTICE and the call ends, nobody is rung. */
  endOnPerson?: boolean;
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const digitsIn = (t: string) => (t.match(/[0-9]/g) ?? []).length;

export class CallSession {
  readonly id: string;
  private readonly messages: ServerMessage[] = [];
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  private readonly events: CallEvent[] = [];
  private readonly waits: typeof WAITS;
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
  /** Every piece the line said since the last key or spoken phrase: a read that fails loses none of them. */
  private heardSince: string[] = [];
  /** Words heard and not yet read. A read that is running is never queued behind: the next read takes them all. */
  private pending: Heard[] = [];
  private nextNote: string | undefined;
  private busy = false;
  /** After a read: re-read once the line is quiet ("reread" after a failed read, "nudge" after a menu with no key). */
  private awaiting: "reread" | "nudge" | null = null;
  private nudged = false;
  private rereads = 0;
  /** The line called itself an automated assistant, and no transfer has been heard since. */
  private botLine = false;
  /** Everything the line said on this call, to know a recording when it comes round again. */
  private heardTexts: string[] = [];
  /** Sentences said to the line, and how often a person was asked for. */
  private said: string[] = [];
  private personAsks = 0;
  private lastSaidAskedForPerson = false;
  /** Words the line began while the assistant was speaking are a reaction to half a sentence: not read. */
  private speakingFrom = 0;
  private speakingUntil = 0;
  private english = false;
  /** The line asked for a number the user has not given: when, and whether 0 went in for it. */
  private numberAskedAt = 0;
  private zeroForNumber = false;
  /** The line called a 0 it never offered "not a valid entry": no more unoffered 0s on this call. */
  private zeroRefused = false;
  /** A voice assistant asked for the caller's own details: when, and which detail. */
  private identityAskedAt = 0;
  private identityField = "";
  /** The wait for the user ran out once: the assistant said ON_BEHALF, or tried to and was over the agent-ask limit. */
  private onBehalfTried = false;
  private lastActionAt = 0;
  private lastWordsAt = 0;
  /** A menu was heard since the last key or phrase: a quiet wait after it is the menu waiting for a key, not hold. */
  private menuSinceAction = false;
  /** Since the last action or words: stretches of sound the transcriber found no words in (music, not a long menu). */
  private wordlessSound = 0;
  /** Since the last action or words: ticks counted, and how many of them had sound on the line. */
  private soundTicks = { all: 0, loud: 0 };
  private ticker: ReturnType<typeof setInterval> | null = null;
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
    this.waits = { ...WAITS, ...o.waits };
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

  private get listening(): boolean {
    return this.phase === "menus" || this.phase === "hold";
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
        this.ticker ??= setInterval(() => this.tick(), 100);
      },
      heard: (h) => {
        // Listening stops for good once the user is on the call.
        if (this.phase === "joined" || this.phase === "ended") return;
        // The line's last words, transcribed after it hung up: kept for the end of the call, not read.
        if (h.late) {
          if (this.phase === "menus" || this.phase === "hold") {
            this.lastLine = h.text;
            this.emit({ type: "line_said", speaker: "line", text: h.text });
          }
          return;
        }
        if (h.startedAt !== undefined && h.startedAt >= this.speakingFrom && h.startedAt < this.speakingUntil) {
          this.log(`not read (began while we were speaking): ${h.text.slice(0, 120)}`);
          return;
        }
        this.lastWordsAt = Date.now();
        this.soundTicks = { all: 0, loud: 0 };
        this.wordlessSound = 0;
        this.awaiting = null;
        this.pending.push(h);
        this.pump();
      },
      heardNothing: () => {
        if (this.listening) this.wordlessSound++;
      },
      userConnected: () => {
        if (this.phase === "ended") return;
        this.phase = "joined";
        this.joinedAt = this.joinedAt || Date.now();
        this.stopTicker();
        this.emit({ type: "user_joined" });
      },
      ended: (reason, detail) => void this.finish(reason, detail),
    });
  }

  private stopTicker() {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  /** Reads what is waiting, one read at a time. Words that arrive during a read are all read together next. */
  private pump(): void {
    if (this.busy) return;
    this.busy = true;
    this.reading = (async () => {
      while ((this.pending.length || this.nextNote) && this.listening) {
        const batch = this.pending.splice(0);
        const note = this.nextNote;
        this.nextNote = undefined;
        await this.onHeard(batch, note).catch((e) => this.log(`read failed: ${String(e)}`));
      }
      this.pending = [];
      this.busy = false;
    })();
  }

  /** How long the line has been quiet: from the line itself when it can tell, else since words last came in. */
  private quietMs(): number {
    return this.o.line.quietMs?.() ?? Date.now() - this.lastWordsAt;
  }

  /** Every 100 ms: things that happen because nothing was said. */
  private tick(): void {
    if (!this.listening) return;
    if (this.phase === "menus" && this.lastActionAt) {
      this.soundTicks.all++;
      if (this.quietMs() < 300) this.soundTicks.loud++;
    }
    if (this.busy || this.pending.length) return;
    const now = Date.now();
    // A menu that got no key, or a read that failed, and the line has gone quiet: it is waiting for a key.
    if (this.awaiting && this.quietMs() >= this.waits.keyQuiet) {
      const nudge = this.awaiting === "nudge";
      this.awaiting = null;
      if (nudge) this.nudged = true;
      else this.rereads++;
      this.log(nudge ? "the line went quiet with no key: reading again" : "reading again after a failed read");
      this.nextNote = nudge ? WAITING_FOR_KEY : "The line has gone quiet since these words.";
      this.pump();
      return;
    }
    // A voice assistant asked for the caller's details and the user has not answered: say who is calling, ask for an agent.
    if (this.identityAskedAt && now - this.identityAskedAt >= this.waits.identity) {
      this.identityAskedAt = 0;
      this.onBehalfTried = true;
      void this.speak(ON_BEHALF, `no ${this.identityField} given on the page`);
      return;
    }
    // Asked for a number the user has not given: most lines take 0 as a request for a person.
    if (this.numberAskedAt && now - this.numberAskedAt >= this.waits.number && !this.zeroForNumber && !this.zeroRefused && this.phase === "menus") {
      this.numberAskedAt = 0;
      this.zeroForNumber = true;
      void this.pressKey("0", "No number to give; 0 usually reaches a person");
      return;
    }
    // Sound but no words for a long while after an action: music, the hold queue.
    if (
      this.phase === "menus" &&
      this.lastActionAt &&
      !this.menuSinceAction &&
      // A long menu is sound with no words until it ends; music is sound the transcriber found no words in.
      this.wordlessSound > 0 &&
      now - Math.max(this.lastActionAt, this.lastWordsAt) >= this.waits.music &&
      this.quietMs() < this.waits.sound &&
      this.soundTicks.loud >= this.soundTicks.all * this.waits.musicShare
    ) {
      this.log("music with no words: on hold");
      this.startHold(undefined);
    }
  }

  /** Sends keys and remembers when they went in. */
  private async press(keys: string, now = false, gapMs?: number): Promise<void> {
    await this.o.line.pressKeys(keys, { now, gapMs });
    this.lastKeyAt = Date.now();
    this.lineMissed = false;
    // Words begun before this key are caught by lastKeyAt; anything after it is new.
    this.lastCapped = false;
    this.acted();
  }

  /** A key or a phrase went in: what was heard so far has been answered. */
  private acted() {
    this.lastActionAt = Date.now();
    this.soundTicks = { all: 0, loud: 0 };
    this.wordlessSound = 0;
    this.menuSinceAction = false;
    this.heardSince = [];
    this.awaiting = null;
    this.nudged = false;
    this.rereads = 0;
    this.numberAskedAt = 0;
    this.identityAskedAt = 0;
  }

  /** A key the assistant chose, with its reason on the page. */
  private async pressKey(keys: string, reason: string, retry = false, gapMs?: number): Promise<void> {
    // The key waits for the line to go quiet: many menus ignore keys pressed while they talk.
    await this.press(keys, false, gapMs);
    if (!this.listening) return;
    this.lastKey = { keys, retried: retry };
    this.pressed.push(keys);
    this.emit({ type: "key_pressed", keys, reason, by: "assistant" });
  }

  /**
   * Says a sentence to a voice assistant, once the line is quiet. Never the same sentence twice, a person asked for at
   * most twice and never twice in a row, and never digits or private details the user did not type.
   */
  /** Why the last sentence was not said, if it was not. */
  private lastRefusal = "";

  private async speak(text: string, why = ""): Promise<boolean> {
    const times = this.said.filter((t) => norm(t) === norm(text)).length;
    // "Yes", "No, thank you", "Continue" answer questions that come round again (a callback offer on hold); a longer
    // sentence said twice is a loop.
    const short = text.split(/\s+/).length <= SHORT_ANSWER_WORDS;
    const asksForPerson = ASKS_FOR_PERSON.test(text);
    const refuse =
      this.pressed.length >= MAX_PRESSES
        ? "enough said"
        : text !== BOT_ANSWER && times >= (short ? SHORT_ANSWER_TIMES : 1)
          ? "already said"
          : asksForPerson && (this.personAsks >= 2 || (this.lastSaidAskedForPerson && text !== ON_BEHALF))
            ? "asked for a person enough"
            : digitsIn(text) >= 4 || PRIVATE_WORDS.test(text)
              ? "private details"
              : "";
    this.lastRefusal = refuse;
    if (refuse) {
      this.log(`not said (${refuse}): ${text}`);
      return false;
    }
    const line = this.o.line;
    if (line.quietMs) await untilQuiet(() => line.quietMs!(), () => !this.listening, this.waits.speakGap, this.waits.speakMax);
    if (!this.listening) return false;
    this.speakingFrom = Date.now();
    // About two and a half words a second, and a moment for the audio to start.
    this.speakingUntil = this.speakingFrom + 800 + text.split(/\s+/).length * 400;
    await line.say(text);
    this.said.push(text);
    if (asksForPerson) this.personAsks++;
    this.lastSaidAskedForPerson = asksForPerson;
    this.pressed.push(`"${text}"`);
    this.acted();
    this.emit({ type: "line_said", speaker: "assistant", text });
    if (why) this.log(`said "${text}" (${why})`);
    return true;
  }

  private startHold(announcement: string | undefined) {
    if (this.phase === "hold") return;
    this.phase = "hold";
    this.botLine = false;
    this.holdStartedAt = Date.now();
    this.emit({ type: "on_hold", announcement });
    void this.screen("hold", "Just placed on hold. Draw only the hold: a headline about waiting in the queue. Nothing the line asked before is still open, so ask the user for nothing.");
  }

  private async read(text: string, capped: boolean, note: string | undefined): Promise<Reading | null> {
    try {
      return await readLine(this.o.model, {
        goal: this.o.goal,
        companyName: this.o.company.name,
        heard: text,
        pressedSoFar: this.pressed,
        lastMenu: this.lastMenu,
        lastKey: this.lastKey?.keys,
        cutOff: capped,
        hint: this.o.hint,
        heardSince: this.heardSince,
        note,
        botLine: this.botLine,
        onHold: this.phase === "hold",
        heardBefore: this.phase === "hold" ? this.heardTexts.slice(-6).map((t) => t.slice(0, 120)) : undefined,
        saidSoFar: this.said,
      });
    } catch (e) {
      this.log(`read failed: ${String(e)}`);
      return null;
    }
  }

  private async onHeard(batch: Heard[], note?: string): Promise<void> {
    if (!this.listening) return;
    // Words the line began before our last key went in are the rest of the menu that key answered.
    const fresh = batch.filter((h) => !(h.startedAt !== undefined && h.startedAt < this.lastKeyAt));
    const before = batch.length > 0 && fresh.length === 0;
    const pieces = before ? batch : fresh;
    const newText = pieces.map((h) => h.text).join(" ");
    const capped = Boolean(pieces.at(-1)?.capped);
    const carriesOn = before || this.lastCapped;
    if (pieces.length) this.lastCapped = capped;
    const repeat = pieces.length > 0 && this.heardTexts.includes(norm(newText));
    if (!before) {
      for (const h of pieces) this.heardSince.push(h.text);
      while (this.heardSince.join(" ").length > HEARD_SINCE_CHARS && this.heardSince.length > 1) this.heardSince.shift();
      if (MISSED.test(newText) && !ASKS_NUMBER.test(newText)) this.lineMissed = true;
      if (this.lastKey?.keys === "0" && /\b(not a valid|invalid)\b/i.test(newText) && !this.lastMenu.some((o) => o.keys === "0")) {
        this.zeroRefused = true;
        this.log("the line refused 0: no more 0s it did not offer");
      }
      if (BOT_LINE.test(newText)) this.botLine = true;
      if (TRANSFER.test(newText)) this.botLine = false;
    }
    if (pieces.length) {
      this.heardTexts.push(norm(newText));
      this.lastLine = newText;
    }
    // With nothing new, the read covers everything since the last action.
    const text = newText || this.heardSince.join(" ");
    if (!text) return;

    if (!before && pieces.length) {
      // "To continue in English, press 1" needs no thought.
      const english = ENGLISH_KEY.exec(newText)?.[1]?.toLowerCase();
      if (english && !this.english) {
        this.english = true;
        this.log(`heard (English, press ${DIGIT_WORDS[english] ?? english}): ${newText.slice(0, 160)}`);
        this.emit({ type: "line_said", speaker: "line", text: newText });
        // "For English, press one. Pour le français, appuyez sur deux.": the key waits for the whole language menu.
        return this.pressKey(DIGIT_WORDS[english] ?? english, "Continue in English", false, LANGUAGE_GAP_MS);
      }
      if (BOT_QUESTION.test(newText)) {
        this.emit({ type: "line_said", speaker: "line", text: newText });
        await this.speak(BOT_ANSWER, "asked if it is talking to a bot");
        return;
      }
    }

    let reading = await this.read(text, capped, note);
    if (!this.listening) return;
    if (!reading) {
      // The words stay in heardSince: the next read, or a re-read once the line is quiet, covers them.
      if (pieces.length) this.emit({ type: "line_said", speaker: "line", text: newText });
      if (!before && this.rereads < 2) this.awaiting = "reread";
      return;
    }
    // A key the line did not offer: ask once more, at once, with the keys it did.
    if (reading.kind === "menu" && reading.press && !before) {
      const offered = carriesOn ? addOptions(this.lastMenu, reading.options) : reading.options;
      const isOffered = (k: string) => offered.some((o) => o.keys === k) || (note === WAITING_FOR_KEY && k === "0" && !this.zeroRefused);
      if (!isOffered(reading.press)) {
        const notOffered = `Key ${reading.press} is not offered. Offered: ${offered.map((o) => `${o.keys} ${o.label}`).join("; ") || "none"}.`;
        this.log(notOffered);
        const again = (await this.read(text, capped, [note, notOffered].filter(Boolean).join("\n"))) ?? reading;
        if (!this.listening) return;
        reading = again.kind === "menu" && again.press && !isOffered(again.press) ? { ...again, press: null } : again;
      }
    }
    reading = this.judge(reading, newText || text, repeat);
    // The tail of a menu said before our key went in ("...press zero") is never the hold queue or a person.
    if (before && (reading.kind === "hold" || reading.kind === "person")) reading = { kind: "other", why: "The end of the menu the key answered" };

    this.log(`heard (${reading.kind}${reading.kind === "menu" ? ` press ${reading.press}` : reading.kind === "voice" ? ` say "${reading.say}"` : ""}${capped ? ", cut off" : ""}${before ? ", said before our key" : ""}${note ? ", read again" : ""}): ${text.slice(0, 160)}`);
    if (pieces.length) this.emit({ type: "line_said", speaker: reading.kind === "person" ? "person" : "line", text: newText });
    // The line moved on from its details question.
    if (reading.kind !== "question" && reading.kind !== "other") this.identityAskedAt = 0;
    switch (reading.kind) {
      case "menu": {
        if (reading.options.length) this.lastMenu = carriesOn ? addOptions(this.lastMenu, reading.options) : reading.options;
        if (reading.options.length && !before) this.menuSinceAction = true;
        if (pieces.length) this.emit({ type: "menu_heard", prompt: reading.prompt || text, options: reading.options });
        let choice = this.choose(reading.press, reading.why, before, ASKS_NUMBER.test(newText));
        if (!choice.keys && reading.press && this.loops(reading.press) && !before) {
          // "Press star if you need a minute" then "press one when you're ready": the same question comes back. Another way out.
          this.log(`loop: ${this.pressed.slice(-4).join(", ")} then ${reading.press}`);
          const again = await this.read(text, capped, `Pressing ${reading.press} again goes round the same loop (keys so far: ${this.pressed.join(", ")}). Choose a different way: an agent, "other", 0, or press null and let the line move on.`);
          if (!this.listening) return;
          if (again?.kind === "menu" && again.press && (this.lastMenu.some((o) => o.keys === again.press) || again.press === "0")) {
            choice = this.choose(again.press, again.why, before);
          }
        }
        if (choice.keys) await this.pressKey(choice.keys, choice.reason, choice.retry);
        else if (!before && !this.nudged && this.phase === "menus") this.awaiting = "nudge";
        void this.screen("menu", choice.keys ? `The assistant pressed ${choice.keys}.` : choice.reason);
        break;
      }
      case "voice": {
        if (!reading.say) break;
        // `You can also say, "I don't` stops inside a quote: the line is still giving the words to say. Wait for them.
        if (!before && pieces.length && (this.heardSince.join(" ").match(/["“”]/g) ?? []).length % 2 === 1 && this.rereads < 2) {
          this.log("the line stopped inside a quote: waiting for the rest");
          this.awaiting = "reread";
          break;
        }
        // A voice menu: no keys to list, the answer is spoken.
        this.emit({ type: "menu_heard", prompt: reading.prompt || text, options: [] });
        let said = await this.speak(reading.say, reading.why);
        if (!said && this.lastRefusal === "already said" && this.listening) {
          // The same sentence again would loop: ask once more for one of the phrases the line offers.
          const again = await this.read(text, capped, `"${reading.say}" was already said and will not be said again. Answer with one of the phrases the line offers, word for word, or another short answer.`);
          if (again?.kind === "voice" && again.say && this.listening) {
            reading = again;
            said = await this.speak(again.say, again.why);
          }
        }
        if (said) void this.screen("menu", `An automated assistant asked what the call is about; the assistant said "${reading.say}".`);
        break;
      }
      case "hold": {
        if (this.phase !== "hold") this.startHold(reading.announcement ?? undefined);
        else {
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
        // A voice assistant asking for the caller's own details (name, date of birth, account number).
        const field = this.botLine || this.said.length ? identityField(newText || text) : null;
        if (field) {
          if (this.onBehalfTried) {
            // Asked again after the assistant said who is calling: the line's own way round if it offers one, else the user.
            this.emit({ type: "question_asked", text: reading.question, kind: reading.answerKind, field });
            const way = IDENTITY_WAY_ROUND.exec(newText || text)?.[1] ?? IDENTITY_WAY_ROUND_BARE.exec(newText || text)?.[1];
            if (way) await this.speak(way[0]!.toUpperCase() + way.slice(1).toLowerCase(), `the line's way round its ${field} question`);
            void this.screen("question", `The line asked again for the user's ${field}. Only the user can answer it.`);
            break;
          }
          const answerBySec = Math.round(this.waits.identity / 1000);
          this.identityField = field;
          if (!this.identityAskedAt) this.identityAskedAt = Date.now();
          this.emit({ type: "question_asked", text: reading.question, kind: reading.answerKind, field, answerBySec });
          void this.screen(
            "question",
            `The line is asking for the user's ${field}. The page shows its own box and a ${answerBySec}-second countdown for it, outside this screen: draw no Answer box, and never mention a box or a countdown. Put the line's words in a Note and say that if the user does not give it, the assistant will say it is calling for a customer and ask for an agent.`,
          );
          break;
        }
        this.emit({ type: "question_asked", text: reading.question, kind: reading.answerKind });
        // A number the user may not have: if they do not answer on the page, 0 goes in after a short wait.
        if ((reading.answerKind === "account_number" || ASKS_NUMBER.test(text)) && !this.numberAskedAt) this.numberAskedAt = Date.now();
        void this.screen("question", "The line asked something only the user can answer.");
        break;
      }
      case "person": {
        this.phase = "person";
        this.stopTicker();
        this.joinedAt = this.joinedAt || Date.now();
        // The line says DISCLOSURE as it rings the user in, before anything else happens on the call.
        this.emit({ type: "line_said", speaker: "assistant", text: this.o.endOnPerson ? ENDING_NOTICE : DISCLOSURE });
        this.emit({ type: "person_detected" });
        if (!this.o.endOnPerson) void this.screen("person", "A person answered. The user should join now.");
        void this.o.line.connectUser();
        break;
      }
      case "other":
        break;
    }
  }

  /** Checks the reader's call on people and hold against what is known about this line. */
  private judge(reading: Reading, text: string, repeat: boolean): Reading {
    const name = OWN_NAME.exec(text)?.[1];
    const ownName =
      !!name && !NOT_NAMES.test(name) && !norm(this.o.company.name).split(" ").includes(name.toLowerCase()) && !BOT_LINE.test(text) && !/\bpress\b/i.test(text);
    if (reading.kind === "person") {
      // A bot that gave itself a name is still the bot, until a transfer.
      if (this.botLine) return { kind: "other", why: "The line's automated assistant, not a person" };
      if (this.phase === "hold" && (RECORDING.test(text) || repeat)) return { kind: "hold", announcement: text };
      // Ringing the user on a mistake costs them a call, so outside hold a person needs a whole sentence or a name.
      const words = text.split(/\s+/).filter(Boolean).length;
      if (this.phase !== "hold" && !ownName && (words < MIN_PERSON_WORDS || /[-–—]$/.test(text.trim()) || /virtual|automated|assistant/i.test(text))) {
        return { kind: "other", why: "Not sure yet that a person answered" };
      }
      return reading;
    }
    // A voice assistant asking for the caller's details is never answered with a guess: only the user gives them.
    if (reading.kind === "voice" && (this.botLine || this.said.length) && !WAY_ROUND_SAY.test(reading.say.trim())) {
      const field = identityField(text);
      // A phrase the line offered, or a fact the goal states, is a choice, not a guess.
      if (field && !norm(this.o.goal).includes(norm(reading.say)) && !norm(text).includes(norm(reading.say))) {
        return { kind: "question", question: reading.prompt || text, answerKind: "spoken_answer", why: `Only the user knows their ${field}` };
      }
    }
    // Asked for a number the goal does not give, with a word that goes on without it: say the word.
    const wayRound = SPOKEN_WAY_ROUND.exec(text)?.[1];
    if (reading.kind === "question" && wayRound && !/\d{4,}/.test(this.o.goal)) {
      const say = wayRound[0]!.toUpperCase() + wayRound.slice(1).toLowerCase();
      return { kind: "voice", prompt: reading.question, say, why: "Go on without a number" };
    }
    if (ownName && !this.botLine && !RECORDING.test(text) && !repeat && (reading.kind === "other" || reading.kind === "hold")) {
      return { kind: "person", why: `${name} gave their name` };
    }
    // A voice assistant looking something up is not the queue.
    if (reading.kind === "hold" && this.botLine && WORKING.test(text) && !TRANSFER.test(text) && !RECORDING.test(text)) {
      return { kind: "other", why: "The assistant is working on it" };
    }
    return reading;
  }

  /**
   * Whether to press the key the reader chose. A menu the line says it missed gets the same key once more, never
   * twice; words said before our last key went in get no new key; never a key for another language or an extra.
   */
  private choose(press: string | null, why: string, before: boolean, asksNumber = false): { keys: string | null; reason: string; retry: boolean } {
    const none = (reason: string) => ({ keys: null, reason, retry: false });
    if (!press) return none("Nothing fits; let the user choose.");
    if (this.pressed.length >= MAX_PRESSES) return none("Enough keys pressed; let the user choose.");
    if (before) return none("The line was finishing the menu the last key answered; no new key.");
    if (press.length >= 4) return none("A long number is the user's to give.");
    if (this.loops(press)) return none(`Pressing ${press} again goes round the same loop.`);
    const label = this.lastMenu.find((o) => o.keys === press)?.label ?? "";
    if (OTHER_LANGUAGE.test(label)) return none(`${press} is for another language.`);
    if (OPTIONAL_EXTRA.test(label)) return none(`${press} is an optional extra.`);
    if (PAUSE_OPTION.test(label) || this.pauseKeys().has(press)) return none(`${press} only pauses; the same question comes back.`);
    // "Sorry, we did not receive any response. Please enter your ticket number" asks something new.
    if (asksNumber && this.lastKey?.keys === press) return none("The line now asks for a number; not the same key again.");
    if (this.lineMissed && this.lastKey?.keys === press) {
      if (this.lastKey.retried) return none(`The line did not take ${press} twice; let the user choose.`);
      return { keys: press, reason: "The line missed it; pressed again", retry: true };
    }
    return { keys: press, reason: why, retry: false };
  }

  /** Keys the line offered, since the last action, only to pause ("If you need more time, press star"). */
  private pauseKeys(): Set<string> {
    const keys = new Set<string>();
    for (const m of this.heardSince.join(" ").matchAll(PAUSE_KEY)) {
      const w = m[1]!.toLowerCase();
      keys.add(KEY_WORDS[w] ?? DIGIT_WORDS[w] ?? w);
    }
    return keys;
  }

  /** Pressing this key would go round a loop: the same key three times, or two keys taking turns twice. */
  private loops(press: string): boolean {
    const p = this.pressed;
    const [a, b, c, d] = [p.at(-1), p.at(-2), p.at(-3), p.at(-4)];
    return (a === press && b === press) || (b === press && d === press && a === c && a !== press);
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
        // The user answered: the wait for a number they might not have, or for their details, is over, even while
        // their words are still being made into speech.
        this.numberAskedAt = 0;
        this.identityAskedAt = 0;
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
          this.acted();
          this.emit({ type: "line_said", speaker: "assistant", text: "(your answer)" });
        } else {
          await this.o.line.say(text);
          this.acted();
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
    this.stopTicker();
    await this.reading.catch(() => {});
    const outcome = joined ? "joined" : reason === "failed" ? "failed" : reason === "hung_up" ? "hung_up" : "missed";
    const endedAt = Date.now();
    this.emit({
      type: "call_ended",
      outcome,
      durationSec: Math.round((endedAt - this.startedAt) / 1000),
      ...(outcome === "failed" ? { detail: detail ?? "not_placed" } : {}),
    });
    const transcript = this.events
      .flatMap((e) => (e.type === "line_said" ? [`${e.speaker}: ${e.text}`] : e.type === "key_pressed" ? [`(pressed ${e.keys})`] : []))
      .join("\n");
    const holdSec = this.holdStartedAt ? Math.round(((this.joinedAt || endedAt) - this.holdStartedAt) / 1000) : 0;
    const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    const facts = [
      this.pressed.length ? `keys and answers given: ${this.pressed.join(", ")}` : "no keys pressed",
      this.holdStartedAt ? `time on hold: ${clock(holdSec)}` : "never on hold",
      `call length: ${clock(Math.floor((endedAt - this.startedAt) / 1000))}`,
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
    // The summary runs beside the ended screen, so the user is not kept waiting for it. It gets the same facts.
    void summarise(this.o.model, { goal: this.o.goal, companyName: this.o.company.name, transcript, facts })
      .then((s) => this.emit({ type: "summary", text: s.text, reference: s.reference, promises: s.promises }))
      .catch((e) => this.log(`summary failed: ${String(e)}`));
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

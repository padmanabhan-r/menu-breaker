/**
 * A made-up company's phone line that reacts to the keys pressed: the practice line, and the line tests use.
 * `scale` speeds time up: 0.1 plays a 30 s hold in 3 s. With `voiced`, the line is heard as well as read: it rings,
 * says each menu in a voice, plays hold music in the queue and key tones, and each step waits for its words to end,
 * as a real call's transcript would. Like a real line, it can go on talking past the words that are heard, ignore
 * keys pressed while it talks, and say it got no answer and go through a menu again.
 */
import type { AudioTrack } from "@mb/protocol";
import { DISCLOSURE } from "../session";
import { holdMusic, keyTones, lengthMs, RING, speech, type Speaker } from "../voice";
import { KEY_GAP_MS, KEY_MAX_WAIT_MS, untilQuiet, type PressOptions } from "./keys";
import type { Line, LineHandlers } from "./types";

interface Node {
  says: string;
  keys?: Record<string, string>;
  /** Where the line goes once the caller says an answer. */
  answered?: string;
  /** Where the line goes by itself after saying this. */
  then?: { after: number; to: string };
  /** Hold music plays around this message. */
  hold?: boolean;
  /** Said by a person, not the recorded menu. */
  person?: boolean;
  /** The line goes on talking this long after the words that are heard: a long menu, heard only in part. */
  talksOn?: number;
  /** Keys pressed while the line is still talking are lost, as on many real lines. */
  deaf?: boolean;
  /** This many keys are lost even when pressed at the right moment. */
  loses?: number;
  /** With no key this long after it stops talking, the line says it got nothing and starts again; after `tries`, it hangs up. */
  noKey?: { after: number; tries: number };
}

export const MISSED_KEY = "Sorry, we did not receive any response. Please try again.";

export const CEDAR_MOBILE: Record<string, Node> = {
  start: {
    says: "Welcome to Cedar Mobile. To pay your bill, press 1. For a question about your bill, press 2. For technical support, press 3.",
    keys: { "1": "pay", "2": "billing", "3": "tech" },
  },
  billing: {
    says: "Billing. If your bill went up or you see a charge you don't recognise, press 1. To set up a payment arrangement, press 2. For anything else, press 0.",
    keys: { "1": "queue", "2": "pay", "0": "queue" },
  },
  pay: {
    says: "To pay by card, say or enter your account number now.",
    answered: "paid",
    then: { after: 45000, to: "queue" },
  },
  paid: { says: "Thank you. One moment while I transfer you to a payments specialist.", then: { after: 3000, to: "queue" } },
  tech: { says: "For help with your service, visit cedar mobile dot com slash help. Goodbye.", then: { after: 1500, to: "end" } },
  queue: {
    says: "Thank you. All of our billing specialists are helping other customers. Your estimated wait time is 8 minutes.",
    then: { after: 12000, to: "queue2" },
    hold: true,
  },
  queue2: {
    says: "Your call is important to us. Please stay on the line and the next available specialist will be with you.",
    then: { after: 12000, to: "person" },
    hold: true,
  },
  person: { says: "Hi, thanks for waiting, this is Priya in billing. Who do I have the pleasure of speaking with?", person: true },
};

/**
 * Cedar Mobile behind a voice assistant that asks for the caller's name: for trying the details question on the page.
 * Only used when the server starts with MB_PRACTICE_SCENARIO=details; the practice line is CEDAR_MOBILE otherwise.
 */
export const CEDAR_ASSISTANT: Record<string, Node> = {
  start: {
    says: "Hi, I'm Cedar Mobile's virtual assistant. In a few words, tell me what you're calling about.",
    answered: "name",
  },
  name: { says: "I can help with that. Could I get your first and last name?", answered: "thanks" },
  thanks: { says: "Thank you. One moment while I transfer you to a billing specialist.", then: { after: 3000, to: "queue" } },
  queue: CEDAR_MOBILE.queue!,
  queue2: CEDAR_MOBILE.queue2!,
  person: CEDAR_MOBILE.person!,
};

/** 100 ms of 8 kHz μ-law: what the line hands to a listener at a time. */
const PIECE = 800;

export class SimulatedLine implements Line {
  private h: LineHandlers | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private node = "start";
  private open = false;
  /** A step is waiting for its audio, so a key press does not jump ahead of the words. */
  private turn = 0;
  private readonly queued: Record<AudioTrack, Buffer[]> = { company: [], assistant: [] };
  private holding = false;
  private musicAt = 0;
  private pump: ReturnType<typeof setInterval> | null = null;
  /** When the company's side stops talking (ms since the epoch). */
  private talkingUntil = 0;
  /** Times this node said it got no key, and keys it lost. */
  private misses = 0;
  private lost = 0;
  /** Every key that reached the line, for tests: when, and whether the line was still talking. */
  readonly tones: { keys: string; at: number; talking: boolean }[] = [];
  private readonly listeners = new Set<(track: AudioTrack, ulawBase64: string) => void>();

  constructor(
    private readonly tree: Record<string, Node> = CEDAR_MOBILE,
    private readonly scale = 1,
    private readonly voiced = false,
  ) {}

  private later(ms: number, fn: () => void) {
    this.timers.push(setTimeout(fn, ms * this.scale));
  }

  private clear() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  /** Puts audio on a side of the line and says how long until it has finished playing, in ms. */
  private play(track: AudioTrack, audio: Buffer | null): number {
    if (!audio || !this.voiced) return 0;
    this.queued[track].push(audio);
    return this.queued[track].reduce((ms, b) => ms + lengthMs(b), 0);
  }

  private async voice(text: string, who: Speaker): Promise<number> {
    return this.voiced ? this.play(who === "assistant" ? "assistant" : "company", await speech(text, who)) : 0;
  }

  /** Every 100 ms, each side's next piece of audio goes to anyone listening; quiet company time gets hold music. */
  private startPump() {
    if (!this.voiced || this.pump) return;
    this.pump = setInterval(() => {
      for (const track of ["company", "assistant"] as const) {
        let piece = take(this.queued[track], PIECE);
        if (!piece && track === "company" && this.holding) {
          const music = holdMusic();
          if (music) {
            piece = Buffer.alloc(PIECE);
            for (let i = 0; i < PIECE; i++) piece[i] = music[(this.musicAt + i) % music.length]!;
            this.musicAt = (this.musicAt + PIECE) % music.length;
          }
        }
        if (piece && this.listeners.size) {
          const b64 = piece.toString("base64");
          for (const fn of this.listeners) fn(track, b64);
        }
      }
    }, 100);
  }

  private stopPump() {
    if (this.pump) clearInterval(this.pump);
    this.pump = null;
    this.queued.company = [];
    this.queued.assistant = [];
  }

  /** How long the company's side has been quiet, in ms. Hold music is never quiet. */
  quietMs(): number {
    if (this.voiced && this.holding) return 0;
    return Math.max(0, Date.now() - this.talkingUntil);
  }

  private go(name: string, again = false) {
    if (!this.open || !this.h) return;
    this.clear();
    if (name === "end") {
      this.open = false;
      this.stopPump();
      this.h.ended("company_hung_up");
      return;
    }
    const node = this.tree[name];
    if (!node) return;
    this.node = name;
    if (!again) {
      this.misses = 0;
      this.lost = 0;
    }
    const says = again ? `${MISSED_KEY} ${node.says}` : node.says;
    const startedAt = Date.now();
    const turn = ++this.turn;
    const talksOn = node.talksOn ?? 0;
    const heard = { text: says, startedAt, ...(talksOn ? { capped: true } : {}) };
    /** After the words end: wait for a key, and say so if none comes. */
    const waitForKey = (wordsMs: number) => {
      if (node.noKey) this.later(wordsMs + talksOn + node.noKey.after, () => this.missed(name));
    };
    if (!this.voiced) {
      this.talkingUntil = startedAt + (600 + talksOn) * this.scale;
      this.later(600, () => this.h?.heard(heard));
      if (node.then) this.later(node.then.after, () => this.go(node.then!.to));
      waitForKey(600);
      return;
    }
    this.holding = Boolean(node.hold);
    void this.voice(says, node.person ? "person" : "menu").then((ms) => {
      if (turn !== this.turn || !this.open) return;
      this.talkingUntil = Date.now() + ms + talksOn * this.scale;
      // Heard once the words end, the way a transcript of a real call arrives.
      this.later(ms + 300, () => this.h?.heard(heard));
      if (node.then) this.later(ms + node.then.after, () => this.go(node.then!.to));
      waitForKey(ms);
    });
  }

  /** No key came in time: say so and start the menu again, or give up. */
  private missed(name: string) {
    const node = this.tree[name];
    if (!node?.noKey || this.node !== name) return;
    if (++this.misses >= node.noKey.tries) return this.go("end");
    this.go(name, true);
  }

  async dial(handlers: LineHandlers): Promise<void> {
    this.h = handlers;
    this.open = true;
    this.startPump();
    if (this.voiced) {
      this.play("company", Buffer.concat([RING, RING.subarray(0, RING.length / 3)]));
      this.later(6600, () => {
        // Picked up: the ringing stops at once.
        this.queued.company = [];
        handlers.answered();
        this.go("start");
      });
      return;
    }
    this.later(2500, () => {
      handlers.answered();
      this.go("start");
    });
  }

  async pressKeys(keys: string, opts: PressOptions = {}): Promise<void> {
    if (!opts.now) await untilQuiet(() => this.quietMs(), () => !this.open, (opts.gapMs ?? KEY_GAP_MS) * this.scale, KEY_MAX_WAIT_MS * this.scale);
    if (!this.open) return;
    const talking = Date.now() < this.talkingUntil;
    this.tones.push({ keys, at: Date.now(), talking });
    this.play("assistant", keyTones(keys));
    const node = this.tree[this.node];
    if (node?.deaf && talking) return;
    if (node?.loses && this.lost < node.loses) {
      this.lost++;
      return;
    }
    // A key that picks an option goes there; a number keyed in answers the line's question.
    const next = node?.keys?.[keys] ?? (keys.length > 1 ? node?.answered : undefined);
    if (!next) return;
    this.clear();
    this.later(400, () => this.go(next));
  }

  async say(text: string): Promise<void> {
    // Unheard, the words still take as long to say as the call engine expects, so the line's answer comes after them.
    const ms = this.voiced ? await this.voice(text, "assistant") : 800 + text.split(/\s+/).length * 400;
    const next = this.tree[this.node]?.answered;
    if (next) this.later(ms + 1200, () => this.go(next));
  }

  async connectUser(): Promise<void> {
    this.clear();
    this.holding = false;
    void this.voice(DISCLOSURE, "assistant");
    this.later(1500, () => this.h?.userConnected());
    // On the practice line nobody is really there to talk to, so the company closes the call soon after.
    this.later(9000, () => {
      if (!this.open) return;
      this.open = false;
      this.stopPump();
      this.h?.ended("company_hung_up");
    });
  }

  async hangUp(): Promise<void> {
    this.clear();
    this.stopPump();
    if (this.open) {
      this.open = false;
      this.h?.ended("hung_up");
    }
  }

  listen(fn: (track: AudioTrack, ulawBase64: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/** Up to n bytes off the front of a queue of buffers, or null when it is empty. */
function take(queue: Buffer[], n: number): Buffer | null {
  if (!queue.length) return null;
  const parts: Buffer[] = [];
  let need = n;
  while (need > 0 && queue.length) {
    const head = queue[0]!;
    if (head.length <= need) {
      parts.push(head);
      need -= head.length;
      queue.shift();
    } else {
      parts.push(head.subarray(0, need));
      queue[0] = head.subarray(need);
      need = 0;
    }
  }
  return Buffer.concat(parts);
}

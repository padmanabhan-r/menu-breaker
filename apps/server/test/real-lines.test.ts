/**
 * How the call engine behaves on real lines: slow reads, menus heard in pieces, numbers the caller does not have,
 * voice assistants, people and hold queues. The line is driven by hand and the model is scripted: no network, no credit.
 */
import { describe, expect, it } from "vitest";
import type { ModelConfig } from "@mb/model";
import type { CallEvent } from "@mb/protocol";
import { MENU_EXAMPLE } from "@mb/ui";
import { BOT_ANSWER, CallSession, DISCLOSURE, ENDING_NOTICE, ON_BEHALF, identityField } from "../src/session";
import type { Line, LineHandlers } from "../src/line/types";

type Req = { stream?: boolean; messages: { role: string; content: string }[] };
type Reply = object | Error;

/** A model that answers reads from a script, given what the read was told. */
function scripted(read: (user: string, n: number) => Reply | Promise<Reply>) {
  const reads: string[] = [];
  const summaries: string[] = [];
  /** What each screen was told about the call. */
  const screens: string[] = [];
  const client = {
    chat: {
      completions: {
        create: async (req: Req) => {
          const system = req.messages[0]?.content ?? "";
          const user = req.messages.at(-1)?.content ?? "";
          if (req.stream) {
            screens.push(user);
            return (async function* () {
              for (const line of MENU_EXAMPLE.split("\n")) yield { choices: [{ delta: { content: line + "\n" } }] };
            })();
          }
          if (system.startsWith("Summarise")) {
            summaries.push(user);
            return { choices: [{ message: { content: '{"text":"Done.","reference":null,"promises":[]}' } }] };
          }
          if (!system.startsWith("You listen")) return { choices: [{ message: { content: "{}" } }] };
          reads.push(user);
          const reply = await read(user, reads.length);
          if (reply instanceof Error) throw reply;
          return { choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }] };
        },
      },
    },
  };
  const model = { client, screenModel: "m", decisionModel: "m", quick: {}, name: "nebius", provider: "nebius" } as unknown as ModelConfig;
  return { model, reads, summaries, screens };
}

/** A line driven by hand. `quiet` is how long it has been quiet, in ms. */
function handLine() {
  let h: LineHandlers | null = null;
  const pressed: string[] = [];
  const said: string[] = [];
  const state = { quiet: 0 };
  const line: Line = {
    dial: async (handlers) => void (h = handlers),
    pressKeys: async (k) => void pressed.push(k),
    say: async (t) => void said.push(t),
    quietMs: () => state.quiet,
    connectUser: async () => {},
    hangUp: async () => h?.ended("hung_up"),
  };
  return { line, pressed, said, state, handlers: () => h! };
}

const FAST = { keyQuiet: 50, number: 80, music: 150, sound: 3000, speakGap: 0, speakMax: 50 };
const COMPANY = { name: "Air India", number: "+18886341407" };
const GOAL = "My checked bag did not arrive on my flight from Delhi to Newark";

async function call(read: (user: string, n: number) => Reply | Promise<Reply>, waits: Partial<typeof FAST & { identity: number }> = FAST, extra: { endOnPerson?: boolean } = {}) {
  const m = scripted(read);
  const l = handLine();
  const session = new CallSession({ id: "r", company: COMPANY, goal: GOAL, line: l.line, model: m.model, waits, ...extra });
  const events: CallEvent[] = [];
  session.subscribe((msg) => msg.kind === "event" && events.push(msg.event));
  await session.start();
  l.handlers().answered();
  const until = async (test: () => boolean, ms = 2000) => {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) throw new Error(`timed out; events: ${events.map((e) => e.type).join(", ")}; pressed ${l.pressed}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const heard = (text: string, extra: { capped?: boolean; startedAt?: number } = {}) => l.handlers().heard({ text, startedAt: Date.now(), ...extra });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return { ...m, ...l, session, events, until, heard, pause };
}

const menu = (options: [string, string][], press: string | null, why = "") => ({
  kind: "menu",
  prompt: "",
  options: options.map(([keys, label]) => ({ keys, label })),
  press,
  why,
});
const has = (events: CallEvent[], type: CallEvent["type"]) => events.some((e) => e.type === type);

const FIRST_HALF =
  "To inquire about booking, press one. For baggage-related information, press two. For refunds, press three. For check-in assistance, press four. To share feedback or make complaints, press five.";
const TAIL = "For any other queries, press six. To hear this information again, press zero. To go back to the previous menu, press star";
const INTERNATIONAL: [string, string][] = [
  ["1", "Booking"],
  ["2", "Baggage information"],
  ["3", "Refunds"],
  ["4", "Check-in"],
  ["5", "Feedback"],
  ["6", "Any other queries"],
  ["0", "Hear again"],
  ["*", "Previous menu"],
];

describe("reads that fail or run slow", () => {
  it("keeps the words of a failed read, so the rest of the menu is read with them and gets its key", async () => {
    const c = await call((user) => {
      if (!user.includes("press six")) return new Error("Request timed out.");
      return user.includes(FIRST_HALF) ? menu(INTERNATIONAL, "6", "No ticket; any other queries") : menu(INTERNATIONAL.slice(5), "0");
    });
    c.heard(FIRST_HALF);
    // The read is tried twice and fails both times.
    await c.until(() => c.reads.length === 2);
    await c.pause(20);
    c.heard(TAIL);
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["6"]);
    const last = c.reads.at(-1)!;
    expect(last).toContain("Heard since the last action, one piece per line; piece boundaries and punctuation may be wrong:");
    expect(last).toContain(`- ${FIRST_HALF}`);
    await c.session.act({ kind: "hang_up" });
  });

  it("reads everything that arrived during a slow read in one go, never one after another", async () => {
    const c = await call(async (_user, n) => {
      if (n === 1) await new Promise((r) => setTimeout(r, 150));
      return { kind: "other", why: "" };
    });
    c.heard("Welcome to Air India.");
    await c.until(() => c.reads.length === 1);
    c.heard("Calls may be recorded.");
    c.heard("For first class, press one.");
    await c.until(() => c.reads.length === 2);
    await c.pause(200);
    expect(c.reads).toHaveLength(2);
    expect(c.reads[1]).toContain('The line just said: "Calls may be recorded. For first class, press one."');
    await c.session.act({ kind: "hang_up" });
  });
});

describe("a menu always gets a key", () => {
  it("reads again once the line goes quiet with no key, and takes the closest option", async () => {
    const c = await call((user) => (user.includes("waiting for a key now") ? menu(INTERNATIONAL, "6", "Closest: any other queries") : menu(INTERNATIONAL, null)));
    c.state.quiet = 0;
    c.heard(`${FIRST_HALF} ${TAIL}`);
    await c.until(() => c.reads.length === 1);
    await c.pause(30);
    expect(c.pressed).toEqual([]);
    c.state.quiet = 5000;
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["6"]);
    expect(c.reads[1]).toContain(`The line just said: "${FIRST_HALF} ${TAIL}"`);
    await c.session.act({ kind: "hang_up" });
  });

  it("asks again at once when the reader picks a key the line did not offer", async () => {
    const c = await call((user) =>
      user.includes("Key 9 is not offered") ? menu([["1", "Bookings"], ["2", "Baggage"]], "2", "Baggage") : menu([["1", "Bookings"], ["2", "Baggage"]], "9"),
    );
    c.heard("For bookings, press one. For baggage, press two.");
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["2"]);
    expect(c.reads[1]).toContain("Key 9 is not offered. Offered: 1 Bookings; 2 Baggage.");
    await c.session.act({ kind: "hang_up" });
  });
});

describe("asked for a number the caller does not have", () => {
  it("presses 0 once if the user does not answer on the page", async () => {
    const c = await call(() => ({ kind: "question", question: "Enter your ticket number", answerKind: "account_number", why: "" }));
    c.heard("Please enter your 13 digit ticket number followed by the hash key.");
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["0"]);
    c.heard("Please enter your 13 digit ticket number followed by the hash key.");
    await c.pause(250);
    expect(c.pressed).toEqual(["0"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("waits for the user's own answer instead when they give one", async () => {
    const c = await call(() => ({ kind: "question", question: "Enter your ticket number", answerKind: "account_number", why: "" }));
    c.heard("Please enter your ticket number.");
    await c.until(() => has(c.events, "question_asked"));
    await c.session.act({ kind: "say", text: "0981234567", private: true });
    await c.pause(200);
    expect(c.pressed).toEqual(["0981234567"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("treats 'we did not receive any response, please enter your ticket number' as a new question, not a missed key", async () => {
    const c = await call((user) => menu([["1", "Bookings"], ["2", "Baggage"]], "2", user.includes("Sorry") ? "The line missed it" : "Baggage"));
    c.heard("For bookings, press one. For baggage, press two.");
    await c.until(() => c.pressed.length === 1);
    c.heard("Sorry, we did not receive any response. Please enter your ticket number.");
    await c.until(() => c.reads.length === 2);
    await c.pause(30);
    expect(c.pressed).toEqual(["2"]);
    await c.session.act({ kind: "hang_up" });
  });
});

describe("people, bots and hold", () => {
  it("knows a person who gives their name", async () => {
    const c = await call(() => ({ kind: "other", why: "" }));
    c.heard("My name is Nidhi. How may I assist you?");
    await c.until(() => has(c.events, "person_detected"));
  });

  it("on a test run, tells the person who called and that the call is ending, and never asks the user to join", async () => {
    const c = await call(() => ({ kind: "other", why: "" }), FAST, { endOnPerson: true });
    c.heard("My name is Nidhi. How may I assist you?");
    await c.until(() => has(c.events, "person_detected"));
    const said = c.events.filter((e) => e.type === "line_said" && e.speaker === "assistant").map((e) => (e.type === "line_said" ? e.text : ""));
    expect(said).toEqual([ENDING_NOTICE]);
    expect(c.events.some((e) => e.type === "line_said" && e.text === DISCLOSURE)).toBe(false);
  });

  it("never takes the line's virtual assistant for a person, even when it gives a name", async () => {
    const c = await call((user) => (user.includes("My name is Maya") ? { kind: "person", why: "Gave a name" } : { kind: "other", why: "" }));
    c.heard("Hi, I'm Air India's virtual assistant.");
    c.heard("My name is Maya. How may I help you today?");
    await c.until(() => c.reads.length >= 1 && c.reads.some((r) => r.includes("My name is Maya")));
    await c.pause(30);
    expect(has(c.events, "person_detected")).toBe(false);
    expect(c.reads.at(-1)).toContain("This line called itself an automated or virtual assistant");
    await c.session.act({ kind: "hang_up" });
  });

  it("does not take a voice assistant looking something up for the hold queue", async () => {
    const c = await call((user) => (user.includes("hold on while I") ? { kind: "hold", announcement: null } : { kind: "other", why: "" }));
    c.heard("I'm the automated assistant for Air India.");
    await c.until(() => c.reads.length === 1);
    c.heard("Please hold on while I get that sorted.");
    await c.until(() => c.reads.length === 2);
    await c.pause(30);
    expect(has(c.events, "on_hold")).toBe(false);
    await c.session.act({ kind: "hang_up" });
  });

  it("takes music with no words after a key for the hold queue", async () => {
    const c = await call(() => menu([["6", "Any other queries"]], "6"));
    c.heard("For any other queries, press six.");
    await c.until(() => c.pressed.length === 1);
    c.state.quiet = 0;
    c.handlers().heardNothing?.();
    await c.until(() => has(c.events, "on_hold"));
    await c.session.act({ kind: "hang_up" });
  });

  it("does not take a long menu, still being spoken after a key, for hold music", async () => {
    // Verizon, 19 Dec: a menu ran 15 s as one stretch of speech, so its words came late; the sound alone looked like music.
    const c = await call(() => menu([["6", "Any other queries"]], "6"));
    c.heard("For any other queries, press six.");
    await c.until(() => c.pressed.length === 1);
    c.state.quiet = 0;
    await c.pause(400);
    expect(has(c.events, "on_hold")).toBe(false);
    await c.session.act({ kind: "hang_up" });
  });

  it("does not take a quiet line with odd noises, waiting for a key, for hold music", async () => {
    // Air Canada, 19 Dec: 20 s with no words after the language key, a little noise now and then: not the queue.
    const c = await call(() => menu([["6", "Any other queries"]], "6"));
    c.heard("For any other queries, press six.");
    await c.until(() => c.pressed.length === 1);
    c.state.quiet = 5000;
    await c.pause(500);
    c.state.quiet = 0;
    await c.pause(150);
    expect(has(c.events, "on_hold")).toBe(false);
    await c.session.act({ kind: "hang_up" });
  });

  it("never takes the quiet after a menu it did not answer for hold music", async () => {
    // Verizon, 19 Dec: a new-customer menu got no key, the line waited 20 s, and that wait was called the queue.
    const c = await call(() => menu([["1", "New prepaid service"], ["3", "Purchase a new phone"]], null));
    c.handlers().heard({ text: "Welcome." });
    await c.until(() => c.reads.length >= 1);
    await c.session.act({ kind: "press_key", keys: "*" });
    c.heard("If you'd like to start new prepaid service, press one. If you'd like to purchase a new phone, three.");
    await c.until(() => has(c.events, "menu_heard"));
    c.state.quiet = 0;
    await c.pause(400);
    expect(has(c.events, "on_hold")).toBe(false);
    await c.session.act({ kind: "hang_up" });
  });

  it("never takes a hold recording for a person", async () => {
    const c = await call((user) => (user.includes("estimated wait") ? { kind: "hold", announcement: "wait" } : { kind: "person", why: "Sounds friendly" }));
    c.heard("Your estimated wait time is four minutes.");
    await c.until(() => has(c.events, "on_hold"));
    c.heard("Your call is important to us. Please continue to hold.");
    await c.until(() => has(c.events, "hold_update"));
    expect(has(c.events, "person_detected")).toBe(false);
    await c.session.act({ kind: "hang_up" });
  });

  it("waits for the whole language menu before pressing the English key", async () => {
    // Air Canada, 19 Dec: "For English, press one." [pause] "Pour le français, appuyez sur deux.": a key in the pause was lost.
    const c = await call(() => ({ kind: "other", why: "" }));
    const gaps: (number | undefined)[] = [];
    c.line.pressKeys = async (k, opts) => void (c.pressed.push(k), gaps.push(opts?.gapMs));
    c.heard("Thank you for calling Air Canada. For English, press one.");
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["1"]);
    expect(gaps[0]).toBeGreaterThanOrEqual(1500);
    await c.session.act({ kind: "hang_up" });
  });

  it("knows 'please provide your response' means the key was missed", async () => {
    const c = await call((user) => (user.includes("provide your response") ? menu([["1", "English"]], "1") : menu([["1", "English"]], "1")));
    c.heard("For bookings, press one.");
    await c.until(() => c.pressed.length === 1);
    c.heard("Please provide your response. For bookings, press one.");
    await c.until(() => c.pressed.length === 2);
    const keys = c.events.filter((e) => e.type === "key_pressed");
    expect(keys.at(-1)).toMatchObject({ keys: "1", reason: "The line missed it; pressed again" });
    await c.session.act({ kind: "hang_up" });
  });

  it("never presses a key that only pauses for a number the caller does not have", async () => {
    // Xfinity, 19 Dec: "If you need a minute to look it up, press star" brought the account number question back each time.
    const c = await call(() => menu([["*", "If you need a minute to look it up"]], "*"));
    c.heard("Say or enter your account number now. If you need a minute to look it up, press star.");
    await c.until(() => c.reads.length >= 1);
    await c.pause(30);
    expect(c.pressed).toEqual([]);
    await c.session.act({ kind: "hang_up" });
  });

  it("knows a pause offer from the line's words, whatever the option is called", async () => {
    // Chase, 19 Dec: "If you need more time, press star" was listed as "More time", pressed, and the line waited on music.
    const c = await call(() => menu([["1", "Enter your card or account number"], ["*", "Other"]], "*"));
    c.heard("Or to enter your card or account number, press one. If you need more time, press star.");
    await c.until(() => c.reads.length >= 1);
    await c.pause(30);
    expect(c.pressed).toEqual([]);
    await c.session.act({ kind: "hang_up" });
  });

  it("never takes the tail of a menu said before its key for the hold queue", async () => {
    // Chase, 19 Dec: "...to speak to a customer service specialist, press th-" / "Zero", read as hold after 0 went in.
    const c = await call((user) => (user.includes('"Zero"') ? { kind: "hold", announcement: null } : menu([["0", "Customer service specialist"]], "0")));
    const began = Date.now() - 1000;
    c.heard("To speak to a customer service specialist, press zero.");
    await c.until(() => c.pressed.length === 1);
    c.heard("Zero", { startedAt: began });
    await c.until(() => c.reads.length === 2);
    await c.pause(20);
    expect(has(c.events, "on_hold")).toBe(false);
    await c.session.act({ kind: "hang_up" });
  });

  it("stops keying 0 once the line calls it not a valid entry", async () => {
    // Chase, 19 Dec: 0 keyed twice into a Social Security number prompt, "not a valid entry" each time.
    const c = await call((user) =>
      user.includes("waiting for a key")
        ? menu([["1", "Enter your card number"]], "0")
        : user.includes("not a valid")
          ? menu([["1", "Enter your card number"]], null)
          : { kind: "question", question: "SSN", answerKind: "account_number", why: "" },
    );
    c.heard("For verification, please enter your nine-digit Social Security number, followed by the pound key.");
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["0"]);
    c.state.quiet = 60_000;
    c.heard("We're sorry, that is not a valid entry. Please enter your Social Security number. To enter your card number, press one.");
    await c.until(() => c.reads.some((r) => r.includes("waiting for a key")));
    await c.pause(100);
    expect(c.pressed).toEqual(["0"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("never goes round a loop of keys a third time", async () => {
    // Xfinity, 19 Dec: star then one, five times over, until no keys were left.
    const c = await call((user) =>
      user.includes("goes round the same loop")
        ? menu([["*", "Other options"]], null)
        : user.includes("press star")
          ? menu([["*", "Other options"]], "*")
          : menu([["1", "Continue"]], "1"),
    );
    for (let i = 0; i < 3; i++) {
      c.heard(`Say or enter your account number now. For other options, press star. (${i})`);
      await c.until(() => c.reads.length >= 2 * i + 1);
      await c.pause(10);
      if (i === 2) break;
      c.heard(`To go on, press one. (${i})`);
      await c.until(() => c.pressed.length === 2 * i + 2);
    }
    await c.until(() => c.reads.some((r) => r.includes("goes round the same loop")));
    await c.pause(20);
    expect(c.pressed).toEqual(["*", "1", "*", "1"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("presses the English key at once, without a read", async () => {
    const c = await call(() => ({ kind: "other", why: "" }));
    c.heard("To continue in English, press one. Para español, oprima dos.");
    await c.until(() => c.pressed.length === 1);
    expect(c.pressed).toEqual(["1"]);
    expect(c.reads).toHaveLength(0);
    await c.session.act({ kind: "hang_up" });
  });

  it("never presses a key for another language or an optional extra", async () => {
    const c = await call((user) =>
      user.includes("survey")
        ? menu([["3", "Take a short survey"]], "3")
        : menu([["1", "Bookings"], ["2", "Español"]], "2"),
    );
    c.heard("For bookings, press one. Para español, oprima dos.");
    await c.until(() => c.reads.length === 1);
    c.heard("To take a short survey after your call, press three.");
    await c.until(() => c.reads.length >= 2);
    await c.pause(30);
    expect(c.pressed).toEqual([]);
    await c.session.act({ kind: "hang_up" });
  });
});

describe("speaking to a voice assistant", () => {
  const voice = (say: string) => ({ kind: "voice", prompt: "", say, why: "" });

  it("never repeats itself, asks for a person at most twice and never twice in a row, and never says private numbers", async () => {
    const script = ["Speak to an agent", "Speak to an agent", "My bag did not arrive", "My bag did not arrive", "Card 4417 2231", "A representative, please", "Agent"];
    // A sentence refused as already said is asked about once more; the reader then has nothing new to say.
    const c = await call((user) => {
      if (user.includes("was already said")) return { kind: "other", why: "" };
      const i = Number(/\((\d)\)"$/.exec(user)?.[1] ?? 9);
      return voice(script[i] ?? "Agent");
    });
    const firstReads = () => c.reads.filter((r) => !r.includes("was already said")).length;
    // A quiet line: no hold music.
    c.state.quiet = 60_000;
    for (const [i] of script.entries()) {
      // No start time: these come well after the assistant stopped speaking.
      c.handlers().heard({ text: `What can I help you with? (${i})` });
      await c.until(() => firstReads() === i + 1);
      await c.pause(10);
    }
    expect(c.said).toEqual(["Speak to an agent", "My bag did not arrive", "A representative, please"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("says the word that goes on without a number it was never given, instead of keying 0", async () => {
    // Air Canada, 19 Dec: the reader called this a question, and 0 went in as a wrong membership number.
    const c = await call(() => ({ kind: "question", question: "Aeroplan number", answerKind: "account_number", why: "" }));
    c.state.quiet = 60_000;
    c.heard("If you're an Aeroplan member, please say or enter your Aeroplan number for profile access. To continue without a membership, please say continue.");
    await c.until(() => c.said.length === 1);
    expect(c.said).toEqual(["Continue"]);
    await c.pause(150);
    expect(c.pressed).toEqual([]);
    await c.session.act({ kind: "hang_up" });
  });

  it("answers a question that comes round again with the same short answer, like a call-back offer on hold", async () => {
    // Air Canada, 19 Dec: "No, thank you" to a link offer, then the hold queue's call-back offer got no answer.
    const c = await call(() => ({ kind: "voice", prompt: "", say: "No, thank you", why: "" }));
    c.state.quiet = 60_000;
    c.handlers().heard({ text: "Would you like me to send you a link that provides more information about that subject? Yes or no?" });
    await c.until(() => c.said.length === 1);
    c.handlers().heard({ text: "Would you like next available agent to call you back? Say yes for call back or no to continue." });
    await c.until(() => c.said.length === 2);
    expect(c.said).toEqual(["No, thank you", "No, thank you"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("answers a list of phrases with one of them, never a sentence it already said", async () => {
    // Xfinity, 19 Dec: "You can say, technical support, billing and payments, more options." got the goal sentence again, refused.
    const goal = "I'm a new customer asking about plans";
    const c = await call((user) =>
      user.includes("was already said") ? { kind: "voice", prompt: "", say: "More options", why: "" } : { kind: "voice", prompt: "", say: goal, why: "" },
    );
    c.state.quiet = 60_000;
    c.handlers().heard({ text: "If you already have service with us, I can look up your account." });
    await c.until(() => c.said.length === 1);
    c.handlers().heard({ text: 'In order to continue to an agent, I\'ll need to know why you\'re calling. You can say, "Technical support, billing and payments, more options."' });
    await c.until(() => c.said.length === 2);
    expect(c.said).toEqual([goal, "More options"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("waits for the rest when the line stops inside a quote", async () => {
    // Xfinity, 19 Dec: 'You can also say, "I don't' was answered at once, before the words it offered.
    const c = await call((user) => ({ kind: "voice", prompt: "", say: user.includes("have an account") ? "I don't have an account" : "I'm a new customer", why: "" }));
    c.state.quiet = 0;
    c.handlers().heard({ text: 'Which would you like to use, phone or address? You can also say, "I don\'t' });
    await c.until(() => c.reads.length === 1);
    await c.pause(30);
    expect(c.said).toEqual([]);
    c.handlers().heard({ text: 'have an account."' });
    await c.until(() => c.said.length === 1);
    expect(c.said).toEqual(["I don't have an account"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("says it is an automated assistant when asked, and never reads words the line began while it spoke", async () => {
    const c = await call(() => ({ kind: "other", why: "" }));
    c.heard("Am I talking to a bot?");
    await c.until(() => c.said.length === 1);
    expect(c.said).toEqual([BOT_ANSWER]);
    c.heard("Sorry, I didn't get that.", { startedAt: Date.now() });
    await c.pause(50);
    expect(c.reads).toHaveLength(0);
    await c.session.act({ kind: "hang_up" });
  });
});

describe("a voice assistant asking for the caller's details", () => {
  // Alaska Airlines, 19 Dec: after the reason and a request for an agent, "Could I get your first and last name?" waited
  // for the page, nobody answered, and the line gave up.
  const WAITS = { ...FAST, identity: 80 };
  const NAME = "Could I get your first and last name?";
  const just = (user: string) => user.slice(user.lastIndexOf("The line just said:"));
  const reader = (user: string) => {
    const now = just(user);
    if (now.includes("calling about")) return { kind: "voice", prompt: "", say: "My bag did not arrive", why: "" };
    if (now.includes("help with baggage")) return { kind: "voice", prompt: "", say: "An agent, please", why: "" };
    return { kind: "question", question: "first and last name", answerKind: "spoken_answer", why: "" };
  };
  const opening = async (c: Awaited<ReturnType<typeof call>>) => {
    c.state.quiet = 60_000;
    c.handlers().heard({ text: "Hi, I'm Alaska's virtual assistant. In a few words, tell me what you're calling about." });
    await c.until(() => c.said.length === 1);
    c.handlers().heard({ text: "I can help with baggage. What would you like to do?" });
    await c.until(() => c.said.length === 2);
  };

  it("knows a request for the caller's details from other words", () => {
    expect(identityField(NAME)).toBe("name");
    expect(identityField("Please say your date of birth.")).toBe("date of birth");
    expect(identityField("What's your Mileage Plan number?")).toBe("account number");
    expect(identityField("Your estimated wait time is four minutes.")).toBeNull();
  });

  it("says who is calling and asks for an agent once, then takes the line's own way round", async () => {
    const c = await call(reader, WAITS);
    await opening(c);
    c.handlers().heard({ text: NAME });
    await c.until(() => c.said.length === 3);
    expect(c.said[2]).toBe(ON_BEHALF);
    const ask = c.events.find((e) => e.type === "question_asked");
    expect(ask).toMatchObject({ field: "name", answerBySec: 0 });
    // Asked again with no way round: nothing more is said, the user is left to answer.
    c.handlers().heard({ text: NAME });
    await c.until(() => c.reads.length === 4);
    await c.pause(200);
    expect(c.said).toHaveLength(3);
    // Asked again, offering a way round: it is said, and the sentence for the customer never again.
    c.handlers().heard({ text: "Sorry, I need your first and last name to continue. If you don't have it, say skip." });
    await c.until(() => c.said.length === 4);
    expect(c.said[3]).toBe("Skip");
    expect(c.said.filter((t) => t === ON_BEHALF)).toHaveLength(1);
    await c.session.act({ kind: "hang_up" });
  });

  it("says the user's answer from the page, and no sentence of its own, when they answer in time", async () => {
    const c = await call(reader, { ...WAITS, identity: 300 });
    await opening(c);
    c.handlers().heard({ text: NAME });
    await c.until(() => c.events.some((e) => e.type === "question_asked"));
    await c.session.act({ kind: "say", text: "Jordan Lee" });
    await c.pause(450);
    expect(c.said.slice(2)).toEqual(["Jordan Lee"]);
    await c.session.act({ kind: "hang_up" });
  });

  it("never tells the hold screen of a details question the line moved past", async () => {
    const c = await call((user) => (just(user).includes("team member") ? { kind: "hold", announcement: "" } : reader(user)), WAITS);
    await opening(c);
    c.handlers().heard({ text: NAME });
    await c.until(() => c.said.length === 3);
    expect(c.said[2]).toBe(ON_BEHALF);
    c.handlers().heard({ text: "One moment while I connect you to a team member." });
    await c.until(() => c.screens.some((s) => s.includes("Moment to draw: hold")));
    const hold = c.screens.find((s) => s.includes("Moment to draw: hold"))!;
    expect(hold).toContain("team member");
    expect(hold).not.toMatch(/first and last name|question_asked|"field"/);
    expect(hold).not.toContain(ON_BEHALF);
    // The question's own screen still had it.
    expect(c.screens.find((s) => s.includes("Moment to draw: question"))).toContain("first and last name");
    await c.session.act({ kind: "hang_up" });
  });

  it("never answers a date of birth with one it made up", async () => {
    const c = await call(() => ({ kind: "voice", prompt: "", say: "The third of March", why: "" }), WAITS);
    c.state.quiet = 60_000;
    c.handlers().heard({ text: "I'm Alaska's virtual assistant. To get started, please say your date of birth." });
    await c.until(() => c.said.length === 1);
    expect(c.said).toEqual([ON_BEHALF]);
    expect(c.events.find((e) => e.type === "question_asked")).toMatchObject({ field: "date of birth" });
    await c.session.act({ kind: "hang_up" });
  });
});

describe("the end of the call", () => {
  it("keeps the line's last words, transcribed after it hung up, for the end of the call", async () => {
    // Verizon, 19 Dec: "Our office is currently closed" was only transcribed once the line had hung up.
    const c = await call(() => ({ kind: "other", why: "" }));
    c.handlers().heard({ text: "Thank you for calling Verizon. Our office is currently closed.", late: true });
    c.handlers().ended("company_hung_up");
    await c.until(() => c.summaries.length === 1);
    expect(c.reads).toHaveLength(0);
    expect(c.summaries[0]).toContain("Our office is currently closed");
  });

  it("gives the summary the call's facts", async () => {
    const c = await call((user) => (user.includes("wait") ? { kind: "hold", announcement: "wait" } : { kind: "other", why: "" }));
    c.heard("Your estimated wait time is four minutes.");
    await c.until(() => has(c.events, "on_hold"));
    c.handlers().ended("company_hung_up");
    await c.until(() => c.summaries.length === 1);
    expect(c.summaries[0]).toContain("Facts:");
    expect(c.summaries[0]).toContain("time on hold: 0:");
    expect(c.summaries[0]).toContain("Air India's line hung up before a person answered");
  });
});

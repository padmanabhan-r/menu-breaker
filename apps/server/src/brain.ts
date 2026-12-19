/**
 * Quick decisions on the call, one small JSON answer each: what did the line just say, and what do we do about it.
 * Kept apart from screen drawing so a key is never waiting on a screen.
 */
import { READ_TIMEOUT_MS, withFallback, type ModelConfig } from "@mb/model";
import type { MenuOption } from "@mb/protocol";

export type Reading =
  | { kind: "menu"; prompt: string; options: MenuOption[]; press: string | null; why: string }
  | { kind: "voice"; prompt: string; say: string; why: string }
  | { kind: "question"; question: string; answerKind: "account_number" | "spoken_answer" | "other"; why: string }
  | { kind: "hold"; announcement: string | null }
  | { kind: "person"; why: string }
  | { kind: "other"; why: string };

/**
 * Most lines the assistant calls are new to it, so every menu is checked the same way. The usual traps: self-service
 * options that ask for a number the caller does not have and then hang up, options that end the call with a text or
 * a new booking, and keys pressed at a notice or a moment the line does not take them.
 */
export const MENU_CHECKLIST = `Checklist for every menu, before choosing "press":
1. Where you are: name this menu by the option that led to it (after "for international travel, press 3", this is the international menu), and read its options for that part of the route.
2. Does the caller have a booking, ticket, order or account number? Only if the goal gives one. Without one, skip self-service options that will ask for one (status lookups, baggage or refund information, manage or change a booking, track an order). Prefer "any other queries", "general inquiries", "all other questions", "customer service", or speaking to an agent or representative.
3. A question (about plans, prices, fees, policies, how something works) needs a person: choose the option that reaches people who answer questions, such as customer service, an agent or representative, or sales. Options that do a task by keypad (activate a phone or SIM, set up or start service, make a payment, track, check a status, add a line) are self-service flows that soon ask for numbers the caller does not have: avoid them. For new service, plans or prices, a sales option ("purchase a new phone", "shop", "sales", "new customer") reaches a sales person. When the caller only has a question about something they already have, never choose an option that makes a new booking or purchase. Never choose one that sends a text message or a web link: those often end the call.
4. An option to pause or take a minute to find a number ("if you need a minute to look it up, press star", "press one when you're ready") is never the way round: it brings the same question back. Without the number, press null and let the line move on; most lines go on without it after a moment.
5. A notice that offers no keys ("this call may be recorded", "visit our website") is "other": press nothing.
6. If the line refused a key, or says it got no response, the entry was invalid, or to try again, answer "menu" again at once with a key the line actually offers: the key pressed last if it still serves the goal (the line missed it), with the last menu's options and any it says again. When it goes on to ask the caller to enter a number ("Sorry, we did not receive any response. Please enter your ticket number"), that is a new question, not a missed key.
7. Lines hang up a few seconds after a menu goes quiet, so a finished menu always gets a key. "press" is null only while the menu is clearly still reading its options.`;

const READ_SYSTEM = `You listen to a customer-service phone line for a caller and decide what each thing the line says is.
Answer only JSON, one of:
{"kind":"menu","prompt":"<what it said, verbatim>","options":[{"keys":"2","label":"Billing"}],"press":"2","why":"<at most eight plain words, e.g. Billing question, or A double charge is a refund>"}
{"kind":"voice","prompt":"<what it said>","say":"<one short sentence to say back, e.g. Change a reservation>","why":"<at most eight plain words>"}
{"kind":"question","question":"<what it asked>","answerKind":"account_number"|"spoken_answer"|"other","why":"..."}
{"kind":"hold","announcement":"<the recorded hold message, or null>"}
{"kind":"person","why":"..."}
{"kind":"other","why":"..."}
Reading the words:
- "Heard since the last action" lists every piece the line said since the caller last pressed a key or spoke, one piece per line. Read them together as one message: a menu often arrives in several pieces, and the line's speech-to-text may split or punctuate them wrongly.
- Speech that is cut off mid-word or mid-sentence is "other": wait for the rest. The exception is words marked "cut off by length": the line is still talking. If they list options with keys, answer "menu" with the options heard so far, but press only an option that exactly matches the goal; otherwise press null and wait for the rest. The key is only pressed once the line goes quiet.
- When the line goes on listing more options of the menu the last key was pressed for, answer "menu" with those options and press null: the key is already in. A new menu is never this.
- "What is known about this line" is advice on how this company's line behaves: prefer the route it describes, but the line's actual words always win.
Menus:
- "menu" when it lists options with keys. List every option heard since the last action, in the order read. "press" is the option that best serves the caller's goal; only keys the line said.
- Once the menu has finished (it offered to repeat itself or go back, or the line says it is waiting for a key), choose the closest option: "any other queries", "general inquiries", an agent or representative, or else 0.
- "To continue in English, press 1" gets that key. Never press a key for another language (español, oprima, appuyez, para).
- Optional extras never get a key: surveys, callbacks, "press 1 to receive a text".
- When the line asks for a number or code the caller's goal does not contain, and this line or the last menu offers a way round it ("for any other queries", "to speak to an agent", 0, "press star to go back"), answer "menu" with every option said in this line plus that way round, and press it. A person can look the booking up; the call must not stall waiting for a number. When the way round is a word to say ("to continue without a membership, please say continue"), answer "voice" with that word. Only when there is no way round is it "question".
- "question" only when it asks for something only the caller knows, such as an account, ticket or confirmation number.
Voice assistants:
- "voice" when an automated or virtual assistant asks the caller to say, in words, what they are calling about, or asks something the goal answers. "say" is one short sentence, the way a person would say it to a phone system.
- When the line lists what you can say ("You can say technical support, billing and payments, or more options"), "say" is exactly one of those phrases, word for word: the closest to the goal, else "more options", "something else" or an agent. Never answer a list of phrases with a sentence of your own.
- A yes-or-no or pick-one question whose answer follows plainly from the goal is "voice", with "say" set to that answer (e.g. "Yes").
- Explain the problem in a few words before asking for a person. Ask for an agent at most twice in a call, never twice in a row, and never repeat a sentence listed under "Said to the line so far".
- On hold, an offer of a call back ("say yes for a call back or no to continue") gets "No": the caller stays in the queue.
- Never guess a fact the goal does not state: say "I'm not sure". Decline offers with "No, thank you". Asked whether it is talking to a bot, say "I'm an automated assistant calling for a customer".
- Never say four or more digits, card numbers, dates of birth, PINs or payment details.
- A short acknowledgement right after the caller spoke ("All right, one moment", "Got it", "Let me look that up") is "other": the system is working, not queueing. So is a voice assistant saying "please hold on while I get that sorted" or "let me check".
People and hold:
- "hold" only for a transfer, a wait time, "the next available agent", "your call is important", "please hold" for an agent, or music.
- "person" only for a live human: someone who gives their own name ("My name is Nidhi. How may I assist you?", "this is James"), or a natural unscripted reply. A recording that says "a representative will be with you" is "hold".
- An automated or virtual assistant ("I'm Delta's virtual assistant", "you can say things like") is never "person": it is "voice", "menu" or "other". Once the line has called itself a virtual, automated or AI assistant, a name it gives is the assistant's, until a transfer is heard. "Are you satisfied with the information I provided?" is the assistant, not a person.
- On hold, recordings are never "person": "your call is important to us", "please continue to hold", "calls may be recorded", "all of our agents are busy", "thank you for your patience", "please stay on the line", "the next available agent", or anything already heard on this call.
- Never invent options or keys that were not said.
${MENU_CHECKLIST}`;

export function parseReading(raw: string): Reading {
  const json = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as Record<string, unknown>;
  switch (json.kind) {
    case "menu": {
      const options = Array.isArray(json.options)
        ? json.options
            .filter((o): o is { keys: unknown; label: unknown } => typeof o === "object" && o !== null)
            .map((o) => ({ keys: String(o.keys), label: String(o.label) }))
            .filter((o) => /^[0-9*#]{1,6}$/.test(o.keys))
        : [];
      // Kept as the model gave it: the call engine checks it against the keys the line offered.
      const press = typeof json.press === "string" && /^[0-9*#]{1,6}$/.test(json.press) ? json.press : null;
      return { kind: "menu", prompt: String(json.prompt ?? ""), options, press, why: String(json.why ?? "") };
    }
    case "voice":
      return { kind: "voice", prompt: String(json.prompt ?? ""), say: String(json.say ?? "").slice(0, 160), why: String(json.why ?? "") };
    case "question": {
      const k = json.answerKind;
      const answerKind = k === "account_number" || k === "spoken_answer" ? k : "other";
      return { kind: "question", question: String(json.question ?? ""), answerKind, why: String(json.why ?? "") };
    }
    case "hold":
      return { kind: "hold", announcement: typeof json.announcement === "string" ? json.announcement : null };
    case "person":
      return { kind: "person", why: String(json.why ?? "") };
    default:
      return { kind: "other", why: String(json.why ?? "") };
  }
}

export interface ReadInput {
  goal: string;
  companyName: string;
  /** What the line said since the last read. */
  heard: string;
  pressedSoFar: string[];
  lastMenu?: MenuOption[];
  /** The key pressed last, for a menu the line may say it missed. */
  lastKey?: string;
  /** The words ran into the length limit while the line was still talking. */
  cutOff?: boolean;
  /** What is known about this company's line, if anything. */
  hint?: string;
  /** Every piece heard since the last key or spoken phrase, oldest first (includes `heard`). */
  heardSince?: string[];
  /** Something the call engine knows that the words do not show, e.g. that the line is now waiting for a key. */
  note?: string;
  /** The line called itself an automated or virtual assistant, and no transfer has been heard since. */
  botLine?: boolean;
  /** The call is in the hold queue. */
  onHold?: boolean;
  /** Things the line already said on this call, for recordings that repeat. */
  heardBefore?: string[];
  /** Sentences already said to the line. */
  saidSoFar?: string[];
}

/** The reader's view of the call at this moment. The line's words come last. */
export function readPrompt(input: ReadInput): string {
  const since = input.heardSince ?? [];
  return [
    `Company: ${input.companyName}`,
    ...(input.hint ? [`What is known about this line: ${input.hint}`] : []),
    `Caller's goal: ${input.goal}`,
    `Keys pressed so far: ${input.pressedSoFar.join(", ") || "none"}`,
    `Key pressed last: ${input.lastKey ?? "none"}`,
    `The last menu: ${input.lastMenu?.length ? input.lastMenu.map((o) => `${o.keys} ${o.label}`).join("; ") : "none yet"}`,
    ...(input.saidSoFar?.length ? [`Said to the line so far: ${input.saidSoFar.map((t) => `"${t}"`).join("; ")}`] : []),
    ...(input.botLine ? ["This line called itself an automated or virtual assistant, and no transfer has been heard since."] : []),
    ...(input.onHold ? ["The call is in the hold queue."] : []),
    ...(input.heardBefore?.length ? [`Already heard on this call: ${input.heardBefore.map((t) => `"${t}"`).join("; ")}`] : []),
    ...(since.length > 1 ? ["Heard since the last action, one piece per line; piece boundaries and punctuation may be wrong:", ...since.map((t) => `- ${t}`)] : []),
    ...(input.cutOff ? ["These words were cut off by length while the line was still talking: more is coming."] : []),
    ...(input.note ? [input.note] : []),
    `The line just said: "${input.heard}"`,
  ].join("\n");
}

export async function readLine(model: ModelConfig, input: ReadInput, signal?: AbortSignal): Promise<Reading> {
  const content = await withFallback(
    model,
    async (p) => {
      const res = await p.client.chat.completions.create(
        {
          model: p.decisionModel,
          temperature: 0,
          // Room for the model to think first, should thinking be on; with it off the answer is about 150 tokens.
          max_tokens: 1500,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: READ_SYSTEM },
            { role: "user", content: readPrompt(input) },
          ],
          ...p.quick,
        },
        { signal, timeout: READ_TIMEOUT_MS, maxRetries: 0 },
      );
      const choice = res.choices[0];
      const text = choice?.message?.content ?? "";
      if (!text.includes("{")) {
        // An empty answer is worth a second try: usually the model ran out of room or stopped early.
        throw new Error(`empty reply from ${p.name} (finish: ${choice?.finish_reason ?? "none"})`);
      }
      if (choice?.finish_reason && choice.finish_reason !== "stop") model.log?.(`read finished with ${choice.finish_reason}`);
      return text;
    },
    { retry: true },
  );
  return parseReading(content);
}

const SUMMARY_SYSTEM = `Summarise a customer-service call for the caller. Answer only JSON:
{"text":"<one sentence>","reference":"<reference or case number exactly as said, or null>","promises":["<each thing the company promised, as said>"]}
Use only what the transcript and the facts contain. The facts say how the call ended and how long it was on hold: never contradict them.`;

export async function summarise(
  model: ModelConfig,
  input: { goal: string; companyName: string; transcript: string; facts?: string },
): Promise<{ text: string; reference?: string; promises: string[] }> {
  const res = await withFallback(model, (p) => p.client.chat.completions.create({
    model: p.decisionModel,
    temperature: 0,
    max_tokens: 1500,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SUMMARY_SYSTEM },
      {
        role: "user",
        content: `Company: ${input.companyName}\nGoal: ${input.goal}\n${input.facts ? `Facts: ${input.facts}\n` : ""}Transcript:\n${input.transcript}`,
      },
    ],
  }));
  const raw = res.choices[0]?.message?.content ?? "{}";
  const json = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as Record<string, unknown>;
  return {
    text: String(json.text ?? ""),
    reference: typeof json.reference === "string" && json.reference ? json.reference : undefined,
    promises: Array.isArray(json.promises) ? json.promises.map(String) : [],
  };
}

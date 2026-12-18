/**
 * Quick decisions on the call, one small JSON answer each: what did the line just say, and what do we do about it.
 * Kept apart from screen drawing so a key is never waiting on a screen.
 */
import { withFallback, type ModelConfig } from "@mb/model";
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
3. When the caller only has a question, never choose an option that makes a new booking or purchase, or that sends a text message or a web link: those often end the call.
4. A notice that offers no keys ("this call may be recorded", "visit our website") is "other": press nothing.
5. If the line refused a key, or says it got no response, the entry was invalid, or to try again, answer "menu" again at once with a key the line actually offers: the key pressed last if it still serves the goal (the line missed it), with the last menu's options and any it says again.`;

const READ_SYSTEM = `You listen to a customer-service phone line for a caller and decide what each thing the line says is.
Answer only JSON, one of:
{"kind":"menu","prompt":"<what it said, verbatim>","options":[{"keys":"2","label":"Billing"}],"press":"2","why":"<at most eight plain words, e.g. Billing question, or A double charge is a refund>"}
{"kind":"voice","prompt":"<what it said>","say":"<two to six words to say back, e.g. Change a reservation>","why":"<at most eight plain words>"}
{"kind":"question","question":"<what it asked>","answerKind":"account_number"|"spoken_answer"|"other","why":"..."}
{"kind":"hold","announcement":"<the recorded hold message, or null>"}
{"kind":"person","why":"..."}
{"kind":"other","why":"..."}
Rules:
- "menu" when it lists options with keys. List every option in the order read. "press" is the option that best serves the caller's goal; null if none fits and no "anything else" or operator option exists.
- "voice" when an automated or virtual assistant asks the caller to say, in words, what they are calling about. "say" is the shortest phrase that serves the caller's goal, the way a person would say it to a phone system. Never a sentence about the caller's personal details.
- An automated or virtual assistant introducing itself ("I'm Delta's virtual assistant", "you can say things like") is never "person": it is "voice", "menu" or "other".
- Speech that is cut off mid-word or mid-sentence is "other": wait for the rest. The exception is words marked "cut off by length": the line is still talking, but if they list options with keys, answer "menu" with the options heard so far and press the best one. The key is only pressed once the line goes quiet.
- When the line goes on listing more options of the menu the last key was pressed for, answer "menu" with those options and press null: the key is already in. A new menu is never this.
- "What is known about this line" is advice on how this company's line behaves: prefer the route it describes, but the line's actual words always win.
- A yes-or-no or pick-one question whose answer follows plainly from the caller's goal is "voice", with "say" set to that answer (e.g. "Yes").
- "question" only when it asks for something only the caller knows, such as an account, ticket or confirmation number.
- When the line asks for a number or code the caller's goal does not contain, and this line or the last menu offers a way round it ("for any other queries", "to speak to an agent", 0, "press star to go back"), answer "menu" with every option said in this line plus that way round, and press it. A person can look the booking up; the call must not stall waiting for a number. Only when there is no way round is it "question".
- A short acknowledgement right after the caller spoke ("All right, one moment", "Got it", "Let me look that up") is "other": the system is working, not queueing.
- "hold" for wait-time messages, "your call is important", "please hold", or music.
- "person" only for a live human: a first name, "how can I help you", a natural unscripted reply. A recording that says "a representative will be with you" is "hold".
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
      const press = typeof json.press === "string" && options.some((o) => o.keys === json.press) ? json.press : null;
      return { kind: "menu", prompt: String(json.prompt ?? ""), options, press, why: String(json.why ?? "") };
    }
    case "voice":
      return { kind: "voice", prompt: String(json.prompt ?? ""), say: String(json.say ?? "").slice(0, 80), why: String(json.why ?? "") };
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

/** The reader's view of the call at this moment. The line's words come last. */
export function readPrompt(input: Parameters<typeof readLine>[1]): string {
  return [
    `Company: ${input.companyName}`,
    ...(input.hint ? [`What is known about this line: ${input.hint}`] : []),
    `Caller's goal: ${input.goal}`,
    `Keys pressed so far: ${input.pressedSoFar.join(", ") || "none"}`,
    `Key pressed last: ${input.lastKey ?? "none"}`,
    `The last menu: ${input.lastMenu?.length ? input.lastMenu.map((o) => `${o.keys} ${o.label}`).join("; ") : "none yet"}`,
    ...(input.cutOff ? ["These words were cut off by length while the line was still talking: more is coming."] : []),
    `The line just said: "${input.heard}"`,
  ].join("\n");
}

export async function readLine(
  model: ModelConfig,
  input: {
    goal: string;
    companyName: string;
    heard: string;
    pressedSoFar: string[];
    lastMenu?: MenuOption[];
    /** The key pressed last, for a menu the line may say it missed. */
    lastKey?: string;
    /** The words ran into the length limit while the line was still talking. */
    cutOff?: boolean;
    /** What is known about this company's line, if anything. */
    hint?: string;
  },
  signal?: AbortSignal,
): Promise<Reading> {
  const res = await withFallback(model, (p) => p.client.chat.completions.create(
    {
      model: p.decisionModel,
      temperature: 0,
      // The model reasons for a few hundred tokens before it answers; too little room and the answer comes back empty.
      max_tokens: 1500,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: READ_SYSTEM },
        {
          role: "user",
          content: readPrompt(input),
        },
      ],
    },
    { signal },
  ));
  return parseReading(res.choices[0]?.message?.content ?? "{}");
}

const SUMMARY_SYSTEM = `Summarise a customer-service call for the caller. Answer only JSON:
{"text":"<one sentence>","reference":"<reference or case number exactly as said, or null>","promises":["<each thing the company promised, as said>"]}
Use only what the transcript contains.`;

export async function summarise(
  model: ModelConfig,
  input: { goal: string; companyName: string; transcript: string },
): Promise<{ text: string; reference?: string; promises: string[] }> {
  const res = await withFallback(model, (p) => p.client.chat.completions.create({
    model: p.decisionModel,
    temperature: 0,
    max_tokens: 1500,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SUMMARY_SYSTEM },
      { role: "user", content: `Company: ${input.companyName}\nGoal: ${input.goal}\nTranscript:\n${input.transcript}` },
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

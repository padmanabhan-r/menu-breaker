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
- Speech that is cut off mid-word or mid-sentence is "other": wait for the rest.
- A yes-or-no or pick-one question whose answer follows plainly from the caller's goal is "voice", with "say" set to that answer (e.g. "Yes").
- "question" only when it asks for something only the caller knows, such as an account, ticket or confirmation number.
- When the line asks for a number or code the caller's goal does not contain, and this line or the last menu offers a way round it ("for any other queries", "to speak to an agent", 0, "press star to go back"), answer "menu" with every option said in this line plus that way round, and press it. A person can look the booking up; the call must not stall waiting for a number. Only when there is no way round is it "question".
- A short acknowledgement right after the caller spoke ("All right, one moment", "Got it", "Let me look that up") is "other": the system is working, not queueing.
- "hold" for wait-time messages, "your call is important", "please hold", or music.
- "person" only for a live human: a first name, "how can I help you", a natural unscripted reply. A recording that says "a representative will be with you" is "hold".
- Never invent options or keys that were not said.`;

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

export async function readLine(
  model: ModelConfig,
  input: { goal: string; companyName: string; heard: string; pressedSoFar: string[]; lastMenu?: MenuOption[] },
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
          content: `Company: ${input.companyName}\nCaller's goal: ${input.goal}\nKeys pressed so far: ${input.pressedSoFar.join(", ") || "none"}\nThe last menu: ${input.lastMenu?.length ? input.lastMenu.map((o) => `${o.keys} ${o.label}`).join("; ") : "none yet"}\nThe line just said: "${input.heard}"`,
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

/**
 * Asks the model for the screen of one moment of the call and streams it, chunk by chunk, as OpenUI Lang.
 * At the end the whole text is parsed against our library; an invalid screen is reported, never hidden.
 */
import { createParser } from "@openuidev/react-lang";
import { library, screenSystemPrompt } from "@mb/ui";
import { withFallback, type ModelConfig } from "@mb/model";
import type { CallEvent, CallMoment } from "@mb/protocol";

const SYSTEM = screenSystemPrompt();
const parser = createParser(library.toJSONSchema(), "Screen");

export interface ScreenRequest {
  goal: string;
  companyName: string;
  events: CallEvent[];
  moment: CallMoment;
  /** What to emphasise, in a sentence. */
  note?: string;
}

export interface ScreenResult {
  text: string;
  valid: boolean;
  errors: unknown[];
  firstChunkMs: number;
  totalMs: number;
}

/** Strips what models sometimes wrap code in. */
export function cleanScreen(text: string): string {
  return text.replace(/^```[a-z-]*\n?|```\s*$/gm, "").trim();
}

export function checkScreen(text: string): { valid: boolean; errors: unknown[] } {
  const result = parser.parse(cleanScreen(text));
  return { valid: result.meta.errors.length === 0 && !!result.root, errors: result.meta.errors };
}

/** After a question, these mean the call has moved past it. */
const MOVED_ON = new Set<CallEvent["type"]>(["menu_heard", "key_pressed", "on_hold", "hold_update", "person_detected", "user_joined"]);

/**
 * The call as a screen is told it. A question the call has moved past (a key, the assistant's words, a menu, hold or a
 * person came after it) is left out with the line's words that asked it and the answer given, so a later screen never
 * brings it back; a hold screen is never told of a question at all. The ended screen hears the whole call.
 */
export function screenEvents(events: CallEvent[], moment: CallMoment): CallEvent[] {
  if (moment === "ended") return events;
  const drop = new Set<number>();
  events.forEach((e, i) => {
    if (e.type !== "question_asked") return;
    const after = events.slice(i + 1);
    const over = after.some((n) => MOVED_ON.has(n.type) || (n.type === "line_said" && n.speaker === "assistant"));
    if (!over && moment !== "hold") return;
    drop.add(i);
    // The line's words that asked it, and any of its words that repeat the question.
    for (let j = i - 1; j >= 0; j--) {
      const p = events[j]!;
      if (p.type === "line_said" && p.speaker !== "assistant") {
        drop.add(j);
        break;
      }
      if (p.type !== "line_said") break;
    }
    const asked = e.text.trim().toLowerCase();
    events.forEach((p, j) => {
      if (p.type === "line_said" && p.speaker !== "assistant" && asked.length >= 8 && p.text.toLowerCase().includes(asked)) drop.add(j);
    });
    // The answer: the assistant's next words, whether the user's or its own request for an agent.
    const answer = after.findIndex((n) => n.type === "line_said" && n.speaker === "assistant");
    const moved = after.findIndex((n) => MOVED_ON.has(n.type));
    if (answer >= 0 && (moved < 0 || answer < moved)) drop.add(i + 1 + answer);
  });
  return events.filter((_, i) => !drop.has(i));
}

export function describeCall(req: ScreenRequest): string {
  const events = screenEvents(req.events, req.moment).map(({ callId: _c, seq: _s, at: _a, ...e }) => e);
  return [
    `Company: ${req.companyName}`,
    `Why the user is calling: ${req.goal}`,
    `The call so far:`,
    JSON.stringify(events, null, 1),
    ``,
    `Moment to draw: ${req.moment}.${req.note ? " " + req.note : ""}`,
  ].join("\n");
}

export async function generateScreen(
  model: ModelConfig,
  req: ScreenRequest,
  onChunk: (text: string) => void,
  signal?: AbortSignal,
): Promise<ScreenResult> {
  const t0 = performance.now();
  let first = 0;
  let text = "";
  // Only the opening of the stream falls back: once chunks have reached the page, a failure is reported, not retried.
  const stream = await withFallback(model, (p) => p.client.chat.completions.create(
    {
      model: p.screenModel,
      stream: true,
      temperature: 0.2,
      max_tokens: 900,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: describeCall(req) },
      ],
    },
    { signal },
  ));
  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content ?? "";
    if (!delta) continue;
    if (!first) first = performance.now() - t0;
    text += delta;
    onChunk(delta);
  }
  const { valid, errors } = checkScreen(text);
  return { text: cleanScreen(text), valid, errors, firstChunkMs: first, totalMs: performance.now() - t0 };
}

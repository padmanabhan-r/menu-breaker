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

function describeCall(req: ScreenRequest): string {
  const events = req.events.map(({ callId: _c, seq: _s, at: _a, ...e }) => e);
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

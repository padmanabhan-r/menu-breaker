/**
 * The call as a map: where it started, every menu the line read, the key that was pressed at each, and where it
 * stands now. Built only from the call's events, so it is exact; the model never draws it.
 */
import { ON_BEHALF, type CallEvent, type CallOutcome, type FailDetail } from "@mb/protocol";

export type OptionState = "taken" | "skipped" | "open";

export type Step =
  | { kind: "start"; company: string }
  /** One menu: what it offered, and which key was pressed. Its options hang below the step before it. */
  | { kind: "menu"; options: { keys: string; label: string; state: OptionState }[] }
  /** A voice menu, answered in words. */
  | { kind: "voice"; said: string | null }
  | { kind: "question"; text: string; answered: boolean; agent?: boolean }
  | { kind: "hold" }
  | { kind: "person"; joined: boolean }
  | { kind: "end"; outcome: CallOutcome; detail: FailDetail | null };

export interface CallMap {
  steps: Step[];
  /** The breadcrumb of option labels taken, for a one-line "where" (Main menu › Billing › Refunds). */
  trail: string[];
}

export function buildMap(events: CallEvent[]): CallMap {
  const steps: Step[] = [];
  const trail: string[] = [];
  let company = "";
  let started = false;
  const last = () => steps.at(-1);

  for (const e of events) {
    switch (e.type) {
      case "call_planned":
        company = e.company.name;
        break;
      case "dialling":
        if (!started) steps.push({ kind: "start", company });
        started = true;
        break;
      case "menu_heard": {
        if (!started) {
          steps.push({ kind: "start", company });
          started = true;
        }
        if (e.options.length === 0) {
          // A voice menu: one step per answer, unless the last step is still waiting for its answer.
          const l = last();
          if (!(l?.kind === "voice" && l.said === null)) steps.push({ kind: "voice", said: null });
          break;
        }
        // The same menu read again (a repeat) replaces the open one rather than adding a level.
        const l = last();
        const options = e.options.map((o) => ({ keys: o.keys, label: o.label, state: "open" as OptionState }));
        if (l?.kind === "menu" && l.options.every((o) => o.state === "open")) l.options = options;
        else steps.push({ kind: "menu", options });
        break;
      }
      case "key_pressed": {
        const l = last();
        if (l?.kind !== "menu") break;
        const hit = l.options.find((o) => o.keys === e.keys);
        if (!hit) break;
        for (const o of l.options) o.state = o === hit ? "taken" : "skipped";
        trail.push(hit.label);
        break;
      }
      case "line_said": {
        const l = last();
        if (e.speaker === "assistant" && l?.kind === "voice" && l.said === null) {
          l.said = e.text;
          trail.push(`“${e.text}”`);
        }
        // Asking for an agent instead of giving the caller's details is not an answer: the user can still give one.
        if (e.speaker === "assistant" && l?.kind === "question") {
          if (e.text === ON_BEHALF) l.agent = true;
          else l.answered = true;
        }
        break;
      }
      case "question_asked":
        steps.push({ kind: "question", text: e.text, answered: false });
        break;
      case "on_hold":
      case "hold_update":
        if (!steps.some((s) => s.kind === "hold")) steps.push({ kind: "hold" });
        break;
      case "person_detected":
        if (!steps.some((s) => s.kind === "person")) steps.push({ kind: "person", joined: false });
        break;
      case "user_joined": {
        const p = steps.find((s) => s.kind === "person");
        if (p?.kind === "person") p.joined = true;
        break;
      }
      case "call_ended":
        steps.push({ kind: "end", outcome: e.outcome, detail: e.detail ?? null });
        break;
    }
  }
  return { steps, trail };
}

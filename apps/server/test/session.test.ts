/**
 * The call engine end to end against the practice line, with a scripted model: no network, no credit.
 */
import { describe, expect, it } from "vitest";
import type { ModelConfig } from "@mb/model";
import { withFallback } from "@mb/model";
import type { CallEvent, ServerMessage } from "@mb/protocol";
import { MENU_EXAMPLE } from "@mb/ui";
import { CallSession } from "../src/session";
import { MISSED_KEY, SimulatedLine } from "../src/line/simulated";
import type { Line, LineHandlers } from "../src/line/types";

type Req = { stream?: boolean; messages: { role: string; content: string }[] };

/** Reads the line the way a careful model would, from keywords in what it heard. */
function decide(heard: string): object {
  if (heard.includes("Welcome")) return { kind: "menu", prompt: heard, options: [{ keys: "2", label: "Billing" }], press: "2", why: "Billing question" };
  if (heard.startsWith("Billing.")) return { kind: "menu", prompt: heard, options: [{ keys: "1", label: "Bill went up" }], press: "1", why: "Bill went up" };
  if (heard.includes("account number")) return { kind: "question", question: heard, answerKind: "account_number", why: "Only you know it" };
  if (heard.includes("Priya")) return { kind: "person", why: "A person gave her name" };
  if (heard.includes("wait") || heard.includes("important")) return { kind: "hold", announcement: heard };
  return { kind: "other", why: "" };
}

function fakeModel(opts: { failMain?: boolean } = {}) {
  const seen: string[] = [];
  const client = (failing: boolean) => ({
    chat: {
      completions: {
        create: async (req: Req) => {
          if (failing) throw new Error("Request timed out.");
          const system = req.messages[0]?.content ?? "";
          const user = req.messages.at(-1)?.content ?? "";
          seen.push(user);
          if (req.stream) {
            return (async function* () {
              for (const line of MENU_EXAMPLE.split("\n")) yield { choices: [{ delta: { content: line + "\n" } }] };
            })();
          }
          if (system.startsWith("Summarise")) return { choices: [{ message: { content: '{"text":"Done.","reference":null,"promises":[]}' } }] };
          const heard = /The line just said: "([\s\S]*)"$/.exec(user)?.[1] ?? "";
          return { choices: [{ message: { content: JSON.stringify(decide(heard)) } }] };
        },
      },
    },
  });
  const main = { client: client(!!opts.failMain), screenModel: "m", decisionModel: "m" };
  const model = {
    ...main,
    name: "nebius",
    provider: "nebius",
    ...(opts.failMain ? { fallback: { name: "openrouter", client: client(false), screenModel: "m", decisionModel: "m" } } : {}),
  } as unknown as ModelConfig;
  return { model, seen };
}

function watch(session: CallSession) {
  const events: CallEvent[] = [];
  const messages: ServerMessage[] = [];
  session.subscribe((m) => {
    messages.push(m);
    if (m.kind === "event") events.push(m.event);
  });
  const until = async (test: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) throw new Error(`timed out; events: ${events.map((e) => e.type).join(", ")}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { events, messages, until };
}

const COMPANY = { name: "Cedar Mobile", number: "+18005550100" };

describe("a call on the practice line", () => {
  it("works the menu, waits on hold, rings the user for a person and ends with real facts", async () => {
    const { model, seen } = fakeModel();
    const session = new CallSession({ id: "t1", company: COMPANY, goal: "My bill went up by $20", line: new SimulatedLine(undefined, 0.01), model });
    const { events, messages, until } = watch(session);
    await session.start();

    await until(() => events.some((e) => e.type === "person_detected"));
    expect(events.filter((e) => e.type === "key_pressed").map((e) => (e as { keys: string }).keys)).toEqual(["2", "1"]);
    expect(events.some((e) => e.type === "on_hold")).toBe(true);
    // The disclosure is said to the person, not at answer time.
    const said = events.filter((e) => e.type === "line_said" && (e as { speaker: string }).speaker === "assistant");
    expect(said.at(-1)).toMatchObject({ text: expect.stringContaining("automated assistant") });

    await session.act({ kind: "join" });
    await until(() => session.done, 6000);
    const ended = events.find((e) => e.type === "call_ended");
    expect(ended).toMatchObject({ outcome: "joined" });
    await until(() => messages.some((m) => m.kind === "screen_start" && m.moment === "ended") && seen.some((s) => s.includes("Moment to draw: ended")));
    const note = seen.find((s) => s.includes("Moment to draw: ended")) ?? "";
    expect(note).toContain("keys and answers given: 2, 1");
    expect(note).toContain("never say what was agreed");
  });

  it("keys a typed number in on the call but never keeps it", async () => {
    const { model, seen } = fakeModel();
    const tree = {
      start: { says: "To pay by card, say or enter your account number now.", answered: "done" },
      done: { says: "Thank you.", then: { after: 100, to: "end" } },
    };
    const line = new SimulatedLine(tree, 0.01);
    const keyed: string[] = [];
    const press = line.pressKeys.bind(line);
    line.pressKeys = async (k: string) => {
      keyed.push(k);
      return press(k);
    };
    const session = new CallSession({ id: "t2", company: COMPANY, goal: "Pay my bill", line, model });
    const { events, until } = watch(session);
    await session.start();
    await until(() => seen.some((s) => s.includes("account number now")) && events.some((e) => e.type === "line_said"));
    await until(() => messages0(events));
    await session.act({ kind: "say", text: "4417 22", private: true });
    expect(keyed).toEqual(["441722"]);
    await until(() => session.done);
    const all = JSON.stringify(events) + seen.join("\n");
    expect(all).not.toContain("441722");
    expect(all).not.toContain("4417");
    expect(all).toContain("(your answer, keyed in)");
  });

  it("reports a busy line as a failed call with the reason", async () => {
    const { model } = fakeModel();
    const busy: Line = {
      dial: async (h: LineHandlers) => void setTimeout(() => h.ended("failed", "busy"), 5),
      pressKeys: async () => {},
      say: async () => {},
      connectUser: async () => {},
      hangUp: async () => {},
    };
    const session = new CallSession({ id: "t3", company: COMPANY, goal: "Anything at all", line: busy, model });
    const { events, until } = watch(session);
    await session.start();
    await until(() => session.done);
    expect(events.find((e) => e.type === "call_ended")).toMatchObject({ outcome: "failed", detail: "busy" });
  });
});

function messages0(events: CallEvent[]): boolean {
  return events.some((e) => e.type === "line_said" && (e as { speaker: string }).speaker === "line");
}

describe("model fallback", () => {
  it("tries the backup once when the main provider fails", async () => {
    const { model } = fakeModel({ failMain: true });
    const logs: string[] = [];
    const out = await withFallback({ ...model, log: (m) => logs.push(m) }, (p) => p.client.chat.completions.create({ model: "m", messages: [{ role: "user", content: 'The line just said: "Welcome"' }] }) as Promise<unknown>);
    expect(out).toBeTruthy();
    expect(logs[0]).toContain("trying openrouter");
  });

  it("throws when there is no backup", async () => {
    const { model } = fakeModel({ failMain: true });
    await expect(withFallback({ ...model, fallback: undefined }, (p) => p.client.chat.completions.create({ model: "m", messages: [] }))).rejects.toThrow("timed out");
  });
});

/** A menu that answers 2 with a thank-you and then hangs up; `menu` adds how the line behaves. */
function airline(menu: object) {
  return {
    start: { says: "Welcome to Test Air. For bookings, press 1. For baggage, press 2.", keys: { "2": "done" }, ...menu },
    done: { says: "Thank you, one moment.", then: { after: 2000, to: "end" } },
  };
}

const keysOf = (events: CallEvent[]) => events.filter((e) => e.type === "key_pressed") as Extract<CallEvent, { type: "key_pressed" }>[];
const reached = (events: CallEvent[]) => events.some((e) => e.type === "line_said" && e.text.startsWith("Thank you"));

describe("keys on a line that ignores them while it talks", () => {
  it("presses only once the line has gone quiet after a long menu", async () => {
    const { model, seen } = fakeModel();
    const line = new SimulatedLine(airline({ talksOn: 3000, deaf: true }), 0.1);
    const session = new CallSession({ id: "k1", company: COMPANY, goal: "My bag is lost", line, model });
    const { events, until } = watch(session);
    await session.start();
    await until(() => reached(events) && session.done);
    expect(keysOf(events).map((e) => e.keys)).toEqual(["2"]);
    expect(line.tones).toHaveLength(1);
    expect(line.tones[0]!.talking).toBe(false);
    // The reader knew the words were cut off while the line was still talking.
    expect(seen.some((s) => s.includes("cut off by length"))).toBe(true);
  });

  it("presses anyway after the longest wait", async () => {
    const { model } = fakeModel();
    const line = new SimulatedLine(airline({ talksOn: 20000 }), 0.1);
    const session = new CallSession({ id: "k2", company: COMPANY, goal: "My bag is lost", line, model });
    const { events, until } = watch(session);
    await session.start();
    await until(() => reached(events));
    const heardAt = events.find((e) => e.type === "line_said")!.at;
    expect(line.tones[0]!.talking).toBe(true);
    // 8 s at a tenth of the time, give or take the timers.
    expect(keysOf(events)[0]!.at - heardAt).toBeGreaterThanOrEqual(700);
    await session.act({ kind: "hang_up" });
  });

  it("presses the same key once more when the line says it got no response", async () => {
    const { model } = fakeModel();
    const line = new SimulatedLine(airline({ loses: 1, noKey: { after: 1500, tries: 3 } }), 0.1);
    const session = new CallSession({ id: "k3", company: COMPANY, goal: "My bag is lost", line, model });
    const { events, until } = watch(session);
    await session.start();
    await until(() => reached(events));
    expect(events.some((e) => e.type === "line_said" && e.text.startsWith(MISSED_KEY))).toBe(true);
    expect(keysOf(events).map((e) => [e.keys, e.reason])).toEqual([
      ["2", "Billing question"],
      ["2", "The line missed it; pressed again"],
    ]);
    await session.act({ kind: "hang_up" });
  });

  it("never presses it a third time", async () => {
    const { model } = fakeModel();
    const line = new SimulatedLine(airline({ loses: 99, noKey: { after: 1500, tries: 3 } }), 0.1);
    const session = new CallSession({ id: "k4", company: COMPANY, goal: "My bag is lost", line, model });
    const { events, until } = watch(session);
    await session.start();
    await until(() => session.done);
    expect(events.filter((e) => e.type === "line_said" && e.text.startsWith(MISSED_KEY))).toHaveLength(2);
    expect(keysOf(events).map((e) => e.keys)).toEqual(["2", "2"]);
    expect(line.tones).toHaveLength(2);
    expect(events.find((e) => e.type === "call_ended")).toMatchObject({ outcome: "missed" });
  });

  it("gives no new key for the rest of a menu said before the key went in", async () => {
    const { model } = fakeModel();
    let h: LineHandlers | null = null;
    const pressed: string[] = [];
    const line: Line = {
      dial: async (handlers) => void (h = handlers),
      pressKeys: async (k) => void pressed.push(k),
      say: async () => {},
      connectUser: async () => {},
      hangUp: async () => h?.ended("hung_up"),
    };
    const session = new CallSession({ id: "k5", company: COMPANY, goal: "My bag is lost", line, model });
    const { events, until } = watch(session);
    await session.start();
    h!.answered();
    const startedAt = Date.now() - 1000;
    h!.heard({ text: "Welcome to Test Air. For bookings, press 1. For baggage, press 2.", capped: true, startedAt });
    await until(() => pressed.length === 1);
    // The rest of the same menu, which began before the key went in.
    h!.heard({ text: "Welcome again: for anything else, press 2.", startedAt: startedAt + 500 });
    await until(() => events.filter((e) => e.type === "menu_heard").length === 2);
    await new Promise((r) => setTimeout(r, 50));
    expect(pressed).toEqual(["2"]);
    await session.act({ kind: "hang_up" });
  });
});

describe("what is known about a line", () => {
  it("reaches the reader as advice", async () => {
    const { model, seen } = fakeModel();
    const hint = "Its baggage option asks for a ticket number and hangs up; 3, then 6, then 5 reaches a person.";
    const session = new CallSession({ id: "h1", company: COMPANY, hint, goal: "My bag is lost", line: new SimulatedLine(undefined, 0.01), model });
    const { until } = watch(session);
    await session.start();
    await until(() => seen.some((s) => s.includes("The line just said")));
    const prompt = seen.find((s) => s.includes("The line just said")) ?? "";
    expect(prompt).toContain(`What is known about this line: ${hint}`);
    await session.act({ kind: "hang_up" });
  });
});

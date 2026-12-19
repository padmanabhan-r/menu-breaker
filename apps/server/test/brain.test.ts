/**
 * What the reader is told about each moment on a line it has never heard before. The model is a stand-in that keeps
 * the messages it was sent: no network, no credit.
 */
import { describe, expect, it } from "vitest";
import type { ModelConfig } from "@mb/model";
import { MENU_CHECKLIST, readLine, readPrompt } from "../src/brain";

type Msg = { role: string; content: string };

function capture(reply: object) {
  const sent: Msg[][] = [];
  const main = {
    client: {
      chat: {
        completions: {
          create: async (req: { messages: Msg[] }) => {
            sent.push(req.messages);
            return { choices: [{ message: { content: JSON.stringify(reply) } }] };
          },
        },
      },
    },
    screenModel: "m",
    decisionModel: "m",
  };
  return { model: { ...main, name: "nebius", provider: "nebius" } as unknown as ModelConfig, sent };
}

const INTERNATIONAL =
  "To inquire about booking, press one. For baggage-related information, press two. For refunds, press three. For check-in assistance, press four. To share feedback or make complaints, press five. For any other queries, press six.";

describe("the reader on an unfamiliar line", () => {
  it("checks every menu against the checklist, with the route so far and no ticket number in the goal", async () => {
    const { model, sent } = capture({ kind: "menu", prompt: INTERNATIONAL, options: [{ keys: "6", label: "Any other queries" }], press: "6", why: "No ticket number; general queries" });
    const reading = await readLine(model, {
      goal: "My checked bag did not arrive on my flight from Delhi to Newark",
      companyName: "Air India",
      heard: INTERNATIONAL,
      pressedSoFar: ["3"],
      lastKey: "3",
      lastMenu: [
        { keys: "1", label: "First and business class" },
        { keys: "2", label: "Domestic travel" },
        { keys: "3", label: "International travel" },
      ],
    });
    expect(reading).toMatchObject({ kind: "menu", press: "6" });
    const [system, user] = sent[0]!;
    expect(system!.content).toContain(MENU_CHECKLIST);
    for (const rule of ["name this menu by the option that led to it", "skip self-service options that will ask for one", "any other queries", "never choose an option that makes a new booking", "A notice that offers no keys", "answer \"menu\" again at once",
      // Verizon, 19 Dec: "start new prepaid service" led to keypad activation and a ZIP code; "purchase a new phone" is sales.
      "activate a phone or SIM", "a sales option (\"purchase a new phone\""]) {
      expect(system!.content).toContain(rule);
    }
    expect(user!.content).toContain("Key pressed last: 3");
    expect(user!.content).toContain("3 International travel");
    expect(user!.content).toContain(`The line just said: "${INTERNATIONAL}"`);
    expect(user!.content).not.toContain("cut off by length");
    expect(user!.content).not.toContain("What is known about this line");
  });

  it("says when the words were cut off while the line was still talking", async () => {
    const { model, sent } = capture({ kind: "other", why: "" });
    await readLine(model, { goal: "A refund", companyName: "Air India", heard: INTERNATIONAL.slice(0, 120), pressedSoFar: [], cutOff: true });
    expect(sent[0]![1]!.content).toContain("cut off by length while the line was still talking");
  });

  it("passes on what is known about the line, before the goal", async () => {
    const { model, sent } = capture({ kind: "other", why: "" });
    const hint = "Its baggage option asks for a ticket number and hangs up.";
    await readLine(model, { goal: "Lost bag", companyName: "Air India", heard: "Welcome to Air India.", pressedSoFar: [], hint });
    const user = sent[0]![1]!.content;
    expect(user).toContain(`What is known about this line: ${hint}`);
    expect(user.indexOf(hint)).toBeLessThan(user.indexOf("Caller's goal"));
  });
});

describe("fast reads", () => {
  function flaky(replies: (string | Error)[]) {
    const reqs: { body: Record<string, unknown>; opts: Record<string, unknown> }[] = [];
    const logs: string[] = [];
    const client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>, opts: Record<string, unknown>) => {
            reqs.push({ body, opts });
            const r = replies.shift() ?? "{}";
            if (r instanceof Error) throw r;
            return { choices: [{ message: { content: r }, finish_reason: r ? "stop" : "length" }] };
          },
        },
      },
    };
    const model = {
      client,
      screenModel: "m",
      decisionModel: "m",
      quick: { chat_template_kwargs: { thinking: false } },
      name: "nebius",
      provider: "nebius",
      log: (m: string) => logs.push(m),
    } as unknown as ModelConfig;
    return { model, reqs, logs };
  }
  const input = { goal: "Lost bag", companyName: "Air India", heard: "For baggage, press two.", pressedSoFar: [] };

  it("asks with the model's thinking off and a short limit", async () => {
    const { model, reqs } = flaky(['{"kind":"other","why":""}']);
    await readLine(model, input);
    expect(reqs[0]!.body.chat_template_kwargs).toEqual({ thinking: false });
    expect(reqs[0]!.opts).toMatchObject({ timeout: 5000, maxRetries: 0 });
  });

  it("tries once more at once when a read times out and there is no backup", async () => {
    const { model, reqs, logs } = flaky([new Error("Request timed out."), '{"kind":"menu","options":[{"keys":"2","label":"Baggage"}],"press":"2"}']);
    expect(await readLine(model, input)).toMatchObject({ kind: "menu", press: "2" });
    expect(reqs).toHaveLength(2);
    expect(logs[0]).toContain("trying nebius again");
  });

  it("treats an empty answer as a failure worth one more try", async () => {
    const { model, reqs, logs } = flaky(["", '{"kind":"other","why":""}']);
    expect(await readLine(model, input)).toMatchObject({ kind: "other" });
    expect(reqs).toHaveLength(2);
    expect(logs[0]).toContain("empty reply from nebius (finish: length)");
  });

  it("lists every piece heard since the last action, and what the engine knows", () => {
    const prompt = readPrompt({ ...input, heardSince: ["For refunds, press three.", "For baggage, press two."], note: "The line is waiting for a key now.", botLine: true });
    expect(prompt).toContain("Heard since the last action, one piece per line; piece boundaries and punctuation may be wrong:\n- For refunds, press three.\n- For baggage, press two.");
    expect(prompt).toContain("This line called itself an automated or virtual assistant");
    expect(prompt.endsWith('The line just said: "For baggage, press two."')).toBe(true);
  });
});

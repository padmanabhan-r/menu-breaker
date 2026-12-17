/**
 * Measures the model on our two jobs: drawing a screen in OpenUI Lang, and choosing a key from a phone menu.
 * Prints validity, time to first token, total time and tokens. Costs a fraction of a cent per run.
 *
 *   pnpm exec tsx --env-file=.env scripts/screen-probe.ts [runs]
 */
import { createParser } from "@openuidev/react-lang";
import { library, screenSystemPrompt } from "@mb/ui";
import { modelConfig } from "@mb/model";

const runs = Number(process.argv[2] ?? 3);
const cfg = modelConfig();
const parser = createParser(library.toJSONSchema(), "Screen");
const system = screenSystemPrompt();

const CALL_SO_FAR = {
  company: { name: "Cedar Mobile", number: "+18885550199" },
  goal: "My phone bill went up by $20 this month and I don't know why",
  events: [
    { type: "answered" },
    { type: "line_said", speaker: "line", text: "Welcome to Cedar Mobile. To pay your bill, press 1. For questions about your bill or a charge, press 2. For technical support, press 3. To upgrade your phone, press 4." },
    { type: "key_pressed", keys: "2", reason: "The user is asking about a bill increase", by: "assistant" },
  ],
};

const TASKS = [
  { moment: "menu", note: "Draw the menu the line just read, with the assistant's pick." },
  { moment: "hold", note: "The line said: 'All of our agents are busy. Your estimated wait time is 12 minutes.' The assistant has been on hold for 95 seconds." },
];

async function screenRun(task: (typeof TASKS)[number]) {
  const t0 = performance.now();
  let first = 0;
  let text = "";
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  const stream = await cfg.client.chat.completions.create({
    model: cfg.screenModel,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.2,
    messages: [
      { role: "system", content: system },
      { role: "user", content: `Call so far:\n${JSON.stringify(CALL_SO_FAR, null, 1)}\n\nMoment: ${task.moment}. ${task.note}` },
    ],
  });
  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content ?? "";
    if (delta && !first) first = performance.now() - t0;
    text += delta;
    if (chunk.usage) usage = chunk.usage;
  }
  const total = performance.now() - t0;
  const cleaned = text.replace(/^```[a-z-]*\n?|```\s*$/gm, "").trim();
  const result = parser.parse(cleaned);
  const errors = result.meta.errors;
  return { first, total, valid: errors.length === 0 && !!result.root, errors, usage, fenced: cleaned !== text.trim(), text: cleaned };
}

async function decisionRun() {
  const t0 = performance.now();
  const res = await cfg.client.chat.completions.create({
    model: cfg.decisionModel,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: 'You press keys on a phone menu for a caller. Answer only JSON: {"keys": string, "why": string}.' },
      { role: "user", content: `Goal: ${CALL_SO_FAR.goal}\nThe line said: "To pay your bill, press 1. For questions about your bill or a charge, press 2. For technical support, press 3. To upgrade your phone, press 4."` },
    ],
  });
  const total = performance.now() - t0;
  const raw = res.choices[0]?.message?.content ?? "";
  let keys = "?";
  try { keys = JSON.parse(raw).keys; } catch { /* reported below */ }
  return { total, keys, right: keys === "2", usage: res.usage };
}

console.log(`provider ${cfg.provider} · screens ${cfg.screenModel} · decisions ${cfg.decisionModel} · runs ${runs}`);
const rows: string[] = [];
for (const task of TASKS) {
  for (let i = 0; i < runs; i++) {
    const r = await screenRun(task);
    rows.push(`screen ${task.moment}#${i + 1}: valid=${r.valid} first=${(r.first / 1000).toFixed(2)}s total=${(r.total / 1000).toFixed(2)}s in=${r.usage?.prompt_tokens} out=${r.usage?.completion_tokens} fenced=${r.fenced}`);
    console.log(rows.at(-1));
    if (!r.valid) console.log("  errors:", JSON.stringify(r.errors).slice(0, 500));
    if (i === 0) console.log(r.text.split("\n").map((l) => "  | " + l).join("\n"));
  }
}
for (let i = 0; i < runs; i++) {
  const d = await decisionRun();
  console.log(`decision #${i + 1}: keys=${d.keys} right=${d.right} total=${(d.total / 1000).toFixed(2)}s in=${d.usage?.prompt_tokens} out=${d.usage?.completion_tokens}`);
}

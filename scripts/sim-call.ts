/**
 * Runs a whole call against the simulated company with the real model, and prints what happened.
 *   pnpm exec tsx --env-file=.env scripts/sim-call.ts [goal]
 */
import { modelConfig } from "@mb/model";
import { CallSession } from "../apps/server/src/session";
import { SimulatedLine } from "../apps/server/src/line/simulated";

const goal = process.argv[2] ?? "My phone bill went up by $20 this month and I don't know why";
const line = new SimulatedLine(undefined, 0.25);
const session = new CallSession({
  id: "sim",
  company: { name: "Cedar Mobile", number: "+18885550199", hours: "Every day, 7am–11pm Eastern" },
  goal,
  line,
  model: modelConfig(),
  log: (m) => console.log("   ·", m),
});
const screens = new Map<string, string>();
const t0 = Date.now();
const stamp = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + "s";
session.subscribe((m) => {
  if (m.kind === "event") {
    const { callId: _c, seq: _s, at: _a, ...e } = m.event;
    console.log(stamp(), "event", JSON.stringify(e).slice(0, 160));
    if (e.type === "user_joined") setTimeout(() => void line.hangUp(), 1000);
  } else if (m.kind === "screen_start") screens.set(m.screenId, "");
  else if (m.kind === "screen_chunk") screens.set(m.screenId, (screens.get(m.screenId) ?? "") + m.text);
  else if (m.kind === "screen_end") {
    console.log(stamp(), `screen ${m.screenId} valid=${m.valid}`);
    console.log((screens.get(m.screenId) ?? "").split("\n").map((l) => "        | " + l).join("\n"));
  }
});
await session.start();
const wait = setInterval(() => {
  const ended = session.history.find((m) => m.kind === "screen_start" && m.moment === "ended");
  if (ended && ended.kind === "screen_start" && session.history.some((m) => m.kind === "screen_end" && m.screenId === ended.screenId)) {
    clearInterval(wait);
    process.exit(0);
  }
}, 200);
setTimeout(() => { console.log("timed out"); process.exit(1); }, 90000);

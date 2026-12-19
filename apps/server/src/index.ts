/**
 * The call server. Starts calls, streams each call's events and generated screens to the page over a WebSocket,
 * and passes the user's taps back to the call.
 *
 *   POST /api/calls            { goal, line: "practice" }  → { id }
 *                              { goal, line: "phone", company: { name, number } } with header x-mb-key  → { id }
 *   GET  /api/calls/:id/live   WebSocket: ServerMessage out, PageAction in
 *   GET  /api/health           which model is in use, how many calls are running
 */
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import formbody from "@fastify/formbody";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import twilio from "twilio";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { modelConfig } from "@mb/model";
import type { AudioTrack, PageAction, PageControl } from "@mb/protocol";
import { dialable as dialRule } from "./line/dial-rules";
import { CallSession, DISCLOSURE, ENDING_NOTICE } from "./session";
import { findCompany, lookupAvailable } from "./lookup";
import { CEDAR_ASSISTANT, SimulatedLine } from "./line/simulated";
import { speech, speechWav, voiceAvailable } from "./voice";
import { COMPANIES, display, listedCompany } from "./companies";
import { browserJoin, joinToken, TwilioLine, twilioConfig, twilioLines, type JoinBy } from "./line/twilio";
import type { Line } from "./line/types";

const PORT = Number(process.env.MB_PORT ?? process.env.PORT ?? 8787);
/** Practice calls are free to try but spend model credit: each address may start a few an hour. */
const PRACTICE_PER_HOUR = Number(process.env.MB_PRACTICE_PER_HOUR ?? 6);
const practiceStarts = new Map<string, number[]>();
/** For trying the page locally: MB_PRACTICE_SCENARIO=details puts a voice assistant that asks for your name on the practice line. */
const PRACTICE_TREE = process.env.MB_PRACTICE_SCENARIO === "details" ? CEDAR_ASSISTANT : undefined;

/** Company lookups are a paid search each, so visitors get a few an hour; the owner's key is not limited. */
const LOOKUPS_PER_HOUR = Number(process.env.MB_LOOKUPS_PER_HOUR ?? 5);
const lookupStarts = new Map<string, number[]>();
/** Numbers the lookup found on the web, with the page each came from: visitors may call these as well as the listed companies. */
const foundNumbers = new Set<string>();
const toE164 = (display: string) => `+1${display.replace(/\D/g, "").slice(-10)}`;

function underLimit(starts: Map<string, number[]>, ip: string, perHour: number): boolean {
  const hourAgo = Date.now() - 3_600_000;
  const recent = (starts.get(ip) ?? []).filter((t) => t > hourAgo);
  if (recent.length >= perHour) return false;
  recent.push(Date.now());
  starts.set(ip, recent);
  return true;
}

const practiceAllowed = (ip: string) => underLimit(practiceStarts, ip, PRACTICE_PER_HOUR);

/**
 * Real calls by visitors: only to a listed company, joined in the browser, a couple an hour from one address, a
 * cap a day for the whole server, and shorter than the owner's. Off unless MB_PUBLIC_CALLS=1.
 */
const PUBLIC_CALLS = process.env.MB_PUBLIC_CALLS === "1";
const PUBLIC_PER_HOUR = Number(process.env.MB_PUBLIC_PER_HOUR ?? 2);
const PUBLIC_PER_DAY = Number(process.env.MB_PUBLIC_PER_DAY ?? 20);
const PUBLIC_LIMIT_S = 20 * 60;
const publicStarts = new Map<string, number[]>();
const publicToday = { day: "", count: 0 };
function publicAllowed(ip: string): string | null {
  const day = new Date().toISOString().slice(0, 10);
  if (publicToday.day !== day) Object.assign(publicToday, { day, count: 0 });
  if (publicToday.count >= PUBLIC_PER_DAY) return "Today's real calls are used up. Watch the sample call, or come back tomorrow.";
  if (!underLimit(publicStarts, ip, PUBLIC_PER_HOUR)) return "That's a lot of real calls from here. Try again in an hour, or watch the sample call.";
  publicToday.count++;
  return null;
}
/** Calls spend model credit, so only a few run at once and each is dropped a while after it ends. */
const MAX_RUNNING = Number(process.env.MB_MAX_CALLS ?? 3);
const KEEP_AFTER_END_MS = 10 * 60_000;
const MAX_CALL_MS = 30 * 60_000;

const PRACTICE_COMPANY = { name: "Cedar Mobile", number: "+18885550199", hours: "Every day, 7am–11pm Eastern" };

const model = modelConfig();
const phone = twilioConfig();
/** Real calls cost money, so only someone holding this key can place one. Printed at start when not set. */
const LIVE_KEY = process.env.MB_LIVE_KEY ?? randomBytes(12).toString("base64url");
/** Numbers a real call may never dial: the old helpline, which runs on another server. */
const NEVER_DIAL = new Set([process.env.DEMO_HELPLINE_PHONE_NUMBER].filter(Boolean));
/** Extra numbers allowed for testing, comma separated, beside US and Canadian toll-free ones. */
const TEST_NUMBERS = new Set((process.env.MB_TEST_NUMBERS ?? "").split(",").map((n) => n.trim()).filter(Boolean));

function keyOk(given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(LIVE_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

const dialable = (number: string) => dialRule(number, NEVER_DIAL as Set<string>, TEST_NUMBERS);
const calls = new Map<string, CallSession>();
/** Each running call's line, for listening in. */
const lines = new Map<string, Line>();

// Behind a host's proxy (MB_TRUST_PROXY=1) the caller's address comes from X-Forwarded-For.
const app = Fastify({ logger: { level: process.env.MB_LOG ?? "info" }, trustProxy: process.env.MB_TRUST_PROXY === "1" });
await app.register(websocket);
await app.register(formbody);

function running(): number {
  let n = 0;
  for (const c of calls.values()) if (!c.done) n++;
  return n;
}

app.get("/api/health", async () => ({
  ok: true,
  provider: model.provider,
  model: model.screenModel,
  running: running(),
  max: MAX_RUNNING,
  phone: Boolean(phone),
  publicCalls: PUBLIC_CALLS && browserJoin(phone),
  browserJoin: browserJoin(phone),
  voice: voiceAvailable(),
  lookup: lookupAvailable(),
}));

/** Lines made in the assistant's voice, fetched by Twilio to play into a call. Names are hashes, so unguessable. */
app.get<{ Params: { name: string } }>("/voice/:name.wav", async (req, reply) => {
  const wav = speechWav(req.params.name);
  return wav ? reply.type("audio/wav").header("cache-control", "public, max-age=86400").send(wav) : reply.code(404).send();
});

/** The listed companies, for the page's picker. */
app.get("/api/companies", async () => COMPANIES.map((c) => ({ id: c.id, name: c.name, short: c.short, kind: c.kind, display: display(c.number) })));

app.post<{ Body: { name?: unknown; goal?: unknown } }>("/api/lookup", async (req, reply) => {
  if (!lookupAvailable()) return reply.code(503).send({ error: "Company lookup is not set up on this server." });
  const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 60) : "";
  const goal = typeof req.body?.goal === "string" ? req.body.goal.trim().slice(0, 300) : "";
  if (name.length < 2) return reply.code(400).send({ error: "Type the company's name." });
  if (!keyOk(req.headers["x-mb-key"]) && !underLimit(lookupStarts, req.ip, LOOKUPS_PER_HOUR)) {
    return reply.code(429).send({ error: "That's a lot of lookups from here. Try again in an hour." });
  }
  try {
    const found = await findCompany(model, process.env.MONID_API_KEY!, { name, goal }, (m) => app.log.info(m));
    if (!found) return reply.code(404).send({ error: `No customer-service number for ${name} turned up. Pick a listed company instead.` });
    foundNumbers.add(found.number);
    for (const o of found.others) foundNumbers.add(toE164(o.display));
    return found;
  } catch (e) {
    app.log.warn(`lookup failed: ${String(e)}`);
    return reply.code(502).send({ error: "The lookup didn't work just now. Try again, or pick a listed company." });
  }
});

app.get<{ Querystring: { key?: string } }>("/api/live-key", async (req) => ({ ok: keyOk(req.query.key) }));

interface StartBody {
  goal?: unknown;
  line?: unknown;
  company?: { id?: unknown; name?: unknown; number?: unknown };
  /** How to join once a person answers: "browser" (any visitor) or "phone" (the owner's own phone). */
  join?: unknown;
  /** The owner's test runs: "end_on_person" apologises to a person who answers and hangs up, ringing nobody. */
  test?: unknown;
}

app.post<{ Body: StartBody }>("/api/calls", async (req, reply) => {
  const goal = typeof req.body?.goal === "string" ? req.body.goal.trim().slice(0, 300) : "";
  if (goal.length < 4) return reply.code(400).send({ error: "Say in a few words what the call is about." });
  if (running() >= MAX_RUNNING) return reply.code(429).send({ error: "Too many calls are running. Try again in a minute." });

  const id = randomUUID().slice(0, 8);
  const log = (m: string) => app.log.info({ call: id }, m);
  let line: Line;
  let company = PRACTICE_COMPANY;
  let hint: string | undefined;
  let endOnPerson = false;
  if (req.body?.line === "practice") {
    if (!practiceAllowed(req.ip)) {
      return reply.code(429).send({ error: "That's a lot of practice calls from here. Try again in an hour, or watch the sample." });
    }
    line = new SimulatedLine(PRACTICE_TREE, 1, voiceAvailable());
  } else if (req.body?.line === "phone") {
    if (!phone) return reply.code(503).send({ error: "Real calls are not set up on this server." });
    const owner = keyOk(req.headers["x-mb-key"]);
    // A listed company is called on its known number; any other is the owner's to type.
    const listed = listedCompany(req.body.company?.id);
    if (!owner) {
      if (!PUBLIC_CALLS || !browserJoin(phone)) return reply.code(403).send({ error: "Real calls are placed by this server's owner for now." });
      // Beside the listed companies, a visitor may call a number the lookup found on the web, never one typed in.
      const number = typeof req.body.company?.number === "string" ? req.body.company.number.replace(/[^\d+]/g, "") : "";
      if (!listed && !foundNumbers.has(number)) return reply.code(403).send({ error: "Pick a listed company, or find the company's number first." });
      const refused = publicAllowed(req.ip);
      if (refused) return reply.code(429).send({ error: refused });
    }
    // Visitors always join in the browser; the owner may have their own phone rung instead.
    const joinBy: JoinBy = owner && (req.body.join === "phone" || !browserJoin(phone)) ? "phone" : "browser";
    const name = listed?.name ?? (typeof req.body.company?.name === "string" ? req.body.company.name.trim().slice(0, 60) : "");
    const number = listed?.number ?? (typeof req.body.company?.number === "string" ? req.body.company.number.replace(/[^\d+]/g, "") : "");
    if (!name) return reply.code(400).send({ error: "Which company should it call?" });
    if (!dialable(number)) {
      return reply.code(400).send({ error: "Only US and Canadian toll-free numbers can be called, written like +18005551234." });
    }
    company = { name, number, hours: "" };
    hint = listed?.hint;
    endOnPerson = process.env.MB_NO_RING === "1" || (owner && req.body.test === "end_on_person");
    line = new TwilioLine(id, number, name, phone, log, joinBy, owner ? undefined : PUBLIC_LIMIT_S, endOnPerson);
    joinBys.set(id, joinBy);
  } else {
    return reply.code(400).send({ error: "Choose the practice line or a real company." });
  }

  const session = new CallSession({
    id,
    company,
    hint,
    goal,
    line,
    model,
    log,
    endOnPerson,
  });
  calls.set(id, session);
  lines.set(id, line);
  // A call that never ends on its own is hung up, so it cannot spend credit forever.
  const limit = setTimeout(() => void line.hangUp(), MAX_CALL_MS);
  const sweep = setInterval(() => {
    if (!session.done) return;
    clearInterval(sweep);
    clearTimeout(limit);
    lines.delete(id);
    setTimeout(() => calls.delete(id), KEEP_AFTER_END_MS);
  }, 5000);
  void session.start().catch((e) => app.log.error({ call: id }, String(e)));
  return { id, join: joinBys.get(id) ?? null };
});

/** How each real call's user joins, for the page. */
const joinBys = new Map<string, JoinBy>();

/** A browser-joining call's page asks for this once, so it can be rung when a person answers. */
app.get<{ Params: { id: string } }>("/api/calls/:id/token", async (req, reply) => {
  const line = twilioLines.get(req.params.id);
  if (!phone || !line || line.joinBy !== "browser" || !browserJoin(phone)) return reply.code(404).send({ error: "No such call." });
  return { token: joinToken(phone, req.params.id) };
});

const ACTIONS = new Set(["press_key", "say", "join", "take_over", "hang_up"]);

function readControl(raw: string): PageControl | null {
  try {
    const c = JSON.parse(raw) as PageControl;
    return c && c.kind === "listen" ? { kind: "listen", on: c.on === true } : null;
  } catch {
    return null;
  }
}

function readAction(raw: string): PageAction | null {
  try {
    const a = JSON.parse(raw) as PageAction;
    if (!a || typeof a !== "object" || !ACTIONS.has(a.kind)) return null;
    if (a.kind === "press_key" && typeof a.keys !== "string") return null;
    if (a.kind === "say" && typeof a.text !== "string") return null;
    if (a.kind === "say") return { kind: "say", text: a.text, private: a.private === true };
    return a;
  } catch {
    return null;
  }
}

app.get<{ Params: { id: string } }>("/api/calls/:id/live", { websocket: true }, (socket, req) => {
  const session = calls.get(req.params.id);
  if (!session) {
    socket.close(4404, "No such call");
    return;
  }
  // A page that connects late, or reconnects, is sent the whole call so far first.
  const stop = session.subscribe((m) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
  });
  // Listening in: the call's audio, gathered into 100 ms pieces per side, goes to this page only.
  let unlisten: (() => void) | null = null;
  const pending: Record<AudioTrack, Buffer[]> = { company: [], assistant: [] };
  const flush = setInterval(() => {
    for (const track of ["company", "assistant"] as const) {
      if (!pending[track].length || socket.readyState !== socket.OPEN) continue;
      socket.send(JSON.stringify({ kind: "audio", track, data: Buffer.concat(pending[track].splice(0)).toString("base64") }));
    }
  }, 100);
  socket.on("message", (data) => {
    const control = readControl(String(data));
    if (control) {
      unlisten?.();
      unlisten = null;
      const line = lines.get(session.id);
      if (control.on && line?.listen) unlisten = line.listen((track, b64) => pending[track].push(Buffer.from(b64, "base64")));
      return;
    }
    const action = readAction(String(data));
    if (action) void session.act(action).catch((e) => app.log.warn({ call: session.id }, String(e)));
  });
  // A long hold can be quiet for minutes; pings keep proxies and tunnels from closing the page's connection.
  const ping = setInterval(() => socket.ping(), 25_000);
  socket.on("close", () => {
    clearInterval(ping);
    clearInterval(flush);
    unlisten?.();
    stop();
  });
});

// ── Twilio: call status, the user's ring, and the company's audio ─────────────────────────────────────────

/** Rejects any webhook not signed by Twilio for this exact URL. */
function fromTwilio(req: { headers: Record<string, unknown>; url: string; body: unknown }): boolean {
  if (!phone) return false;
  const signature = String(req.headers["x-twilio-signature"] ?? "");
  return twilio.validateRequest(phone.authToken, signature, `${phone.publicUrl}${req.url}`, (req.body ?? {}) as Record<string, string>);
}

type Hook = { Params: { id: string }; Body: Record<string, string> };

function twiml(reply: { type: (t: string) => { send: (b: string) => unknown } }, body: string) {
  return reply.type("text/xml").send(body);
}

app.post<Hook>("/twilio/status/:id", async (req, reply) => {
  if (!fromTwilio(req)) return reply.code(403).send();
  twilioLines.get(req.params.id)?.status(req.body.CallStatus ?? "");
  return reply.code(204).send();
});

app.post<Hook>("/twilio/whisper/:id", async (req, reply) => {
  if (!fromTwilio(req)) return reply.code(403).send();
  const line = twilioLines.get(req.params.id);
  return twiml(reply, line ? line.whisperTwiml() : "<Response><Hangup/></Response>");
});

app.post<Hook>("/twilio/join/:id", async (req, reply) => {
  if (!fromTwilio(req)) return reply.code(403).send();
  const line = twilioLines.get(req.params.id);
  return twiml(reply, line ? line.joinTwiml(req.body.Digits ?? "") : "<Response><Hangup/></Response>");
});

app.post<Hook>("/twilio/client-answered/:id", async (req, reply) => {
  if (!fromTwilio(req)) return reply.code(403).send();
  if (req.body.CallStatus === "in-progress") twilioLines.get(req.params.id)?.clientAnswered();
  return reply.code(204).send();
});

app.post<Hook>("/twilio/dial-done/:id", async (req, reply) => {
  if (!fromTwilio(req)) return reply.code(403).send();
  const line = twilioLines.get(req.params.id);
  return twiml(reply, line ? line.dialDoneTwiml() : "<Response><Hangup/></Response>");
});

// The Media Stream. Its first message names the call; a stream for an unknown call is closed.
app.get("/twilio/media", { websocket: true }, (socket) => {
  let line: TwilioLine | undefined;
  socket.on("message", (data) => {
    let m: { event?: string; start?: { customParameters?: { callId?: string } }; media?: { payload?: string; track?: string } };
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    if (m.event === "start") {
      line = twilioLines.get(m.start?.customParameters?.callId ?? "");
      if (!line) return socket.close();
      line.streamStarted();
    } else if (m.event === "media" && m.media?.payload) line?.media(m.media.payload, m.media.track);
    else if (m.event === "stop") line?.streamStopped();
  });
});

// In production the server also serves the built page, so one process runs the whole app.
const WEB_DIST = fileURLToPath(new URL("../../web/dist/", import.meta.url));
if (existsSync(WEB_DIST)) {
  await app.register(fastifyStatic, { root: WEB_DIST, wildcard: false });
  app.setNotFoundHandler((req, reply) =>
    req.method === "GET" && !req.url.startsWith("/api/") && !req.url.startsWith("/twilio/")
      ? reply.sendFile("index.html")
      : reply.code(404).send({ error: "Not found" }),
  );
}

await app.listen({ port: PORT, host: process.env.MB_HOST ?? "127.0.0.1" });
app.log.info(`model: ${model.provider} ${model.screenModel}`);
// The line said to every person who answers is made once at start, so it plays with no wait.
void speech(DISCLOSURE, "assistant");
void speech(ENDING_NOTICE, "assistant");
if (phone) {
  app.log.info(`real calls: on, through ${phone.publicUrl}`);
  if (!process.env.MB_LIVE_KEY) app.log.info(`real calls key for this run: open the page with ?key=${LIVE_KEY}`);
} else app.log.info("real calls: off (set MB_PUBLIC_URL and the Twilio and ElevenLabs keys to turn them on)");

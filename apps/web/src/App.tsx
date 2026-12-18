import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { CallAudio, RecordedCall, type CallSound } from "./listen";
import { askToNotify, personAnswered } from "./alert";
import { BrowserJoin } from "./join";
import { forgetPastCalls, pastCalls, pastCallSource, savePastCall, type PastCall } from "./history";
import { Renderer } from "@openuidev/react-lang";
import { library, StatusTarget } from "@mb/ui";
import type { CallEvent, CallMoment, CallOutcome, FailDetail, PageAction, ServerMessage } from "@mb/protocol";
import { SAMPLE_LINES, sampleCall, type CallSource, type Connection } from "./sample/replay";
import { listedCompanies, lookupCompany, ownerKey, startCall, type FoundCompany, type ListedCompany } from "./live";
import { buildMap, type CallMap } from "./map";
import { MenuMap } from "./MenuMap";

interface ScreenState {
  id: string;
  moment: CallMoment;
  text: string;
  streaming: boolean;
}

interface CallState {
  screens: ScreenState[];
  events: CallEvent[];
}

// "reset" clears the page before a (re)connection, since the server replays the whole call to each one.
function reduce(state: CallState, m: ServerMessage | { kind: "reset" }): CallState {
  switch (m.kind) {
    case "reset":
      return EMPTY;
    case "event":
      return { ...state, events: [...state.events, m.event] };
    case "screen_start":
      return { ...state, screens: [...state.screens, { id: m.screenId, moment: m.moment, text: "", streaming: true }] };
    case "screen_chunk":
      return {
        ...state,
        screens: state.screens.map((s) => (s.id === m.screenId ? { ...s, text: s.text + m.text } : s)),
      };
    case "screen_end":
      return { ...state, screens: state.screens.map((s) => (s.id === m.screenId ? { ...s, streaming: false } : s)) };
    case "audio":
      return state;
  }
}

const EMPTY: CallState = { screens: [], events: [] };

function toPageAction(type: string, params: Record<string, unknown>): PageAction | null {
  switch (type) {
    case "PressKey":
      return typeof params.keys === "string" ? { kind: "press_key", keys: params.keys } : null;
    case "Say":
      return typeof params.text === "string" ? { kind: "say", text: params.text, private: params.private === true } : null;
    case "Join":
      return { kind: "join" };
    case "TakeOver":
      return { kind: "take_over" };
    case "HangUp":
      return { kind: "hang_up" };
    default:
      return null;
  }
}

// ── Where the call is, read from its events ─────────────────────────────────────────────────────────────

const FAIL_HEADLINE: Record<FailDetail, string> = {
  busy: "The line was busy",
  no_answer: "Nobody picked up",
  not_placed: "The call could not be placed",
};

function clock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function readCall(events: CallEvent[], now: number) {
  let company = "";
  let department = "";
  let stage = -1;
  let diallingAt: number | null = null;
  let holdStartAt: number | null = null;
  let holdUpdate: { waitedSec: number; at: number } | null = null;
  let holdEndAt: number | null = null;
  let endedAt: number | null = null;
  let outcome: CallOutcome | null = null;
  let detail: FailDetail | null = null;
  let personAt: number | null = null;
  const path: { keys: string; label: string }[] = [];
  let lastOptions: { keys: string; label: string }[] = [];

  for (const e of events) {
    switch (e.type) {
      case "call_planned":
        company = e.company.name;
        department = e.department ?? "";
        break;
      case "dialling":
        diallingAt = e.at;
        stage = Math.max(stage, 0);
        break;
      case "menu_heard":
        lastOptions = e.options;
        stage = Math.max(stage, 1);
        break;
      case "key_pressed":
        path.push({ keys: e.keys, label: lastOptions.find((o) => o.keys === e.keys)?.label ?? e.reason });
        stage = Math.max(stage, 1);
        break;
      case "on_hold":
        holdStartAt ??= e.at;
        stage = Math.max(stage, 2);
        break;
      case "hold_update":
        holdStartAt ??= e.at;
        holdUpdate = { waitedSec: e.waitedSec, at: e.at };
        stage = Math.max(stage, 2);
        break;
      case "person_detected":
        personAt ??= e.at;
        if (holdStartAt !== null) holdEndAt ??= e.at;
        stage = Math.max(stage, 3);
        break;
      case "user_joined":
        if (holdStartAt !== null) holdEndAt ??= e.at;
        stage = Math.max(stage, 3);
        break;
      case "call_ended":
        endedAt = e.at;
        outcome = e.outcome;
        detail = e.detail ?? null;
        if (holdStartAt !== null) holdEndAt ??= e.at;
        stage = 4;
        break;
    }
  }

  // Time on hold: the line's own count when it gave one, carried forward by the clock.
  const holdUntil = holdEndAt ?? now;
  const waited =
    holdUpdate !== null
      ? holdUpdate.waitedSec + (holdUntil - holdUpdate.at) / 1000
      : holdStartAt !== null
        ? (holdUntil - holdStartAt) / 1000
        : 0;
  // The call clock includes any hold time the line reported that this page did not see.
  const skew =
    holdUpdate !== null && holdStartAt !== null ? holdUpdate.waitedSec - (holdUpdate.at - holdStartAt) / 1000 : 0;
  const elapsed = diallingAt === null ? null : ((endedAt ?? now) - diallingAt) / 1000 + skew;

  const fallback =
    stage === -1
      ? `Getting ready to call ${company || "the company"}`
      : stage === 0
        ? `Calling ${company}`
        : stage === 1
          ? "Working the phone menu"
          : stage === 2
            ? "On hold"
            : stage === 3
              ? "A person answered"
              : outcome === "failed"
                ? FAIL_HEADLINE[detail ?? "not_placed"]
                : "Call finished";

  return { company, department, stage, elapsed, fallback, personAt, outcome, waited, path };
}

function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return now;
}

// ── The call page ───────────────────────────────────────────────────────────────────────────────────────

type Kind = "sample" | "practice" | "phone";

const FINE: Record<Kind, string> = {
  sample: "Sample call: a made-up company. No real phone line is dialled.",
  practice: "Practice call: Cedar Mobile is a made-up company the app plays itself. The assistant working it is live.",
  phone: "A real call. Listening stops the moment you are rung to join.",
};

function CallView({ source, kind, onClose }: { source: CallSource; kind: Kind; onClose: () => void }) {
  const [state, dispatch] = useReducer(reduce, EMPTY);
  const [statusEl, setStatusEl] = useState<HTMLElement | null>(null);
  const [connection, setConnection] = useState<Connection>("live");
  useEffect(() => {
    dispatch({ kind: "reset" });
    setConnection("live");
    source.start(dispatch, setConnection);
    return () => source.stop();
  }, [source]);

  const onAction = useCallback(
    (event: { type: string; params?: Record<string, unknown> }) => {
      const action = toPageAction(event.type, event.params ?? {});
      if (action) source.act(action);
    },
    [source],
  );

  const ended = state.events.some((e) => e.type === "call_ended");
  const now = useNow(!ended && connection !== "lost");
  const call = readCall(state.events, now);

  // Listening in, until you join: a real call and the practice line send their own audio; the sample plays its
  // recordings.
  const handedOver = ended || state.events.some((e) => e.type === "user_joined");
  // A person on the line and you not yet on it: chime, flash the tab and notify until you join or the call ends.
  const waitingForYou = !handedOver && state.events.some((e) => e.type === "person_detected");
  useEffect(() => (waitingForYou ? personAnswered(null, call.company) : undefined), [waitingForYou]); // eslint-disable-line react-hooks/exhaustive-deps
  const [listening, setListening] = useState(false);
  const spoken = useRef<CallSound | null>(null);
  const heardUpTo = useRef(0);
  useEffect(() => {
    if (!listening || handedOver) return;
    // Real calls and the practice line send their own audio; the sample plays its recordings.
    if (kind === "phone" || kind === "practice") {
      const audio = new CallAudio();
      source.listen?.((track, data) => audio.play(track, data));
      return () => {
        source.listen?.(null);
        audio.close();
      };
    }
    const s = new RecordedCall(SAMPLE_LINES, state.events);
    spoken.current = s;
    return () => {
      spoken.current = null;
      s.close();
    };
  }, [listening, handedOver, kind, source]);
  useEffect(() => {
    const s = spoken.current;
    const fresh = state.events.filter((e) => e.seq > heardUpTo.current);
    heardUpTo.current = state.events.at(-1)?.seq ?? heardUpTo.current;
    if (!s) return;
    for (const e of fresh) s.event(e);
  }, [state.events]);

  // A new screen replaces the old one only once it has drawn more than its status line, so the sheet never blanks.
  // A screen that failed or came back empty never replaces one that worked.
  type Shown = (typeof state.screens)[number];
  const drawn = (x: Shown) => x.text.trim().length > 0 && (!x.streaming || (x.text.match(/\n/g)?.length ?? 0) >= 3);
  const current: Shown | undefined = [...state.screens].reverse().find(drawn) ?? state.screens.at(-1);
  let lines = state.events.filter((e) => e.type === "line_said" || e.type === "key_pressed");
  const last = lines.at(-1);
  if (current?.moment === "person" && last?.type === "line_said" && last.speaker === "person") lines = lines.slice(0, -1);

  // A finished practice or real call is kept in this browser, and kept up to date until its last screen is drawn.
  useEffect(() => {
    if (!ended || source.past || kind === "sample" || !state.events.length) return;
    const planned = state.events.find((e) => e.type === "call_planned");
    savePastCall({
      id: state.events[0]!.callId,
      kind,
      company: call.company,
      goal: planned?.type === "call_planned" ? planned.goal : "",
      at: state.events[0]!.at,
      events: state.events,
      screen: current && !current.streaming ? { moment: current.moment, text: current.text } : null,
    });
  }, [ended, current?.moment, current?.streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  const map = buildMap(state.events);
  const onHold = call.stage === 2;
  // A person is waiting for you until you join; after that the panel stops shouting and just says you're on.
  const person = call.stage === 3 && !handedOver;
  const onCall = handedOver && !ended;
  const stale = (person && current?.moment !== "person") || (onCall && current?.moment !== "ended");

  return (
    <div className="page call" data-stage={call.stage} data-kind={kind}>
      <header className="topbar">
        <button type="button" className="back" onClick={onClose} aria-label="Back to Menu Breaker">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <div className="topbar-title">
          <span className="company">{call.company || "Menu Breaker"}</span>
          {source.past ? <span className="tag">Past call</span> : kind !== "phone" ? <span className="tag">{kind === "sample" ? "Sample" : "Practice"}</span> : null}
        </div>
        {!handedOver && !source.past ? (
          <button
            type="button"
            className="listen"
            aria-pressed={listening}
            onClick={() => setListening((on) => !on)}
            title={kind === "phone" ? "Hear the call as it happens" : "Hear the call read aloud"}
          >
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d="M4 10v4h4l5 4V6L8 10H4z" />
              {listening ? <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /> : <path d="M17 10l4 4m0-4l-4 4" />}
            </svg>
            <span>{listening ? "Listening" : "Listen in"}</span>
          </button>
        ) : null}
        <span className="call-clock" aria-label="Call time">
          {call.elapsed === null ? "" : clock(call.elapsed)}
        </span>
      </header>

      {connection !== "live" ? (
        <p className="connection" role="status" data-state={connection}>
          {connection === "reconnecting"
            ? "Connection dropped. Reconnecting… the call carries on without you."
            : "Lost touch with this call. Go back to start a new one."}
        </p>
      ) : null}

      <main className="board">
        <section className="map-panel" aria-label="The call so far">
          <MenuMap map={map} clock={onHold ? clock(call.waited) : undefined} live={!ended} />
        </section>

        <section className="now" data-flood={person || undefined}>
          <div className="status" aria-live="polite" hidden={stale}>
            <div className="status-slot" ref={setStatusEl} />
            <div className="status-fallback mb-header" data-tone="neutral">
              <h1>{call.fallback}</h1>
            </div>
          </div>

          {onHold ? (
            <div className="hold">
              <span className="hold-label">Time on hold</span>
              <span className="hold-clock">{clock(call.waited)}</span>
              <Wave />
            </div>
          ) : null}

          {onCall ? (
            <div className="on-call">
              <h1>You're on the call</h1>
              <p>Talk on your phone. Menu Breaker stays quiet now.</p>
            </div>
          ) : null}

          <div className="now-screen" key={current?.id ?? "none"} hidden={stale}>
            {current ? (
              <StatusTarget.Provider value={statusEl}>
                <Renderer response={current.text} library={library} isStreaming={current.streaming} onAction={onAction} />
              </StatusTarget.Provider>
            ) : (
              <p className="waiting-line">Planning the call…</p>
            )}
          </div>

          {/* If the screen for the person never arrives, the page offers Join itself: a person is never missed. */}
          {person && current?.moment !== "person" ? (
            <div className="own-join">
              <h1>A person is on the line</h1>
              <p>Join now, they are waiting.</p>
              <button type="button" className="mb-button" data-variant="primary" onClick={() => source.act({ kind: "join" })}>
                Join the call
              </button>
              <button type="button" className="mb-button" data-variant="danger" onClick={() => source.act({ kind: "hang_up" })}>
                Hang up
              </button>
            </div>
          ) : null}
        </section>

        <aside className="log">
          {call.path.length ? (
            <section className="path">
              <h2 className="log-title">The path so far</h2>
              <ol>
                {call.path.map((p, i) => (
                  <li key={i}>
                    <span className="path-key">{p.keys}</span>
                    <span>{p.label}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {lines.length > 0 ? (
            <details className="transcript-box" open={kind !== "sample" || undefined}>
              <summary className="log-title">On the line</summary>
              <ol className="transcript">
                {lines
                  .slice()
                  .reverse()
                  .map((e) =>
                    e.type === "line_said" ? (
                      <li key={e.seq} data-speaker={e.speaker}>
                        <span className="who">
                          {e.speaker === "line" ? "Recording" : e.speaker === "person" ? "Person" : "Assistant"}
                        </span>
                        <span className="said">{e.text}</span>
                      </li>
                    ) : e.type === "key_pressed" ? (
                      <li key={e.seq} data-speaker="key">
                        <span className="who">
                          Pressed <kbd>{e.keys}</kbd>
                        </span>
                        <span className="said">{e.reason}</span>
                      </li>
                    ) : null,
                  )}
              </ol>
            </details>
          ) : null}
          <p className="fine">{FINE[kind]}</p>
        </aside>
      </main>
    </div>
  );
}

/** The hold line, moving: a row of bars that breathe at different rates. Decoration only. */
function Wave() {
  return (
    <span className="wave" aria-hidden>
      {Array.from({ length: 28 }, (_, i) => (
        <i key={i} style={{ ["--d" as string]: `${(i * 137) % 900}ms`, ["--h" as string]: 0.35 + ((i * 53) % 60) / 100 }} />
      ))}
    </span>
  );
}

// ── Home ────────────────────────────────────────────────────────────────────────────────────────────────

/** A call mid-hold, drawn the way a real one is: the sample company's menus and the keys that were pressed. */
const DEMO_MAP: CallMap = {
  trail: ["Billing", "Refunds"],
  steps: [
    { kind: "start", company: "Larkspur Energy" },
    {
      kind: "menu",
      options: [
        { keys: "2", label: "Billing", state: "taken" },
        { keys: "3", label: "Report an outage", state: "skipped" },
        { keys: "0", label: "Anything else", state: "skipped" },
      ],
    },
    {
      kind: "menu",
      options: [
        { keys: "1", label: "Refunds", state: "taken" },
        { keys: "2", label: "Make a payment", state: "skipped" },
        { keys: "3", label: "Hear your balance", state: "skipped" },
      ],
    },
    { kind: "hold" },
  ],
};

interface Server {
  up: boolean;
  /** This browser holds the owner's key and the server can place real calls. */
  phone: boolean;
  /** Anyone may place a real call to a listed company, joined in the browser. */
  publicCalls: boolean;
  /** The server can look up a company's number. */
  lookup: boolean;
}

function useServer(): Server | null {
  const [server, setServer] = useState<Server | null>(null);
  useEffect(() => {
    const key = ownerKey();
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(async (h: { phone?: boolean; lookup?: boolean; publicCalls?: boolean }) => {
        // Real calls are offered only on a server that can make them, to the owner holding its key.
        const owner = Boolean(h.phone && key) && (await fetch(`/api/live-key?key=${encodeURIComponent(key ?? "")}`).then((r) => r.json()).then((r: { ok?: boolean }) => Boolean(r.ok)).catch(() => false));
        setServer({ up: true, phone: owner, publicCalls: Boolean(h.publicCalls), lookup: Boolean(h.lookup) });
      })
      .catch(() => setServer({ up: false, phone: false, publicCalls: false, lookup: false }));
  }, []);
  return server;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const GOAL_HINT = "My phone bill went up by $20 this month and I don't know why";

function StartCall({
  phone,
  publicCalls,
  lookup,
  onStart,
}: {
  phone: boolean;
  publicCalls: boolean;
  lookup: boolean;
  onStart: (source: CallSource, kind: Kind) => void;
}) {
  const [goal, setGoal] = useState("");
  const [line, setLine] = useState<"practice" | "phone">("practice");
  const [company, setCompany] = useState("");
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<FoundCompany | null>(null);
  const [finding, setFinding] = useState(false);
  const [companies, setCompanies] = useState<ListedCompany[]>([]);
  /** A listed company's id, or "other" for one typed in. */
  const [pick, setPick] = useState("");
  /** The owner may be rung on their own phone; everyone else joins on this page. */
  const [ringPhone, setRingPhone] = useState(false);
  const canCall = phone || (publicCalls && pick !== "other");
  useEffect(() => {
    void listedCompanies().then((list) => {
      setCompanies(list);
      setPick((p) => p || list[0]?.id || "other");
    });
  }, []);
  const find = async () => {
    if (company.trim().length < 2) {
      setError("Type the company's name first.");
      return;
    }
    setFinding(true);
    setError(null);
    setFound(null);
    try {
      const f = await lookupCompany(company.trim(), goal.trim());
      setFound(f);
      setNumber(f.number);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The lookup didn't work just now.");
    } finally {
      setFinding(false);
    }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    askToNotify();
    if (line === "phone" && !ringPhone) void BrowserJoin.askForMic();
    setBusy(true);
    setError(null);
    try {
      const source = await startCall({
        goal: goal.trim() || GOAL_HINT,
        line,
        company: line !== "phone" ? undefined : pick === "other" ? { name: company.trim(), number: number.trim() } : { id: pick },
        join: line === "phone" && phone && ringPhone ? "phone" : "browser",
      });
      onStart(source, line);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The call could not be started.");
      setBusy(false);
    }
  };
  return (
    <form className="start" onSubmit={submit}>
      {phone || lookup || publicCalls ? (
        <div className="start-switch" role="radiogroup" aria-label="Who to call">
          {(["practice", "phone"] as const).map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={line === l}
              className="start-choice"
              onClick={() => setLine(l)}
            >
              {l === "practice" ? "Practice line" : "A real company"}
            </button>
          ))}
        </div>
      ) : null}
      <label className="start-label" htmlFor="goal">
        What is the call about?
      </label>
      <textarea
        id="goal"
        className="start-goal"
        rows={2}
        maxLength={300}
        placeholder={GOAL_HINT}
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
      />
      {line === "phone" ? (
        <div className="start-company">
          <span className="start-label" id="who">
            Who to call
          </span>
          <div className="pick" role="radiogroup" aria-labelledby="who">
            {companies.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={pick === c.id} className="pick-item" onClick={() => setPick(c.id)}>
                {c.short}
              </button>
            ))}
            {phone ? (
              <button type="button" role="radio" aria-checked={pick === "other"} className="pick-item" onClick={() => setPick("other")}>
                Another company
              </button>
            ) : null}
          </div>
          {companies.find((c) => c.id === pick) ? (
            <p className="pick-line">
              {companies.find((c) => c.id === pick)!.name} · <strong>{companies.find((c) => c.id === pick)!.display}</strong>
            </p>
          ) : null}
          {pick === "other" ? (
            <>
            <label className="start-field">
              <span className="start-label">Company</span>
              <span className="start-row">
                <input
                  className="start-input"
                  value={company}
                  onChange={(e) => {
                    setCompany(e.target.value);
                    setFound(null);
                  }}
                  placeholder="Delta Air Lines"
                  required
                />
                {lookup ? (
                  <button type="button" className="mb-button start-find" data-variant="secondary" onClick={find} disabled={finding}>
                    {finding ? "Looking…" : "Find its number"}
                  </button>
                ) : null}
              </span>
            </label>
            {finding ? <p className="start-line">Searching the web for {company.trim()}'s customer-service line…</p> : null}
            {found ? (
              <div className="found" aria-live="polite">
                <p className="found-number">
                  <strong>{found.display}</strong> <span>{found.label}</span>
                </p>
                {found.hours ? <p className="found-hours">{found.hours}</p> : null}
                <p className="found-source">
                  Found on{" "}
                  <a href={found.source.url} target="_blank" rel="noreferrer">
                    {hostOf(found.source.url)}
                  </a>
                  . Check it before you call.
                </p>
                {found.others.length ? (
                  <ul className="found-others">
                    {found.others.map((o) => (
                      <li key={o.display}>
                        <button type="button" onClick={() => setNumber(`+1${o.display.replace(/\D/g, "")}`)}>
                          {o.display} <span>{o.label}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <label className="start-field">
              <span className="start-label">Its toll-free number</span>
              <input
                className="start-input"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                placeholder="+18005551234"
                inputMode="tel"
                autoComplete="off"
                required
              />
            </label>
            </>
          ) : null}
          {phone ? (
            <label className="start-check">
              <input type="checkbox" checked={ringPhone} onChange={(e) => setRingPhone(e.target.checked)} />
              Ring my phone instead of this page
            </label>
          ) : null}
          <p className="start-line">
            {!canCall
              ? "Real calls are placed by this server's owner for now."
              : ringPhone
                ? "It says it's an automated assistant, then rings your phone when a person answers."
                : "It says it's an automated assistant, then this page rings when a person answers."}
          </p>
        </div>
      ) : (
        <p className="start-line">
          Calling <strong>Cedar Mobile</strong>, a practice line: a made-up company the app plays itself, with a real
          menu and a real hold queue.
        </p>
      )}
      {error ? (
        <p className="start-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mb-actions">
        <button type="submit" className="mb-button" data-variant="primary" disabled={busy || (line === "phone" && !canCall)}>
          {busy ? "Starting…" : "Start the call"}
        </button>
      </div>
    </form>
  );
}

/** This browser's past calls: tap one to open its map, transcript and outcome again. */
function PastCalls({ onOpen, onClose }: { onOpen: (c: PastCall) => void; onClose: () => void }) {
  const [list, setList] = useState(pastCalls);
  const outcome = (c: PastCall) => {
    const end = c.events.find((e) => e.type === "call_ended");
    if (!end || end.type !== "call_ended") return "Not finished";
    return end.outcome === "joined" ? "You joined" : end.outcome === "hung_up" ? "Hung up" : end.outcome === "missed" ? "Missed" : "Didn't connect";
  };
  return (
    <div className="page past">
      <header className="topbar">
        <button type="button" className="back" onClick={onClose} aria-label="Back to Menu Breaker">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <div className="topbar-title">
          <span className="company">Past calls</span>
        </div>
      </header>
      <main className="past-list">
        {list.length ? (
          <>
            <ul>
              {list.map((c) => (
                <li key={c.id}>
                  <button type="button" className="past-item" onClick={() => onOpen(c)}>
                    <strong>{c.company}</strong>
                    <span className="past-goal">{c.goal}</span>
                    <span className="past-meta">
                      {new Date(c.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · {c.kind === "practice" ? "Practice" : "Real call"} ·{" "}
                      {outcome(c)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="mb-button past-forget"
              data-variant="secondary"
              onClick={() => {
                forgetPastCalls();
                setList([]);
              }}
            >
              Forget these calls
            </button>
          </>
        ) : (
          <p className="fine">No calls yet. Each practice or real call you finish is kept here, in this browser only.</p>
        )}
      </main>
    </div>
  );
}

export function App() {
  const [past, setPast] = useState(false);
  const [call, setCall] = useState<{ source: CallSource; kind: Kind } | null>(() =>
    new URLSearchParams(window.location.search).has("sample") ? { source: sampleCall(), kind: "sample" } : null,
  );
  const server = useServer();

  if (call) return <CallView source={call.source} kind={call.kind} onClose={() => setCall(null)} />;
  if (past) return <PastCalls onOpen={(c) => setCall({ source: pastCallSource(c), kind: c.kind })} onClose={() => setPast(false)} />;
  const kept = pastCalls().length;

  const sample = () => setCall({ source: sampleCall(), kind: "sample" });

  return (
    <div className="page home">
      <header className="topbar">
        <span className="brand">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M5 4v6h7v6h7" />
            <circle cx="5" cy="4" r="2" />
            <circle cx="19" cy="16" r="2.6" />
          </svg>
          Menu Breaker
        </span>
        {kept ? (
          <button type="button" className="past-link" onClick={() => setPast(true)}>
            Past calls <span>{kept}</span>
          </button>
        ) : null}
      </header>
      <main className="home-board">
        <section className="home-intro">
          <h1 className="home-title">It calls the company. You join when a person answers.</h1>
          <p className="lede">
            Menu Breaker works the phone menu, sits through the hold music, and rings you the moment a real person
            picks up. <span className="lede-more">Every screen is drawn live from what is happening on the call.</span>
          </p>
          {server?.up ? (
            <>
              <StartCall phone={server.phone} publicCalls={server.publicCalls} lookup={server.lookup} onStart={(source, kind) => setCall({ source, kind })} />
              <button type="button" className="mb-button start-sample" data-variant="secondary" onClick={sample}>
                Or watch a recorded sample call
              </button>
            </>
          ) : (
            <div className="mb-actions">
              <button type="button" className="mb-button" data-variant="primary" onClick={sample}>
                Try a sample call
              </button>
              <p className="fine">The sample plays a made-up company. No real phone line is dialled.</p>
            </div>
          )}
        </section>
        <figure className="home-map">
          <div className="map-panel">
            <MenuMap map={DEMO_MAP} clock="12:40" />
          </div>
          <figcaption>
            A sample call, in the queue after two menus. The lit line is the way through; the dashed ones are the options
            it skipped.
          </figcaption>
        </figure>
      </main>
    </div>
  );
}

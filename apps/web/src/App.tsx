import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { go, link, useMedia, useRoute, type Route } from "./router";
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

/**
 * A voice assistant's question for the user's own details (name, date of birth, account number), while nothing has
 * the line has not moved on: no key went in, no menu, hold or person since. The assistant's own words do not end it, so the
 * user can still answer after it asks for an agent.
 */
function pendingDetails(events: CallEvent[]): Extract<CallEvent, { type: "question_asked" }> | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "question_asked") return e.field ? e : null;
    if (e.type !== "line_said" || e.speaker === "person") return null;
  }
  return null;
}

/** Codes are keyed or read out one character at a time; a name, a date or an address is said as typed. */
const CODE_FIELDS = /number|digits/;

/** The line is asking for something only you know: the top of the call's side column says so, with the box ready. */
function DetailsAsk({ ask, onAnswer }: { ask: Extract<CallEvent, { type: "question_asked" }>; onAnswer: (a: PageAction) => void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: false }), [ask.seq]);
  // Its own clock, a few times a second: the page's once-a-second one would start the count a second high and end late.
  const by = ask.answerBySec ? ask.at + ask.answerBySec * 1000 : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!by) return;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= by) clearInterval(id);
    }, 200);
    return () => clearInterval(id);
  }, [by]);
  const left = by ? Math.min(ask.answerBySec!, Math.max(0, Math.ceil((by - now) / 1000))) : 0;
  const code = CODE_FIELDS.test(ask.field ?? "");
  return (
    <form
      className="details-ask"
      role="alert"
      onSubmit={(e) => {
        e.preventDefault();
        const text = value.trim();
        if (!text) return;
        onAnswer({ kind: "say", text, private: code });
        setValue("");
      }}
    >
      <label className="details-ask-label">
        <span className="details-ask-title">
          The line is asking for your {ask.field}: answer now
          {left > 0 ? <span className="details-ask-clock" aria-label={`${left} seconds left`}>{left}s</span> : null}
        </span>
        <span className="details-ask-note">
          {left > 0
            ? "If you don't answer, the assistant will say it's calling for you and ask for an agent."
            : "The assistant is asking for an agent instead. You can still answer."}
        </span>
        <input
          ref={input}
          className="mb-answer-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={`Your ${ask.field}`}
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          inputMode={code ? "numeric" : "text"}
        />
      </label>
      <button type="submit" className="mb-button" data-variant="primary" disabled={!value.trim()}>
        Say it on the call
      </button>
    </form>
  );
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

// ── The call under way, kept while you move around the app ──────────────────────────────────────────────

type Kind = "sample" | "practice" | "phone";

const FINE: Record<Kind, string> = {
  sample: "A recorded sample. No phone call is placed.",
  practice: "A practice line: a made-up company the app plays itself. The assistant working it is live.",
  phone: "A real call. Listening stops the moment you join.",
};

/** A call's messages, folded into what the page shows. */
function useCallFeed(source: CallSource | null) {
  const [state, dispatch] = useReducer(reduce, EMPTY);
  const [connection, setConnection] = useState<Connection>("live");
  useEffect(() => {
    dispatch({ kind: "reset" });
    setConnection("live");
    if (!source) return;
    source.start(dispatch, setConnection);
    return () => source.stop();
  }, [source]);
  return { state, connection };
}

/**
 * The screen to show: a new one replaces the old only once it has drawn more than its status line, so the sheet
 * never blanks, and one that failed or came back empty never replaces one that worked.
 */
function shownScreen(screens: ScreenState[]): ScreenState | undefined {
  const drawn = (x: ScreenState) => x.text.trim().length > 0 && (!x.streaming || (x.text.match(/\n/g)?.length ?? 0) >= 3);
  return [...screens].reverse().find(drawn) ?? screens.at(-1);
}

interface Active {
  source: CallSource;
  kind: Kind;
}

interface CallContextValue {
  active: Active | null;
  state: CallState;
  connection: Connection;
  now: number;
  begin(source: CallSource, kind: Kind): void;
}

const CallContext = createContext<CallContextValue | null>(null);
const useCalls = () => useContext(CallContext)!;

/** Holds the one call under way, so it carries on while you look at other pages. */
function CallProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<Active | null>(null);
  const { state, connection } = useCallFeed(active?.source ?? null);
  const ended = state.events.some((e) => e.type === "call_ended");
  const now = useNow(active !== null && !ended && connection !== "lost");
  const call = readCall(state.events, now);
  const handedOver = ended || state.events.some((e) => e.type === "user_joined");

  // A person on the line and you not yet on it: chime, flash the tab and notify, on whatever page is open.
  const waitingForYou = active !== null && !handedOver && state.events.some((e) => e.type === "person_detected");
  useEffect(() => (waitingForYou ? personAnswered(null, call.company) : undefined), [waitingForYou]); // eslint-disable-line react-hooks/exhaustive-deps

  // A finished real or practice call is kept in this browser, and kept up to date until its last screen is drawn.
  const current = shownScreen(state.screens);
  useEffect(() => {
    if (!active || !ended || active.source.past || active.kind === "sample" || !state.events.length) return;
    const planned = state.events.find((e) => e.type === "call_planned");
    savePastCall({
      id: state.events[0]!.callId,
      kind: active.kind,
      company: call.company,
      goal: planned?.type === "call_planned" ? planned.goal : "",
      at: state.events[0]!.at,
      events: state.events,
      screen: current && !current.streaming ? { moment: current.moment, text: current.text } : null,
    });
  }, [ended, current?.moment, current?.streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = useCallback((source: CallSource, kind: Kind) => {
    setActive({ source, kind });
    go("/app/call");
  }, []);

  return <CallContext.Provider value={{ active, state, connection, now, begin }}>{children}</CallContext.Provider>;
}

/** The call under way, as the app's frame shows it; null when there is none. */
function useLiveCall() {
  const { active, state, now } = useCalls();
  if (!active) return null;
  const call = readCall(state.events, now);
  const ended = call.stage === 4;
  const joined = state.events.some((e) => e.type === "user_joined");
  const answered = call.stage === 3 && !joined;
  return {
    tone: ended ? "ended" : answered || joined ? "answered" : "working",
    answered,
    label: ended ? "Last call" : answered ? "A person answered" : joined ? "On the call" : "Live call",
    time: ended || answered ? null : call.stage === 2 ? clock(call.waited) : call.elapsed === null ? null : clock(call.elapsed),
  } as const;
}

// ── The call page ───────────────────────────────────────────────────────────────────────────────────────

function CallView({
  source,
  kind,
  state,
  connection,
  now,
}: {
  source: CallSource;
  kind: Kind;
  state: CallState;
  connection: Connection;
  now: number;
}) {
  const [statusEl, setStatusEl] = useState<HTMLElement | null>(null);
  const wide = useMedia(WIDE);

  const onAction = useCallback(
    (event: { type: string; params?: Record<string, unknown> }) => {
      const action = toPageAction(event.type, event.params ?? {});
      if (action) source.act(action);
    },
    [source],
  );

  const ended = state.events.some((e) => e.type === "call_ended");
  const call = readCall(state.events, now);
  const planned = state.events.find((e) => e.type === "call_planned");
  const goal = planned?.type === "call_planned" ? planned.goal : "";

  // Listening in, until you join: a real call and the practice line send their own audio; the sample plays its
  // recordings.
  const handedOver = ended || state.events.some((e) => e.type === "user_joined");
  const [listening, setListening] = useState(false);
  const spoken = useRef<CallSound | null>(null);
  const heardUpTo = useRef(0);
  useEffect(() => {
    if (!listening || handedOver) return;
    if (kind === "phone" || kind === "practice") {
      const audio = new CallAudio();
      source.listen?.((track, data) => audio.play(track, data));
      return () => {
        source.listen?.(null);
        audio.close();
      };
    }
    heardUpTo.current = 0;
    const s = new RecordedCall(SAMPLE_LINES, state.events);
    spoken.current = s;
    heardUpTo.current = state.events.at(-1)?.seq ?? 0;
    return () => {
      spoken.current = null;
      s.close();
    };
  }, [listening, handedOver, kind, source]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const s = spoken.current;
    const fresh = state.events.filter((e) => e.seq > heardUpTo.current);
    heardUpTo.current = state.events.at(-1)?.seq ?? heardUpTo.current;
    if (!s) return;
    for (const e of fresh) s.event(e);
  }, [state.events]);

  const current = shownScreen(state.screens);
  let lines = state.events.filter((e) => e.type === "line_said" || e.type === "key_pressed");
  const last = lines.at(-1);
  if (current?.moment === "person" && last?.type === "line_said" && last.speaker === "person") lines = lines.slice(0, -1);

  const map = buildMap(state.events);
  const details = pendingDetails(state.events);
  const [answeredAsk, setAnsweredAsk] = useState(0);
  const onHold = call.stage === 2;
  // A person is waiting for you until you join; after that the panel stops shouting and just says you're on.
  const person = call.stage === 3 && !handedOver;
  const onCall = handedOver && !ended;
  const stale = (person && current?.moment !== "person") || (onCall && current?.moment !== "ended");
  const tag = source.past ? "Past call" : kind === "sample" ? "Sample" : kind === "practice" ? "Practice" : null;

  return (
    <div className="page call" data-stage={call.stage} data-kind={kind}>
      <header className="call-head">
        {!wide ? (
          <a className="back" href={source.past ? "/app/calls" : "/app"} onClick={link(source.past ? "/app/calls" : "/app")} aria-label="Back">
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </a>
        ) : null}
        <div className="call-who">
          <h1 className="call-company">
            {call.company || "Menu Breaker"}
            {tag ? <span className="tag">{tag}</span> : null}
          </h1>
          {goal ? <p className="call-goal">“{goal}”</p> : null}
          <p className="call-note">{FINE[kind]}</p>
        </div>
        <div className="call-tools">
          <span className="call-clock" aria-label="Call time">
            {call.elapsed === null ? "" : clock(call.elapsed)}
          </span>
          {!handedOver && !source.past ? (
            <button
              type="button"
              className="listen"
              aria-pressed={listening}
              onClick={() => setListening((on) => !on)}
              title={kind === "phone" ? "Hear the call as it happens" : "Hear the call"}
            >
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d="M4 10v4h4l5 4V6L8 10H4z" />
                {listening ? <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /> : <path d="M17 10l4 4m0-4l-4 4" />}
              </svg>
              <span>{listening ? "Listening" : "Listen in"}</span>
            </button>
          ) : null}
          {!ended && !source.past ? (
            <button type="button" className="end-call" onClick={() => source.act({ kind: "hang_up" })}>
              End call
            </button>
          ) : null}
          {ended && !source.past ? (
            <a className="end-call" href="/app" onClick={link("/app")}>
              New call
            </a>
          ) : null}
        </div>
      </header>

      {connection !== "live" ? (
        <p className="connection" role="status" data-state={connection}>
          {connection === "reconnecting"
            ? "Connection dropped. Reconnecting… the call carries on without you."
            : "Lost touch with this call. Start a new one from New call."}
        </p>
      ) : null}

      <main className="board">
        <section className="map-panel" aria-label="The call so far">
          <MenuMap map={map} clock={onHold ? clock(call.waited) : undefined} live={!ended} />
        </section>

        <div className="side-col">
        {details && details.seq !== answeredAsk && !ended && !source.past ? (
          <DetailsAsk
            ask={details}
            onAnswer={(a) => {
              setAnsweredAsk(details.seq);
              source.act(a);
            }}
          />
        ) : null}
        <section className="now" data-flood={person || undefined}>
          {current && !stale ? (
            <span className="drawn" data-live={current.streaming || undefined} title={
                kind === "sample"
                  ? "A sample in the same screen language the AI writes on a real call."
                  : "This panel is written by the AI for this moment of the call, and drawn as it arrives."
              }>
              <span className="drawn-dot" aria-hidden />
              {kind === "sample" ? "Sample screen" : current.streaming ? "AI is drawing this screen" : "Drawn live by AI"}
            </span>
          ) : null}
          <div className="status" aria-live="polite" hidden={stale}>
            <div className="status-slot" ref={setStatusEl} />
            <div className="status-fallback mb-header" data-tone="neutral">
              <h2>{call.fallback}</h2>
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
              <h2>You're on the call</h2>
              <p>{source.joinsHere ? "Talk through this page. Menu Breaker stays quiet now." : "Talk on your phone. Menu Breaker stays quiet now."}</p>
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
              <h2>A person is on the line</h2>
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
        </aside>
        </div>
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

/** The call page: the call under way, or a past one. */
function LiveCallPage() {
  const { active, state, connection, now } = useCalls();
  useEffect(() => {
    if (!active) go("/app", true);
  }, [active]);
  if (!active) return null;
  return <CallView source={active.source} kind={active.kind} state={state} connection={connection} now={now} />;
}

function PastCallPage({ id }: { id: string }) {
  const kept = useMemo(() => pastCalls().find((c) => c.id === id) ?? null, [id]);
  const source = useMemo(() => (kept ? pastCallSource(kept) : null), [kept]);
  const { state, connection } = useCallFeed(source);
  if (!kept || !source) {
    return (
      <main className="app-page">
        <h1 className="page-title">That call isn't here</h1>
        <p className="page-intro">Past calls are kept in the browser they were made in, and only the last twenty.</p>
        <a className="text-link" href="/app/calls" onClick={link("/app/calls")}>
          See past calls
        </a>
      </main>
    );
  }
  return <CallView source={source} kind={kept.kind} state={state} connection={connection} now={kept.at} />;
}

// ── The frame: a sidebar on a laptop, tabs on a phone ───────────────────────────────────────────────────

const WIDE = "(min-width: 960px)";

function Mark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M5 4v6h7v6h7" />
      <circle cx="5" cy="4" r="2" />
      <circle cx="19" cy="16" r="2.6" />
    </svg>
  );
}

function Brand() {
  const live = useLiveCall();
  return (
    <a className="brand" href="/" onClick={link("/")} data-tone={live?.tone ?? "idle"} aria-label="Menu Breaker">
      <Mark />
      <span className="brand-name">Menu Breaker</span>
    </a>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="nav-icon">
      <path d="M8 5.5v13l10.5-6.5z" />
    </svg>
  );
}

/** The sidebar's edge and an arrow: pointing in to fold the sidebar, out to open it. */
function FoldIcon({ folded }: { folded: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="nav-icon nav-icon-line">
      <path d={folded ? "M4 4v16M15 7l5 5-5 5M9 12h11" : "M4 4v16M14 7l-5 5 5 5M9 12h11"} />
    </svg>
  );
}

function KeysIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="nav-icon">
      {[5, 12, 19].flatMap((x) => [5, 12, 19].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.6" />))}
    </svg>
  );
}
function ListIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="nav-icon nav-icon-line">
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1.5" />
      <circle cx="4.5" cy="12" r="1.5" />
      <circle cx="4.5" cy="18" r="1.5" />
    </svg>
  );
}

function SampleCard({ folded = false }: { folded?: boolean }) {
  const { begin } = useCalls();
  if (folded)
    return (
      <button type="button" className="side-link sample-mini" title="Try a sample call" aria-label="Try a sample call" onClick={() => begin(sampleCall(), "sample")}>
        <PlayIcon />
      </button>
    );
  return (
    <button type="button" className="sample-card" onClick={() => begin(sampleCall(), "sample")}>
      <span className="sample-card-top">See how it works</span>
      <span className="sample-card-main">
        Try a sample call <span aria-hidden>→</span>
      </span>
      <span className="sample-card-sub">No sign-in · about a minute</span>
    </button>
  );
}

/** The sidebar's kept state under `key`, or `fallback` when it has never been folded or opened. */
function sideFolded(key: string, fallback: boolean): boolean {
  try {
    const kept = localStorage.getItem(key);
    return kept ? kept === "folded" : fallback;
  } catch {
    return fallback;
  }
}

function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const wide = useMedia(WIDE);
  const live = useLiveCall();
  const { begin } = useCalls();
  const here = (names: Route["name"][]) => (names.includes(route.name) ? "page" : undefined);
  // A call's map needs the room, so on a call the sidebar starts folded to a strip of icons; elsewhere it starts
  // open. Either way, once it is folded or opened, that choice is kept in this browser.
  const onCall = route.name === "call" || route.name === "past";
  const [folds, setFolds] = useState(() => ({ call: sideFolded("mb-side-call", true), page: sideFolded("mb-side", false) }));
  const folded = onCall ? folds.call : folds.page;
  const setFolded = (f: boolean) => {
    setFolds((prev) => (onCall ? { ...prev, call: f } : { ...prev, page: f }));
    try {
      localStorage.setItem(onCall ? "mb-side-call" : "mb-side", f ? "folded" : "open");
    } catch {
      // Storage off: the choice holds until the page reloads.
    }
  };
  if (wide) {
    return (
      <div className="shell" data-folded={folded || undefined}>
        <aside className="sidebar" id="sidebar">
          <div className="side-head">
            <Brand />
            <button
              type="button"
              className="side-fold"
              aria-controls="sidebar"
              aria-expanded={!folded}
              aria-label={folded ? "Open the sidebar" : "Fold the sidebar"}
              title={folded ? "Open the sidebar" : "Fold the sidebar"}
              onClick={() => setFolded(!folded)}
            >
              <FoldIcon folded={folded} />
            </button>
          </div>
          <nav aria-label="App">
            <ul className="side-nav">
              <li>
                <a className="side-link" href="/app" title="New call" aria-current={here(["new"])} onClick={link("/app")}>
                  <KeysIcon />
                  <span className="side-text">New call</span>
                </a>
              </li>
              {live ? (
                <li>
                  <a
                    className="side-link side-live"
                    href="/app/call"
                    title={live.time ? `${live.label} ${live.time}` : live.label}
                    data-tone={live.tone}
                    aria-current={here(["call"])}
                    onClick={link("/app/call")}
                  >
                    <span className="side-light" aria-hidden />
                    <span className="side-label side-text">{live.label}</span>
                    {live.time ? <span className="side-time side-text">{live.time}</span> : null}
                  </a>
                </li>
              ) : null}
              <li>
                <a className="side-link" href="/app/calls" title="Past calls" aria-current={here(["calls", "past"])} onClick={link("/app/calls")}>
                  <ListIcon />
                  <span className="side-text">Past calls</span>
                </a>
              </li>
            </ul>
          </nav>
          <SampleCard folded={folded} />
        </aside>
        <div className="shell-main">{children}</div>
      </div>
    );
  }
  // On a phone a call takes the whole screen, so Join never shares the bottom edge with the tabs.
  if (route.name === "call" || route.name === "past") return <div className="shell shell-phone-call">{children}</div>;
  const callPath = live ? "/app/call" : "/app";
  return (
    <div className="shell shell-phone">
      <header className="phone-bar">
        <Brand />
        <button type="button" className="phone-sample" onClick={() => begin(sampleCall(), "sample")}>
          Try a sample call
        </button>
      </header>
      <div className="shell-main">{children}</div>
      <nav className="tabs" aria-label="App">
        <a className="tab" href={callPath} aria-current={here(["new", "call"])} data-tone={live?.tone} onClick={link(callPath)}>
          {live ? <span className="side-light" aria-hidden /> : <KeysIcon />}
          <span>{live ? (live.time ? `${live.label} ${live.time}` : live.label) : "New call"}</span>
        </a>
        <a className="tab" href="/app/calls" aria-current={here(["calls", "past"])} onClick={link("/app/calls")}>
          <ListIcon />
          <span>Past calls</span>
        </a>
      </nav>
    </div>
  );
}

/** When a person answers, the whole window takes a green edge, whichever page is open. */
function AnswerFrame() {
  const live = useLiveCall();
  return live?.answered ? <div className="alert-frame" aria-hidden /> : null;
}

// ── Landing ─────────────────────────────────────────────────────────────────────────────────────────────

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

function Landing() {
  const { begin } = useCalls();
  return (
    <div className="landing">
      <header className="land-bar">
        <a className="brand" href="/" onClick={link("/")}>
          <Mark />
          Menu Breaker
        </a>
        <a className="land-open" href="/app" onClick={link("/app")}>
          Open the app
        </a>
      </header>
      <main className="land-hero">
        <section className="land-copy">
          <h1 className="land-title">
            Phone menus stand between you and a person. <em>Menu Breaker gets you through.</em>
          </h1>
          <p className="lede">
            It calls the company, presses the keys in its phone menu, waits through the hold music, and brings you in
            the moment a real person answers. Every screen on the call is drawn live by AI from what's happening on the
            line.
          </p>
          <button type="button" className="land-sample" onClick={() => begin(sampleCall(), "sample")}>
            Try a sample call
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d="M4 12h15M13 6l6 6-6 6" />
            </svg>
          </button>
          <p className="land-caption">Larkspur Energy, a made-up company · about a minute · no sign-in</p>
          <a className="land-real" href="/app" onClick={link("/app")}>
            Call a real company
          </a>
        </section>
        <figure className="land-map">
          <div className="map-panel">
            <MenuMap map={DEMO_MAP} clock="12:40" />
          </div>
          <figcaption className="land-strip">
            <span className="land-dot" aria-hidden />
            <span className="land-strip-text">
              <strong>In the queue for refunds</strong>
              <small>A sample call, after two menus</small>
            </span>
            <span className="land-strip-time">12:40 on hold</span>
          </figcaption>
        </figure>
      </main>
    </div>
  );
}

// ── New call ────────────────────────────────────────────────────────────────────────────────────────────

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

const REASON_EXAMPLE = "Charged twice, need a refund";
const OTHER = "__other__";
const PRACTICE_GOAL = "My phone bill went up by $20 this month and I don't know why";
const AGREE_TEXT =
  "An AI assistant runs this call for you. It listens to the company's menu, presses keys, and tells the person who answers that it's an automated assistant calling for a customer. It's new, so it can make mistakes. You can listen in, and end the call at any time.";

const HOW: [string, string][] = [
  ["It calls and works the menu", "Each option is drawn on a map as it's read out, and it presses the key that fits what you said."],
  ["It waits on hold for you", "The hold music plays out here, not in your ear. Listen in whenever you like."],
  ["A person answers", "It tells them an assistant is calling for a customer, and this page rings."],
  ["You join", "Tap Join and talk through this page. If nobody joins, it says goodbye and hangs up."],
];

function NewCall() {
  const server = useServer();
  const { active, state } = useCalls();
  const busy = active !== null && !active.source.past && active.kind !== "sample" && !state.events.some((e) => e.type === "call_ended");
  const { begin } = useCalls();
  const [companies, setCompanies] = useState<ListedCompany[]>([]);
  const [choice, setChoice] = useState("");
  const [reason, setReason] = useState("");
  const [company, setCompany] = useState("");
  const [number, setNumber] = useState("");
  const [found, setFound] = useState<FoundCompany | null>(null);
  const [finding, setFinding] = useState(false);
  const [ringPhone, setRingPhone] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void listedCompanies().then((list) => setCompanies([...list].sort((a, b) => a.name.localeCompare(b.name))));
  }, []);
  const owner = Boolean(server?.phone);
  const canCall = owner || Boolean(server?.publicCalls);
  const picked = companies.find((c) => c.id === choice);

  const find = async () => {
    if (company.trim().length < 2) {
      setError("Type the company's name first.");
      return;
    }
    setFinding(true);
    setError(null);
    setFound(null);
    try {
      const f = await lookupCompany(company.trim(), reason.trim());
      setFound(f);
      setNumber(f.number);
      if (f.company) setCompany(f.company);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The lookup didn't work just now.");
    } finally {
      setFinding(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (starting) return;
    if (!choice) return setError("Choose a company to call.");
    if (choice === OTHER && company.trim().length < 2) return setError("Type the company's name.");
    if (choice === OTHER && number.trim().length < 10) return setError(owner ? "Find their number, or type it in." : "Find their number first.");
    if (reason.trim().length < 3) return setError("Say in a line what the call is about.");
    if (!agreed) return setError("Tick “I understand and agree” to start the call.");
    askToNotify();
    const join = owner && ringPhone ? "phone" : "browser";
    if (join === "browser") void BrowserJoin.askForMic();
    setStarting(true);
    setError(null);
    try {
      const source = await startCall({
        goal: reason.trim(),
        line: "phone",
        company: choice === OTHER ? { name: company.trim(), number: number.trim() } : { id: choice },
        join,
      });
      begin(source, "phone");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The call could not be started.");
      setStarting(false);
    }
  };

  return (
    <main className="app-page new-call">
      <div className="new-main">
        <h1 className="page-title">New call</h1>
        <p className="page-intro">
          Menu Breaker calls customer-service lines in the US and Canada, waits on hold for you, and rings this page when
          a person picks up.
        </p>
        {busy ? (
          <div className="banner">
            <p>Your call is still going. One call at a time.</p>
            <a className="mb-button" data-variant="primary" href="/app/call" onClick={link("/app/call")}>
              Back to your call
            </a>
          </div>
        ) : server && !canCall ? (
          <div className="banner">
            {server.up ? (
              <p>
                Real calls are switched off on this server. Try the practice line instead: Cedar Mobile, a made-up
                company the app plays itself, with a real menu and a hold queue. The assistant working it is live.
              </p>
            ) : (
              <p>The call server isn't answering right now, so calls can't start. The sample call still shows how one goes.</p>
            )}
            {server.up ? (
              <button
                type="button"
                className="mb-button"
                data-variant="primary"
                disabled={starting}
                onClick={async () => {
                  askToNotify();
                  setStarting(true);
                  setError(null);
                  try {
                    begin(await startCall({ goal: reason.trim() || PRACTICE_GOAL, line: "practice" }), "practice");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "The call could not be started.");
                    setStarting(false);
                  }
                }}
              >
                {starting ? "Calling…" : "Call the practice line"}
              </button>
            ) : null}
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        ) : (
          <form className="call-form" onSubmit={submit} noValidate>
            <label className="field">
              <span className="field-label">Who should Menu Breaker call?</span>
              <select className="field-input" value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="" disabled>
                  Choose a company
                </option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                {server?.lookup || owner ? <option value={OTHER}>Another company…</option> : null}
              </select>
              {picked ? (
                <span className="field-hint">
                  {picked.kind} · {picked.display}
                </span>
              ) : null}
            </label>
            {choice === OTHER ? (
              <div className="find">
                <label className="field">
                  <span className="field-label">Company</span>
                  <span className="field-row">
                    <input
                      className="field-input"
                      value={company}
                      onChange={(e) => {
                        setCompany(e.target.value);
                        setFound(null);
                        if (!owner) setNumber("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void find();
                        }
                      }}
                      placeholder="Delta Air Lines"
                    />
                    <button type="button" className="mb-button field-find" data-variant="secondary" onClick={find} disabled={finding}>
                      {finding ? "Searching…" : "Find its number"}
                    </button>
                  </span>
                  {!found && !finding ? <span className="field-hint">It searches the web for their customer-service line. US and Canadian toll-free numbers only.</span> : null}
                </label>
                {finding ? <p className="find-status">Searching the web for {company.trim()}'s customer-service line…</p> : null}
                {found ? (
                  <div className="found" aria-live="polite">
                    <span className="field-label">Their number</span>
                    <ul className="found-list" role="radiogroup" aria-label="Their number">
                      {[{ display: found.display, label: found.label }, ...found.others].map((o) => {
                        const e164 = `+1${o.display.replace(/\D/g, "").slice(-10)}`;
                        return (
                          <li key={o.display}>
                            <button type="button" role="radio" aria-checked={number === e164} className="found-item" onClick={() => setNumber(e164)}>
                              <strong>{o.display}</strong>
                              <span>{o.label.charAt(0).toUpperCase() + o.label.slice(1)}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="field-hint">
                      {found.hours ? `${found.hours} · ` : ""}Found on{" "}
                      <a href={found.source.url} target="_blank" rel="noreferrer">
                        {hostOf(found.source.url)}
                      </a>
                      , in the page's own words.
                    </p>
                  </div>
                ) : null}
                {owner ? (
                  <label className="field">
                    <span className="field-label">Or type their number</span>
                    <input className="field-input" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="+18005551234" inputMode="tel" autoComplete="off" />
                  </label>
                ) : null}
              </div>
            ) : null}
            <label className="field">
              <span className="field-label">What the call is about</span>
              <input className="field-input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={REASON_EXAMPLE} />
              <span className="field-hint">One line is enough. It picks the menu options that fit.</span>
            </label>
            {owner ? (
              <label className="check">
                <input type="checkbox" checked={ringPhone} onChange={(e) => setRingPhone(e.target.checked)} />
                Ring my phone when a person answers, instead of this page
              </label>
            ) : null}
            <div className="agree">
              <p>{AGREE_TEXT}</p>
              <label className="check">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                I understand and agree
              </label>
            </div>
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            <button type="submit" className="mb-button call-button" data-variant="primary" disabled={starting}>
              {starting ? "Calling…" : picked ? `Call ${picked.short}` : choice === OTHER && company.trim() && number ? `Call ${company.trim()}` : "Start the call"}
            </button>
            {!owner ? <p className="field-hint">Each call runs up to 20 minutes. Two calls an hour from each visitor.</p> : null}
          </form>
        )}
      </div>
      <aside className="how">
        <h2>How a call goes</h2>
        <ol>
          {HOW.map(([title, text]) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      </aside>
    </main>
  );
}

// ── Past calls ──────────────────────────────────────────────────────────────────────────────────────────

function outcomeOf(c: PastCall): string {
  const end = c.events.find((e) => e.type === "call_ended");
  if (!end || end.type !== "call_ended") return "Not finished";
  return end.outcome === "joined" ? "You joined" : end.outcome === "hung_up" ? "Hung up" : end.outcome === "missed" ? "Missed" : "Didn't connect";
}

function PastCallsPage() {
  const [list, setList] = useState(pastCalls);
  return (
    <main className="app-page">
      <h1 className="page-title">Past calls</h1>
      <p className="page-intro">Every call you finish is kept on this device only, with its map and what was said.</p>
      {list.length ? (
        <>
          <ul className="past-list">
            {list.map((c) => (
              <li key={c.id}>
                <a className="past-item" href={`/app/calls/${c.id}`} onClick={link(`/app/calls/${c.id}`)}>
                  <strong>{c.company}</strong>
                  <span className="past-goal">{c.goal}</span>
                  <span className="past-meta">
                    {new Date(c.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · {c.kind === "practice" ? "Practice" : "Real call"} · {outcomeOf(c)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="text-link"
            onClick={() => {
              forgetPastCalls();
              setList([]);
            }}
          >
            Forget saved calls
          </button>
        </>
      ) : (
        <p className="empty">No calls yet. Each call you finish shows up here.</p>
      )}
    </main>
  );
}

// ── The app ─────────────────────────────────────────────────────────────────────────────────────────────

const TITLES: Record<Route["name"], string> = {
  landing: "Menu Breaker",
  new: "New call · Menu Breaker",
  call: "Live call · Menu Breaker",
  calls: "Past calls · Menu Breaker",
  past: "Past call · Menu Breaker",
  missing: "Page not found · Menu Breaker",
};

function Screens() {
  const route = useRoute();
  const { begin } = useCalls();
  // /?sample opens the sample call straight away.
  useEffect(() => {
    if (new URLSearchParams(location.search).has("sample")) begin(sampleCall(), "sample");
  }, [begin]);
  useEffect(() => {
    document.title = TITLES[route.name];
  }, [route.name]);
  switch (route.name) {
    case "landing":
      return <Landing />;
    case "missing":
      return (
        <main className="app-page">
          <h1 className="page-title">Page not found</h1>
          <a className="text-link" href="/" onClick={link("/")}>
            Go to the start
          </a>
        </main>
      );
    default:
      return (
        <Shell route={route}>
          {route.name === "new" ? <NewCall /> : route.name === "call" ? <LiveCallPage /> : route.name === "calls" ? <PastCallsPage /> : <PastCallPage id={route.id} />}
        </Shell>
      );
  }
}

export function App() {
  return (
    <CallProvider>
      <Screens />
      <AnswerFrame />
    </CallProvider>
  );
}

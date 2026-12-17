/**
 * The components the model may use to draw a moment of the call, and the actions their buttons can take.
 *
 * Kept small on purpose: every component here is described in the model's system prompt, and a short prompt is
 * a fast first screen.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import {
  action,
  createLibrary,
  defineAction,
  defineComponent,
  useIsStreaming,
  useTriggerAction,
} from "@openuidev/react-lang";

// ── Actions: what a tap asks the call to do ─────────────────────────────────────────────────────────────

export const PressKey = defineAction({
  name: "PressKey",
  description: "Press these keys on the call's keypad now, for example a menu option.",
  params: z.object({ keys: z.string() }),
});
export const Say = defineAction({
  name: "Say",
  description: "Have the assistant say this sentence on the call.",
  params: z.object({ text: z.string() }),
});
export const Join = defineAction({
  name: "Join",
  description: "Connect the user to the call now.",
  params: z.object({}),
});
export const TakeOver = defineAction({
  name: "TakeOver",
  description: "The user takes the call over from the assistant.",
  params: z.object({}),
});
export const HangUp = defineAction({
  name: "HangUp",
  description: "End the call.",
  params: z.object({}),
});

// ── Components ─────────────────────────────────────────────────────────────────────────────────────────

const Screen = defineComponent({
  name: "Screen",
  description: "The root of every screen: its parts, top to bottom.",
  props: z.object({ children: z.array(z.any()) }),
  component: ({ props, renderNode }) => <div className="mb-screen">{renderNode(props.children)}</div>,
});

/**
 * Where the live screen's headline goes. The call page provides the element at the top of the screen (the status
 * line over the stage track); screens rendered without it, such as earlier moments, keep their headline inline.
 */
export const StatusTarget = createContext<HTMLElement | null>(null);

type Tone = "neutral" | "active" | "waiting" | "good" | "alert";

function StatusLine({ title, subtitle, tone, as: Tag }: { title: string; subtitle?: string; tone: Tone; as: "h1" | "h2" }) {
  return (
    <div className="mb-header" data-tone={tone}>
      <Tag>{title}</Tag>
      {subtitle ? <p>{subtitle}</p> : null}
    </div>
  );
}

const Header = defineComponent({
  name: "Header",
  description:
    "The screen's status line, shown large at the top: a short sentence of at most six words saying where the call is, and under it the one next step. Tone: active while working the menu, waiting on hold, good when a person answered or the call went well, alert when something needs the user.",
  props: z.object({
    title: z.string(),
    subtitle: z.string().optional(),
    tone: z.enum(["neutral", "active", "waiting", "good", "alert"]).optional(),
  }),
  component: ({ props }) => {
    const target = useContext(StatusTarget);
    const line = (
      <StatusLine title={props.title} subtitle={props.subtitle} tone={props.tone ?? "neutral"} as={target ? "h1" : "h2"} />
    );
    return target ? createPortal(line, target) : line;
  },
});

const Note = defineComponent({
  name: "Note",
  description: "One or two sentences of plain explanation. Quote the phone line in quotes when you repeat it.",
  props: z.object({ text: z.string(), tone: z.enum(["info", "good", "warn"]).optional() }),
  component: ({ props }) => (
    <p className="mb-note" data-tone={props.tone ?? "info"}>
      {props.text}
    </p>
  ),
});

const Person = defineComponent({
  name: "Person",
  description:
    "Who answered: their name and their team or role, only as they said them. Put it first when a person answers.",
  props: z.object({ name: z.string(), role: z.string().optional() }),
  component: ({ props }) => (
    <div className="mb-person">
      <span className="mb-avatar" aria-hidden>
        {props.name.trim().charAt(0).toUpperCase()}
      </span>
      <div>
        <strong>{props.name}</strong>
        {props.role ? <span>{props.role}</span> : null}
      </div>
    </div>
  ),
});

const Fact = defineComponent({
  name: "Fact",
  description: "A labelled value, such as Department: Billing or Reference: 48213.",
  props: z.object({ label: z.string(), value: z.string() }),
  component: ({ props }) => (
    <div className="mb-fact">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  ),
});

const Facts = defineComponent({
  name: "Facts",
  description: "A group of Fact rows.",
  props: z.object({ items: z.array(Fact.ref) }),
  component: ({ props, renderNode }) => <div className="mb-facts">{renderNode(props.items)}</div>,
});

const MenuOption = defineComponent({
  name: "MenuOption",
  description:
    "One option of a phone menu: the keys to press, what the line said it is for, and whether the assistant chose it.",
  props: z.object({
    keys: z.string(),
    label: z.string(),
    state: z.enum(["chosen", "available"]),
    action: action().optional(),
  }),
  component: ({ props }) => {
    const trigger = useTriggerAction();
    const streaming = useIsStreaming();
    return (
      <button
        type="button"
        className="mb-option"
        data-state={props.state}
        disabled={streaming || props.state === "chosen"}
        onClick={() => trigger(`Press ${props.keys}`, undefined, props.action)}
      >
        <kbd>{props.keys}</kbd>
        <span>{props.label}</span>
        {props.state === "chosen" ? <em>Chosen</em> : null}
      </button>
    );
  },
});

const PhoneMenu = defineComponent({
  name: "PhoneMenu",
  description: "A phone menu as the line read it: its prompt and its options, each tappable to press its keys.",
  props: z.object({ prompt: z.string(), options: z.array(MenuOption.ref) }),
  component: ({ props, renderNode }) => (
    <section className="mb-menu">
      <p className="mb-quote">“{props.prompt}”</p>
      <div className="mb-options">{renderNode(props.options)}</div>
    </section>
  ),
});

function formatWait(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const HoldTimer = defineComponent({
  name: "HoldTimer",
  description: "Time on hold so far, starting from waitedSec, with what the hold recording last said.",
  props: z.object({ waitedSec: z.number(), announcement: z.string().optional() }),
  component: ({ props }) => {
    // On the live call page the time on hold is shown once, in the stage track; the sheet keeps the words.
    const live = useContext(StatusTarget) !== null;
    const [extra, setExtra] = useState(0);
    useEffect(() => {
      if (live) return;
      const started = Date.now();
      const id = setInterval(() => setExtra((Date.now() - started) / 1000), 1000);
      return () => clearInterval(id);
    }, [props.waitedSec, live]);
    return (
      <section className="mb-hold">
        {live ? null : <span className="mb-clock">On hold {formatWait(props.waitedSec + extra)}</span>}
        {props.announcement ? <p className="mb-quote">“{props.announcement}”</p> : null}
      </section>
    );
  },
});

const Checklist = defineComponent({
  name: "Checklist",
  description: "A short list of things to have ready, promises made on the call, or next steps.",
  props: z.object({ title: z.string(), items: z.array(z.string()) }),
  component: ({ props }) => (
    <section className="mb-checklist">
      <h3>{props.title}</h3>
      <ul>
        {props.items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  ),
});

function PhoneIcon() {
  return (
    <svg className="mb-icon" viewBox="0 0 24 24" aria-hidden>
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z" />
    </svg>
  );
}

const ActionButton = defineComponent({
  name: "ActionButton",
  description: "A button that does something on the call. Use primary for the one thing the user should do now.",
  props: z.object({
    label: z.string(),
    action: action(),
    variant: z.enum(["primary", "secondary", "danger"]).optional(),
  }),
  component: ({ props }) => {
    const trigger = useTriggerAction();
    const streaming = useIsStreaming();
    return (
      <button
        type="button"
        className="mb-button"
        data-variant={props.variant ?? "secondary"}
        disabled={streaming}
        onClick={() => trigger(props.label, undefined, props.action)}
      >
        {/"Join"/.test(JSON.stringify(props.action ?? null)) ? <PhoneIcon /> : null}
        {props.label}
      </button>
    );
  },
});

/** What the line asked for, answered by the user and said on the call by the assistant. */
const Answer = defineComponent({
  name: "Answer",
  description:
    "A box where the user types what the line asked for (a confirmation or account number, a date, a short answer); the assistant says it on the call. kind number for codes and numbers, which are spoken one character at a time and never shown again.",
  props: z.object({
    label: z.string(),
    placeholder: z.string().optional(),
    kind: z.enum(["number", "words"]).optional(),
  }),
  component: ({ props }) => {
    const trigger = useTriggerAction();
    const streaming = useIsStreaming();
    const [value, setValue] = useState("");
    const [sent, setSent] = useState(false);
    const code = props.kind !== "words";
    const submit = (e: { preventDefault: () => void }) => {
      e.preventDefault();
      const text = value.trim();
      if (!text) return;
      // Declared actions only fire as a step plan; a bare { type } for a library action is ignored by the renderer.
      const plan = { steps: [{ type: "custom_action", name: "Say", params: { text, private: code } }] };
      trigger(props.label, undefined, plan as unknown as Parameters<typeof trigger>[2]);
      setValue("");
      setSent(true);
    };
    return (
      <form className="mb-answer" onSubmit={submit}>
        <label className="mb-answer-label">
          {props.label}
          <input
            className="mb-answer-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={props.placeholder}
            autoComplete="off"
            autoCapitalize={code ? "characters" : "sentences"}
            spellCheck={false}
            maxLength={80}
          />
        </label>
        <button type="submit" className="mb-button" data-variant="primary" disabled={streaming || !value.trim()}>
          {sent ? "Say it again" : "Say it on the call"}
        </button>
        {sent ? <p className="mb-answer-sent">Said on the call.{code ? " It is not kept or shown." : ""}</p> : null}
      </form>
    );
  },
});

const Actions = defineComponent({
  name: "Actions",
  description: "A row of ActionButtons.",
  props: z.object({ buttons: z.array(ActionButton.ref) }),
  component: ({ props, renderNode }) => <div className="mb-actions">{renderNode(props.buttons)}</div>,
});

export const library = createLibrary({
  root: "Screen",
  components: [Screen, Header, Person, Note, Facts, Fact, PhoneMenu, MenuOption, HoldTimer, Checklist, Answer, Actions, ActionButton],
  actions: [PressKey, Say, Join, TakeOver, HangUp],
});

export type ScreenLibrary = typeof library;

export function Frame({ children }: { children: ReactNode }) {
  return <div className="mb-frame">{children}</div>;
}

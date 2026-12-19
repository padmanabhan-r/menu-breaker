/**
 * The live map of the call. Each menu's options hang below the option that led to it; the path taken is drawn as
 * a lit wire, the options not taken as dashed branches, and the step the call is at now glows. Wires are measured
 * from the laid-out nodes, so the map stays right at any width.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CallMap, Step } from "./map";

interface Wire {
  id: string;
  d: string;
  lit: boolean;
}

interface End {
  x: number;
  y: number;
  /** Where a wire leaving here may first turn: below the whole row of options, when it leaves an option. */
  turn?: number;
}

function center(el: Element, root: DOMRect, edge: "top" | "bottom"): End {
  const r = el.getBoundingClientRect();
  const end: End = { x: r.left - root.left + r.width / 2, y: (edge === "top" ? r.top : r.bottom) - root.top };
  // An option on the upper of two staggered rows drops straight past the lower row before it turns.
  const row = edge === "bottom" && el.matches("[data-opt]") ? el.closest(".map-options") : null;
  if (row) end.turn = row.getBoundingClientRect().bottom - root.top;
  return end;
}

/** An orthogonal wire with rounded corners, or a straight drop when the two ends line up. */
function wirePath(a: End, b: End): string {
  const dx = b.x - a.x;
  if (Math.abs(dx) < 1.5) return `M ${a.x} ${a.y} V ${b.y}`;
  const from = Math.max(a.y, a.turn ?? a.y);
  const mid = from + Math.min(26, (b.y - from) / 2);
  const r = Math.min(12, Math.abs(dx) / 2, (b.y - from) / 4);
  const s = Math.sign(dx);
  return [
    `M ${a.x} ${a.y}`,
    `V ${mid - r}`,
    `Q ${a.x} ${mid} ${a.x + s * r} ${mid}`,
    `H ${b.x - s * r}`,
    `Q ${b.x} ${mid} ${b.x} ${mid + r}`,
    `V ${b.y}`,
  ].join(" ");
}

const END_LABEL: Record<string, string> = {
  joined: "Call finished",
  hung_up: "Hung up",
  missed: "Call ended",
  failed: "Call ended",
};
const FAIL_LABEL: Record<string, string> = { busy: "Line busy", no_answer: "No answer", not_placed: "Not placed" };

/** Label sizes to try, largest first, all on the app's type scale. */
const SIZES = [16, 15, 14, 13];
const DENSE_SIZES = [15, 14, 13, 12];

/**
 * Fits one menu's option labels to their columns without ever breaking a word. A label fits when its longest word
 * sits inside its box and it needs no more than three lines. If the labels do not fit at the size the page gives
 * them, they step down the type scale; if they still do not, they take turns on two rows, so each can be twice as
 * wide; past the smallest size a long label ends in an ellipsis, its full text in the tooltip. Says whether every
 * word fits.
 */
function fitLevel(grid: HTMLElement): boolean {
  const key = `${grid.clientWidth}|${grid.textContent}`;
  if (grid.dataset.fitKey === key) return grid.dataset.fitOk === "1";
  delete grid.dataset.fit;
  delete grid.dataset.stagger;
  grid.style.removeProperty("--fit-size");
  const texts = [...grid.querySelectorAll<HTMLElement>(".map-label-text")];
  const fits = (clampOk: boolean) =>
    texts.every((t) => t.scrollWidth <= t.clientWidth + 1 && (clampOk || t.scrollHeight <= t.clientHeight + 1));
  const tryAt = (sizes: number[], clampOk: boolean) =>
    sizes.some((size) => {
      grid.dataset.fit = "";
      grid.style.setProperty("--fit-size", `${size}px`);
      return fits(clampOk);
    });
  let ok = !texts.length || fits(false);
  if (!ok) {
    const base = parseFloat(getComputedStyle(texts[0]!).fontSize);
    ok = tryAt(SIZES.filter((s) => s < base), false);
    if (!ok) {
      grid.dataset.stagger = "";
      const dense = DENSE_SIZES.filter((s) => s <= base);
      ok = tryAt(dense, false) || tryAt(dense, true);
    }
  }
  grid.dataset.fitKey = key;
  grid.dataset.fitOk = ok ? "1" : "0";
  return ok;
}

/**
 * Fits every menu on the map. Where a menu's words still do not fit (many options on a phone), the map grows wider
 * than its panel, which then scrolls sideways, rather than cut a word.
 */
function fitLabels(root: HTMLElement) {
  const room = root.parentElement?.clientWidth ?? 0;
  if (root.dataset.room !== String(room)) {
    root.dataset.room = String(room);
    root.style.removeProperty("min-width");
  }
  const grids = [...root.querySelectorAll<HTMLElement>(".map-options")];
  const fitAll = () => grids.map(fitLevel).every(Boolean);
  for (let w = root.offsetWidth + 40; !fitAll() && w <= room * 3; w += 40) root.style.minWidth = `${w}px`;
}

/** A label's text, free to wrap after a slash ("Feedback/complaints") as well as at spaces and hyphens. */
function labelText(label: string): ReactNode {
  const parts = label.split("/");
  return parts.map((p, i) => (i < parts.length - 1 ? [p, "/", <wbr key={i} />] : p));
}

function SpeechIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="map-icon">
      <path d="M4 5h16v11H9l-5 4z" />
    </svg>
  );
}

export function MenuMap({ map, clock, live = true }: { map: CallMap; clock?: string; live?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const { steps } = map;
  const signature = JSON.stringify(steps);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      fitLabels(el);
      const box = el.getBoundingClientRect();
      const q = (sel: string) => el.querySelector(sel);
      const out: Wire[] = [];
      // Where the path continues from: the node of the step before, or the option taken in it.
      let parent: Element | null = q('[data-node="0"]');
      steps.forEach((s, i) => {
        if (i === 0) return;
        if (s.kind === "menu") {
          const from = q(`[data-node="${i}-head"]`) ?? parent;
          if (from && from !== parent && parent) {
            out.push({ id: `${i}-head`, d: wirePath(center(parent, box, "bottom"), center(from, box, "top")), lit: true });
          }
          s.options.forEach((o, k) => {
            const badge = q(`[data-badge="${i}:${k}"]`);
            if (from && badge) {
              out.push({ id: `${i}:${k}`, d: wirePath(center(from, box, "bottom"), center(badge, box, "top")), lit: o.state === "taken" });
            }
          });
          const taken = s.options.findIndex((o) => o.state === "taken");
          parent = taken >= 0 ? q(`[data-opt="${i}:${taken}"]`) : null;
          return;
        }
        const node = q(`[data-node="${i}"]`);
        if (parent && node) out.push({ id: String(i), d: wirePath(center(parent, box, "bottom"), center(node, box, "top")), lit: true });
        parent = node;
      });
      const ringing = q(".map-ringing");
      const start = q('[data-node="0"]');
      if (ringing && start) out.push({ id: "ringing", d: wirePath(center(start, box, "bottom"), center(ringing, box, "top")), lit: false });
      setWires(out);
      setSize({ w: box.width, h: box.height });
      // Keep the step the call is at in view when the map is taller than its panel.
      const scroller = el.closest(".map-panel");
      // Once the call is over, the outcome is what to show: the whole of it, not the wire running towards it.
      const current = q("[data-current]") as HTMLElement | null;
      const end = live ? null : (q(".map-end") as HTMLElement | null);
      // A map wider than its panel keeps the step the call is at across from the middle.
      if (scroller && current && scroller.scrollWidth > scroller.clientWidth + 4) {
        const r = current.getBoundingClientRect();
        const left = r.left - scroller.getBoundingClientRect().left + scroller.scrollLeft + r.width / 2;
        scroller.scrollLeft = Math.max(0, left - scroller.clientWidth / 2);
      }
      if (scroller && (current || end) && scroller.scrollHeight > scroller.clientHeight + 4) {
        const top = current
          ? current.offsetTop - scroller.clientHeight / 2
          : end!.offsetTop - scroller.clientHeight + end!.offsetHeight + 48;
        scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // The steps' content is what changes the layout.
  }, [signature, live]);

  const last = steps.length - 1;
  const current = (i: number) => (live && i === last ? { "data-current": "" } : {});
  // While a later menu is still being listened to, the option that led to it is where the call is.
  let leadIn: string | null = null;
  const tail = steps[last];
  if (live && tail?.kind === "menu" && tail.options.every((o) => o.state === "open")) {
    const prev = steps[last - 1];
    if (prev?.kind === "menu") {
      const t = prev.options.findIndex((o) => o.state === "taken");
      if (t >= 0) leadIn = `${last - 1}:${t}`;
    }
  }

  const render = (s: Step, i: number): ReactNode => {
    switch (s.kind) {
      case "start":
        return (
          <div className="map-row map-start" key={i}>
            <div className="map-pill" data-node={i}>
              Call start
            </div>
            {live && i === last ? (
              <div className="map-node map-ringing" data-current="">
                Connecting…
              </div>
            ) : null}
          </div>
        );
      case "menu": {
        const firstMenu = !steps.slice(0, i).some((p) => p.kind === "menu" || p.kind === "voice");
        const waiting = s.options.every((o) => o.state === "open");
        return (
          <div className="map-level" key={i}>
            {firstMenu ? (
              <div className="map-row">
                <div className="map-node" data-node={`${i}-head`} {...(waiting ? current(i) : {})}>
                  Main menu
                </div>
              </div>
            ) : null}
            <div className="map-options" style={{ ["--n" as string]: s.options.length }}>
              {s.options.map((o, k) => (
                <div
                  className="map-option"
                  key={o.keys + o.label}
                  data-state={o.state}
                  data-opt={`${i}:${k}`}
                  {...((live && o.state === "taken" && i === last) || `${i}:${k}` === leadIn ? { "data-current": "" } : {})}
                >
                  <span className="map-key" data-badge={`${i}:${k}`}>
                    {o.keys}
                  </span>
                  <span className="map-label" title={o.label}>
                    <span className="map-label-text">{labelText(o.label)}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      }
      case "voice":
        return (
          <div className="map-row" key={i}>
            <div className="map-node map-voice" data-node={i} {...current(i)}>
              <SpeechIcon />
              {s.said ? <span>Said “{s.said}”</span> : <span>Voice menu, listening</span>}
            </div>
          </div>
        );
      case "question":
        return (
          <div className="map-row" key={i}>
            <div className="map-node map-question" data-node={i} data-answered={s.answered || undefined} {...current(i)}>
              <span>{s.answered ? "Answered" : s.agent ? "Asked for an agent" : "They asked"}</span>
              <small>{s.text}</small>
            </div>
          </div>
        );
      case "hold":
        return (
          <div className="map-row" key={i}>
            <div className="map-stop map-hold" data-node={i} {...current(i)}>
              <span>In queue</span>
              {clock && i === last ? <small>{clock}</small> : null}
            </div>
          </div>
        );
      case "person":
        return (
          <div className="map-row" key={i}>
            <div className="map-stop map-person" data-node={i} {...current(i)}>
              <span>{s.joined ? "You joined" : "Person"}</span>
            </div>
          </div>
        );
      case "end":
        return (
          <div className="map-row" key={i}>
            <div className="map-pill map-end" data-node={i} data-outcome={s.outcome}>
              {s.outcome === "failed" && s.detail ? FAIL_LABEL[s.detail] : END_LABEL[s.outcome]}
            </div>
          </div>
        );
    }
  };

  return (
    <div className="map" ref={root} role="group" aria-label="Map of the call so far">
      <svg className="map-wires" width={size.w} height={size.h} aria-hidden>
        {wires.map((w) => (
          <path key={w.id} d={w.d} data-lit={w.lit || undefined} pathLength={w.lit ? 1 : undefined} />
        ))}
      </svg>
      <div className="map-flow">{steps.length ? steps.map(render) : <div className="map-row"><div className="map-pill" data-current="">Getting ready</div></div>}</div>
    </div>
  );
}

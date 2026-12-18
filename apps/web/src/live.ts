/**
 * A live call: asks the server to start one, then streams its messages over a WebSocket and sends taps back.
 * The page treats it exactly like the sample replay.
 */
import type { AudioTrack, PageAction, ServerMessage } from "@mb/protocol";
import type { CallSource } from "./sample/replay";
import { BrowserJoin } from "./join";

export interface StartRequest {
  goal: string;
  line: "practice" | "phone";
  company?: { id: string } | { name: string; number: string };
  /** The owner may be rung on their own phone instead of this page. */
  join?: "browser" | "phone";
}

/** A company the assistant has been tried on, from the server's list. */
export interface ListedCompany {
  id: string;
  name: string;
  short: string;
  kind: string;
  display: string;
}

export async function listedCompanies(): Promise<ListedCompany[]> {
  try {
    const r = await fetch("/api/companies");
    return r.ok ? ((await r.json()) as ListedCompany[]) : [];
  } catch {
    return [];
  }
}

/** The owner's key for real calls: taken once from ?key= and kept in this browser. */
export function ownerKey(): string | null {
  const fromUrl = new URLSearchParams(location.search).get("key");
  if (fromUrl) {
    localStorage.setItem("mb-key", fromUrl);
    history.replaceState(null, "", location.pathname);
  }
  return localStorage.getItem("mb-key");
}

export async function startCall(req: StartRequest): Promise<CallSource> {
  const key = ownerKey();
  const res = await fetch("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", ...(req.line === "phone" && key ? { "x-mb-key": key } : {}) },
    body: JSON.stringify(req),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string; join?: string | null };
  if (!res.ok || !body.id) throw new Error(body.error ?? "The call could not be started.");
  return liveCall(body.id, body.join === "browser" ? new BrowserJoin(body.id) : undefined);
}

export function liveCall(id: string, browser?: BrowserJoin): CallSource {
  let ws: WebSocket | null = null;
  let stopped = false;
  let ended = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let sink: ((track: AudioTrack, data: string) => void) | null = null;
  const queue: PageAction[] = [];

  return {
    joinsHere: Boolean(browser),
    // Each connection is sent the whole call so far, so a reconnection only has to clear the page and listen again.
    start(onMessage, onConnection) {
      stopped = false;
      // A call joined in the browser registers this page now, so it can be rung the moment a person answers.
      browser?.start().catch(() => {});
      let attempt = 0;
      const connect = () => {
        ws?.close();
        const proto = location.protocol === "https:" ? "wss" : "ws";
        const socket = new WebSocket(`${proto}://${location.host}/api/calls/${id}/live`);
        ws = socket;
        let opened = false;
        let replaying = false;
        socket.onopen = () => {
          opened = true;
          replaying = true;
          for (const a of queue.splice(0)) socket.send(JSON.stringify(a));
        };
        socket.onmessage = (e) => {
          if (ws !== socket) return;
          // The page is cleared only once the server starts replaying: a refused reconnection keeps what was shown.
          if (replaying) {
            replaying = false;
            attempt = 0;
            onMessage({ kind: "reset" });
            onConnection?.("live");
            if (sink) socket.send(JSON.stringify({ kind: "listen", on: true }));
          }
          const m = JSON.parse(String(e.data)) as ServerMessage;
          if (m.kind === "audio") {
            sink?.(m.track, m.data);
            return;
          }
          if (m.kind === "event" && m.event.type === "call_ended") ended = true;
          onMessage(m);
        };
        socket.onclose = (e) => {
          if (ws !== socket || stopped || ended) return;
          // 4404: the server no longer has this call (it restarted, or the call ended long ago).
          if (e.code === 4404 || attempt >= 8) {
            onConnection?.("lost");
            return;
          }
          onConnection?.("reconnecting");
          attempt += 1;
          retry = setTimeout(connect, Math.min(8000, 500 * 2 ** attempt) * (opened ? 1 : 1.5));
        };
      };
      connect();
    },
    listen(next) {
      sink = next;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ kind: "listen", on: Boolean(next) }));
    },
    act(action) {
      if (action.kind === "join" || action.kind === "take_over") browser?.accept();
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(action));
      else queue.push(action);
    },
    stop() {
      stopped = true;
      browser?.close();
      if (retry) clearTimeout(retry);
      ws?.close();
      ws = null;
    },
  };
}

/** A company's customer-service number, found by a web search and checked against the result it came from. */
export interface FoundCompany {
  company: string;
  number: string;
  display: string;
  label: string;
  hours: string | null;
  source: { title: string; url: string };
  others: { label: string; display: string }[];
  cached: boolean;
}

export async function lookupCompany(name: string, goal: string): Promise<FoundCompany> {
  const key = ownerKey();
  const res = await fetch("/api/lookup", {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "x-mb-key": key } : {}) },
    body: JSON.stringify({ name, goal }),
  });
  const body = (await res.json().catch(() => ({}))) as FoundCompany & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "The lookup didn't work just now.");
  return body;
}

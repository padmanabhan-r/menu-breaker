/**
 * The app's pages, on the History API. The landing page sits at the top; the app itself lives under /app: a new
 * call, the call under way, and past calls.
 */
import { useSyncExternalStore, type MouseEvent } from "react";

export type Route =
  | { name: "landing" }
  | { name: "new" }
  | { name: "call" }
  | { name: "calls" }
  | { name: "past"; id: string }
  | { name: "missing" };

export function parseRoute(pathname: string): Route {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (path === "/" || path === "") return { name: "landing" };
  if (path === "/app") return { name: "new" };
  if (path === "/app/call") return { name: "call" };
  if (path === "/app/calls") return { name: "calls" };
  const past = /^\/app\/calls\/([A-Za-z0-9_-]{1,200})$/.exec(path);
  if (past?.[1]) return { name: "past", id: past[1] };
  return { name: "missing" };
}

const listeners = new Set<() => void>();
window.addEventListener("popstate", () => listeners.forEach((l) => l()));

export function go(path: string, replace = false): void {
  if (path === location.pathname) return;
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  window.scrollTo(0, 0);
  listeners.forEach((l) => l());
}

/** For an <a href>: moves within the app, unless a modifier asks for a new tab. */
export function link(path: string) {
  return (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(path);
  };
}

export function useRoute(): Route {
  const path = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => location.pathname,
  );
  return parseRoute(path);
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (l) => {
      const m = matchMedia(query);
      m.addEventListener("change", l);
      return () => m.removeEventListener("change", l);
    },
    () => matchMedia(query).matches,
  );
}

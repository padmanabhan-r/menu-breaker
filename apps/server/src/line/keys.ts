/**
 * Many phone menus ignore keys pressed while they are still talking, then say they got no answer. So a key the
 * assistant chooses waits until the company's side has been quiet for a moment, and goes anyway after a longest wait,
 * so a line that never stops (hold music) still gets it.
 */
export const KEY_GAP_MS = 700;
export const KEY_MAX_WAIT_MS = 8000;

/** How a key is sent: by default when the line goes quiet; `now` for a key the user tapped at a moment they chose. */
export interface PressOptions {
  now?: boolean;
  /** Quiet needed before the key, in ms, when longer than the usual gap. */
  gapMs?: number;
}

/** A language menu goes on in the other language after a short pause: its key waits for a longer quiet. */
export const LANGUAGE_GAP_MS = 1800;

/**
 * Resolves once `quietMs()` reaches the gap, `stop()` is true, or the longest wait has passed.
 * True if the line really went quiet.
 */
export function untilQuiet(
  quietMs: () => number,
  stop: () => boolean,
  gapMs = KEY_GAP_MS,
  maxMs = KEY_MAX_WAIT_MS,
): Promise<boolean> {
  const start = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const quiet = quietMs() >= gapMs;
      if (!quiet && !stop() && Date.now() - start < maxMs) return;
      clearInterval(timer);
      resolve(quiet);
    };
    const timer = setInterval(check, 10);
    check();
  });
}

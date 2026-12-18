/**
 * Getting your attention when a person answers, in case you have put the page aside while it waits: a two-note
 * chime, a buzz on phones, the tab's title flashing, and a notification when the page is not in front.
 */

/** Asked from the tap that starts a call, since browsers only ask after one. */
export function askToNotify(): void {
  if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
}

function chime(): void {
  try {
    const ctx = new AudioContext();
    const t = ctx.currentTime + 0.05;
    [880, 1318.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.22);
      g.gain.linearRampToValueAtTime(0.22, t + i * 0.22 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.22 + 0.9);
      o.connect(g).connect(ctx.destination);
      o.start(t + i * 0.22);
      o.stop(t + i * 0.22 + 1);
    });
    setTimeout(() => void ctx.close(), 1600);
  } catch {
    // No sound is allowed yet: the title and the notification still go.
  }
}

/** Starts the alert for a person called `who` at `company`; returns how to stop it (the title is put back). */
export function personAnswered(who: string | null, company: string): () => void {
  const title = document.title;
  const line = `${who ?? "A person"} answered: join now`;
  chime();
  navigator.vibrate?.([200, 100, 200]);
  let note: Notification | null = null;
  if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
    note = new Notification(line, { body: `${company} is on the line. Tap to come back to the call.`, tag: "mb-person" });
    note.onclick = () => {
      window.focus();
      note?.close();
    };
  }
  let on = false;
  const flash = setInterval(() => {
    on = !on;
    document.title = on ? `● ${line}` : title;
  }, 900);
  return () => {
    clearInterval(flash);
    document.title = title;
    note?.close();
  };
}

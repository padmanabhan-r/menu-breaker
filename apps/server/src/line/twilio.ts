/**
 * A real phone call through Twilio.
 *
 * - The call opens a one-way Media Stream of the company's audio (inbound track only), then waits.
 *   https://www.twilio.com/docs/voice/twiml/stream
 * - Keys are <Play digits>, sent once the company's side goes quiet (keys.ts): many menus ignore keys pressed while
 *   they are still talking. Speech is a line made in the assistant's voice and played with <Play> (Twilio's <Say>
 *   only if that fails). Each is an update to the live call, and the stream keeps running.
 * - When a person answers: listening stops (<Stop><Stream>), then the user is rung. In the browser, the page that
 *   started the call is rung with <Dial><Client> and joins with a tap (Twilio's Voice SDK). On the owner's phone,
 *   <Dial><Number>: it says who is waiting and only pressing 1 joins, so a voicemail never gets the call.
 *   https://www.twilio.com/docs/voice/twiml/client  https://www.twilio.com/docs/voice/twiml/number
 *
 * Twilio reaches this server through MB_PUBLIC_URL (a tunnel while developing). Every webhook is checked against
 * Twilio's signature.
 */
import twilio from "twilio";
import type { AudioTrack, FailDetail } from "@mb/protocol";
import type { Line, LineHandlers } from "./types";
import { Utterances } from "./audio";
import { untilQuiet, type PressOptions } from "./keys";
import { openTranscriber, type Transcriber } from "./stt";
import { DISCLOSURE, ENDING_NOTICE } from "../session";
import { speech, speechName } from "../voice";

const { VoiceResponse } = twilio.twiml;
const VOICE = "Polly.Joanna-Neural" as const;
/** The longest a real call may run, enforced by Twilio itself. */
export const CALL_LIMIT_S = 45 * 60;
/** How long the user is rung once a person answers: the person is waiting, so this is kept short. */
const RING_USER_S = 30;

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  from: string;
  userPhone: string;
  publicUrl: string;
  elevenLabsKey: string;
  /** An API key and secret for browser joining; without them only the owner's phone can be rung. */
  apiKey?: string;
  apiSecret?: string;
}

/** How the user joins once a person answers: the page they are on, or the owner's own phone. */
export type JoinBy = "browser" | "phone";

export const browserJoin = (c: TwilioConfig | null) => Boolean(c?.apiKey && c.apiSecret);

/** The name a call's page registers under, so <Dial><Client> rings that page and no other. */
export const clientIdentity = (callId: string) => `mb-${callId}`;

/** A short-lived token that lets one call's page take an incoming call and nothing else. */
export function joinToken(c: TwilioConfig, callId: string): string {
  const { AccessToken } = twilio.jwt;
  const token = new AccessToken(c.accountSid, c.apiKey!, c.apiSecret!, { identity: clientIdentity(callId), ttl: 3600 });
  token.addGrant(new AccessToken.VoiceGrant({ incomingAllow: true }));
  return token.toJwt();
}

export function twilioConfig(env = process.env): TwilioConfig | null {
  const c = {
    accountSid: env.TWILIO_ACCOUNT_SID ?? "",
    authToken: env.TWILIO_AUTH_TOKEN ?? "",
    from: env.ASSISTANT_PHONE_NUMBER ?? "",
    userPhone: env.OWNER_PHONE_NUMBER ?? "",
    publicUrl: (env.MB_PUBLIC_URL ?? "").replace(/\/$/, ""),
    elevenLabsKey: env.ELEVENLABS_API_KEY ?? "",
  };
  if (!Object.values(c).every(Boolean)) return null;
  return { ...c, apiKey: env.TWILIO_API_KEY || undefined, apiSecret: env.TWILIO_API_SECRET || undefined };
}

function wait(r: InstanceType<typeof VoiceResponse>) {
  r.pause({ length: CALL_LIMIT_S });
}

type Twiml = InstanceType<typeof VoiceResponse> | ReturnType<InstanceType<typeof VoiceResponse>["gather"]>;

/** Every live Twilio call, so webhooks and the media socket can find theirs. */
export const twilioLines = new Map<string, TwilioLine>();

export class TwilioLine implements Line {
  private sid = "";
  private h: LineHandlers | null = null;
  private stt: Transcriber | null = null;
  private utterances: Utterances | null = null;
  private updates: Promise<unknown> = Promise.resolve();
  private connecting = false;
  private joined = false;
  private weHungUp = false;
  private endedOnce = false;
  /** The call engine has been told the call ended: words after this are only logged. */
  private toldEnded = false;
  private readonly listeners = new Set<(track: AudioTrack, ulawBase64: string) => void>();
  private readonly client: ReturnType<typeof twilio>;

  constructor(
    readonly callId: string,
    private readonly to: string,
    private readonly companyName: string,
    private readonly c: TwilioConfig,
    private readonly log: (m: string) => void,
    readonly joinBy: JoinBy = "phone",
    /** Twilio ends the call itself at this length. */
    private readonly limitS = CALL_LIMIT_S,
    /** Test runs: when a person answers, say who is calling, apologise and hang up instead of ringing the user. */
    readonly endOnPerson = process.env.MB_NO_RING === "1",
  ) {
    this.client = twilio(c.accountSid, c.authToken);
  }

  url(path: string): string {
    return `${this.c.publicUrl}/twilio/${path}/${this.callId}`;
  }

  /** Says the words in the assistant's voice: a made line played into the call, or Twilio's own voice if that fails. */
  private async speak(r: Twiml, text: string): Promise<void> {
    const made = await speech(text, "assistant");
    if (made) r.play(`${this.c.publicUrl}/voice/${speechName(text, "assistant")}.wav`);
    else r.say({ voice: VOICE }, text);
  }

  async dial(handlers: LineHandlers): Promise<void> {
    this.h = handlers;
    twilioLines.set(this.callId, this);
    const r = new VoiceResponse();
    const stream = r.start().stream({
      name: "listen",
      url: `${this.c.publicUrl.replace(/^http/, "ws")}/twilio/media`,
      // Both sides: the company's audio is transcribed; both are passed on to a page that listens in.
      track: "both_tracks",
    });
    stream.parameter({ name: "callId", value: this.callId });
    wait(r);
    try {
      const call = await this.client.calls.create({
        to: this.to,
        from: this.c.from,
        twiml: r.toString(),
        timeLimit: this.limitS,
        statusCallback: this.url("status"),
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      });
      this.sid = call.sid;
      this.log(`dialled, sid ${call.sid.slice(0, 8)}…`);
    } catch (e) {
      this.log(`dial failed: ${String(e)}`);
      this.end("failed", "not_placed");
    }
  }

  /** Twilio's call status webhook. */
  status(callStatus: string): void {
    if (callStatus === "in-progress") this.h?.answered();
    else if (callStatus === "completed") this.end(this.weHungUp ? "hung_up" : "company_hung_up");
    else if (callStatus === "busy") this.end("failed", "busy");
    else if (callStatus === "no-answer") this.end("failed", "no_answer");
    else if (callStatus === "failed" || callStatus === "canceled") this.end(this.weHungUp ? "hung_up" : "failed", "not_placed");
  }

  /** The Media Stream for this call opened. */
  streamStarted(): void {
    if (this.stt) return;
    this.stt = openTranscriber(
      this.c.elevenLabsKey,
      (text, info) => {
        if (this.toldEnded) this.log(`heard after the line ended: ${text}`);
        else this.h?.heard({ text, ...info, ...(this.endedOnce ? { late: true } : {}) });
      },
      this.log,
      () => this.h?.heardNothing?.(),
    );
    const stt = this.stt;
    let startedAt = 0;
    this.utterances = new Utterances({
      start: () => (startedAt = Date.now()),
      audio: (b) => stt.audio(b),
      end: (capped) => stt.commit({ startedAt, capped }),
    });
  }

  /** One 20 ms frame. Twilio's "inbound" track is the company; "outbound" is what this call plays to it. */
  media(payloadBase64: string, track = "inbound"): void {
    const who: AudioTrack = track === "outbound" ? "assistant" : "company";
    for (const fn of this.listeners) fn(who, payloadBase64);
    if (who === "company" && !this.connecting) this.utterances?.push(payloadBase64);
  }

  listen(fn: (track: AudioTrack, ulawBase64: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  streamStopped(): void {
    this.utterances?.flush();
  }

  private update(twiml: string): Promise<unknown> {
    this.updates = this.updates
      .then(() => (this.sid ? this.client.calls(this.sid).update({ twiml }) : null))
      .catch((e) => this.log(`update failed: ${String(e)}`));
    return this.updates;
  }

  quietMs(): number {
    return this.utterances?.quietMs() ?? Infinity;
  }

  async pressKeys(keys: string, opts: PressOptions = {}): Promise<void> {
    if (!/^[0-9*#]{1,12}$/.test(keys) || this.connecting || this.endedOnce) return;
    if (!opts.now) {
      const quiet = await untilQuiet(
        () => this.quietMs(),
        () => this.connecting || this.endedOnce,
        opts.gapMs,
      );
      if (this.connecting || this.endedOnce) return;
      // Typed numbers are never logged.
      if (!quiet) this.log(`pressing ${keys.length === 1 ? keys : "the typed keys"} after the longest wait: the line was still talking`);
    }
    const r = new VoiceResponse();
    r.play({ digits: `w${keys}` });
    wait(r);
    await this.update(r.toString());
  }

  async say(text: string): Promise<void> {
    if (this.connecting || this.endedOnce) return;
    const r = new VoiceResponse();
    await this.speak(r, text.slice(0, 300));
    wait(r);
    await this.update(r.toString());
  }

  async connectUser(): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    // Listening ends here, before the user is rung: nothing said after this point reaches the server.
    this.utterances?.flush();
    this.stt?.close();
    const r = new VoiceResponse();
    r.stop().stream({ name: "listen" });
    // Test runs never ring the user: the person hears who called and an apology, and the call ends at once.
    if (this.endOnPerson) {
      this.weHungUp = true;
      await this.speak(r, ENDING_NOTICE);
      r.hangup();
      await this.update(r.toString());
      return;
    }
    await this.speak(r, DISCLOSURE);
    const dial = r.dial({ timeout: RING_USER_S, callerId: this.c.from, action: this.url("dial-done"), method: "POST" });
    if (this.joinBy === "browser") {
      // The page answers with a tap; Twilio says when it has, and that is the moment the user is on the call.
      dial.client(
        { statusCallbackEvent: ["answered"], statusCallback: this.url("client-answered"), statusCallbackMethod: "POST" },
        clientIdentity(this.callId),
      );
    } else dial.number({ url: this.url("whisper"), method: "POST" }, this.c.userPhone);
    await this.update(r.toString());
  }

  /** The page took the call. */
  clientAnswered(): void {
    if (this.joined) return;
    this.joined = true;
    this.h?.userConnected();
  }

  /** On the user's own phone once they pick up: who is waiting, and press 1 to join. */
  whisperTwiml(): string {
    const r = new VoiceResponse();
    const g = r.gather({ input: ["dtmf"], numDigits: 1, timeout: 8, action: this.url("join"), method: "POST" });
    g.say({ voice: VOICE }, `Menu Breaker here. A person from ${this.companyName} is on the line. Press 1 to join the call.`);
    r.say({ voice: VOICE }, "No key pressed. Goodbye.");
    r.hangup();
    return r.toString();
  }

  /** The user pressed a key on their phone. An empty response bridges them in. */
  joinTwiml(digits: string): string {
    const r = new VoiceResponse();
    if (digits === "1") {
      this.joined = true;
      this.h?.userConnected();
    } else r.hangup();
    return r.toString();
  }

  /** The user's leg is over (never answered, declined, or finished talking): the company leg ends too. */
  dialDoneTwiml(): string {
    const r = new VoiceResponse();
    if (!this.joined) r.say({ voice: VOICE }, "I'm sorry, the customer couldn't be reached. Goodbye.");
    r.hangup();
    return r.toString();
  }

  async hangUp(): Promise<void> {
    this.weHungUp = true;
    if (!this.sid) return this.end("hung_up");
    await this.client
      .calls(this.sid)
      .update({ status: "completed" })
      .catch((e) => this.log(`hang up failed: ${String(e)}`));
  }

  private end(reason: "hung_up" | "company_hung_up" | "failed", detail?: FailDetail) {
    if (this.endedOnce) return;
    this.endedOnce = true;
    // The last words before a hang-up are often still being transcribed ("our office is currently closed"): they are
    // waited for, a few seconds at most, so the end of the call can say them.
    this.utterances?.flush();
    const tell = () => {
      this.toldEnded = true;
      this.stt?.close();
      this.h?.ended(reason, detail);
    };
    if (this.stt) void this.stt.settled(3000).then(tell);
    else tell();
    setTimeout(() => twilioLines.delete(this.callId), 60_000);
  }
}

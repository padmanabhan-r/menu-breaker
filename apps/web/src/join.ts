/**
 * Joining a real call from the page itself, with no phone: the page registers with Twilio when the call starts,
 * Twilio rings it when a person answers, and a tap on Join takes the call (Twilio's Voice SDK).
 * https://www.twilio.com/docs/voice/sdks/javascript
 */
import type { Call, Device } from "@twilio/voice-sdk";

export class BrowserJoin {
  private device: Device | null = null;
  private incoming: Call | null = null;
  private active: Call | null = null;
  private wanted = false;
  private closed = false;

  constructor(private readonly callId: string) {}

  private async token(): Promise<string> {
    const r = await fetch(`/api/calls/${this.callId}/token`);
    const body = (await r.json().catch(() => ({}))) as { token?: string };
    if (!r.ok || !body.token) throw new Error("This call can't ring the page.");
    return body.token;
  }

  /** Registers this page so it can be rung. Loaded only for real calls joined in the browser. */
  async start(): Promise<void> {
    const { Device } = await import("@twilio/voice-sdk");
    if (this.closed) return;
    const device = new Device(await this.token(), { closeProtection: "You're on a call. Leave the page anyway?" });
    this.device = device;
    device.on("tokenWillExpire", () => void this.token().then((t) => device.updateToken(t)).catch(() => {}));
    device.on("incoming", (call: Call) => {
      this.incoming = call;
      call.on("cancel", () => (this.incoming = null));
      if (this.wanted) this.accept();
    });
    await device.register();
  }

  /** Takes the call now if it is ringing, or as soon as it rings. */
  accept(): void {
    this.wanted = true;
    const call = this.incoming;
    if (!call) return;
    this.incoming = null;
    this.active = call;
    call.accept();
  }

  /** The microphone is asked for up front, from the tap that starts the call, so joining later is one tap. */
  static async askForMic(): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      // Asked again on joining.
    }
  }

  close(): void {
    this.closed = true;
    this.active?.disconnect();
    this.device?.destroy();
  }
}

/**
 * A made-up company's phone line that reacts to the keys pressed, for development and tests. No phone, no cost.
 * `scale` speeds time up: 0.1 plays a 30 s hold in 3 s.
 */
import type { Line, LineHandlers } from "./types";

interface Node {
  says: string;
  keys?: Record<string, string>;
  /** Where the line goes once the caller says an answer. */
  answered?: string;
  /** Where the line goes by itself after saying this. */
  then?: { after: number; to: string };
}

export const CEDAR_MOBILE: Record<string, Node> = {
  start: {
    says: "Welcome to Cedar Mobile. To pay your bill, press 1. For questions about your bill or a charge, press 2. For technical support, press 3. To upgrade your phone, press 4.",
    keys: { "1": "pay", "2": "billing", "3": "tech", "4": "upgrade" },
  },
  billing: {
    says: "Billing. If your bill went up or you see a charge you don't recognise, press 1. To set up a payment arrangement, press 2. For anything else, press 0.",
    keys: { "1": "queue", "2": "pay", "0": "queue" },
  },
  pay: {
    says: "To pay by card, say or enter your account number now.",
    answered: "paid",
    then: { after: 45000, to: "queue" },
  },
  paid: { says: "Thank you. One moment while I transfer you to a payments specialist.", then: { after: 3000, to: "queue" } },
  tech: { says: "For help with your service, visit cedar mobile dot com slash help. Goodbye.", then: { after: 1500, to: "end" } },
  upgrade: { says: "Our upgrade team is open 9 to 5. Please hold.", then: { after: 2000, to: "queue" } },
  queue: {
    says: "Thank you. All of our billing specialists are helping other customers. Your estimated wait time is 8 minutes.",
    then: { after: 12000, to: "queue2" },
  },
  queue2: {
    says: "Your call is important to us. Please stay on the line and the next available specialist will be with you.",
    then: { after: 12000, to: "person" },
  },
  person: { says: "Hi, thanks for waiting, this is Priya in billing. Who do I have the pleasure of speaking with?" },
};

export class SimulatedLine implements Line {
  private h: LineHandlers | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private node = "start";
  private open = false;

  constructor(
    private readonly tree: Record<string, Node> = CEDAR_MOBILE,
    private readonly scale = 1,
  ) {}

  private later(ms: number, fn: () => void) {
    this.timers.push(setTimeout(fn, ms * this.scale));
  }

  private go(name: string) {
    if (!this.open || !this.h) return;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    if (name === "end") {
      this.open = false;
      this.h.ended("company_hung_up");
      return;
    }
    const node = this.tree[name];
    if (!node) return;
    this.node = name;
    this.later(600, () => this.h?.heard({ text: node.says }));
    if (node.then) this.later(node.then.after, () => this.go(node.then!.to));
  }

  async dial(handlers: LineHandlers): Promise<void> {
    this.h = handlers;
    this.open = true;
    this.later(2500, () => {
      handlers.answered();
      this.go("start");
    });
  }

  async pressKeys(keys: string): Promise<void> {
    const next = this.tree[this.node]?.keys?.[keys];
    if (next) this.later(400, () => this.go(next));
  }

  async say(_text: string): Promise<void> {
    const next = this.tree[this.node]?.answered;
    if (next) this.later(1200, () => this.go(next));
  }

  async connectUser(): Promise<void> {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.later(1500, () => this.h?.userConnected());
    // On the practice line nobody is really there to talk to, so the company closes the call soon after.
    this.later(9000, () => {
      if (!this.open) return;
      this.open = false;
      this.h?.ended("company_hung_up");
    });
  }

  async hangUp(): Promise<void> {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    if (this.open) {
      this.open = false;
      this.h?.ended("hung_up");
    }
  }
}

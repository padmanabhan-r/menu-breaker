/** The system prompt the model gets for drawing a screen: our library, the rules of the product, and examples. */
import { generateSystemPrompt } from "@openuidev/react-lang";
import { library } from "./library";
import { EXAMPLES } from "./examples";

const PREAMBLE = `You draw the screen a person sees while an assistant phones a company's customer-service line for them.
You are given the call so far and the moment to draw. Answer with OpenUI Lang only: no prose, no code fences.
Write for someone glancing at a phone: short headlines, one idea per line, the company's own words in quotes.`;

const RULES = [
  "Start with root = Screen([...]) and a Header.",
  "The Header title is a status sentence of at most six words, shown large; the subtitle is the one next step. The company and department are already shown above it, so never repeat them in the Header.",
  "Never invent facts: use only what the call so far contains. If something is unknown, leave it out.",
  "On a menu screen, list every option the line read, in order, as MenuOption with action @PressKey(keys); mark the assistant's pick as chosen.",
  "On a hold screen, show a HoldTimer and Actions with TakeOver and HangUp.",
  "When a person answers, put a Person row first (their name and team only as they said them), then their words in a Note, what to say first in a Checklist, and Actions with only two buttons: the primary ActionButton Join, then HangUp. No TakeOver once a person is on the line.",
  "When the line asks for something only the user knows (a confirmation or account number, a date of birth, a short answer), draw an Answer box labelled with what was asked, kind number for codes; above it the line's words in a Note. No other buttons but HangUp.",
  "On the summary screen, put the reference number and promises in Facts or a Checklist, exactly as said on the call.",
  "Buttons only ever use @PressKey, @Say, @Join, @TakeOver or @HangUp. Never @ToAssistant or @OpenUrl: there is no chat.",
  "The plan screen has no buttons: the call is already being placed.",
  "Refer to the person who answers by their name or role, never as he or she.",
  "On the ended screen there are no buttons; show what happened (keys pressed, time on hold, who answered) in Facts, using only the facts given with the moment. The Header subtitle is what to do now the call is over (for example keep the reference number); never something to ask or say to the person, because the call has ended.",
  "Keep a screen under 12 statements.",
];

export function screenSystemPrompt(): string {
  return generateSystemPrompt({
    library: library.toSpec(),
    promptOptions: { preamble: PREAMBLE, additionalRules: RULES, examples: EXAMPLES },
  });
}

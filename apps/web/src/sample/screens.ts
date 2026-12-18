/**
 * Screens for the sample call to Larkspur Energy, a made-up company. Hand-written for now in the same OpenUI Lang
 * the model writes; replaced by recorded model output once the generator runs.
 */
import { HOLD_EXAMPLE, MENU_EXAMPLE } from "@mb/ui";

export const PLAN = `root = Screen([head, facts, ready, note])
head = Header("Calling Larkspur Energy", "About a double charge on your November bill", "active")
facts = Facts([f1, f2, f3])
f1 = Fact("Number", "1-800-555-0142")
f2 = Fact("Open", "Mon–Fri, 8am–8pm Eastern")
f3 = Fact("Asking for", "Billing")
ready = Checklist("Have these ready", ["Your account number", "The date of the double charge", "The amount charged twice"])
note = Note("The assistant introduces itself as an automated assistant calling for a customer.")`;

export const MENU_ONE = MENU_EXAMPLE;

export const MENU_TWO = `root = Screen([head, menu, why])
head = Header("Billing menu", "Pressed 1 for refunds. Tap another option to change it.", "active")
menu = PhoneMenu("For a refund or a charge you don't recognise, press 1. To make a payment, press 2. To hear your balance, press 3.", [o1, o2, o3])
o1 = MenuOption("1", "Refunds and charges you don't recognise", "chosen", @PressKey("1"))
o2 = MenuOption("2", "Make a payment", "available", @PressKey("2"))
o3 = MenuOption("3", "Hear your balance", "available", @PressKey("3"))
why = Note("A double charge is a refund, so the assistant pressed 1.")`;

export const HOLD = HOLD_EXAMPLE;

export const PERSON = `root = Screen([head, who, note, first, acts])
head = Header("Dana is on the line", "Join now, Dana is waiting", "good")
who = Person("Dana", "Refunds, Larkspur Energy")
note = Note("“Thanks for holding, this is Dana in refunds. How can I help?”", "good")
first = Checklist("Say first", ["I was charged twice on my November bill", "I'd like the second charge refunded"])
acts = Actions([join, hang])
join = ActionButton("Join the call", @Join(), "primary")
hang = ActionButton("Hang up", @HangUp(), "danger")`;

export const SUMMARY = `root = Screen([head, facts, real, note])
head = Header("This is where you take over", "Dana in refunds answered after 22 minutes in the queue", "good")
facts = Facts([w, k, p])
w = Fact("Time in the queue", "22 min")
k = Fact("Keys pressed", "2 for billing, 1 for refunds")
p = Fact("Answered by", "Dana, refunds")
real = Checklist("On a real call", ["Your phone rings, or this page connects you", "Dana hears you straight away: the assistant has already said you're coming", "The map and the transcript stay here for the rest of the call"])
note = Note("This was a sample with a made-up company, so the call ends here.")`;

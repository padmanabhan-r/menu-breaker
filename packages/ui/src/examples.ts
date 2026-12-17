/** Hand-written screens: the prompt's examples, and the sample call until real model output is recorded. */
export const MENU_EXAMPLE = `root = Screen([head, menu, why])
head = Header("Working the phone menu", "Pressed 2 for billing. Tap another option to change it.", "active")
menu = PhoneMenu("For billing, press 2. To report an outage, press 3. For anything else, press 0.", [o2, o3, o0])
o2 = MenuOption("2", "Billing", "chosen", @PressKey("2"))
o3 = MenuOption("3", "Report an outage", "available", @PressKey("3"))
o0 = MenuOption("0", "Anything else", "available", @PressKey("0"))
why = Note("You asked about a double charge, so the assistant pressed 2 for billing.")`;

export const HOLD_EXAMPLE = `root = Screen([head, timer, acts])
head = Header("On hold for billing", "Put your phone down. We'll ring you when a person answers.", "waiting")
timer = HoldTimer(312, "Your call is important to us. Current wait time is about 15 minutes.")
acts = Actions([take, hang])
take = ActionButton("Take over now", @TakeOver(), "secondary")
hang = ActionButton("Hang up", @HangUp(), "danger")`;

export const EXAMPLES = [MENU_EXAMPLE, HOLD_EXAMPLE];

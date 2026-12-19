<div align="center">

<img src="assets/banner.jpg" width="100%" alt="Menu Breaker: Press 1 for a person. A live call to a phone line, its menu drawn as a map, and an AI-drawn hold screen with a running clock." />

# Menu Breaker

<!-- Video button: add when the video is up.
[![Watch the demo](https://img.shields.io/badge/Watch_the_demo-1_min-c8281c?style=for-the-badge&logo=youtube&logoColor=white)](VIDEO_URL)
-->
[![Try it live](https://img.shields.io/badge/Try_it_live-menu--breaker-ff5a1f?style=for-the-badge&logoColor=white)](https://menu-breaker-production.up.railway.app)
[![Sample call](https://img.shields.io/badge/Sample_call-no_sign--in-ffc531?style=for-the-badge)](https://menu-breaker-production.up.railway.app/app?sample)
[![Set up and run](https://img.shields.io/badge/Set_up_and_run-SETUP.md-fff3e1?style=for-the-badge)](SETUP.md)
[![Devlog](https://img.shields.io/badge/Devlog-build_log-413026?style=for-the-badge)](devlog.md)

[![Burn the Chat](https://img.shields.io/badge/Burn_the_Chat-OpenUI_buildathon-ff5a1f?style=flat-square&labelColor=140d0a)](https://www.burnthechat.com/)
[![Track](https://img.shields.io/badge/track-Application-ffc531?style=flat-square&labelColor=140d0a)](https://www.burnthechat.com/)
[![Status](https://img.shields.io/badge/status-working_end_to_end-3fb950?style=flat-square&labelColor=140d0a)](#real-runs)
[![Live](https://img.shields.io/badge/live-menu--breaker--production.up.railway.app-fff3e1?style=flat-square&labelColor=140d0a)](https://menu-breaker-production.up.railway.app)
[![License](https://img.shields.io/badge/license-MIT-e6d3bd?style=flat-square&labelColor=140d0a)](LICENSE)

<table align="center">
  <tr>
    <td align="center" valign="top" width="145">
      <img src="assets/logos/openui.svg" width="56" height="56" alt="OpenUI" /><br />
      <b>OpenUI</b><br />
      <sub>The screens. Every panel on a call is written in OpenUI Lang and drawn as it streams.</sub>
    </td>
    <td align="center" valign="top" width="145">
      <img src="assets/logos/nebius.svg" width="56" height="56" alt="Nebius" /><br />
      <b>Nebius</b><br />
      <sub>The thinking. Reads each line the company says, picks the key, writes the screen.</sub>
    </td>
    <td align="center" valign="top" width="145">
      <img src="assets/logos/monid.svg" width="56" height="56" alt="Monid" /><br />
      <b>Monid</b><br />
      <sub>The phone book. Finds a company's customer-service number on its own site.</sub>
    </td>
    <td align="center" valign="top" width="145">
      <img src="assets/logos/twilio.svg" width="56" height="56" alt="Twilio" /><br />
      <b>Twilio</b><br />
      <sub>The line. Places the call, presses keys, and lets you join from the page.</sub>
    </td>
    <td align="center" valign="top" width="145">
      <img src="assets/logos/elevenlabs.svg" width="56" height="56" alt="ElevenLabs" /><br />
      <b>ElevenLabs</b><br />
      <sub>The ears and voice. Hears the line live and speaks for the assistant.</sub>
    </td>
  </tr>
</table>

![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=white&labelColor=140d0a)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square&logo=typescript&logoColor=white&labelColor=140d0a)
![Vite](https://img.shields.io/badge/Vite-7-646cff?style=flat-square&logo=vite&logoColor=white&labelColor=140d0a)
![Fastify](https://img.shields.io/badge/Fastify-5-fff3e1?style=flat-square&logo=fastify&logoColor=white&labelColor=140d0a)
![Node.js](https://img.shields.io/badge/Node.js-22-5fa04e?style=flat-square&logo=nodedotjs&logoColor=white&labelColor=140d0a)

</div>

You need to talk to your airline. The number answers with a recording. Press 1 for this, press 2 for that, please
enter your ticket number, and then a song you will hear for forty minutes. Your afternoon is gone, and you never
chose any of it.

Menu Breaker makes that call for you. Tell it who to call and what it's about. It dials, listens to the menu and
presses the keys that fit. Then it waits in the queue so you don't have to. When a real person picks up, it tells them
an assistant is calling for a customer, and your page lights up. You tap **Join**, and you're talking.

There is no chat box anywhere. While the call runs, the AI answers each moment with a screen of its own: the menu
it just heard as options you can tap, a hold clock with the recording's own words, the name of the person who
answered. Every one of those screens is written live in OpenUI Lang and drawn as it streams in.

Built for **Burn the Chat**, the OpenUI buildathon, in the Application track.

**For the judges:** open the [live app](https://menu-breaker-production.up.railway.app) and press **Try a sample
call** for a one-minute call with no sign-in. To hear the real thing, pick a listed company on **New call**, or
choose **Another company…** and let it find the number for you. Real calls go to US and Canadian toll-free lines,
and you join from the browser.

## How it works

1. **You say who and why.** Pick a company from the list, or type any company's name and press **Find its number**.
   Monid searches the web, and the model keeps only a number a page really prints, the company's own help pages first.
   When the number only turns up somewhere else, it says so, and shows where it found it.
   Then one line on what the call is about: "Charged twice, need a refund".

<table>
<tr><th width="50%">Start a call</th><th width="50%">Find any company's number</th></tr>
<tr>
<td valign="top"><img src="assets/screens/landing.jpg" alt="The landing page: Phone menus stand between you and a person. Menu Breaker gets you through. With Try a sample call and Call a real company" /></td>
<td valign="top" align="center"><img src="assets/screens/new-call.jpg" alt="New call form: Another company, Delta Air Lines, Find its number found 800-221-1212 on delta.com" /></td>
</tr>
</table>

2. **It works the menu.** Twilio places the call and streams the audio. ElevenLabs turns the recording into text as it
   speaks. The model reads each line, decides whether it is a menu, a question, hold or a person, and presses the key,
   or says the phrase a voice menu asks for, that fits your reason. Each choice is drawn on a map as it happens, and
   the screen shows the options as cards. Tap
   another one and that key goes down the line instead.

<img src="assets/screens/menu.jpg" width="100%" alt="A live practice call: the menu map with 2 then 1 chosen, and the AI-drawn screen listing the menu options with the chosen one marked" />

3. **It waits in the queue for you.** The hold music plays on the page, not in your ear. Press **Listen in** whenever
   you like. The screen keeps the recording's own words, like "Your estimated wait time is 8 minutes".
4. **A person answers.** The assistant tells them it is an automated assistant calling for a customer and asks them to
   hold a moment. The page rings, and its screen turns bright. Tap **Join** and you're on the call, through the
   browser.

<table>
<tr><th width="50%">In the queue</th><th width="50%">A person answered, and you joined</th></tr>
<tr>
<td valign="top"><img src="assets/screens/hold.jpg" alt="The hold screen: In queue on the map, a big hold clock with sound bars, the recording's words, Take over now and Hang up" /></td>
<td valign="top" align="center"><img src="assets/screens/person.jpg" alt="You're on the call: Priya in billing answered, the map ends at You joined, and the transcript shows what each side said" /></td>
</tr>
</table>

5. **It writes down what happened.** When the call ends, the last screen says who you spoke to, the keys pressed, the
   time on hold and the outcome. It is kept under **Past calls**.

<table>
<tr><th width="78%">Call ended</th><th width="22%">On a phone</th></tr>
<tr>
<td valign="top"><img src="assets/screens/ended.jpg" alt="Call ended: you joined Priya in billing, keys pressed 2 then 1, time on hold, call length, outcome" /></td>
<td valign="top" align="center"><img src="assets/screens/phone-hold.jpg" alt="The sample call on a phone: the menu map with In queue 5:12, and the hold screen below" /></td>
</tr>
</table>

### What the AI writes, and what you see

The model never answers in prose. For each moment of the call it writes a small program in OpenUI Lang, using
thirteen components and five actions made for phone calls. The page renders it as it streams, so the screen builds line by line. This
is the hold screen from a practice call tonight, exactly as the model wrote it, beside the panel it became.

<table>
<tr>
<td valign="top" width="55%">

```
root = Screen([head, timer, note, acts])
head = Header("On hold for billing",
  "Put your phone down. We'll ring you when a person answers.",
  "waiting")
timer = HoldTimer(0, "All of our billing specialists are
  helping other customers. Your estimated wait time is
  8 minutes.")
note = Note("The assistant pressed 2 for a bill question,
  then 1 for a bill increase or unrecognised charge.")
acts = Actions([take, hang])
take = ActionButton("Take over now", @TakeOver(), "secondary")
hang = ActionButton("Hang up", @HangUp(), "danger")
```

<sub>Lines wrapped here for reading. `@TakeOver()` and `@HangUp()` are actions the page carries out on the real call,
as is `@PressKey("2")` on a menu option.</sub>

</td>
<td valign="top" width="45%">
<img src="assets/screens/hold-panel.jpg" alt="The rendered hold panel: On hold for billing, a clock, the recording's words, Take over now and Hang up" />
</td>
</tr>
</table>

The components are `Screen`, `Header`, `PhoneMenu`, `MenuOption`, `HoldTimer`, `Person`, `Facts`, `Fact`,
`Checklist`, `Note`, `Answer`, `Actions` and `ActionButton`, with the actions `PressKey`, `Say`, `TakeOver`, `Join`
and `HangUp`, all defined in
[`packages/ui/src/library.tsx`](packages/ui/src/library.tsx). The system prompt that teaches them to the model is
generated from the same library with `generateSystemPrompt`, so the two never drift.

## Real runs

Measured on real runs between 17 and 18 December 2026. Nothing here is scripted.

| What | Result | How it was measured |
|---|---|---|
| Valid OpenUI Lang | 18 of 18 screens on three practice calls (18 Dec), and every screen on the real calls | Each streamed screen parsed with OpenUI's `createParser` against the library's schema |
| Time to first piece of a screen | 0.5 to 4.3 s, whole screen 1.7 to 5.3 s | Server timings on live practice calls, Nebius |
| Screen probe on Nebius | Menu: first piece 0.81 s, whole 1.75 s. Hold: 2.45 s, 3.30 s | [`scripts/screen-probe.ts`](scripts/screen-probe.ts), 18 Dec |
| Real call, Delta Air Lines | Greeting, a spoken question answered, the confirmation-number question passed to the page | Two calls on 17 Dec, under a minute each |
| Real call, Air India | Pressed 3 for international, then 2 for baggage | A real call on 18 Dec |
| A menu that wants a number you never gave | Took "for any other queries, press 6" five times out of five | That exact line replayed through the reader on Nebius |
| Finding a number | Delta Air Lines: 800-221-1212, found on delta.com, with three other lines, in about 15 s | Live lookup through Monid on the deployed app |
| Lookup cost | $0.002 a search, kept for a week per company | Monid's own billing per run |
| Cost of one practice call | About one US cent of model credit | Token counts of a whole simulated call |
| Tests | 82 passing | `pnpm test` |

## The tech, part by part

| Part | Built with | What it does |
|---|---|---|
| Generated screens | `@openuidev/react-lang` 1.3.0: `defineComponent`, `defineAction`, `createLibrary`, `generateSystemPrompt`, `Renderer`, `createParser`, `useTriggerAction`, `useIsStreaming` | The component library and actions in [`packages/ui`](packages/ui/src/library.tsx); screens rendered as they stream in [`apps/web/src/App.tsx`](apps/web/src/App.tsx) |
| Screen writer | `deepseek-ai/DeepSeek-V4.1-Flash-1017` on Nebius Token Factory | Writes one OpenUI Lang screen per moment of the call: [`apps/server/src/screens.ts`](apps/server/src/screens.ts) |
| Line reader | The same model, in JSON mode | Says what each line is (menu, question, hold, person) and which key fits: [`apps/server/src/brain.ts`](apps/server/src/brain.ts) |
| Number search | Monid, `cloro /google/search`, capped at $0.01 a run | Searches for the company's customer-service number; the model keeps only numbers the page itself prints: [`apps/server/src/lookup.ts`](apps/server/src/lookup.ts) |
| The phone line | Twilio Programmable Voice and Media Streams | Places the call, streams its audio both ways, presses keys with tones: [`apps/server/src/line/twilio.ts`](apps/server/src/line/twilio.ts) |
| Joining from the page | Twilio Voice JavaScript SDK 2.19 | Puts you on the call from the browser when a person answers |
| Hearing the line | ElevenLabs `scribe_v3_live`, 8 kHz μ-law | Live speech-to-text of the company's side: [`apps/server/src/line/stt.ts`](apps/server/src/line/stt.ts) |
| The assistant's voice | ElevenLabs `eleven_flash_v2_5` | Says the greeting to the person who answers, and the practice line's voices: [`apps/server/src/voice.ts`](apps/server/src/voice.ts) |
| Listen in | Web Audio `AudioWorklet` at 8 kHz | Plays the call's audio on the page without clicks: [`apps/web/src/listen.ts`](apps/web/src/listen.ts) |
| Call engine | Fastify 5, WebSockets | Runs each call, streams events and screens to the page: [`apps/server/src/session.ts`](apps/server/src/session.ts) |
| Practice line | Our own simulated company, Cedar Mobile | A real menu and queue the assistant works live, no phone needed: [`apps/server/src/line/simulated.ts`](apps/server/src/line/simulated.ts) |
| Hosting | Railway, one Docker container | Serves the page and the call server together: [`Dockerfile`](Dockerfile) |

**Fallbacks and limits.** Each read of the line runs with the model's thinking off, answers in about a second, and
gives up after 5 seconds to try once more, on OpenRouter when a key is set. Other model calls time out after 8
seconds. Nothing the line said is lost to a slow read: the next read covers every word since the last key. Real calls dial only US and Canadian toll-free numbers. Visitors
can call a listed company or a number the search found, a couple of times an hour, while a typed number needs the
owner's key. At most three calls run at once.

## Run it yourself

The full guide, with every key and what you should see at each step, is in **[SETUP.md](SETUP.md)**. The short
version needs Node.js 22 and pnpm 10:

```bash
git clone https://github.com/padmanabhan-r/menu-breaker.git
cd menu-breaker
pnpm install
echo "NEBIUS_API_KEY=your-key-here" > .env
pnpm dev
```

Open http://localhost:5173. The sample call works with no key at all. With a Nebius key you can call the practice
line. Real calls need the Twilio and ElevenLabs keys below.

| Variable | For |
|---|---|
| `NEBIUS_API_KEY` | The model that reads the line and writes every screen |
| `OPENROUTER_API_KEY` | Optional. A backup for a stalled request, or the model on its own when there is no Nebius key |
| `MONID_API_KEY` | Optional. Finding a company's number |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Real calls: placing them |
| `TWILIO_API_KEY`, `TWILIO_API_SECRET` | Real calls: joining from the browser |
| `ASSISTANT_PHONE_NUMBER` | Real calls: the number they come from |
| `OWNER_PHONE_NUMBER` | Real calls: your phone, which can ring when a person answers |
| `ELEVENLABS_API_KEY` | Real calls: hearing the line, and the assistant's voice |
| `MB_PUBLIC_URL` | Real calls: the public address Twilio sends audio to |
| `MB_LIVE_KEY` | Optional. The owner's key for real calls, printed at start when not set |
| `MB_PUBLIC_CALLS` | Optional. `1` lets visitors call listed companies and found numbers |
| `MB_PUBLIC_PER_HOUR`, `MB_PUBLIC_PER_DAY` | Optional. Visitor call limits, 2 an hour each and 20 a day in all |
| `MB_PRACTICE_PER_HOUR`, `MB_LOOKUPS_PER_HOUR` | Optional. Practice calls and number searches per visitor per hour, 6 and 5 |
| `MB_MAX_CALLS` | Optional. Calls at once, 3 |
| `MB_TEST_NUMBERS` | Optional. Extra numbers real calls may dial, comma separated |
| `MB_NO_RING` | Optional. `1` makes test runs say who is calling, apologise and hang up when a person answers |
| `MB_PORT`, `MB_HOST`, `MB_TRUST_PROXY`, `MB_LOG` | Optional. Server port, address, proxy headers and log level |
| `SCREEN_MODEL`, `DECISION_MODEL`, `MB_MODEL_TIMEOUT_MS`, `MB_READ_TIMEOUT_MS`, `DECISION_THINKING`, `MB_NO_FALLBACK`, `MB_STT_MODEL` | Optional. Model choices and timeouts; `DECISION_THINKING=on` lets the model think before each read (slower) |

## Status and limits

Working end to end on the live app: the sample call, the practice line, finding a company's number, real calls
through menus and queues, joining from the browser, and the past calls list.

- The menus differ by company and change without notice, so a new phrasing can still be read wrong. Every key it
  presses shows on the map, and you can tap a different option at any time.
- Real calls dial US and Canadian toll-free numbers only.
- Past calls are kept in your browser, not on the server.

## Next steps

- **Your own number:** dial from a number you own, so the company sees your caller ID.
- **More countries:** toll-free lines in the UK and India.
- **Remember the route:** reuse the keys that worked for a company the next time anyone calls it.
- **Call later for me:** start a call when the line opens, and ring you only when there's a person.

## Repository

| Path | What it is |
|---|---|
| [`apps/web`](apps/web) | The page: landing, new call, the live call, past calls |
| [`apps/server`](apps/server) | The call server: sessions, the line reader, screens, number search, Twilio, voice |
| [`packages/ui`](packages/ui) | The OpenUI component library, its actions and the system prompt built from it |
| [`packages/protocol`](packages/protocol) | The events the server and page share |
| [`packages/model`](packages/model) | The model client, with its timeout and backup |
| [`scripts`](scripts) | Probes and a whole simulated call against the real model |
| [`SETUP.md`](SETUP.md) | Clone to running, step by step |
| [`devlog.md`](devlog.md) | The build log |

```bash
pnpm typecheck
pnpm test
pnpm start   # builds the page and serves everything from the call server
```

## License

MIT. See [LICENSE](LICENSE).

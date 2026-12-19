# Devlog

- **Project:** Menu Breaker
- **Event:** Burn The Chat, the OpenUI buildathon
- **Team:** @padmanabhan-r
- **What it does:** Phones a company's customer-service line for you, works the phone menu, waits on hold, and rings you when a real person answers, with every screen of the call generated live in OpenUI Lang.
- **Problem:** People lose hours to phone menus and hold queues they have to sit through themselves.
- **Status:** submitted
- **Live app:** https://menu-breaker-production.up.railway.app
- **Demo:** https://youtu.be/RAaYIYX-3VI
- **Repo:** https://github.com/padmanabhan-r/menu-breaker
- **Stack:** TypeScript, React 19, Vite, Fastify 5 with WebSockets, pnpm workspace
- **Hosting:** Railway, one Docker container serving the page and the call server
- **Auth:** none (the owner's key unlocks any toll-free number; visitors may call listed companies and numbers the search found, with hourly and daily limits; the practice line and sample are open)
- **External services:** Monid (Google search through cloro, to find a company's number), Nebius Token Factory, OpenRouter (backup for stalled requests), Twilio Programmable Voice and Media Streams, Twilio Voice JavaScript SDK (joining from the browser), ElevenLabs realtime speech-to-text and text-to-speech
- **AI models (product):** `deepseek-ai/DeepSeek-V4.1-Flash-1017` on Nebius for every screen, every reading of what the line said, and the summary; `deepseek/deepseek-v4.1-flash-1017` on OpenRouter as the one-time backup; ElevenLabs `scribe_v3_live` for the company's speech; ElevenLabs `eleven_flash_v2_5` for the assistant's voice and the practice line's voices
- **Track:** Application
- **OpenUI packages used:** `@openuidev/react-lang` 1.3.0 (`defineComponent`, `defineAction`, `createLibrary`, `Renderer`, `createParser`, `useTriggerAction`, `useIsStreaming`)
- **Model (Nebius):** `deepseek-ai/DeepSeek-V4.1-Flash-1017`
- **Monid tools used:** `cloro /google/search` through `POST /v1/run`, capped at $0.01 a run (measured $0.002)
- **Credits spent:** under $0.30 of Nebius credit, estimated from the logged runs; about $0.02 of Monid credit (about 10 searches); about $1.50 of Twilio across the real calls (21 calls and 56 minutes on the line on 19 Dec)
- **Started:** 2026-12-17
- **Last updated:** 2026-12-19T18:05+05:30

## Evidence

| Claim | Evidence | Status |
|---|---|---|
| OpenUI Lang validity | 12/12 screens valid over two live practice calls; 6/6 after the end-screen change; every screen valid on a real call | have |
| Time to first UI | First chunk 0.5–4.3 s per screen on Nebius, whole screen 1.7–5.3 s (live practice calls) | have |
| Works on a real phone line | 19 Dec: reached an agent on Air India's US line on two calls out of two, a person at Hyatt on the first call, a person at Comcast twice, and the hold queue at Southwest, Air Canada and Chase | have |
| Monid tools and cost | Google search through Monid, $0.002 a search, 7–40 s; Delta and Comcast numbers found on their own sites | have |
| Screenshots | Every stage of a practice call, the landing page, New call with a found number and the sample on a phone, in `assets/screens/` | have |
| Live link | https://menu-breaker-production.up.railway.app | have |

## Log

### 2026-12-17 - notes
Chose the product: an assistant that sits through phone menus and hold queues for you, with each moment of the call
drawn as its own generated screen rather than a chat. Application track.

- **Decision:** Nebius Token Factory runs the product's AI, on an open model (DeepSeek V4.1 Flash), because screens
  have to arrive in a second or two and cost fractions of a cent.
- **Decision:** A recorded sample call and a practice line ship with the build, so anyone can try it without a phone
  number or a key.

### 2026-12-17 - 50380e2
Built the component library the model writes screens in (Header, Note, Facts, PhoneMenu with tappable options,
HoldTimer, Checklist, person card, Actions) and the visual design for phone, tablet and computer: a dark field with a
five-stop track (Dialled, Menu, Hold, Person, Done) above a white sheet where the generated screen lands
(`packages/ui/src/library.tsx`, `packages/ui/src/styles.css`, `apps/web/src/app.css`).

- **Measured:** Screen probe on Nebius, 3 runs per moment: menu 3/3 valid, first chunk 0.99–1.93 s; hold 3/3 valid,
  1.20–1.82 s; key choice 3/3 right.
- **Decision:** Layout animations use transforms only, so the track's progress line never triggers layout.

### 2026-12-17 - 50380e2
The running skeleton: a Fastify server holds each call as a session, streams its events and screens to the page
over a WebSocket, and replays the whole call to any page that connects late. A practice company (Cedar Mobile)
reacts to the keys pressed (`apps/server/src/session.ts`, `apps/server/src/line/simulated.ts`, `apps/web/src/live.ts`).

- **Measured:** Two full practice calls: 12/12 screens valid, keys 2 then 1 chosen by the model, the person detected
  on the first line they spoke, call to Join in about 40 s.
- **Failed:** The page showed nothing on the first live call; React's development double mount left the socket
  marked stopped.
- **Fixed:** Each connection is checked on its own and the page resets before every connection; confirmed on the
  next run.
- **Failed:** The sheet went blank while a new screen streamed.
- **Fixed:** The previous screen stays until the new one has drawn more than its status line.

### 2026-12-17 - 50380e2
The real phone line: Twilio places the call, streams the company's audio to the server, presses keys and speaks;
ElevenLabs turns the speech into text; when a person answers, the assistant tells them it is automated and rings
the user's phone, which joins on a key press. Listening stops at the hand-over (`apps/server/src/line/twilio.ts`,
`apps/server/src/line/stt.ts`, `apps/server/src/line/audio.ts`). Real calls need an owner key and only dial US and
Canadian toll-free numbers.

- **Failed:** First real call: the greeting the assistant spoke on answer interrupted the airline's own voice
  assistant, and the cut-off fragment was read as a person, so the user's phone rang too early.
- **Fixed:** Nothing is said at answer; a person needs a whole sentence of five or more words; voice menus get a new
  reading that answers them in a few words. Second call: the reason was said aloud and understood, and the line's
  question for a confirmation number reached the page.
- **Tests:** `pnpm test`: 16 passed (utterance detection, dial rules).

### 2026-12-17 - 50380e2
Answering the line from the page: when the line asks for something only you know, the screen shows an answer box;
the assistant reads a typed number out one character at a time, and the call history keeps only "(your answer)", so
the number never reaches the model or a later screen. The end screen now uses facts the server measured (keys
pressed, time on hold, call length, outcome) and says plainly that nothing after the hand-over is known.

- **Failed:** The answer box said "Said on the call" but nothing reached the server: the renderer ignores a bare
  action for a declared library action.
- **Fixed:** The box sends a one-step action plan; confirmed on a practice call that asked for an account number.
- **Failed:** Nebius stalled three times in about 20 minutes with no answer; once a call froze.
- **Fixed:** Every model request gives up after 8 s and goes once to the same model on OpenRouter; a screen that
  fails never replaces one that worked. Next full practice call: 6/6 screens valid, end screen 3.7 s after the call
  ended (was about 10 s).

### 2026-12-17 - 50380e2
Error handling: a busy line, no answer and a call that could not be placed each end with their own plain headline;
the page reconnects by itself if its connection drops and says so, and keeps the call on screen if the server no
longer has it; if the screen for a person never arrives, the page shows its own Join button after 5 s; the server
pings the page every 25 s so a quiet hold does not close the connection.

- **Tests:** `pnpm test`: 21 passed, including a whole practice call against a scripted model (menu, hold, person,
  join, end facts), a typed answer that is said but never stored, a busy line, and the model backup.
- **Tests:** Dropped the server in the middle of a practice call in a headless browser: the page showed
  "Reconnecting", then "Lost touch with this call" once the restarted server no longer had it, with the call still on
  screen.
- **Next:** Company lookup before dialling, a hosted live demo, a public repository.

### 2026-12-17 - 50380e2
Finding the number: type a company's name and the app searches the web through Monid, the model picks the line that
fits why you are calling, and the page shows the number, its hours when stated, the site it came from and other
toll-free lines (`apps/server/src/lookup.ts`). A number is kept only if its digits appear in the search result it is
credited to, so the model cannot invent one. Each company is searched once a week at most; visitors get a few
lookups an hour. The same server now also serves the built page, so one process runs the whole app (`Dockerfile`).

- **Measured:** $0.002 a search, 7–40 s. Delta's reservations line came from delta.com, Comcast's billing line from
  corporate.comcast.com.
- **Failed:** The first lookups found nothing: some results carry no link, one search came back empty, and the pick
  ran past the live-call time limit.
- **Fixed:** Read the displayed address when the link is missing, retry an empty search once, give the lookup its
  own 30 s limit, and read numbers written with letters ("1-800-XFINITY (1-800-934-6489)").
- **Tests:** `pnpm test`: 28 passed, including the guard that refuses a number no result contains.

### 2026-12-18 - aef11d6, 92e560f, 9e22ae3
The home page fits one window at every size, and the hold stop on the map reads "In queue". The sample call and the
practice line now sound like a real call: the company's menu, the person who answers and the assistant each have
their own voice, shaped like a phone line, with ringing, key tones and hold music, and each step waits for its words
to finish (`scripts/sample-sound.ts`, `apps/server/src/voice.ts`).

- **Failed:** The sample used the browser's built-in voices, which could land on a novelty voice, and its screens
  ran far ahead of the words.
- **Fixed:** Recorded clips, made once and kept on disk; the practice line's lines are made the same way.
- **Measured:** One window tall at 1280x720, 1440x900, 1536x864 and 390x844 (scroll height over window height).

### 2026-12-18 - ce8d7b6, bd43957, bb44ca2, 024405a
New call lists five customer-service lines the assistant has been tried on: two airlines, a hotel chain, an
electronics maker and a retailer. When a person answers, the page chimes, buzzes on a phone, flashes the tab's
title and sends a notification. You can now join a real call from the page itself: it registers with Twilio when the
call starts and one tap on Join puts you on the line, with no phone needed. Past calls are kept in the browser, the
last twenty, with their map, transcript and final screen. The app can be installed to a home screen.

- **Decision:** Visitors may place real calls, joined in the browser, but only to listed companies, a couple an hour
  from one address, under a daily cap and a shorter time limit, and only when `MB_PUBLIC_CALLS=1`.

### 2026-12-18 - d76bb88
Listen in plays the call as one smooth stream.

- **Failed:** Listening in crackled: the audio arrives in tenth-of-a-second pieces, and each was played as its own
  clip, so every joint clicked and a late piece left a gap.
- **Fixed:** The page runs its audio at the line's own 8 kHz and mixes both sides through one `AudioWorklet` player
  that starts once a quarter second is waiting (`apps/web/src/listen.ts`).
- **Measured:** A 440 Hz tone fed in 100 ms pieces arriving up to 80 ms late played four seconds with 0 clicks and 0
  gaps.

### 2026-12-18 - 0f6c6fd, b40c4f1
The app is split into pages: a landing page with one choice (try the sample, or call a real company), then New
call, the live call and Past calls, with a sidebar on a laptop and tabs on a phone. A call keeps running while you
look at other pages, and when a person answers the whole window lights up wherever you are.

- **Decision:** A call is never started from the first screen. New call is a proper form: the company, one line on
  what the call is about, and agreeing to how the assistant behaves.

### 2026-12-18 - bb4483d, a62f7b5, 67fff34
Anyone can find a company's number: choose "Another company…", type its name, and the search returns the line with
what it is for, its hours and the page it came from, plus the other lines that page lists. Visitors can call a
listed company or a number the search found, never one typed in.

- **Failed:** On the deployed app the first lookup found nothing: the model ran out of room while reasoning and
  returned an empty answer.
- **Fixed:** More room for the answer and a second try when it runs out.
- **Measured:** Delta Air Lines on the deployed app: 800-221-1212 from delta.com plus three other lines, in about
  15 s; Monid $0.002 a search.

### 2026-12-18 - 5b34960
A warm ember palette: a near-black ground, flame orange for the way through, yellow for time in the queue and cream
for the map's stops and text; the panel floods orange when a person answers. The landing page says every screen on
a call is drawn live by AI, and the generated panel carries a small label that pulses while it streams.

### 2026-12-18 - 806e35c
A real call to Air India's toll-free line: the assistant pressed 3 for international and 2 for baggage. Then one
line offered "for any other queries, press six" and asked for a 13-digit ticket number followed by hash. The
assistant had no ticket number, waited, and the airline hung up about ten seconds later.

- **Failed:** The line was read as nothing to act on, and the end screen said nobody answered when in fact the
  company's line had hung up.
- **Fixed:** Each line is read with the last menu beside it, and a request for a number the caller never gave is
  answered with the way round it when the line offers one. A number you type is keyed in as tones, with the hash
  when asked. The end screen says who ended the call.
- **Failed:** The line reader sometimes answered nothing at all: it had too little room to finish reasoning.
- **Fixed:** More room. Replaying the Air India line through the reader on Nebius: 1 empty answer in 3 before, 5
  presses of 6 in 5 after.
- **Tests:** `pnpm test`: 28 passed, including a typed number keyed into the call but never stored.

### 2026-12-18 - bc2b0fa, dec24fc
A README with a screenshot of each moment of a practice call, the OpenUI Lang the model wrote beside the panel it
became, the measured runs and every part of the stack; the setup guide now covers joining from the browser, visitor
calls and the pages as they are. The "Drawn live by AI" label no longer covers long titles, the hold clock's sound
bars stay inside their box, and the sample's screens are labelled as a sample.

- **Measured:** Three practice calls on Nebius: 18 of 18 screens valid when parsed with OpenUI's `createParser`.
- **Tests:** From a fresh clone of the repository: install, `pnpm typecheck`, `pnpm test` (28 passed), and `pnpm dev`
  with the guide's placeholder key showed the landing page, the sample call and the practice line offer.

### 2026-12-19 - c852faa to c3655d2
A day of real calls, one company line at a time: each call that went wrong got a fix, a deploy and another call.
The line is now read in about a second with every word heard since the last key, every finished menu gets a key,
and people, voice assistants and hold are told apart. A voice menu is answered with one of its own phrases, said
word for word, and the assistant waits when a line stops in the middle of one.

- **Failed:** Lines that ask for a number the caller does not have sent the assistant round in circles: pressing
  "need a minute, press star" over and over, repeating 0 after "not a valid entry", or picking keypad self-service
  such as activating a phone.
- **Fixed:** Pause options are never pressed, a repeating pattern of keys stops and the line is read again for
  another way through, 0 is never pressed after the line refuses it, and questions go to people or sales, never to
  self-service.
- **Failed:** A quiet line, or a long menu whose words had not arrived yet, was taken for hold music.
- **Fixed:** Hold music needs sound through most of the wait and no words in it, and the tail of a menu is never
  taken for hold or a person.
- **Decision:** When a line asks for the caller's name or details, the question appears at the top of the page with
  a 7 second countdown. If nobody answers, the assistant says it is calling on behalf of a customer and asks for an
  agent, and the map shows "Asked for an agent". On Alaska Airlines' line that took the call straight to the agent
  queue.
- **Fixed:** The hold screen no longer carries a question the call has moved past, or its answer.
- **Measured:** Air India's US line: an agent on both calls, about a minute and a half from the first screen.
  Hyatt: a person 1 minute 10 seconds into its first call. Comcast: a person on two calls. Southwest, Air Canada and
  Chase: the hold queue. 21 calls, 56 minutes on the line.
- **Tests:** `pnpm test`: 90 passed, including the hold screen leaving an answered question out.
- **Shipped:** The demo video is up and linked from the README, the repository is public, release v1.0.0 is out,
  and the entry is submitted.

## Known limitations
- Real calls dial US and Canadian toll-free numbers only.
- Listening stops when you join, so the summary cannot know what was agreed after that.
- A call that the server loses (a restart) cannot be picked up again by the page.
- The company lookup takes up to 40 s the first time a company is searched.
- Past calls are kept in one browser only.

## How to run
- See `SETUP.md`: `pnpm install`, add `NEBIUS_API_KEY` to `.env`, `pnpm dev`, open the page and try the sample or the practice line.

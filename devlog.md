# Devlog

- **Project:** Menu Breaker
- **Event:** Burn The Chat, the OpenUI buildathon
- **Team:** @padmanabhan-r
- **What it does:** Phones a company's customer-service line for you, works the phone menu, waits on hold, and rings you when a real person answers, with every screen of the call generated live in OpenUI Lang.
- **Problem:** People lose hours to phone menus and hold queues they have to sit through themselves.
- **Status:** working prototype
- **Live app:** not deployed
- **Demo:** not recorded
- **Repo:** none (local only)
- **Stack:** TypeScript, React 19, Vite, Fastify 5 with WebSockets, pnpm workspace
- **Hosting:** not deployed
- **Auth:** none (real calls need an owner key; the practice line and sample are open)
- **External services:** Monid (Google search through cloro, to find a company's number), Nebius Token Factory, OpenRouter (backup for stalled requests), Twilio Programmable Voice and Media Streams, ElevenLabs realtime speech-to-text
- **AI models (product):** `deepseek-ai/DeepSeek-V4.1-Flash-1017` on Nebius for every screen, every reading of what the line said, and the summary; `deepseek/deepseek-v4.1-flash-1017` on OpenRouter as the one-time backup; ElevenLabs `scribe_v3_live` for the company's speech
- **Track:** Application
- **OpenUI packages used:** `@openuidev/react-lang` 1.3.0 (`defineComponent`, `defineAction`, `createLibrary`, `Renderer`, `createParser`, `useTriggerAction`, `useIsStreaming`)
- **Model (Nebius):** `deepseek-ai/DeepSeek-V4.1-Flash-1017`
- **Monid tools used:** `cloro /google/search` through `POST /v1/run`, capped at $0.01 a run (measured $0.002)
- **Credits spent:** under $0.10 of Nebius credit, estimated from the logged runs; about $0.014 of Monid credit (7 searches); two Twilio test calls under a minute each
- **Started:** 2026-12-17
- **Last updated:** 2026-12-17T17:50+05:30

## Evidence

| Claim | Evidence | Status |
|---|---|---|
| OpenUI Lang validity | 12/12 screens valid over two live practice calls; 6/6 after the end-screen change; every screen valid on a real call | have |
| Time to first UI | First chunk 0.5–4.3 s per screen on Nebius, whole screen 1.7–5.3 s (live practice calls) | have |
| Works on a real phone line | Real test call to an airline's toll-free line: said the reason aloud, was understood, passed the line's question to the page | have |
| Monid tools and cost | Google search through Monid, $0.002 a search, 7–40 s; Delta and Comcast numbers found on their own sites | have |
| Screenshots | Phone and computer captures of every stage, local only | partial |
| Live link | not deployed | missing |

## Log

### 2026-12-17 - notes
Chose the product: an assistant that sits through phone menus and hold queues for you, with each moment of the call
drawn as its own generated screen rather than a chat. Application track.

- **Decision:** Nebius Token Factory runs the product's AI, on an open model (DeepSeek V4.1 Flash), because screens
  have to arrive in a second or two and cost fractions of a cent.
- **Decision:** A recorded sample call and a practice line ship with the build, so anyone can try it without a phone
  number or a key.

### 2026-12-17 - working tree
Built the component library the model writes screens in (Header, Note, Facts, PhoneMenu with tappable options,
HoldTimer, Checklist, person card, Actions) and the visual design for phone, tablet and computer: a dark field with a
five-stop track (Dialled, Menu, Hold, Person, Done) above a white sheet where the generated screen lands
(`packages/ui/src/library.tsx`, `packages/ui/src/styles.css`, `apps/web/src/app.css`).

- **Measured:** Screen probe on Nebius, 3 runs per moment: menu 3/3 valid, first chunk 0.99–1.93 s; hold 3/3 valid,
  1.20–1.82 s; key choice 3/3 right.
- **Decision:** Layout animations use transforms only, so the track's progress line never triggers layout.

### 2026-12-17 - working tree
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

### 2026-12-17 - working tree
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

### 2026-12-17 - working tree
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

### 2026-12-17 - working tree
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

### 2026-12-17 - working tree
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

## Known limitations
- Real calls dial US and Canadian toll-free numbers only.
- Listening stops when you join, so the summary cannot know what was agreed after that.
- A call that the server loses (a restart) cannot be picked up again by the page.
- The company lookup takes up to 40 s the first time a company is searched.

## How to run
- See `SETUP.md`: `pnpm install`, add `NEBIUS_API_KEY` to `.env`, `pnpm dev`, open the page and try the sample or the practice line.

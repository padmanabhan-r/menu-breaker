# Set up and run

How to go from `git clone` to the project running on your machine. This guide grows with the build and is tested
from a fresh clone before every release.

## Prerequisites

| Tool | Version | Check |
|---|---|---|
| Git | any recent | `git --version` |
| Node.js | 22 or newer | `node --version` |
| pnpm | 10 or newer | `pnpm --version` (install with `npm install -g pnpm`) |

## Keys and accounts

| Variable | What it is for | Where to get it |
|---|---|---|
| `NEBIUS_API_KEY` | The model that reads the phone line and draws each screen | https://tokenfactory.nebius.com : sign in, then create an API key |
| `OPENROUTER_API_KEY` | Optional. The same model on OpenRouter: used when `NEBIUS_API_KEY` is not set, and as a one-time backup when a Nebius request stalls | https://openrouter.ai/keys |

Finding a company's number is optional and needs one more key:

| Variable | What it is for | Where to get it |
|---|---|---|
| `MONID_API_KEY` | Searching the web for a company's customer-service number (about $0.002 a search, cached for a week) | https://app.monid.ai/access/api-keys |

Real phone calls are optional and need all of these as well. Without them the app offers the practice line and
the sample call.

| Variable | What it is for | Where to get it |
|---|---|---|
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Placing the call | https://console.twilio.com : Account Info on the dashboard |
| `TWILIO_API_KEY`, `TWILIO_API_SECRET` | Joining the call from the browser | Twilio console → Account → API keys & tokens → Create API key (Standard). The secret is shown once |
| `ASSISTANT_PHONE_NUMBER` | The number the call comes from, in `+1…` form | Twilio console → Phone Numbers → Active numbers |
| `OWNER_PHONE_NUMBER` | Your phone, rung when a person answers | Your own number, in `+…` form |
| `ELEVENLABS_API_KEY` | Turning the company's speech into text | https://elevenlabs.io/app/settings/api-keys |
| `MB_PUBLIC_URL` | The public address Twilio sends the call's audio to | A tunnel to port 8787, e.g. `cloudflared tunnel --url http://127.0.0.1:8787` |
| `MB_LIVE_KEY` | Optional. The key that allows real calls; printed at start when not set | Any long random string |
| `MB_PUBLIC_CALLS` | Optional. `1` lets visitors without the key call a listed company or a number the search found, joined in the browser | |
| `MB_TEST_NUMBERS` | Optional. Extra numbers a real call may dial beside US and Canadian toll-free ones, comma separated | Your own phone, to test joining |
| `MB_NO_RING` | Optional. `1` for test runs: when a person answers the call ends instead of ringing you | |

Keys go in a `.env` file at the root of the repository, which git ignores. They are only ever read on the server.
No key at all? The recorded sample call still works: see step 4.

## Steps

1. Clone the repository:

   ```bash
   git clone <repository-url>
   cd <repository-folder>
   ```

2. Install the dependencies:

   ```bash
   pnpm install
   ```

3. Create `.env` at the root with your key:

   ```bash
   echo "NEBIUS_API_KEY=your-key-here" > .env
   ```

4. Start the call server and the web page together:

   ```bash
   pnpm dev
   ```

   You should see `Server listening at http://127.0.0.1:8787` and a Vite line with a local address. Open
   http://localhost:5173 .

5. Try it:
   - **Sample call:** on the first page press **Try a sample call**, or open http://localhost:5173/app?sample . It
     needs no key and no server: a one-minute call to Larkspur Energy, a made-up company.
   - **Practice call:** press **Call a real company**. Without the phone keys, the New call page says real calls
     are switched off and offers **Call the practice line**. The app phones Cedar Mobile, a made-up company it plays
     itself, works the menu with the real model, waits in the queue and shows **Join** when a person answers. Each
     practice call costs about one US cent of model credit.
   - **Real calls:** with every key in the table above and `MB_PUBLIC_URL` pointing at a tunnel, open the address the
     server prints at start (`?key=…`). New call then lists the companies, finds any other company's number, and
     dials it.

6. Check everything still builds and passes:

   ```bash
   pnpm typecheck
   pnpm test
   ```

## Troubleshooting

| What you see | What to do |
|---|---|
| `node: command not found` or a version below 22 | Install Node.js 22 from https://nodejs.org , then open a new terminal |
| New call says "The call server isn't answering" | The call server is not running. Start it with `pnpm dev` and check its terminal for errors |
| `.env: not found` when the server starts | Create `.env` at the repository root (step 3) |
| "Too many calls are running" | Three calls can run at once. Wait for one to finish, or raise `MB_MAX_CALLS` in `.env` |
| Port 8787 already in use | Set `MB_PORT=8790` (any free port) in `.env` and start again |

# Munim: a voice agent for a shop's account book

Say "Ramesh ko paanch hazaar diye" and it reads the entry back. It saves only after you say yes.

TypeScript, Google Gen AI SDK (Gemini Live), SQLite. Built with AI coding tools.

## Run it

Needs Node 24 or newer.

    npm install
    cp .env.example .env      # paste your Gemini API key into .env
    npm start                 # open http://localhost:4321 in Chrome
    npm test                  # no key needed
    npm run test:voice        # Mac only: real calls, spoken by the Mac's Hindi voice

If Gemini says the free limit is used up, try another model: `GEMINI_MODEL=gemini-4-live npm start`

Use made-up names while testing. On Gemini's free tier, Google may use conversations to improve its products.

## How it works

    Phone/browser  <-- voice + events -->  Our server  <-- voice + tool calls -->  Gemini Live
                                               |
                                      gate + account book (SQLite)

| File | Job |
|---|---|
| `public/mic.js` | Turns microphone sound into small audio chunks |
| `public/app.js` | Sends audio, plays the reply, shows the draft and the book |
| `public/bangles.js` | Draws the two gold bangles: the outer moves with Munim's voice, the inner with yours |
| `public/style.css`, `public/paper.jpg` | The look: gold on the pink paper Indian jewellers wrap jewellery in |
| `src/server.ts` | Serves the page, joins each browser to one agent, writes call logs |
| `src/agent.ts` | Talks to Gemini. Holds the instructions given to the AI |
| `src/tools.ts` | The things the AI may ask for, and the exact Hindi sentences it speaks |
| `src/gate.ts` | Decides whether an entry may be saved |
| `src/ledger.ts` | Stores entries and calculates balances |

## Main decision: the AI cannot save by itself

The AI can only *propose* an entry. `gate.ts` is ordinary code, and it allows a save only when:

1. the agent has started reading the entry back,
2. the user spoke after that, and
3. what they said is a clear yes: no "nahi", no "lekin", and no number that could be a correction.

Anything doubtful means asking again. An extra question is cheaper than a wrong entry. The on-screen buttons work too.

The same rule covers undo and corrections.

Balances are calculated by the database, never by the AI. For a part-paid bill the user says any two of total, paid and baaki, and code works out the third.

## What the first real call taught us

The user said "Ramesh ne 5000 diye, 2000 uske baaki hain". Speech recognition was right, but the app only knew "gave" and "got", so it saved half the story and could not undo it. That is why there is now a bill entry, a date, an undo, and a question when the same money seems to be said twice. That conversation is now a test in `test/live-voice.ts`.

## Known limits

- One call lasts up to 15 minutes. The mic turns off when the user says "band karo", or after 90 seconds without account work, because an open mic sends room talk to Google.
- "Haan, paanch hazaar sahi hai" is asked again, because it contains a number.
- A removed entry is hidden, not erased, but there is no button yet to bring it back.
- No login, so it runs only on your own computer for now.
- Two people with the same name share one account.
- Two entries for the same person in one sentence: the second is treated as a correction of the first.

## Finding failures

Every call is saved in `data/logs/`. Each line shows a step: button pressed, microphone opened or blocked, connected to Gemini, what the user said, what the agent said, and each tool call with its result. The last line is where a failed call stopped.

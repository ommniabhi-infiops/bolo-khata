# Bolo Khata

[![docker compose check](https://github.com/ommniabhi-infiops/bolo-khata/actions/workflows/docker-compose.yml/badge.svg)](https://github.com/ommniabhi-infiops/bolo-khata/actions/workflows/docker-compose.yml)

**A credit ledger for India's kirana stores that you run by voice.**
Theme: Livelihoods and small business. Built for the Scaler x Wispr Flow hackathon.

## Problem
Most kirana stores run on udhaar (credit), written in a paper notebook during the rush. Entries get missed or disputed, money is lost and month-end becomes an argument. Typed ledger apps exist, but the shopkeeper's hands and eyes are busy at the counter, so they don't type.

## How it works
The shopkeeper says it out loud while serving:

> "Sharma ji, do kilo atta aur tel, 240 udhaar"

Bolo Khata logs the credit, speaks back the new balance ("Sharma ji, 240 udhaar joda. Kul baaki 1,860."), records payments, answers "kitna baaki hai?", and opens a WhatsApp reminder. Voice is the main input; the screen only confirms.

- **Speech to text:** the browser's Web Speech API (`hi-IN` by default, `en-IN` toggle). No key.
- **Text to speech:** the browser's `speechSynthesis` with a Hindi voice. Replies are in Hinglish.
- **Intent parser:** our own rule-based Hinglish parser (`public/parser.js`). It handles Latin ("udhaar") and Devanagari ("उधार"), Devanagari digits, Hindi and English number words ("do sau chaalis", "dedh sau", "two forty"), and fuzzy name matching with Devanagari-to-Latin transliteration.
- **Reminders:** WhatsApp click-to-chat links (`https://wa.me/...`). No API key.
- **Storage:** `data/db.json`, created and seeded with demo customers on first run. On the public demo (https://bolo-khata-app.vercel.app) each visitor's ledger is saved only in their own browser (`localStorage`), so it is for trying out, not for real accounts.
- **Optional:** set `LLM_API_KEY` to use an LLM as a fallback parser for sentences the rules can't handle. Without it the UI shows "AI fallback: key not set" and every core flow still works.

## Run

```bash
docker compose up --build
```

Then open **http://localhost:3000** in Chrome and allow the microphone.

Every push runs this exact command on GitHub Actions with no `.env` file and checks that port 3000 serves the app (see the badge above).

Without Docker (Node 20+):

```bash
npm install
npm start
```

The ledger is saved in `data/db.json`. With Docker that folder is mounted from the host, so rebuilding or `docker compose down` keeps your data. `npm start` listens on this computer only; set `HOST=0.0.0.0` to open it to other devices on your network (there is no login, so only on a network you trust).

No keys and no `.env` file are needed. To enable the optional AI fallback, copy `.env.example` to `.env` and fill in `LLM_API_KEY`.

> The mic needs Chrome on `localhost` or HTTPS. The text box next to the mic works everywhere, so you can type any phrase below instead of speaking it.

## Example phrases to try

| Flow | Say or type |
|---|---|
| 1. Add credit | `Sharma ji, do kilo atta aur tel, 240 udhaar` |
| 1. Add credit (Hindi) | `शर्मा जी दो किलो आटा 240 उधार` |
| 2. Undo (within 5 seconds) | `galat` / `nahi` / `गलत` |
| 3. Payment | `Sharma ji ne 500 diye` / `शर्मा जी ने 500 जमा किए` |
| 4. Balance | `Sharma ji ka kitna baaki hai?` |
| 5. New customer | `Pappu ji 100 udhaar` then `haan`, or `naya grahak Pappu` |
| 6. WhatsApp reminder | `Sharma ji ko reminder bhejo` then `haan`; or `sabko reminder bhejo` |
| 7. Daily summary | `Aaj ka hisaab` |
| Similar names | `Sharmi ji 100 udhaar` asks "Sharma ji ya Sharmila ji?" |
| Big amount | `Gupta ji 2000 udhaar` asks "2,000, sahi hai?" |
| Missing amount | `Ramesh ji ka udhaar, atta aur cheeni` asks "Kitne rupaye?" |
| Missing customer | `240 udhaar` asks "Kis grahak ke naam?" |
| Number words | `Ramesh dedh sau udhaar` (150) |

The **Madad** tab in the app lists these; tap any line to run it.

## Handling things going wrong
- Push to talk: the mic only listens after you tap it (and briefly after a question, so you can answer).
- Unclear or empty audio: "Thoda dobara boliye", then listens once more.
- Low confidence (speech confidence below 0.8, or no clear customer or amount): nothing is saved until you say "haan" (amber card).
- Big or unusual amounts (above 500, or more than 3x that customer's average) are always read back for confirmation.
- Missing amount or customer: it asks. Similar names: it asks and shows both as buttons.
- After two failed tries the manual form opens, so a sale is never blocked.
- Every entry stores the raw transcript for disputes (see Grahak, then tap a customer).
- Colours: green saved, amber needs confirmation, red failed. Money is never saved silently.

## API
`GET /api/health` · `GET/POST /api/customers` · `GET/PATCH /api/customers/:id` · `GET /api/entries` · `POST /api/entries` · `DELETE /api/entries/:id` (undo, reverses balance) · `GET /api/summary/today` · `POST /api/parse` (optional LLM; returns 503 "key not set" without a key)

## Project structure
```
server.js          Express server, JSON persistence, API
public/index.html  Mobile-first UI
public/styles.css  Styles
public/app.js      Mic, speech, conversation state, confirmations, undo, rendering
public/parser.js   Hinglish + Devanagari intent parser, number words, name matching
public/ledger.js   Ledger rules shared by the server and the public demo: seed data, customers, entries, undo, summary
public/orb.js      Voice-reactive particle ring around the mic
vercel.json        Tells Vercel to run server.js
```

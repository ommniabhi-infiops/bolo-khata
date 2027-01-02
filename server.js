// Bolo Khata server: Express + JSON file persistence + optional LLM fallback parser.
// Starts with no .env and no keys. Data lives in data/db.json (created and seeded on first run).
const express = require('express');
const fs = require('fs');
const path = require('path');
const Ledger = require('./public/ledger.js'); // the ledger rules, shared with the public demo page

// Optional .env loader (no dependency). The app runs fine without a .env file.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (err) { /* no .env: use defaults */ }

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // this machine only; Docker sets 0.0.0.0 inside the container
const LLM_API_KEY = (process.env.LLM_API_KEY || '').trim();
const LLM_MODEL = process.env.LLM_MODEL || 'claude-opus-5-6';
const SHOP_NAME = process.env.SHOP_NAME || 'Gupta Kirana';
const DEMO = Boolean(process.env.VERCEL);
// shortcut: on Vercel each visitor's khata lives in their own browser (see app.js), because /tmp is wiped often and not shared
// between server copies. This file is only the seed data there. Use a database (and a login) before real customers go in.
const DATA_DIR = DEMO ? '/tmp/bolo-khata' : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

// ---------- persistence ----------
function readDbFile() {
  const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  if (!parsed || !Array.isArray(parsed.customers) || !Array.isArray(parsed.entries)) throw new Error('missing customers or entries');
  return parsed;
}

function loadDb() {
  try {
    return readDbFile();
  } catch (err) {
    // Seed only when there is no file. Never overwrite a ledger we could not read.
    if (err.code !== 'ENOENT') throw new Error(`Cannot read ${DB_FILE} (${err.message}). Not touching it: fix or move the file, then restart.`);
  }
  const fresh = Ledger.seedData(SHOP_NAME);
  saveDb(fresh);
  console.log('Created data/db.json with demo customers');
  return fresh;
}

function saveDb(data) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    db = readDbFile(); // drop the unsaved change from memory, so a retry cannot save it twice
    throw err;
  }
}

let db = loadDb();

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, llm: Boolean(LLM_API_KEY), llmStatus: LLM_API_KEY ? 'on' : 'key not set', shop: db.shop.name, demo: DEMO });
});

// Customers, entries and today's summary: ledger.js has the rules, this saves the result.
app.use('/api', (req, res, next) => {
  const r = Ledger.handle(db, req.method === 'HEAD' ? 'GET' : req.method, req.originalUrl, req.body);
  if (!r) return next();
  if (r.changed) saveDb(db);
  res.status(r.status).json(r.body);
});

// Optional LLM fallback for sentences the rule parser cannot handle.
app.post('/api/parse', async (req, res) => {
  if (!LLM_API_KEY) return res.status(503).json({ error: 'AI fallback: key not set' });
  const text = String(req.body.text || '').slice(0, 500);
  if (!text) return res.status(400).json({ error: 'text required' });
  const names = db.customers.map((c) => c.name).join(', ');
  const prompt = `You parse spoken Hindi/Hinglish commands for a kirana shop credit ledger.
Known customers: ${names}.
Return ONLY a JSON object: {"intent": one of "add_credit","payment","balance","reminder","summary","new_customer","unknown", "customer": name or null, "amount": number or null, "items": string, "all": boolean}.
Sentence: ${JSON.stringify(text)}`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': LLM_API_KEY, 'anthropic-version': '2023-06-01' },
      // max_tokens covers the model's thinking too, not only the short JSON reply
      body: JSON.stringify({ model: LLM_MODEL, max_tokens: 4000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: prompt }] })
    });
    if (!r.ok) return res.status(502).json({ error: `LLM error ${r.status}` });
    const data = await r.json();
    if (data.stop_reason !== 'end_turn') return res.status(502).json({ error: `LLM stopped early: ${data.stop_reason}` }); // refused or cut off
    const out = (data.content || []).map((b) => b.text || '').join('');
    const match = out.match(/\{[\s\S]*\}/);
    if (!match) return res.status(502).json({ error: 'LLM returned no JSON' });
    res.json(JSON.parse(match[0]));
  } catch (err) {
    res.status(502).json({ error: 'LLM request failed: ' + err.message });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

// JSON errors, no stack traces. A failed save has already been rolled back by saveDb.
app.use((err, req, res, next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error, nothing was saved' });
});

app.listen(PORT, HOST, () => {
  console.log(`Bolo Khata running on http://localhost:${PORT}`);
  console.log(`AI fallback: ${LLM_API_KEY ? 'on' : 'key not set (rule parser only)'}`);
});

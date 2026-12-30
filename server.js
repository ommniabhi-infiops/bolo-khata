// Bolo Khata server: Express + JSON file persistence + optional LLM fallback parser.
// Starts with no .env and no keys. Data lives in data/db.json (created and seeded on first run).
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
// shortcut: Vercel only lets us write to /tmp, which is wiped often and not shared between instances. Use a database (and a login) before real customers go in.
const DATA_DIR = DEMO ? '/tmp/bolo-khata' : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const DAY = 24 * 60 * 60 * 1000;
const IST_OFFSET_MIN = 330; // India Standard Time, UTC+5:30

const newId = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;

// ---------- persistence ----------
function seedData() {
  const now = Date.now();
  const ago = (days) => new Date(now - days * DAY).toISOString();
  const customers = [
    { id: 'c_sharma', name: 'Sharma ji', aliases: ['sharma', 'शर्मा', 'शर्मा जी'], phone: '919876543210', language: 'hi-IN' },
    { id: 'c_sharmila', name: 'Sharmila ji', aliases: ['sharmila', 'शर्मिला', 'शर्मिला जी'], phone: '919876543211', language: 'hi-IN' },
    { id: 'c_gupta', name: 'Gupta ji', aliases: ['gupta', 'गुप्ता', 'गुप्ता जी'], phone: '919876543212', language: 'hi-IN' },
    { id: 'c_ramesh', name: 'Ramesh', aliases: ['ramesh', 'रमेश'], phone: '919876543213', language: 'hi-IN' }
  ].map((c) => ({ ...c, balance: 0, createdAt: ago(30) }));

  const history = [
    ['c_sharma', 'credit', 450, 'chawal, daal', 'Sharma ji chawal daal 450 udhaar', 6],
    ['c_sharma', 'credit', 380, 'tel, cheeni', 'शर्मा जी तेल चीनी 380 उधार', 5],
    ['c_sharma', 'payment', 300, '', 'Sharma ji ne 300 diye', 4],
    ['c_sharma', 'credit', 520, 'atta 10 kilo', 'Sharma ji das kilo atta 520 udhaar', 3],
    ['c_sharma', 'credit', 570, 'ghee, masale', 'Sharma ji ghee masale 570 udhaar', 2],
    ['c_sharmila', 'credit', 200, 'doodh, bread', 'Sharmila ji doodh bread 200 udhaar', 4],
    ['c_sharmila', 'credit', 150, 'sabun', 'शर्मिला जी साबुन 150 उधार', 2],
    ['c_gupta', 'credit', 600, 'rashan', 'Gupta ji rashan 600 udhaar', 7],
    ['c_gupta', 'payment', 200, '', 'Gupta ji ne 200 jama kiye', 5],
    ['c_gupta', 'credit', 500, 'tel', 'Gupta ji tel 500 udhaar', 3],
    ['c_ramesh', 'credit', 300, 'biscuit, chai patti', 'Ramesh biscuit chai patti 300 udhaar', 3],
    ['c_ramesh', 'credit', 150, 'anda', 'रमेश अंडा 150 उधार', 1]
  ];
  const entries = history.map(([customerId, type, amount, items, transcript, days]) => ({
    id: newId('e'), customerId, type, amount, items, transcript, confidence: 1, source: 'seed', createdAt: ago(days)
  }));
  for (const e of entries) {
    const c = customers.find((x) => x.id === e.customerId);
    c.balance += e.type === 'credit' ? e.amount : -e.amount;
  }
  return { shop: { name: SHOP_NAME }, customers, entries };
}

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
  const fresh = seedData();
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

// ---------- helpers ----------
function startOfTodayIST() {
  const shifted = new Date(Date.now() + IST_OFFSET_MIN * 60000);
  shifted.setUTCHours(0, 0, 0, 0);
  return shifted.getTime() - IST_OFFSET_MIN * 60000;
}

function customerStats(c) {
  const mine = db.entries.filter((e) => e.customerId === c.id);
  const credits = mine.filter((e) => e.type === 'credit');
  const payments = mine.filter((e) => e.type === 'payment').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const avgCredit = credits.length ? Math.round(credits.reduce((s, e) => s + e.amount, 0) / credits.length) : 0;
  return {
    ...c,
    avgCredit,
    entryCount: mine.length,
    lastPayment: payments[0] ? { amount: payments[0].amount, createdAt: payments[0].createdAt } : null
  };
}

function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

// ---------- app ----------
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, llm: Boolean(LLM_API_KEY), llmStatus: LLM_API_KEY ? 'on' : 'key not set', shop: db.shop.name, demo: DEMO });
});

app.get('/api/customers', (req, res) => {
  res.json(db.customers.map(customerStats).sort((a, b) => b.balance - a.balance));
});

app.post('/api/customers', (req, res) => {
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: 'name required' });
  const exists = db.customers.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (exists) return res.status(409).json({ error: 'customer exists', customer: customerStats(exists) });
  const aliases = Array.isArray(req.body.aliases) ? req.body.aliases.map(cleanName).filter(Boolean) : [];
  const customer = {
    id: newId('c'),
    name,
    aliases: [...new Set([name.toLowerCase().replace(/\s+ji$/, ''), ...aliases])],
    phone: String(req.body.phone || '').replace(/[^\d]/g, '').slice(0, 15),
    language: req.body.language || 'hi-IN',
    balance: 0,
    createdAt: new Date().toISOString()
  };
  db.customers.push(customer);
  saveDb(db);
  res.status(201).json(customerStats(customer));
});

app.patch('/api/customers/:id', (req, res) => {
  const c = db.customers.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'customer not found' });
  if (req.body.phone !== undefined) c.phone = String(req.body.phone).replace(/[^\d]/g, '').slice(0, 15);
  if (req.body.name) c.name = cleanName(req.body.name);
  saveDb(db);
  res.json(customerStats(c));
});

app.get('/api/customers/:id', (req, res) => {
  const c = db.customers.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'customer not found' });
  const entries = db.entries.filter((e) => e.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ ...customerStats(c), entries });
});

app.get('/api/entries', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 5, 100);
  const list = [...db.entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  res.json(list.map((e) => ({ ...e, customerName: (db.customers.find((c) => c.id === e.customerId) || {}).name || '?' })));
});

app.post('/api/entries', (req, res) => {
  const { customerId, type } = req.body;
  const amount = Math.round(Number(req.body.amount));
  const c = db.customers.find((x) => x.id === customerId);
  if (!c) return res.status(404).json({ error: 'customer not found' });
  if (!['credit', 'payment'].includes(type)) return res.status(400).json({ error: 'type must be credit or payment' });
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) return res.status(400).json({ error: 'invalid amount' });
  const entry = {
    id: newId('e'),
    customerId,
    type,
    amount,
    items: String(req.body.items || '').slice(0, 200),
    transcript: String(req.body.transcript || '').slice(0, 500), // raw words heard, kept for disputes
    confidence: Number(req.body.confidence) || 0,
    source: req.body.source === 'voice' ? 'voice' : req.body.source === 'manual' ? 'manual' : 'text',
    createdAt: new Date().toISOString()
  };
  c.balance += type === 'credit' ? amount : -amount;
  db.entries.push(entry);
  saveDb(db);
  res.status(201).json({ entry, customer: customerStats(c) });
});

app.delete('/api/entries/:id', (req, res) => {
  const idx = db.entries.findIndex((e) => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'entry not found' });
  const [entry] = db.entries.splice(idx, 1);
  const c = db.customers.find((x) => x.id === entry.customerId);
  if (c) c.balance -= entry.type === 'credit' ? entry.amount : -entry.amount;
  saveDb(db);
  res.json({ removed: entry, customer: c ? customerStats(c) : null });
});

app.get('/api/summary/today', (req, res) => {
  const since = startOfTodayIST();
  const today = db.entries.filter((e) => new Date(e.createdAt).getTime() >= since);
  const sum = (type) => today.filter((e) => e.type === type).reduce((s, e) => s + e.amount, 0);
  const count = (type) => today.filter((e) => e.type === type).length;
  const top = [...db.customers].filter((c) => c.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 3)
    .map((c) => ({ id: c.id, name: c.name, balance: c.balance }));
  res.json({
    creditTotal: sum('credit'), creditCount: count('credit'),
    paymentTotal: sum('payment'), paymentCount: count('payment'),
    outstanding: db.customers.reduce((s, c) => s + Math.max(c.balance, 0), 0),
    top
  });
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

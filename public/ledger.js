// Bolo Khata ledger rules: demo seed data, customers, entries, undo and today's summary.
// Works in the browser (window.BoloLedger, for the public demo) and in Node (module.exports, for server.js).
// It only changes the db object it is given. Saving is the caller's job.
(function (root) {
  'use strict';
  const DAY = 24 * 60 * 60 * 1000;
  const IST_OFFSET_MIN = 330; // India Standard Time, UTC+5:30

  const newId = (prefix) => `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
  const signed = (e) => (e.type === 'credit' ? e.amount : -e.amount); // what an entry adds to the balance
  const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);

  function seedData(shopName) {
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
    for (const e of entries) customers.find((c) => c.id === e.customerId).balance += signed(e);
    return { shop: { name: shopName }, customers, entries };
  }

  // ---------- helpers ----------
  function startOfTodayIST() {
    const shifted = new Date(Date.now() + IST_OFFSET_MIN * 60000);
    shifted.setUTCHours(0, 0, 0, 0);
    return shifted.getTime() - IST_OFFSET_MIN * 60000;
  }

  function customerStats(db, c) {
    const mine = db.entries.filter((e) => e.customerId === c.id);
    const credits = mine.filter((e) => e.type === 'credit');
    const payments = mine.filter((e) => e.type === 'payment').sort(newestFirst);
    const avgCredit = credits.length ? Math.round(credits.reduce((s, e) => s + e.amount, 0) / credits.length) : 0;
    return {
      ...c,
      avgCredit,
      entryCount: mine.length,
      lastPayment: payments[0] ? { amount: payments[0].amount, createdAt: payments[0].createdAt } : null
    };
  }

  const cleanName = (name) => String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const cleanPhone = (phone) => String(phone || '').replace(/[^\d]/g, '').slice(0, 15);

  // ---------- replies: { status, body }, plus changed: true when the db must now be saved ----------
  const ok = (body) => ({ status: 200, body });
  const fail = (status, error, more) => ({ status, body: { error, ...more } });

  function addCustomer(db, body) {
    const name = cleanName(body.name);
    if (!name) return fail(400, 'name required');
    const exists = db.customers.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (exists) return fail(409, 'customer exists', { customer: customerStats(db, exists) });
    const aliases = Array.isArray(body.aliases) ? body.aliases.map(cleanName).filter(Boolean) : [];
    const customer = {
      id: newId('c'),
      name,
      aliases: [...new Set([name.toLowerCase().replace(/\s+ji$/, ''), ...aliases])],
      phone: cleanPhone(body.phone),
      language: body.language || 'hi-IN',
      balance: 0,
      createdAt: new Date().toISOString()
    };
    db.customers.push(customer);
    return { status: 201, body: customerStats(db, customer), changed: true };
  }

  function editCustomer(db, c, body) {
    if (body.phone !== undefined) c.phone = cleanPhone(body.phone);
    if (body.name) c.name = cleanName(body.name);
    return { status: 200, body: customerStats(db, c), changed: true };
  }

  function recentEntries(db, limit) {
    const list = [...db.entries].sort(newestFirst).slice(0, Math.min(Number(limit) || 5, 100));
    return ok(list.map((e) => ({ ...e, customerName: (db.customers.find((c) => c.id === e.customerId) || {}).name || '?' })));
  }

  function addEntry(db, body) {
    const { customerId, type } = body;
    const amount = Math.round(Number(body.amount));
    const c = db.customers.find((x) => x.id === customerId);
    if (!c) return fail(404, 'customer not found');
    if (!['credit', 'payment'].includes(type)) return fail(400, 'type must be credit or payment');
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) return fail(400, 'invalid amount');
    const entry = {
      id: newId('e'),
      customerId,
      type,
      amount,
      items: String(body.items || '').slice(0, 200),
      transcript: String(body.transcript || '').slice(0, 500), // raw words heard, kept for disputes
      confidence: Number(body.confidence) || 0,
      source: ['voice', 'manual'].includes(body.source) ? body.source : 'text',
      createdAt: new Date().toISOString()
    };
    c.balance += signed(entry);
    db.entries.push(entry);
    return { status: 201, body: { entry, customer: customerStats(db, c) }, changed: true };
  }

  function undoEntry(db, id) {
    const idx = db.entries.findIndex((e) => e.id === id);
    if (idx === -1) return fail(404, 'entry not found');
    const [entry] = db.entries.splice(idx, 1);
    const c = db.customers.find((x) => x.id === entry.customerId);
    if (c) c.balance -= signed(entry);
    return { status: 200, body: { removed: entry, customer: c ? customerStats(db, c) : null }, changed: true };
  }

  function todaySummary(db) {
    const since = startOfTodayIST();
    const today = db.entries.filter((e) => new Date(e.createdAt).getTime() >= since);
    const sum = (type) => today.filter((e) => e.type === type).reduce((s, e) => s + e.amount, 0);
    const count = (type) => today.filter((e) => e.type === type).length;
    const top = db.customers.filter((c) => c.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 3)
      .map((c) => ({ id: c.id, name: c.name, balance: c.balance }));
    return ok({
      creditTotal: sum('credit'), creditCount: count('credit'),
      paymentTotal: sum('payment'), paymentCount: count('payment'),
      outstanding: db.customers.reduce((s, c) => s + Math.max(c.balance, 0), 0),
      top
    });
  }

  // Answers one API call. Returns null when the call is not about the ledger (health, parse, unknown paths).
  function handle(db, method, url, body) {
    const [path, query] = url.split('?');
    const [, what, id, extra] = path.split('/').filter(Boolean); // api, customers, c_123
    const route = extra ? '' : `${method} ${what}${id ? '/:id' : ''}`;
    if (route === 'GET customers') return ok(db.customers.map((c) => customerStats(db, c)).sort((a, b) => b.balance - a.balance));
    if (route === 'POST customers') return addCustomer(db, body);
    if (route === 'GET customers/:id' || route === 'PATCH customers/:id') {
      const c = db.customers.find((x) => x.id === id);
      if (!c) return fail(404, 'customer not found');
      if (method === 'PATCH') return editCustomer(db, c, body);
      return ok({ ...customerStats(db, c), entries: db.entries.filter((e) => e.customerId === c.id).sort(newestFirst) });
    }
    if (route === 'GET entries') return recentEntries(db, new URLSearchParams(query).get('limit'));
    if (route === 'POST entries') return addEntry(db, body);
    if (route === 'DELETE entries/:id') return undoEntry(db, id);
    if (route === 'GET summary/:id' && id === 'today') return todaySummary(db);
    return null;
  }

  const api = { seedData, handle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BoloLedger = api;
})(typeof window !== 'undefined' ? window : this);

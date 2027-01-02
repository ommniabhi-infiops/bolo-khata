// Bolo Khata front end: mic + speech, conversation state, confirmations, undo, rendering.
(function () {
  'use strict';
  const P = window.BoloParser;
  const $ = (sel) => document.querySelector(sel);
  const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
  const UNDO_MS = 5000;
  const BIG_AMOUNT = 500;
  const SPEECH_CONF_MIN = 0.8;
  const scrollMode = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

  const state = {
    customers: [], lang: 'hi-IN', llm: false, demo: false, shop: 'Gupta Kirana',
    pending: null,      // what we are waiting for: confirm_entry, choose, ask_customer, ask_amount, new_name, new_confirm, reminder_confirm
    lastSaved: null,    // { entry, customer, at } for 5 second undo
    fails: 0,           // failed tries in a row; after 2 we show the manual form
    lastSource: 'text', // 'voice' | 'text'
    listening: false,
    rec: null
  };

  // ---------- API ----------
  async function api(path, opts = {}) {
    const { status, data } = (state.demo && demoApi(path, opts)) || await serverApi(path, opts);
    if (status >= 400) { const err = new Error(data.error || `HTTP ${status}`); err.status = status; err.data = data; throw err; }
    return data;
  }

  async function serverApi(path, opts) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }

  // ---------- public demo: this visitor's khata, kept in this browser ----------
  const DEMO_KEY = 'bolo-khata-demo';
  let demoDb = null;
  let demoSaves = true; // false once the browser refuses to save; then the khata lives in memory only

  const usable = (d) => Array.isArray(d.customers) && Array.isArray(d.entries)
    && d.customers.every((c) => typeof c.name === 'string' && Array.isArray(c.aliases) && Number.isFinite(c.balance))
    && d.entries.every((e) => typeof e.createdAt === 'string' && Number.isFinite(e.amount));

  // Read again on every call, so two open tabs never overwrite each other's entries.
  function readDemo() {
    try {
      const saved = demoSaves && JSON.parse(localStorage.getItem(DEMO_KEY));
      if (saved && usable(saved)) demoDb = saved;
    } catch (err) { /* blocked or damaged: use the copy in memory */ }
    return demoDb || (demoDb = window.BoloLedger.seedData(state.shop));
  }

  function demoApi(path, opts) {
    const db = readDemo();
    const r = window.BoloLedger.handle(db, opts.method || 'GET', path, opts.body || {});
    if (!r) return null; // health and parse stay on the server
    if (r.changed) {
      try { if (demoSaves) localStorage.setItem(DEMO_KEY, JSON.stringify(db)); } catch (err) {
        demoSaves = false;
        $('#demoNote').textContent = 'Demo: is browser mein save nahi ho raha. Page band karte hi ye khata hat jayega.';
      }
    }
    return { status: r.status, data: JSON.parse(JSON.stringify(r.body)) }; // a copy, like a real reply
  }

  async function refresh() {
    const [customers, recent, summary] = await Promise.all([api('/api/customers'), api('/api/entries?limit=5'), api('/api/summary/today')]);
    state.customers = customers;
    renderStats(summary);
    renderRecent(recent);
    renderCustomers();
    renderManualOptions();
  }

  // ---------- speech out ----------
  let hiVoice = null;
  function pickVoice() {
    if (!('speechSynthesis' in window)) return;
    const voices = speechSynthesis.getVoices();
    hiVoice = voices.find((v) => v.lang === 'hi-IN') || voices.find((v) => /hi[-_]/i.test(v.lang)) || voices.find((v) => v.lang === 'en-IN') || null;
  }
  if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

  function speak(text, then) {
    if (!('speechSynthesis' in window)) { if (then) then(); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'hi-IN'; // Hinglish in Latin script, read with a Hindi voice
    if (hiVoice) u.voice = hiVoice;
    u.rate = 1;
    let done = false;
    const finish = () => { if (!done) { done = true; window.BoloOrb.speaking(false); if (then) then(); } };
    u.onend = finish;
    u.onerror = finish;
    window.BoloOrb.speaking(true);
    speechSynthesis.speak(u);
    setTimeout(finish, 1500 + text.length * 90); // safety net if onend never fires
  }

  // ---------- status card ----------
  const TITLES = { idle: 'Tayyar', green: 'Save ho gaya', amber: 'Confirm kariye', red: 'Nahi hua', info: 'Jaankari' };

  function setStatus(color, msg, opts = {}) {
    const card = $('#status');
    card.className = `status ${color}`;
    $('#statusTitle').textContent = opts.title || TITLES[color] || '';
    $('#statusMsg').textContent = msg;
    const extra = $('#statusExtra');
    extra.innerHTML = '';
    if (opts.extra) extra.appendChild(opts.extra);
    const actions = $('#statusActions');
    actions.innerHTML = '';
    (opts.buttons || []).forEach((b) => {
      const el = document.createElement(b.href ? 'a' : 'button');
      el.className = b.cls || 'btn-pick';
      el.textContent = b.label;
      if (b.href) { el.href = b.href; el.target = '_blank'; el.rel = 'noopener'; }
      if (b.onClick) el.addEventListener('click', b.onClick);
      actions.appendChild(el);
    });
    $('#countdown').classList.remove('run');
  }

  function startCountdown() {
    const cd = $('#countdown');
    cd.classList.remove('run');
    void cd.offsetWidth; // restart the CSS animation
    cd.classList.add('run');
  }

  // Show + speak. If we asked a question and the user is on the mic, listen again right after speaking.
  function say(color, msg, opts = {}) {
    setStatus(color, msg, opts);
    const spoken = opts.speak || msg;
    speak(spoken, () => {
      if (opts.after) opts.after();
      if (opts.listen && state.lastSource === 'voice' && !state.listening) startListening();
    });
  }

  const yesNoButtons = () => [
    { label: 'Haan', cls: 'btn-yes', onClick: () => handleInput('haan', 1, 'text') },
    { label: 'Nahi', cls: 'btn-no', onClick: () => handleInput('nahi', 1, 'text') }
  ];

  // ---------- mic ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  function setListening(on) {
    state.listening = on;
    $('#micBtn').classList.toggle('listening', on);
    window.BoloOrb.listen(on);
    $('#micHint').textContent = on ? 'Sun raha hoon… (rokne ke liye dabaiye)' : 'Dabaiye aur boliye';
  }

  // quiet: listening only for an optional "galat" after a save, so silence is not an error
  function startListening(quiet) {
    if (!SR) {
      say('red', 'Is browser mein mic nahi chalta. Chrome kholiye ya neeche type kariye.');
      showManual();
      return;
    }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    const rec = new SR();
    rec.lang = state.lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let gotFinal = false;
    let errored = false;
    rec.onresult = (e) => {
      let text = '';
      let conf = 0;
      let final = false;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        text += e.results[i][0].transcript;
        if (e.results[i].isFinal) { final = true; conf = e.results[i][0].confidence; }
      }
      window.BoloOrb.bump();
      showTranscript(text, !final);
      if (final && !gotFinal) { gotFinal = true; handleInput(text, conf, 'voice'); }
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        errored = true;
        say('red', 'Mic ki permission nahi mili. Neeche type kariye.', { speak: 'Mic ki permission nahi mili.' });
      } else if (e.error === 'network') {
        errored = true;
        say('red', 'Speech service tak nahi pahunch paye. Type kariye.');
        showManual();
      }
    };
    rec.onend = () => {
      setListening(false);
      if (!gotFinal && !errored && !quiet) { state.lastSource = 'voice'; onUnclear(); }
    };
    try {
      rec.start();
      state.rec = rec;
      setListening(true);
    } catch (err) {
      setListening(false);
    }
  }

  function stopListening() { if (state.rec) try { state.rec.stop(); } catch (e) { /* already stopped */ } }

  function showTranscript(text, interim) {
    const el = $('#transcript');
    el.textContent = text || '…';
    el.classList.toggle('interim', Boolean(interim));
  }

  // ---------- failures ----------
  function onUnclear(reason) {
    state.fails += 1;
    if (state.fails >= 2) {
      state.fails = 0;
      showManual();
      say('red', reason || 'Samajh nahi aaya. Neeche form se entry kar dijiye.', { speak: 'Samajh nahi aaya. Form se entry kar dijiye.' });
      return;
    }
    say('amber', 'Thoda dobara boliye', { title: 'Saaf nahi suna', listen: true });
  }

  function showManual(prefill = {}) {
    $('#manualForm').classList.remove('hidden');
    if (prefill.customerId) $('#mCustomer').value = prefill.customerId;
    if (prefill.type) $('#mType').value = prefill.type;
    if (prefill.amount) $('#mAmount').value = prefill.amount;
    if (prefill.items) $('#mItems').value = prefill.items;
  }

  // ---------- main entry point for every utterance (voice, typed, or button) ----------
  async function handleInput(text, speechConf, source) {
    state.lastSource = source;
    showTranscript(text);
    if (!String(text || '').trim()) return onUnclear();
    let p = P.parse(text, state.customers);
    p.speechConf = source === 'voice' && speechConf > 0 ? speechConf : 1; // Chrome reports 0 when it has no score

    if (state.pending && handlePending(p, text)) return;

    if (p.intent === 'no') return undoLast();
    if (p.intent === 'yes') return say('info', 'Boliye, kya likhna hai?', { listen: true });
    if (p.intent === 'unknown' && state.llm) p = await llmParse(text, p);
    route(p);
  }

  function route(p) {
    switch (p.intent) {
      case 'empty':
      case 'unknown': return onUnclear();
      case 'help': showTab('help'); return say('info', 'Madad ki list neeche hai. Koi bhi line boliye.');
      case 'summary': state.fails = 0; return doSummary();
      case 'reminder': state.fails = 0; return doReminder(p);
      case 'balance': state.fails = 0; return resolveCustomer(p, doBalance);
      case 'new_customer': state.fails = 0; return startNewCustomer(p.nameGuess, null, p.transcript);
      case 'payment':
      case 'add_credit':
      case 'add_credit_guess': state.fails = 0; return doEntry(p);
      default: return onUnclear();
    }
  }

  const NEW_COMMANDS = ['add_credit', 'payment', 'balance', 'reminder', 'summary', 'new_customer'];

  // Returns true if the utterance answered the pending question.
  function handlePending(p, text) {
    const pd = state.pending;
    const isYes = p.intent === 'yes';
    const isNo = p.intent === 'no';
    const cancel = (msg) => { state.pending = null; say('info', msg || 'Theek hai, kuch save nahi kiya.', { title: 'Cancel' }); return true; };
    // A complete new command overrides an old question (except when we are only waiting for a number or a name).
    const freshCommand = NEW_COMMANDS.includes(p.intent) && (p.customer || p.all || ['summary', 'new_customer'].includes(p.intent));

    switch (pd.type) {
      case 'confirm_entry':
      case 'reminder_confirm':
        if (isYes) { state.pending = null; pd.onYes(); return true; }
        if (isNo) return cancel(pd.type === 'confirm_entry' ? 'Theek hai, entry nahi joda.' : 'Theek hai, reminder nahi bheja.');
        if (freshCommand) { state.pending = null; return false; }
        say('amber', pd.question, { buttons: yesNoButtons(), listen: true, speak: 'Haan ya nahi boliye. ' + pd.question });
        return true;

      case 'choose': {
        if (isNo) return cancel();
        const c = P.pickCandidate(text, pd.candidates);
        if (c) { state.pending = null; pd.cont(c); return true; }
        if (freshCommand) { state.pending = null; return false; }
        say('amber', pd.question, { buttons: pd.buttons, listen: true });
        return true;
      }

      case 'ask_customer': {
        if (isNo) return cancel();
        if (p.customer) { state.pending = null; pd.cont(p.customer); return true; }
        if (p.ambiguous) { state.pending = null; askChoice(p.candidates, pd.cont); return true; }
        const guess = p.nameGuess || text;
        state.pending = null;
        startNewCustomer(guess, pd.cont, text);
        return true;
      }

      case 'ask_amount':
        if (isNo) return cancel();
        if (p.amount) { state.pending = null; pd.cont(p.amount); return true; }
        if (freshCommand) { state.pending = null; return false; }
        state.fails += 1;
        if (state.fails >= 2) { state.pending = null; state.fails = 0; showManual(pd.prefill); say('red', 'Rakam samajh nahi aayi. Form mein bhar dijiye.'); return true; }
        say('amber', 'Kitne rupaye?', { title: 'Rakam chahiye', listen: true });
        return true;

      case 'new_name':
        if (isNo) return cancel();
        if (isYes) { say('amber', 'Naam boliye', { listen: true }); return true; }
        state.pending = null;
        askCreate(P.displayName(text), text, pd.cont);
        return true;

      case 'new_confirm':
        if (isYes) { state.pending = null; createCustomer(pd.name, pd.rawName, pd.cont); return true; }
        if (isNo) { state.pending = { type: 'new_name', cont: pd.cont }; say('amber', 'Theek hai. Sahi naam boliye.', { listen: true }); return true; }
        if (freshCommand) { state.pending = null; return false; }
        state.pending = null;
        askCreate(P.displayName(text), text, pd.cont); // they said a different name
        return true;

      default:
        state.pending = null;
        return false;
    }
  }

  // ---------- customer resolution ----------
  function resolveCustomer(p, next) {
    if (p.customer) return next(p.customer);
    if (p.ambiguous && p.candidates.length) return askChoice(p.candidates, next);
    if (p.nameGuess) return startNewCustomer(p.nameGuess, next, p.transcript);
    state.pending = { type: 'ask_customer', cont: next };
    const buttons = state.customers.slice(0, 6).map((c) => ({ label: c.name, onClick: () => handleInput(c.name, 1, 'text') }));
    say('amber', 'Kis grahak ke naam?', { title: 'Grahak chahiye', buttons, listen: true });
  }

  function askChoice(candidates, next) {
    const question = candidates.map((c) => c.name).join(' ya ') + '?';
    const buttons = candidates.map((c) => ({ label: c.name, onClick: () => { state.pending = null; next(c); } }));
    state.pending = { type: 'choose', candidates, cont: next, question, buttons };
    say('amber', question, { title: 'Milte julte naam', buttons, listen: true });
  }

  function startNewCustomer(rawName, next, transcript) {
    const name = rawName ? P.displayName(rawName) : '';
    if (!name) {
      state.pending = { type: 'new_name', cont: next };
      return say('amber', 'Naya grahak hai? Naam boliye', { title: 'Naya grahak', listen: true });
    }
    const existing = P.matchCustomer(P.tokenize(name), state.customers);
    if (existing.customer && existing.score >= 0.9 && next) return next(existing.customer);
    askCreate(name, rawName, next);
  }

  function askCreate(name, rawName, next) {
    if (!name) { state.pending = { type: 'new_name', cont: next }; return say('amber', 'Naam boliye', { listen: true }); }
    state.pending = { type: 'new_confirm', name, rawName, cont: next };
    const wrap = document.createElement('div');
    wrap.innerHTML = '<label class="muted" for="newPhone">Phone (optional, WhatsApp reminder ke liye)</label>';
    const phone = document.createElement('input');
    phone.id = 'newPhone'; phone.className = 'phone-input'; phone.type = 'tel'; phone.placeholder = '91XXXXXXXXXX';
    wrap.appendChild(phone);
    say('amber', `Naya grahak hai? ${name}, banayein?`, {
      title: 'Naya grahak', extra: wrap, buttons: yesNoButtons(), listen: true,
      speak: `Naya grahak hai? ${name}. Banayein? Haan boliye, ya sahi naam boliye.`
    });
  }

  async function createCustomer(name, rawName, next) {
    const phoneEl = $('#newPhone');
    const aliases = [rawName, P.nameKey(rawName || '')].filter(Boolean);
    try {
      const c = await api('/api/customers', { method: 'POST', body: { name, phone: phoneEl ? phoneEl.value : '', aliases } });
      await refresh();
      if (next) { speak(`${name} jud gaye.`); return next(c); }
      say('green', `${name} naye grahak jud gaye.`, { title: 'Grahak juda' });
    } catch (err) {
      if (err.status === 409 && err.data && err.data.customer) { if (next) return next(err.data.customer); return say('info', `${name} pehle se hain.`); }
      say('red', 'Grahak save nahi hua. Dobara try kariye.');
    }
  }

  // ---------- flow: add credit / payment ----------
  function doEntry(p) {
    const type = p.intent === 'payment' ? 'payment' : 'credit';
    resolveCustomer(p, (customer) => {
      const proceed = (amount) => decide(customer, type, amount, p);
      if (p.amount) return proceed(p.amount);
      state.pending = { type: 'ask_amount', cont: proceed, prefill: { customerId: customer.id, type, items: p.items } };
      say('amber', 'Kitne rupaye?', { title: 'Rakam chahiye', listen: true });
    });
  }

  function decide(customer, type, amount, p) {
    const c = state.customers.find((x) => x.id === customer.id) || customer;
    const entry = { customerId: c.id, type, amount, items: p.items || '', transcript: p.transcript, confidence: Math.min(p.speechConf || 1, p.confidence || 1), source: state.lastSource };
    const reasons = [];
    if (p.speechConf < SPEECH_CONF_MIN) reasons.push('awaaz saaf nahi thi');
    if (p.confidence < 0.8) reasons.push('pakka nahi samjha');
    if (amount > BIG_AMOUNT) reasons.push('bada amount');
    if (c.avgCredit && amount > 3 * c.avgCredit) reasons.push('is grahak ke liye zyada');
    if (!reasons.length) return saveEntry(entry, c);
    const word = type === 'credit' ? 'udhaar' : 'jama';
    const question = `${c.name}, ${fmt(amount)} ${word}, sahi hai?`;
    state.pending = { type: 'confirm_entry', question, onYes: () => saveEntry(entry, c) };
    const extra = document.createElement('div');
    extra.className = 'muted';
    extra.textContent = `Kyun pooch rahe hain: ${reasons.join(', ')}. Saamaan: ${entry.items || '-'}`;
    say('amber', question, { extra, buttons: yesNoButtons(), listen: true, speak: `${fmt(amount)}, sahi hai?` });
  }

  async function saveEntry(entry, customer) {
    try {
      const res = await api('/api/entries', { method: 'POST', body: entry });
      const saved = { entry: res.entry };
      state.lastSaved = saved;
      state.fails = 0;
      const c = res.customer;
      const msg = entry.type === 'credit'
        ? `${c.name}, ${fmt(entry.amount)} udhaar joda. Kul baaki ${fmt(c.balance)}.`
        : `${c.name} se ${fmt(entry.amount)} mile. Ab baaki ${fmt(c.balance)}.`;
      const fromVoice = state.lastSource === 'voice';
      say('green', msg, {
        buttons: [{ label: 'Undo (galat)', cls: 'btn-undo', onClick: undoLast }],
        // the 5 second undo window starts once the confirmation has been spoken, then we listen for "galat"
        after: () => {
          if (state.lastSaved !== saved) return;
          startCountdown();
          setTimeout(() => {
            if (state.lastSaved === saved) { state.lastSaved = null; if ($('#status').classList.contains('green')) $('#statusActions').innerHTML = ''; }
          }, UNDO_MS);
          if (fromVoice && !state.listening) startListening(true);
        }
      });
      await refresh();
    } catch (err) {
      say('red', `Save nahi hua (${err.message}). Dobara try kariye.`, { speak: 'Save nahi hua. Dobara try kariye.' });
      showManual({ customerId: entry.customerId, type: entry.type, amount: entry.amount, items: entry.items });
    }
  }

  async function undoLast() {
    const ls = state.lastSaved;
    if (!ls) return say('info', 'Abhi undo karne ke liye koi nayi entry nahi hai.');
    state.lastSaved = null;
    try {
      const res = await api(`/api/entries/${ls.entry.id}`, { method: 'DELETE' });
      say('info', `Entry hata di. ${res.customer.name} ka baaki ab ${fmt(res.customer.balance)}.`, { title: 'Undo ho gaya' });
      await refresh();
    } catch (err) {
      say('red', 'Undo nahi hua. Grahak list se check kariye.');
    }
  }

  // ---------- flow: balance ----------
  function doBalance(customer) {
    const c = state.customers.find((x) => x.id === customer.id) || customer;
    let msg = c.balance > 0 ? `${c.name} ka ${fmt(c.balance)} baaki hai.` : `${c.name} ka kuch baaki nahi hai.`;
    if (c.lastPayment) msg += ` Aakhri jama ${dateWords(c.lastPayment.createdAt)}, ${fmt(c.lastPayment.amount)} rupaye.`;
    else msg += ' Abhi tak koi jama nahi.';
    say('info', msg, { title: 'Baaki', buttons: c.balance > 0 ? [{ label: 'Reminder bhejo', onClick: () => doReminder({ customer: c, all: false }) }] : [] });
  }

  function dateWords(iso) {
    const d = new Date(iso);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'aaj';
    const y = new Date(Date.now() - 86400000);
    if (d.toDateString() === y.toDateString()) return 'kal';
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long' }) + ' ko';
  }

  // ---------- flow: WhatsApp reminder ----------
  function reminderText(c) {
    return `Namaste ${c.name}, ${state.shop} mein aapke ${fmt(c.balance)} rupaye baaki hain. Dhanyavaad.\n\nSent via Bolo Khata`;
  }
  const waLink = (c) => `https://wa.me/${c.phone || ''}?text=${encodeURIComponent(reminderText(c))}`;

  function doReminder(p) {
    if (p.all) {
      const targets = state.customers.filter((c) => c.balance > 0);
      if (!targets.length) return say('info', 'Kisi ka kuch baaki nahi hai.');
      return confirmReminder(targets, `${targets.length} grahakon ko reminder. Bhej doon?`);
    }
    resolveCustomer(p, (customer) => {
      const c = state.customers.find((x) => x.id === customer.id) || customer;
      if (c.balance <= 0) return say('info', `${c.name} ka kuch baaki nahi hai. Reminder ki zaroorat nahi.`);
      confirmReminder([c], `${c.name} ko ${fmt(c.balance)} ka reminder. Bhej doon?`);
    });
  }

  function confirmReminder(targets, question) {
    state.pending = { type: 'reminder_confirm', question, onYes: () => sendReminders(targets) };
    const extra = document.createElement('div');
    extra.className = 'muted';
    extra.textContent = 'Message: ' + reminderText(targets[0]).replace(/\n+/g, ' ');
    say('amber', question, { extra, buttons: yesNoButtons(), listen: true, speak: 'Bhej doon?' });
  }

  function sendReminders(targets) {
    // Opening from a voice result may be blocked as a popup, so we always show tap-able buttons too.
    const opened = window.open(waLink(targets[0]), '_blank', 'noopener');
    const buttons = targets.map((c) => ({ label: `WhatsApp: ${c.name} (₹${fmt(c.balance)})`, cls: 'btn-wa', href: waLink(c) }));
    const missing = targets.filter((c) => !c.phone).length;
    const msg = targets.length === 1
      ? (opened ? `${targets[0].name} ke liye WhatsApp khul gaya.` : `${targets[0].name} ka WhatsApp button dabaiye.`)
      : `${targets.length} reminder taiyaar. Har button dabakar bhejiye.`;
    say('green', msg, { title: 'Reminder', buttons, extra: missing ? textNode(`${missing} grahak ka phone nahi hai; WhatsApp mein contact chun lijiye.`) : null });
  }

  const textNode = (t) => { const d = document.createElement('div'); d.className = 'muted'; d.textContent = t; return d; };

  // ---------- flow: daily summary ----------
  async function doSummary() {
    try {
      const s = await api('/api/summary/today');
      const top = s.top.map((t) => `${t.name} ${fmt(t.balance)}`).join(', ');
      const msg = `Aaj ${s.creditCount} udhaar, kul ${fmt(s.creditTotal)} rupaye. ${s.paymentCount} jama, kul ${fmt(s.paymentTotal)} rupaye.`;
      const list = document.createElement('div');
      list.innerHTML = '<strong>Sabse zyada baaki:</strong>';
      const ol = document.createElement('ol');
      s.top.forEach((t) => { const li = document.createElement('li'); li.textContent = `${t.name}: ₹${fmt(t.balance)}`; ol.appendChild(li); });
      list.appendChild(ol);
      say('info', msg, { title: 'Aaj ka hisaab', extra: list, speak: `${msg} Sabse zyada baaki: ${top || 'kisi ka nahi'}.` });
      renderStats(s);
    } catch (err) {
      say('red', 'Hisaab nahi mila. Dobara try kariye.');
    }
  }

  // ---------- optional LLM fallback ----------
  async function llmParse(text, p) {
    try {
      const r = await api('/api/parse', { method: 'POST', body: { text } });
      const out = { ...p, intent: r.intent || 'unknown', amount: Number(r.amount) || null, items: r.items || '', all: Boolean(r.all), confidence: 0.75 };
      if (r.customer) {
        const m = P.matchCustomer(P.tokenize(r.customer), state.customers);
        out.customer = m.customer; out.candidates = m.candidates.map((x) => x.customer); out.ambiguous = Boolean(m.ambiguous);
        if (!m.customer && !m.ambiguous) out.nameGuess = r.customer;
      }
      if (out.intent === 'new_customer') out.nameGuess = r.customer || '';
      return out;
    } catch (err) {
      return p; // key not set or LLM down: rule parser result stands
    }
  }

  // ---------- rendering ----------
  function renderStats(s) {
    $('#statCredit').textContent = '₹' + fmt(s.creditTotal);
    $('#statPaid').textContent = '₹' + fmt(s.paymentTotal);
    $('#statOut').textContent = '₹' + fmt(s.outstanding);
  }

  function entryLi(e, name) {
    const li = document.createElement('li');
    const left = document.createElement('div');
    left.innerHTML = `<div class="who"></div><div class="sub"></div>`;
    left.querySelector('.who').textContent = name || e.customerName;
    left.querySelector('.sub').textContent = `${e.type === 'credit' ? 'Udhaar' : 'Jama'}${e.items ? ' · ' + e.items : ''} · ${new Date(e.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    const amt = document.createElement('span');
    amt.className = `amt ${e.type}`;
    amt.textContent = (e.type === 'credit' ? '+' : '-') + '₹' + fmt(e.amount);
    li.append(left, amt);
    return li;
  }

  function renderRecent(list) {
    const ul = $('#recent');
    ul.innerHTML = '';
    if (!list.length) { ul.innerHTML = '<li class="muted">Abhi koi entry nahi.</li>'; return; }
    list.forEach((e) => ul.appendChild(entryLi(e)));
  }

  function renderCustomers() {
    const ul = $('#customerList');
    ul.innerHTML = '';
    state.customers.forEach((c) => {
      const li = document.createElement('li');
      li.className = 'clickable';
      li.innerHTML = '<button type="button" class="row-btn"><div><div class="who"></div><div class="sub"></div></div><span class="amt"></span></button>';
      li.querySelector('.who').textContent = c.name;
      li.querySelector('.sub').textContent = `${c.entryCount} entries${c.phone ? ' · ' + c.phone : ' · phone nahi'}`;
      li.querySelector('.amt').textContent = '₹' + fmt(c.balance);
      li.querySelector('.amt').classList.add(c.balance > 0 ? 'credit' : 'payment');
      li.firstChild.addEventListener('click', () => showCustomer(c.id));
      ul.appendChild(li);
    });
  }

  async function showCustomer(id) {
    const c = await api(`/api/customers/${id}`);
    const box = $('#customerDetail');
    box.classList.remove('hidden');
    box.innerHTML = '';
    const h = document.createElement('h3');
    h.textContent = `${c.name}: ₹${fmt(c.balance)} baaki`;
    const actions = document.createElement('div');
    actions.className = 'actions';
    const rem = document.createElement('button');
    rem.className = 'ghost'; rem.textContent = 'Reminder bhejo';
    rem.onclick = () => { window.scrollTo({ top: 0, behavior: scrollMode() }); doReminder({ customer: c, all: false }); };
    const ph = document.createElement('button');
    ph.className = 'ghost'; ph.textContent = c.phone ? `Phone: ${c.phone}` : 'Phone jodo';
    ph.onclick = async () => {
      const v = window.prompt('WhatsApp number (91 ke saath)', c.phone || '');
      if (v !== null) { await api(`/api/customers/${id}`, { method: 'PATCH', body: { phone: v } }); await refresh(); showCustomer(id); }
    };
    actions.append(rem, ph);
    const ul = document.createElement('ul');
    ul.className = 'list';
    c.entries.forEach((e) => {
      const li = entryLi(e, e.type === 'credit' ? 'Udhaar' : 'Jama');
      const t = document.createElement('div');
      t.className = 'transcript';
      t.textContent = `Suna tha: “${e.transcript || '-'}”`;
      li.firstChild.appendChild(t);
      ul.appendChild(li);
    });
    box.append(h, actions, ul);
    box.scrollIntoView({ behavior: scrollMode(), block: 'nearest' });
  }

  function renderManualOptions() {
    const sel = $('#mCustomer');
    const keep = sel.value;
    sel.innerHTML = '';
    state.customers.forEach((c) => { const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; sel.appendChild(o); });
    if (keep) sel.value = keep;
  }

  const EXAMPLES = [
    ['1. Udhaar jodo', 'Sharma ji, do kilo atta aur tel, 240 udhaar'],
    ['1. Udhaar (Hindi)', 'शर्मा जी दो किलो आटा 240 उधार'],
    ['2. Undo (5 second mein)', 'galat'],
    ['3. Jama / payment', 'Sharma ji ne 500 diye'],
    ['4. Baaki poochho', 'Sharma ji ka kitna baaki hai?'],
    ['5. Naya grahak', 'Pappu ji 100 udhaar'],
    ['5. Naya grahak (seedha)', 'naya grahak Pappu'],
    ['6. WhatsApp reminder', 'Sharma ji ko reminder bhejo'],
    ['6. Sabko reminder', 'sabko reminder bhejo'],
    ['7. Aaj ka hisaab', 'Aaj ka hisaab'],
    ['Milte julte naam', 'Sharmi ji 100 udhaar'],
    ['Bada amount (confirm)', 'Gupta ji 2000 udhaar'],
    ['Rakam missing', 'Ramesh ji ka udhaar, atta aur cheeni'],
    ['Number words', 'Ramesh dedh sau udhaar'],
    ['English', 'Gupta ji paid five hundred']
  ];

  function renderExamples() {
    const ul = $('#examples');
    EXAMPLES.forEach(([flow, phrase]) => {
      const li = document.createElement('li');
      li.innerHTML = '<button type="button" class="row-btn"><span class="flow"></span><span class="phrase"></span></button>';
      li.querySelector('.flow').textContent = flow;
      li.querySelector('.phrase').textContent = phrase;
      li.firstChild.addEventListener('click', () => { $('#textInput').value = phrase; window.scrollTo({ top: 0, behavior: scrollMode() }); handleInput(phrase, 1, 'text'); });
      ul.appendChild(li);
    });
  }

  function showTab(name) {
    if (!document.getElementById(`tab-${name}`)) name = 'home'; // unknown hash from the URL
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === name);
      t.setAttribute('aria-selected', String(t.dataset.tab === name));
    });
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${name}`));
    history.replaceState(null, '', name === 'home' ? location.pathname : `#${name}`);
  }

  // ---------- wiring ----------
  function wire() {
    $('#micBtn').addEventListener('click', () => (state.listening ? stopListening() : startListening(false)));
    $('#textForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#textInput').value.trim();
      if (!v) return;
      $('#textInput').value = '';
      handleInput(v, 1, 'text');
    });
    document.querySelectorAll('.lang-btn').forEach((b) => b.addEventListener('click', () => {
      state.lang = b.dataset.lang;
      document.querySelectorAll('.lang-btn').forEach((x) => { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      setStatus('idle', state.lang === 'hi-IN' ? 'Hindi mein suna jayega (hi-IN).' : 'English mein suna jayega (en-IN).', { title: 'Bhasha' });
    }));
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
    $('#manualToggle').addEventListener('click', () => showManual());
    $('#mClose').addEventListener('click', () => $('#manualForm').classList.add('hidden'));
    $('#manualForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const customer = state.customers.find((c) => c.id === $('#mCustomer').value);
      const amount = Number($('#mAmount').value);
      if (!customer || !(amount > 0)) return setStatus('red', 'Grahak aur rakam bhariye.');
      state.lastSource = 'text';
      const type = $('#mType').value;
      await saveEntry({ customerId: customer.id, type, amount, items: $('#mItems').value, transcript: `[manual] ${type} ${amount}`, confidence: 1, source: 'manual' }, customer);
      $('#mAmount').value = ''; $('#mItems').value = '';
    });
  }

  async function init() {
    wire();
    renderExamples();
    if (location.hash) showTab(location.hash.slice(1));
    if (!SR) $('#micHint').textContent = 'Mic ke liye Chrome chahiye. Neeche type kariye.';
    try {
      const h = await api('/api/health');
      state.llm = h.llm;
      state.demo = Boolean(h.demo);
      $('#demoNote').classList.toggle('hidden', !h.demo);
      state.shop = h.shop || state.shop;
      $('#shopName').textContent = state.shop;
      $('#aiStatus').textContent = h.llm ? 'AI fallback: on (rule parser pehle, AI sirf mushkil vaakyon ke liye)' : 'AI fallback: key not set. Rule parser se sab core flows chalte hain.';
      await refresh();
    } catch (err) {
      setStatus('red', 'Server se connect nahi hua. Page reload kariye.');
    }
  }

  init();
})();

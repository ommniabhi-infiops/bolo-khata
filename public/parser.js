// Bolo Khata rule-based Hinglish + Devanagari intent parser.
// Works in the browser (window.BoloParser) and in Node (module.exports) for testing.
(function (root) {
  'use strict';

  // ---------- normalisation ----------
  const DEV_DIGITS = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
  const isDev = (s) => /[ऀ-ॿ]/.test(s);

  function normalize(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/़/g, '') // drop nukta so ज़ == ज and ढ़ == ढ
      .normalize('NFC')
      .replace(/ँ/g, 'ं') // chandrabindu -> anusvara (पाँच == पांच)
      .replace(/[०-९]/g, (d) => DEV_DIGITS[d])
      .replace(/(\d),(?=\d)/g, '$1') // 1,860 -> 1860
      .replace(/(\d)\.\d\d(?!\d)/g, '$1') // 240.50 -> 240 (drop paise; otherwise "." splits it into 240 and 50)
      .replace(/₹\s*/g, ' ')
      .toLowerCase()
      .replace(/[^a-z0-9ऀ-ॿ\s]/g, ' ')
      .replace(/[।॥]/g, ' ') // danda
      .replace(/(\d)([a-zऀ-ॿ])/g, '$1 $2') // 240rs -> 240 rs
      .replace(/([a-zऀ-ॿ])(\d)/g, '$1 $2')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Simple Devanagari -> Latin transliteration, good enough for name matching.
  const CONS = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
    'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
    'प': 'p', 'फ': 'f', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v',
    'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h' };
  const VOWELS = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri' };
  const MATRAS = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri' };
  const VIRAMA = '्';

  function transliterate(word) {
    let out = '';
    const chars = [...word];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const next = chars[i + 1];
      if (CONS[ch]) {
        out += CONS[ch];
        if (next === VIRAMA) { i++; continue; }
        if (next && MATRAS[next]) { out += MATRAS[next]; i++; continue; }
        // inherent 'a': keep it unless this is the last consonant (schwa deletion)
        const restHasLetter = chars.slice(i + 1).some((c) => CONS[c] || VOWELS[c]);
        if (restHasLetter) out += 'a';
      } else if (VOWELS[ch]) out += VOWELS[ch];
      else if (MATRAS[ch]) out += MATRAS[ch];
      else if (ch === 'ं') out += 'n';
      else if (ch === 'ः') out += 'h';
      else if (/[a-z0-9]/.test(ch)) out += ch;
    }
    return out;
  }

  // Canonical Latin "skeleton" so spelling variants compare equal: udhaar == udhar, atta == ata.
  function canon(word) {
    return word.toLowerCase()
      .replace(/aa+/g, 'a').replace(/ee+|ii+/g, 'i').replace(/oo+|uu+/g, 'u')
      .replace(/w/g, 'v').replace(/ph/g, 'f').replace(/z/g, 'j').replace(/q/g, 'k')
      .replace(/([bcdfghjklmnpqrstvxyz])\1+/g, '$1');
  }

  function toLatin(word) {
    return canon(isDev(word) ? transliterate(word) : word);
  }

  function tokenize(text) {
    const norm = normalize(text);
    if (!norm) return [];
    return norm.split(' ').map((raw) => ({ raw, lat: toLatin(raw) }));
  }

  // ---------- vocabulary (Latin entries are canonical skeletons, Devanagari raw) ----------
  const W = (list) => new Set(list.flatMap((w) => (isDev(w) ? [w] : [canon(w)])));
  const KW = {
    credit: W(['udhaar', 'udhar', 'udaar', 'udhari', 'credit', 'likho', 'likh', 'likhdo', 'khata', 'khate', 'उधार', 'उधारी', 'लिखो', 'लिख', 'खाते', 'खाता']),
    payment: W(['diye', 'diya', 'die', 'dia', 'jama', 'paid', 'pay', 'payment', 'mile', 'mila', 'chukaye', 'chukaya', 'lautaye', 'wapas', 'received',
      'दिए', 'दिये', 'दिया', 'जमा', 'मिले', 'मिला', 'चुकाए', 'चुकाये', 'वापस', 'पेमेंट']),
    amountAfter: W(['udhaar', 'udhar', 'udaar', 'diye', 'diya', 'die', 'jama', 'rupaye', 'rupay', 'rupee', 'rupees', 'rupaiye', 'rs', 'rupya', 'paid', 'mile', 'likho', 'likh',
      'उधार', 'दिए', 'दिये', 'दिया', 'जमा', 'रुपये', 'रुपए', 'रूपये', 'रुपया', 'मिले']),
    balance: W(['kitna', 'kitne', 'kitni', 'balance', 'baaki', 'baki', 'bakaya', 'bachha', 'hisaab', 'कितना', 'कितने', 'कितनी', 'बाकी', 'बाक़ी', 'बकाया', 'बैलेंस']),
    reminder: W(['reminder', 'remind', 'yaad', 'whatsapp', 'message', 'msg', 'रिमाइंडर', 'याद', 'व्हाट्सएप', 'मैसेज']),
    all: W(['sabko', 'sab', 'sabhi', 'sabhiko', 'all', 'everyone', 'sare', 'saare', 'सबको', 'सब', 'सभी', 'सारे']),
    summary: W(['hisaab', 'hisab', 'summary', 'report', 'हिसाब', 'रिपोर्ट']),
    today: W(['aaj', 'today', 'din', 'आज']),
    yes: W(['haan', 'han', 'ha', 'haa', 'hanji', 'haanji', 'yes', 'yeah', 'ok', 'okay', 'theek', 'thik', 'sahi', 'bilkul', 'karo', 'bhejo', 'confirm', 'हाँ', 'हां', 'हा', 'ठीक', 'सही', 'बिल्कुल', 'भेजो']),
    no: W(['nahi', 'nahin', 'nai', 'na', 'no', 'galat', 'cancel', 'undo', 'mat', 'wrong', 'hatao', 'नहीं', 'नही', 'ना', 'गलत', 'मत', 'हटाओ']),
    newCustomer: W(['naya', 'nayi', 'new', 'नया', 'नई', 'नयी']),
    customerWord: W(['grahak', 'customer', 'ग्राहक', 'कस्टमर']),
    help: W(['help', 'madad', 'मदद']),
    units: W(['kilo', 'kg', 'kilogram', 'gram', 'litre', 'liter', 'packet', 'packets', 'dozen', 'darjan', 'pav', 'bottle', 'piece', 'pcs',
      'किलो', 'ग्राम', 'लीटर', 'पैकेट', 'दर्जन', 'पाव', 'बोतल']),
    markers: W(['ji', 'jee', 'ne', 'ko', 'ka', 'ki', 'ke', 'se', 'bhai', 'bhaiya', 'sahab', 'saab', 'जी', 'ने', 'को', 'का', 'की', 'के', 'से', 'भाई', 'भैया', 'साहब']),
    filler: W(['hai', 'hain', 'kiye', 'kiya', 'kie', 'किए', 'किये', 'किया', 'bhi', 'abhi', 'mein', 'me', 'kar', 'do', 'dena', 'de', 'kya', 'please', 'to', 'toh', 'the', 'है', 'हैं', 'में', 'कर', 'दो', 'क्या'])
  };
  const inSet = (tok, set) => set.has(tok.raw) || set.has(tok.lat);
  const hasAny = (tokens, set) => tokens.some((t) => inSet(t, set));

  // ---------- numbers ----------
  const NUM = {};
  const addNums = (value, words) => words.forEach((w) => { NUM[w] = value; });
  addNums(1, ['ek', 'one', 'एक']); addNums(2, ['do', 'two', 'दो']); addNums(3, ['teen', 'three', 'तीन']);
  addNums(4, ['char', 'chaar', 'four', 'चार']); addNums(5, ['paanch', 'panch', 'five', 'पांच']); addNums(6, ['chhe', 'chah', 'chhah', 'six', 'छह', 'छः']);
  addNums(7, ['saat', 'seven', 'सात']); addNums(8, ['aath', 'eight', 'आठ']); addNums(9, ['nau', 'nine', 'नौ']);
  addNums(10, ['das', 'dus', 'ten', 'दस']); addNums(11, ['gyarah', 'eleven', 'ग्यारह']); addNums(12, ['barah', 'baarah', 'twelve', 'बारह']);
  addNums(13, ['thirteen', 'तेरह']); addNums(14, ['fourteen', 'चौदह']); addNums(15, ['pandrah', 'fifteen', 'पंद्रह']);
  addNums(16, ['sixteen', 'सोलह']); addNums(17, ['seventeen', 'सत्रह']); addNums(18, ['eighteen', 'अठारह']); addNums(19, ['nineteen', 'उन्नीस']);
  addNums(20, ['bees', 'twenty', 'बीस']); addNums(25, ['pachees', 'pachchees', 'पच्चीस']); addNums(30, ['tees', 'thirty', 'तीस']);
  addNums(40, ['chalis', 'chaalis', 'chaalees', 'forty', 'चालीस']); addNums(50, ['pachaas', 'pachas', 'fifty', 'पचास']);
  addNums(60, ['saath', 'sixty', 'साठ']); addNums(70, ['sattar', 'seventy', 'सत्तर']); addNums(80, ['assi', 'eighty', 'अस्सी']); addNums(90, ['nabbe', 'ninety', 'नब्बे']);
  addNums(100, ['sau', 'so', 'hundred', 'सौ']); addNums(1000, ['hazaar', 'hazar', 'hajar', 'thousand', 'हजार']); addNums(100000, ['lakh', 'lac', 'लाख']);
  const FRACTION = { dedh: 1.5, 'डेढ': 1.5, dhai: 2.5, 'ढाई': 2.5, sava: 1.25, 'सवा': 1.25 };

  const numValue = (raw) => (/^\d+$/.test(raw) ? Number(raw) : FRACTION[raw] !== undefined ? FRACTION[raw] : NUM[raw]);
  const isNumTok = (tok) => numValue(tok.raw) !== undefined;

  // Groups consecutive number tokens: "do sau chaalis" -> 240, "two forty" -> 240, "dedh sau" -> 150.
  function extractNumbers(tokens) {
    const out = [];
    let i = 0;
    while (i < tokens.length) {
      if (!isNumTok(tokens[i])) { i++; continue; }
      // "so" only counts as 100 after another number word ("paanch so")
      if (tokens[i].raw === 'so') { i++; continue; }
      const start = i;
      let total = 0, cur = 0, lastDigit = false;
      while (i < tokens.length && isNumTok(tokens[i])) {
        const raw = tokens[i].raw;
        const v = numValue(raw);
        const digit = /^\d+$/.test(raw);
        if (v === 100) cur = (cur || 1) * 100;
        else if (v === 1000 || v === 100000) { total += (cur || 1) * v; cur = 0; }
        else if (FRACTION[raw] !== undefined) { if (cur || total) break; cur = v; }
        else if (cur === 0) cur = v;
        else if (digit || lastDigit) break;
        else if (cur < 10 && v >= 10 && v < 100) cur = cur * 100 + v; // "two forty"
        else if (cur % 100 === 0 && v < 100) cur += v; // "do sau chaalis"
        else if (cur >= 20 && cur < 100 && cur % 10 === 0 && v < 10) cur += v; // "twenty five"
        else break;
        lastDigit = digit;
        i++;
      }
      out.push({ value: Math.round(total + cur), start, end: i - 1 });
    }
    return out;
  }

  function findAmount(tokens, numbers) {
    const usable = numbers.filter((n) => {
      const after = tokens[n.end + 1];
      return n.value > 0 && !(after && inSet(after, KW.units)); // "do kilo" is a quantity, not money
    });
    for (const n of usable) {
      const after = tokens[n.end + 1];
      if (after && inSet(after, KW.amountAfter) && !inSet(after, KW.markers)) return { ...n, source: 'keyword' };
      const before = tokens[n.start - 1];
      if (before && (before.raw === 'rs' || before.raw === 'rupees')) return { ...n, source: 'keyword' };
    }
    if (!usable.length) return null;
    return { ...usable[usable.length - 1], source: 'last' };
  }

  // ---------- customer matching ----------
  function levenshtein(a, b) {
    if (a === b) return 0;
    const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let diag = prev[0];
      prev[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = prev[j];
        prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
        diag = tmp;
      }
    }
    return prev[b.length];
  }
  const similarity = (a, b) => (!a || !b ? 0 : 1 - levenshtein(a, b) / Math.max(a.length, b.length));

  function nameKey(name) {
    return normalize(name).split(' ').filter((w) => !KW.markers.has(w) && !KW.markers.has(toLatin(w)))
      .map((w) => toLatin(w).replace(/ji$/, '')).filter(Boolean).join(' ');
  }

  function candidateTokens(tokens, skip) {
    return tokens.map((t, idx) => ({ ...t, idx, lat: t.lat.length > 4 ? t.lat.replace(/ji$/, '') : t.lat }))
      .filter((t) => !skip.has(t.idx) && t.lat.length >= 3 && !isNumTok(t) && !inSet(t, KW.markers));
  }

  function scoreCustomers(tokens, customers, skip) {
    const cands = candidateTokens(tokens, skip || new Set());
    const scored = customers.map((c) => {
      const keys = [...new Set([c.name, ...(c.aliases || [])].map(nameKey).filter(Boolean))];
      let best = { score: 0, idx: [] };
      for (const key of keys) {
        const parts = key.split(' ');
        for (let i = 0; i < cands.length; i++) {
          const window = cands.slice(i, i + parts.length);
          if (window.length < parts.length) continue;
          const s = similarity(window.map((t) => t.lat).join(' '), key);
          if (s > best.score) best = { score: s, idx: window.map((t) => t.idx) };
        }
      }
      return { customer: c, score: Math.round(best.score * 100) / 100, idx: best.idx };
    });
    return scored.sort((a, b) => b.score - a.score);
  }

  const MATCH_MIN = 0.7;
  const AMBIGUOUS_GAP = 0.12;

  function matchCustomer(tokens, customers, skip) {
    const scored = scoreCustomers(tokens, customers, skip);
    const top = scored[0];
    if (!top || top.score < MATCH_MIN) return { customer: null, score: top ? top.score : 0, candidates: [], idx: [] };
    const close = scored.filter((s) => s.score >= MATCH_MIN && top.score - s.score < AMBIGUOUS_GAP);
    if (close.length > 1) return { customer: null, score: top.score, candidates: close.slice(0, 3), ambiguous: true, idx: top.idx };
    return { customer: top.customer, score: top.score, candidates: [], idx: top.idx };
  }

  // Guess the spoken name when nobody matches: words before "ji/ne/ko/ka".
  function guessName(tokens, used) {
    const isWordy = (t, i) => !used.has(i) && !isNumTok(t) && !inSet(t, KW.markers) && !inSet(t, KW.filler) &&
      !Object.keys(KW).some((k) => k !== 'markers' && k !== 'filler' && inSet(t, KW[k]));
    const markerIdx = tokens.findIndex((t) => inSet(t, KW.markers));
    const words = [];
    const end = markerIdx > 0 ? markerIdx : Math.min(tokens.length, 1);
    for (let i = 0; i < end; i++) if (isWordy(tokens[i], i)) words.push(tokens[i].raw);
    return words.slice(-2).join(' ');
  }

  // ---------- intent ----------
  function parse(text, customers) {
    customers = customers || [];
    const transcript = String(text || '');
    const tokens = tokenize(transcript);
    const result = { transcript, tokens: tokens.map((t) => t.raw), intent: 'unknown', customer: null, candidates: [], ambiguous: false,
      nameGuess: '', amount: null, amountSource: null, items: '', all: false, confidence: 0 };
    if (!tokens.length) { result.intent = 'empty'; return result; }

    const numbers = extractNumbers(tokens);
    const amount = findAmount(tokens, numbers);
    const has = (set) => hasAny(tokens, set);
    const short = tokens.length <= 3;

    // yes / no answers (also "galat" for undo)
    if (!amount && short && has(KW.no)) { result.intent = 'no'; result.confidence = 1; return result; }
    if (!amount && short && has(KW.yes) && !has(KW.reminder)) { result.intent = 'yes'; result.confidence = 1; return result; }
    if (!amount && tokens.some((t) => t.lat === 'galat' || t.raw === 'गलत' || t.lat === 'undo')) { result.intent = 'no'; result.confidence = 1; return result; }

    if (has(KW.help) && short) result.intent = 'help';
    else if (has(KW.newCustomer) && (has(KW.customerWord) || tokens.length <= 3)) result.intent = 'new_customer';
    else if (has(KW.reminder)) result.intent = 'reminder';
    else if (has(KW.summary) && (has(KW.today) || short)) result.intent = 'summary';
    else if (!amount && has(KW.balance)) result.intent = 'balance';
    else if (has(KW.payment)) result.intent = 'payment';
    else if (has(KW.credit)) result.intent = 'add_credit';
    else if (amount) result.intent = 'add_credit_guess'; // amount but no keyword: treat as credit, confirm first
    else if (has(KW.summary)) result.intent = 'summary';

    result.all = result.intent === 'reminder' && has(KW.all);
    if (amount) { result.amount = amount.value; result.amountSource = amount.source; }

    // customer
    const used = new Set();
    if (amount) for (let i = amount.start; i <= amount.end; i++) used.add(i);
    tokens.forEach((t, i) => { if (Object.keys(KW).some((k) => !['markers', 'filler', 'units'].includes(k) && inSet(t, KW[k]))) used.add(i); });
    if (result.intent === 'new_customer') {
      result.nameGuess = tokens.filter((t, i) => !used.has(i) && !inSet(t, KW.markers) && !inSet(t, KW.filler) && !isNumTok(t))
        .map((t) => t.raw).join(' ');
      result.confidence = result.nameGuess ? 1 : 0.5;
      return result;
    }
    if (!result.all && !['summary', 'help'].includes(result.intent)) {
      const m = matchCustomer(tokens, customers, used);
      result.customer = m.customer;
      result.customerScore = m.score;
      result.candidates = m.candidates.map((c) => c.customer);
      result.ambiguous = Boolean(m.ambiguous);
      m.idx.forEach((i) => used.add(i));
      if (!m.customer && !m.ambiguous) result.nameGuess = guessName(tokens, used);
      // a known name with no other intent ("Sharma ji, atta tel") is a credit with the amount missing
      if (result.intent === 'unknown' && (m.customer || m.ambiguous)) result.intent = 'add_credit';
    }

    // items: whatever is left that is not name, amount, keyword or filler
    result.items = tokens.filter((t, i) => !used.has(i) && !inSet(t, KW.markers) && !(inSet(t, KW.filler) && !isNumTok(t)) && !inSet(t, KW.all))
      .map((t) => t.raw).join(' ').trim();
    if (result.nameGuess) result.items = result.items.replace(new RegExp('^' + result.nameGuess.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*'), '');

    // confidence: how sure the rules are (separate from speech confidence)
    let conf = 1;
    if (result.intent === 'add_credit_guess') conf = Math.min(conf, 0.7);
    if (amount && amount.source === 'last') conf = Math.min(conf, 0.75); // a guessed amount is always read back first
    if (result.customer) conf = Math.min(conf, result.customerScore);
    if (result.intent === 'unknown') conf = 0;
    result.confidence = Math.round(conf * 100) / 100;
    return result;
  }

  // Match a reply like "Sharmila ji" or "pehla" against a short list of candidates.
  function pickCandidate(text, candidates) {
    const tokens = tokenize(text);
    if (tokens.some((t) => ['pehla', 'pehle', 'first', 'पहला', 'पहले'].includes(t.raw))) return candidates[0] || null;
    if (tokens.some((t) => ['dusra', 'doosra', 'dusre', 'second', 'दूसरा', 'दूसरे'].includes(t.raw))) return candidates[1] || null;
    const scored = scoreCustomers(tokens, candidates);
    if (scored[0] && scored[0].score >= 0.75 && (!scored[1] || scored[0].score > scored[1].score)) return scored[0].customer;
    return null;
  }

  // Display name for a new customer spoken in Devanagari: "पप्पू" -> "Pappu"
  function displayName(spoken) {
    const words = normalize(spoken).split(' ').filter((w) => w && !KW.markers.has(w) && !KW.markers.has(toLatin(w)));
    const latin = words.map((w) => (isDev(w) ? transliterate(w) : w)).map((w) => w.replace(/aa$/, 'a').replace(/oo$/, 'u'));
    const name = latin.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return name;
  }

  const api = { normalize, transliterate, canon, toLatin, tokenize, extractNumbers, findAmount, levenshtein, similarity,
    matchCustomer, parse, pickCandidate, displayName, nameKey, isDev };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BoloParser = api;
})(typeof window !== 'undefined' ? window : this);

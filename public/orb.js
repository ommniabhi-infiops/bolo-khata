// The particle ring around the mic. Idle: slow breathing orbit. Listening: waves with the voice level.
// Speaking (the app talking back): a calm green shimmer. Everything stays in the browser; no audio is sent anywhere.
(function () {
  'use strict';
  const canvas = document.getElementById('orb');
  if (!canvas || !canvas.getContext) { window.BoloOrb = { listen() {}, speaking() {}, bump() {} }; return; }
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const COLORS = { idle: [246, 224, 22], listen: [255, 96, 80], speak: [110, 224, 150] };
  const parts = Array.from({ length: 220 }, () => ({
    a: Math.random() * Math.PI * 2, r: Math.random(), s: (0.05 + Math.random() * 0.15) * (Math.random() < 0.5 ? -1 : 1),
    ph: Math.random() * 6.28, k: 0.4 + Math.random() * 0.8, o: 0.35 + Math.random() * 0.65, z: 0.8 + Math.random() * 1.6
  }));
  let mode = 'idle', level = 0, bumpUntil = 0, rgb = COLORS.idle.slice();
  let w = 0, h = 0, dpr = 1, analyser = null, stream = null, audio = null, buf = null, raf = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (reduced.matches) draw(0);
  }

  function targetLevel(t) {
    if (mode === 'listen') {
      if (analyser) {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        return Math.min(1, Math.sqrt(sum / buf.length) * 6);
      }
      return 0.2 + (performance.now() < bumpUntil ? 0.5 : 0) + 0.1 * Math.sin(t * 7); // no level meter: react to words arriving
    }
    if (mode === 'speak') return 0.3 + 0.2 * Math.abs(Math.sin(t * 6) * Math.sin(t * 2.3));
    return 0;
  }

  function draw(t) {
    const cx = w / 2, cy = h / 2;
    const inner = 76, outer = Math.max(inner + 20, Math.min(w, h) / 2 - 10);
    level += (targetLevel(t) - level) * 0.18;
    const goal = COLORS[mode];
    for (let i = 0; i < 3; i++) rgb[i] += (goal[i] - rgb[i]) * 0.08;
    const col = `${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0}`;
    const breathe = 1 + 0.035 * Math.sin(t * 2.2); // the throb
    ctx.clearRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(cx, cy, inner * 0.8, cx, cy, outer);
    glow.addColorStop(0, `rgba(${col},${0.16 + level * 0.3})`);
    glow.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // two thin arcs turning opposite ways
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = `rgba(${col},${0.35 + level * 0.4})`;
    for (const [rr, dir, len] of [[inner + 6, 1, 1.9], [outer * 0.94, -0.6, 2.6]]) {
      const base = t * 0.6 * dir;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(cx, cy, rr * breathe + level * 10, base + k * 2.094, base + k * 2.094 + len * 0.5);
        ctx.stroke();
      }
    }

    ctx.fillStyle = `rgb(${col})`;
    for (const p of parts) {
      const a = p.a + t * p.s * (1 + level * 3);
      const wave = Math.sin(a * 3 + t * 1.3 + p.ph) * 0.6 + Math.sin(a * 5 - t * 2.4) * 0.4;
      const r = (inner + 14 + p.r * (outer - inner - 14) + wave * (5 + level * 34) * p.k) * breathe;
      ctx.globalAlpha = p.o * (0.55 + level * 0.45);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, p.z * (1 + level * 0.6), 0, 6.283);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function loop(now) {
    draw(now / 1000);
    raf = requestAnimationFrame(loop);
  }
  function start() {
    cancelAnimationFrame(raf);
    if (reduced.matches) draw(0); else raf = requestAnimationFrame(loop);
  }

  function setMode(m) {
    mode = m;
    if (reduced.matches) { rgb = COLORS[m].slice(); level = 0; draw(0); }
  }

  // A level meter needs its own mic stream next to speech recognition. Android Chrome can starve recognition
  // when two streams share the mic, so there the ring reacts to recognised words instead.
  async function openMeter() {
    if (analyser || /Android/i.test(navigator.userAgent) || !navigator.mediaDevices || !window.AudioContext) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (mode !== 'listen') { closeMeter(); return; }
      audio = new AudioContext();
      analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      buf = new Uint8Array(analyser.fftSize);
      audio.createMediaStreamSource(stream).connect(analyser);
    } catch (e) { closeMeter(); }
  }
  function closeMeter() {
    if (stream) stream.getTracks().forEach((tr) => tr.stop());
    if (audio) audio.close().catch(() => {});
    stream = audio = analyser = null;
  }

  window.BoloOrb = {
    listen(on) { setMode(on ? 'listen' : 'idle'); if (on) openMeter(); else closeMeter(); },
    speaking(on) { if (mode !== 'listen') setMode(on ? 'speak' : 'idle'); },
    bump() { bumpUntil = performance.now() + 350; }
  };

  new ResizeObserver(resize).observe(canvas);
  reduced.addEventListener('change', start);
  resize();
  start();
})();

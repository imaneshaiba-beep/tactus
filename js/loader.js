/* =========================================================================
   Résonance — écran de chargement (même fichier dans Tactus et Auditus)
   Un compteur 000 → 100 aux chiffres qui défilent, et une corde qui se tend
   en vibrant à mesure que la page se charge (polices + ressources).
   À 100 : dernier pincement, puis le rideau remonte et l'accueil apparaît.
   Le clavier est bloqué tant que le chargement n'est pas fini.
   ========================================================================= */
(function () {
  'use strict';
  const body = document.body;
  const el = document.querySelector('.loader');
  const finishNow = () => { body.classList.add('is-loaded'); body.classList.remove('is-loading'); };
  if (!el) { finishNow(); return; }

  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const countEl = el.querySelector('.loader-count');
  const statusEl = el.querySelector('.loader-status');
  const path = el.querySelector('.loader-string path');
  const pegB = el.querySelector('.loader-string .peg-b');
  const W = 240, Y = 12;                     // la corde : 240 × 24 dans son SVG
  const MIN = REDUCED ? 300 : 2100;          // durée minimale : le temps de voir la corde se tendre
  const MAX = 7000;                          // garde-fou : on n'attend jamais plus longtemps

  let ready = false, p = 0, amp = 0, done = false, alive = true;
  const t0 = performance.now();
  const fonts = (document.fonts && document.fonts.ready) || Promise.resolve();
  const loaded = document.readyState === 'complete' ? Promise.resolve() : new Promise((r) => addEventListener('load', r, { once: true }));
  Promise.all([fonts, loaded]).then(() => { ready = true; });

  const block = (e) => { if (body.classList.contains('is-loading')) { e.stopImmediatePropagation(); e.preventDefault(); } };
  addEventListener('keydown', block, true);

  const DIGITS = '0123456789';
  function show(n) {
    const s = String(n).padStart(3, '0');
    // le dernier chiffre « défile » tant que le compteur avance
    const out = (!REDUCED && p < 1 && Math.random() < 0.45) ? s.slice(0, 2) + DIGITS[(Math.random() * 10) | 0] : s;
    if (countEl.textContent !== out) countEl.textContent = out;
  }

  function drawString(len, t) {
    const a = amp * Math.sin(t * 42) * (len / W);          // vibration amortie, plus ample quand la corde est longue
    path.setAttribute('d', `M0 ${Y} Q${(len / 2).toFixed(1)} ${(Y + a * 2).toFixed(2)} ${len.toFixed(1)} ${Y}`);
    pegB.setAttribute('cx', len.toFixed(1));
  }

  let last = t0;
  function tick(now) {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const elapsed = now - t0;
    if (elapsed > MAX) ready = true;
    const timeP = Math.min(1, elapsed / MIN);
    const target = ready ? timeP : Math.min(0.9, timeP * 0.9);
    const prev = p;
    p += (target - p) * Math.min(1, dt * 7);
    if (target >= 1 && p > 0.996) p = 1;
    amp = Math.min(6, Math.max(amp * Math.exp(-dt * 3.2), (p - prev) * 140));   // chaque avancée pince la corde
    show(Math.round(p * 100));
    drawString(W * p, now / 1000);
    if (p >= 1 && !done) finish();
    requestAnimationFrame(tick);
  }

  function finish() {
    done = true;
    countEl.textContent = '100';
    statusEl.textContent = 'Prêt';
    amp = 7;                                   // le dernier pincement
    el.classList.add('is-done');
    setTimeout(() => {
      finishNow();                             // le rideau remonte ; l'accueil commence ses animations
      removeEventListener('keydown', block, true);
      setTimeout(() => { alive = false; el.remove(); }, 1300);
    }, REDUCED ? 60 : 700);
  }

  requestAnimationFrame(tick);
})();

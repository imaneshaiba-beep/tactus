/* =========================================================================
   Résonance — scène
   Canvas 2D : cordes qui vibrent (modes propres), pluie de gouttes physiques,
   éclaboussures, oscilloscope. Typo géante réactive au spectre. Sobre : noir et blanc.
   Voix : détection de hauteur → résonance par sympathie + cordes tendues par la voix.
   Main (MediaPipe) : pincer pouce + index dans l'air trace une corde, les doigts la grattent.
   ========================================================================= */
(function () {
  'use strict';

  const SE = window.SoundEngine;
  const HANDS = window.Hands;
  const handBtn = document.querySelector('.hand-btn'), handLabel = document.querySelector('.hand-label');
  const canvas = document.querySelector('canvas.stage');
  const g = canvas.getContext('2d');
  const root = document.documentElement;
  const body = document.body;
  const $ = (s) => document.querySelector(s);
  const statusEl = $('.status');
  const scaleName = $('.scale-nav .name');
  const scaleCount = $('.scale-nav .count');
  const rainLabel = $('.rain-label');
  const recTime = $('.rec-time');
  const ghostEl = $('.ghost');
  const cursorEl = $('.cursor');
  const cNote = $('.c-note');
  const nowLabel = $('.now-label'), nowNote = $('.now-note'), nowMeta = $('.now-meta');

  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const INK = '#f2f2f0';          // traits clairs sur fond noir : lisible en projection, sur un grand mur
  const DISPLAY = '"Inter Tight", "Inter", system-ui, sans-serif';   // grands chiffres, titres
  const MONO = '"IBM Plex Mono", ui-monospace, monospace';          // notes et mesures, comme sur un instrument

  /* ---------- réglages ---------- */
  const SETTINGS = {
    maxStrings: 24,
    minLength: 28,          // px : en dessous, c'est un « tap » (pincement), pas une corde
    tapRadius: 24,          // px : distance max pour pincer une corde au toucher
    crossSpeed: 2.2,        // px/ms : vitesse de geste = pincement à pleine force
    rainIntervals: [0.36, 0.72, 0.72, 1.08, 1.44],   // s : rythme de la pluie (multiples d'une pulsation)
    restitution: 0.64,      // rebond des gouttes sur les cordes
    voice: {
      minClarity: 0.84,     // confiance YIN minimale (0..1)
      minRms: 0.01,         // volume minimal de la voix
      holdToSpawn: 0.75,    // s : tenir une note → elle tend une nouvelle corde
      spawnCooldown: 1.6,
      sympathyEvery: 0.3,   // s : une corde excitée par la voix au plus toutes les 0,3 s
    },
    // gestes de la main : la détection (seuils de pincement, pointage) se règle dans js/hands.js → SETTINGS
    hand: {
      grace: 0.08,          // s : main perdue / pincement qui clignote (hands.js confirme déjà le relâchement)
      minSpeed: 0.2,        // px/ms : en dessous, un doigt qui tremble sur une corde ne la rejoue pas
      pointMinSpeed: 0.12,  // px/ms : idem pour l'index pointé (plus sensible : c'est fait pour jouer)
      cool: 0.16,           // s : délai mini entre deux notes d'une même corde jouée à la main
      minLine: 70,          // px : corde droite (pincement) plus courte → ignorée (pincement accidentel)
      follow: 26,           // poursuite des points de la main (1/s) : plus haut = plus réactif, plus bas = plus doux
      releaseBack: 0.15,    // s : au relâchement, on fixe la corde là où était la pince juste avant
      arcDist: 170,         // px : deux pinces plus proches que ça → arc électrique entre elles
      // barre à deux mains
      pairWindow: 0.2,      // s : un pincement seul reste muet ce temps (au cas où l'autre main arrive)
      pairMaxDrag: Infinity, // px : la 2e main qui pince transforme le segment de la 1re en barre tant qu'il
                            //      fait moins que ça (Infinity = toujours ; ex. 150 pour garder deux segments séparés)
      bridgeRelease: 0.15,  // s : les DEUX pinces doivent être ouvertes ensemble ce temps pour fixer la barre
      afterCommit: 0.4,     // s : après une fixation, la main doit s'ouvrir avant de pouvoir retracer
      shakeSpeed: 900,      // px/s : vitesse mini d'un aller-retour qui compte comme secousse
      shakeFlips: 3,        // demi-tours …
      shakeWindow: 0.7,     // s : … dans ce délai → la barre se fixe
      shakeBack: 0.3,       // s : la barre est fixée là où elle était avant la secousse
    },
  };

  /* ---------- musique ---------- */
  const NOTE_NAMES = ['Do', 'Do♯', 'Ré', 'Ré♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
  const SCALES = [
    { name: 'Pentatonique', steps: [0, 2, 4, 7, 9] },
    { name: 'Lydien', steps: [0, 2, 4, 6, 7, 9, 11] },
    { name: 'Hirajoshi', steps: [0, 2, 3, 7, 8] },
    { name: 'Hijaz', steps: [0, 1, 4, 5, 7, 8, 10] },
    { name: 'Dorien', steps: [0, 2, 3, 5, 7, 9, 10] },
  ];
  const ROOT = 2;                    // tonique : Ré
  const MIDI_MIN = 38, MIDI_MAX = 86;
  let scaleIndex = 0;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  // convention franco-belge : le do central (MIDI 60) s'appelle Do3
  const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 2);
  const easeOut = (k) => 1 - Math.pow(1 - k, 3);
  const fmtHz = (f) => f.toFixed(2).replace('.', ',') + ' Hz';
  const pad = (n) => String(n).padStart(2, '0');

  function quantize(m) {
    const steps = SCALES[scaleIndex].steps;
    let best = Math.round(m), bd = Infinity;
    const base = Math.floor(m / 12) * 12;
    for (let o = -12; o <= 12; o += 12) {
      for (const s of steps) {
        const c = base + o + ROOT + s;
        if (c < MIDI_MIN || c > MIDI_MAX) continue;
        const d = Math.abs(c - m);
        if (d < bd) { bd = d; best = c; }
      }
    }
    return best;
  }
  // comme une vraie corde : fréquence ∝ 1 / longueur
  function lengthToMidi(len) {
    const l = Math.max(len / MIN, 0.02);
    const f = (220 * 0.42) / l;
    return quantize(clamp(69 + 12 * Math.log2(f / 440), MIDI_MIN, MIDI_MAX));
  }
  const midiToLength = (m) => ((220 * 0.42) / mtof(m)) * MIN;

  /* ---------- état ---------- */
  let W = 0, H = 0, MIN = 1, DPR = 1, ghostSize = 200;
  let time = 0, last = performance.now(), frameN = 0;
  let started = false;
  const strings = [];
  const drops = [];
  const ripples = [];
  const sparks = [];
  let nextId = 1;
  let rainOn = false, rainTimer = 0;
  let level = 0, glitch = 0;
  let hovered = null;
  let draft = null;           // corde en cours de tracé (aperçu)
  const voice = { on: false, active: false };   // micro retiré : toujours éteint
  // par main (identité stable « h1 », « h2 »…) : dernière position, tracé en cours, points lissés
  const hand = { on: false, prev: {}, drafts: {}, bridge: null, lock: {}, cool: {}, sm: {}, view: [], debug: false };
  function resize() {
    W = innerWidth; H = innerHeight; MIN = Math.min(W, H);
    DPR = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    ghostSize = parseFloat(getComputedStyle(ghostEl).fontSize) || 200;
  }
  addEventListener('resize', resize);
  resize();

  function status(msg) { statusEl.textContent = msg; }

  /* ---------- typo géante découpée en lettres ---------- */
  const letters = [];
  ghostEl.querySelectorAll('.line').forEach((line) => {
    const text = line.textContent;
    line.textContent = '';
    for (const ch of text) {
      const s = document.createElement('span');
      s.className = 'ch';
      s.textContent = ch === ' ' ? ' ' : ch;
      s.style.setProperty('--i', letters.length);
      line.appendChild(s);
      letters.push({ el: s, v: 0, hz: 0, space: ch === ' ' });
    }
  });
  // chaque lettre écoute une bande, du grave (à gauche) à l'aigu (à droite), en échelle log
  letters.forEach((L, i) => { L.hz = 110 * Math.pow(4200 / 110, i / (letters.length - 1)); });

  function updateLetters() {
    const f = SE.freq();
    if (!f) return;
    const bh = SE.binHz();
    letters.forEach((L, i) => {
      if (L.space) return;
      const b = Math.round(L.hz / bh);
      let v = (f[b - 1] + f[b] * 2 + f[b + 1]) / (4 * 255);
      v = clamp((v - 0.36) / 0.46, 0, 1);
      L.v += (v - L.v) * (v > L.v ? 0.55 : 0.07);
      if (L.v < 0.004 && L.el.dataset.on !== '1') return;
      const y = -L.v * ghostSize * 0.2;
      L.el.style.translate = `0 ${y.toFixed(1)}px`;
      if (L.v > 0.01) {
        L.el.style.color = `rgb(242 242 240 / ${(0.05 + L.v * 0.3).toFixed(3)})`;
        L.el.dataset.on = '1';
      } else { L.el.style.color = ''; L.el.style.translate = ''; L.el.dataset.on = ''; }
    });
    // glitch RVB sur les coups forts
    glitch *= 0.88;
    if (glitch > 0.03 && !REDUCED) {
      const dx = glitch * (5 + Math.random() * 5);
      const dy = (Math.random() - 0.5) * glitch * 3;
      ghostEl.style.textShadow = `${dx.toFixed(1)}px ${dy.toFixed(1)}px rgba(242,242,240,${(0.12 * glitch).toFixed(2)}), ${(-dx).toFixed(1)}px ${(-dy).toFixed(1)}px rgba(242,242,240,${(0.08 * glitch).toFixed(2)})`;
    } else if (ghostEl.style.textShadow) ghostEl.style.textShadow = '';
  }

  /* ---------- affichage « note en cours » ---------- */
  let nowLast = '', nowT = 0;
  function showNow(label, note, meta) {
    nowLabel.textContent = label;
    nowMeta.textContent = meta;
    if (note === nowLast) return;
    const quick = time - nowT < 0.3;      // notes rapprochées (glissando, voix) : on change sans rejouer l'anim
    nowLast = note; nowT = time;
    nowNote.textContent = note;
    if (nowNote.animate && !REDUCED && !quick) {
      nowNote.animate(
        [{ opacity: 0, transform: 'translateY(35%)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }],
        { duration: 520, easing: 'cubic-bezier(.16,1,.3,1)' }
      );
    }
  }

  /* ---------- cordes ---------- */
  // Une corde = une polyligne : 2 points (corde droite) ou un trait libre dessiné à la main.
  // Coordonnées stockées en 0..1 pour survivre au redimensionnement ; la note, elle, ne bouge pas.
  // geom() la rééchantillonne en S points régulièrement espacés le long de la courbe (u = 0..1),
  // avec la normale locale en chaque point : vibration, pluie, grattage marchent pour toutes les formes.
  function arcLength(P) {
    let L = 0;
    for (let i = 1; i < P.length; i++) L += Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y);
    return L;
  }
  function resample(P, n) {
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y));
    const L = cum[cum.length - 1] || 1;
    const out = [];
    let k = 0;
    for (let i = 0; i <= n; i++) {
      const s = (i / n) * L;
      while (k < P.length - 2 && cum[k + 1] < s) k++;
      const seg = cum[k + 1] - cum[k] || 1;
      const f = clamp((s - cum[k]) / seg, 0, 1);
      out.push({ x: P[k].x + (P[k + 1].x - P[k].x) * f, y: P[k].y + (P[k + 1].y - P[k].y) * f, u: i / n });
    }
    return out;
  }
  function geom(st) {
    if (st._g && st._gW === W && st._gH === H) return st._g;
    const P = st.pts.map(([x, y]) => ({ x: x * W, y: y * H }));
    const L = arcLength(P) || 1;
    const n = P.length === 2 ? 56 : clamp(Math.round(L / 8), 56, 160);
    const S = resample(P, n);
    for (let i = 0; i <= n; i++) {   // normale locale (tangente lissée sur les voisins)
      const a = S[Math.max(0, i - 1)], b = S[Math.min(n, i + 1)];
      const tl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      S[i].nx = -(b.y - a.y) / tl; S[i].ny = (b.x - a.x) / tl;
    }
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of S) { box[0] = Math.min(box[0], p.x); box[1] = Math.min(box[1], p.y); box[2] = Math.max(box[2], p.x); box[3] = Math.max(box[3], p.y); }
    // graduations « règle » le long de la corde (statiques : calculées une fois)
    const ticks = new Path2D(), nt = clamp(Math.round(L / 24), 6, 48);
    for (let i = 1; i < nt; i++) {
      const p = S[Math.round((i / nt) * n)], tl = i % 4 === 0 ? 9 : 4.5;
      ticks.moveTo(p.x + p.nx * 3, p.y + p.ny * 3); ticks.lineTo(p.x + p.nx * (3 + tl), p.y + p.ny * (3 + tl));
    }
    st._g = { S, L, n, box, ticks }; st._gW = W; st._gH = H;
    return st._g;
  }
  // point à la position u (0..1) le long de la corde, avec sa normale
  function pointAt(st, u) {
    const { S, n } = geom(st);
    const f = clamp(u, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)), k = f - i;
    const a = S[i], b = S[i + 1];
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, nx: a.nx, ny: a.ny };
  }
  const lenPx = (st) => geom(st).L;
  const liveStrings = () => strings.filter((s) => !s.dying && s.grow >= 1);

  function tune(st) {
    st.freq = mtof(st.midi);
    const n = clamp((st.midi - MIDI_MIN) / (MIDI_MAX - MIDI_MIN), 0, 1);
    st.fv = 2.4 + n * 6;              // vibration visible (ralentie, sinon invisible à 60 i/s)
    st.tau = 0.5 + (1 - n) * 0.95;    // les graves vibrent plus longtemps
  }

  function addString(x1, y1, x2, y2, opts) {
    return addCurve([{ x: x1, y: y1 }, { x: x2, y: y2 }], opts);
  }

  // corde courbe : la note dépend de la longueur du trait (comme une vraie corde, plus long = plus grave)
  function addCurve(points, opts) {
    opts = opts || {};
    const st = {
      id: nextId++,
      pts: points.map((p) => [p.x / W, p.y / H]),
      curved: points.length > 2,
      midi: lengthToMidi(arcLength(points)),
      amp: 0, vel: 0, t0: -99, pos: 0.5, norm: 1, cool: -99, symT: -99,
      labelT: time, hue: Math.random() * 360,
      grow: opts.growAt != null ? 0 : 1, growAt: opts.growAt, dying: null,
    };
    tune(st);
    strings.push(st);
    if (strings.filter((s) => !s.dying).length > SETTINGS.maxStrings) removeString(strings.find((s) => !s.dying));
    return st;
  }

  function removeString(st) {
    if (!st || st.dying) return;
    st.dying = time;
    SE.mute(st.id);
    const m = pointAt(st, 0.5);
    SE.snap((m.x / W) * 2 - 1);
    ripple(m.x, m.y, 0.5, st.hue);
  }

  function pluck(st, u, vel, x, y) {
    if (!st || st.dying || st.grow < 1) return;
    if (time - st.cool < 0.055) return;
    st.cool = time;
    st.pos = clamp(u, 0.04, 0.96);
    st.vel = vel;
    st.amp = Math.min(MIN * 0.055, lenPx(st) * 0.13) * (0.35 + vel * 0.65) * (REDUCED ? 0.4 : 1);
    st.t0 = time;
    st.labelT = time;
    let n2 = 0;
    for (let n = 1; n <= 3; n++) n2 += Math.pow(Math.sin(n * Math.PI * st.pos), 2) / (n * n);
    st.norm = n2 || 1;
    SE.pluck(st.id, st.freq, { vel, pos: st.pos, pan: (x / W) * 2 - 1 });
    ripple(x, y, vel, st.hue);
    if (vel > 0.78) glitch = Math.max(glitch, vel);
    if (!voice.active) {
      const idx = strings.filter((s) => !s.dying).indexOf(st) + 1;
      showNow('Dernière note', noteName(st.midi), `${fmtHz(st.freq)} · corde ${pad(idx)}`);
    }
  }

  // forme de la corde : somme des 3 premiers modes propres, pondérés par le point de pincement
  function shape(st, u, t) {
    let y = 0;
    for (let n = 1; n <= 3; n++) {
      y += (Math.sin(n * Math.PI * st.pos) * Math.sin(n * Math.PI * u) * Math.cos(2 * Math.PI * n * st.fv * t)) / (n * n);
    }
    return y / st.norm;
  }

  function strum(dir) {
    const live = liveStrings().sort((a, b) => (a.freq - b.freq) * (dir || 1));
    live.forEach((st, i) => setTimeout(() => {
      const m = pointAt(st, 0.5);
      pluck(st, 0.5, 0.55, m.x, m.y);
    }, i * 60));
  }

  /* ---------- ondes et éclaboussures ---------- */
  function ripple(x, y, v, hue) {
    ripples.push({ x, y, t: time, v, hue });
    if (ripples.length > 70) ripples.shift();
  }
  function splash(x, y, dirx, diry, v, hue) {
    if (REDUCED) return;
    const n = 4 + Math.round(v * 7);
    const base = Math.atan2(diry, dirx);
    for (let i = 0; i < n; i++) {
      const a = base + (Math.random() - 0.5) * 1.9;
      const sp = (90 + Math.random() * 260) * (0.4 + v);
      sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: time, life: 0.3 + Math.random() * 0.4, hue: hue + Math.random() * 90 });
    }
    if (sparks.length > 220) sparks.splice(0, sparks.length - 220);
  }

  /* ---------- pluie ---------- */
  function spawnDrop() {
    // 7 fois sur 10, la goutte tombe au-dessus d'une corde : plus de musique, moins de hasard
    const live = liveStrings();
    let x = W * (0.1 + Math.random() * 0.8);
    if (live.length && Math.random() < 0.7) {
      x = pointAt(live[(Math.random() * live.length) | 0], 0.1 + Math.random() * 0.8).x;
    }
    drops.push({ x, y: -14, px: x, py: -14, vx: (Math.random() - 0.5) * 24, vy: 0, r: 2.6 + Math.random() * 1.4, born: time, hits: 0, last: 0, lastT: -9, trail: [] });
  }

  // la goutte contre chaque petit segment de la corde (droite ou courbe)
  function collide(d, st) {
    const { S, n, box } = geom(st);
    const m = d.r + 30;
    if (d.x < box[0] - m || d.x > box[2] + m || d.y < box[1] - m || d.y > box[3] + m) return;
    for (let k = 0; k < n; k++) if (collideSeg(d, st, S[k], S[k + 1])) return;
  }

  function collideSeg(d, st, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const L = Math.hypot(dx, dy) || 1;
    const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    const d0 = (d.px - a.x) * nx + (d.py - a.y) * ny;
    const d1 = (d.x - a.x) * nx + (d.y - a.y) * ny;
    const t = ((d.x - a.x) * ux + (d.y - a.y) * uy) / L;
    if (t < 0 || t > 1) return false;
    if ((d0 > 0) === (d1 > 0) && Math.abs(d1) >= d.r) return false;
    if (d.last === st.id && time - d.lastT < 0.08) return true;
    const along = a.u + (b.u - a.u) * t;
    const side = d0 >= 0 ? 1 : -1;
    const vn = d.vx * nx + d.vy * ny;
    if (vn * side >= 0) return true;                 // elle s'éloigne déjà
    const impact = Math.abs(vn);
    if (impact < H * 0.07 || d.hits > 9) return true; // plus d'énergie : elle traverse
    d.vx -= (1 + SETTINGS.restitution) * vn * nx;
    d.vy -= (1 + SETTINGS.restitution) * vn * ny;
    const push = side * (d.r + 0.5) - d1;
    d.x += nx * push; d.y += ny * push;
    d.last = st.id; d.lastT = time; d.hits++;
    const v = clamp(impact / (H * 1.1), 0.15, 1);
    pluck(st, along, v, d.x, d.y);
    splash(d.x, d.y, nx * side, ny * side, v, st.hue + time * 70);
    return true;
  }

  function updateDrops(dt) {
    if (rainOn && !document.hidden) {
      rainTimer -= dt;
      if (rainTimer <= 0) {
        spawnDrop();
        const iv = SETTINGS.rainIntervals;
        rainTimer = iv[(Math.random() * iv.length) | 0];
      }
    }
    const G = H * 1.35;
    const live = liveStrings();
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i];
      d.px = d.x; d.py = d.y;
      d.vy += G * dt;
      d.x += d.vx * dt; d.y += d.vy * dt;
      for (const st of live) collide(d, st);
      d.trail.push(d.x, d.y);
      if (d.trail.length > 14) d.trail.splice(0, 2);
      if (d.y > H + 40 || d.x < -60 || d.x > W + 60 || time - d.born > 16) drops.splice(i, 1);
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      if (time - s.t > s.life) { sparks.splice(i, 1); continue; }
      s.vy += G * 0.6 * dt; s.vx *= 0.985;
      s.x += s.vx * dt; s.y += s.vy * dt;
    }
  }

  /* ---------- voix : retirée (micro et voix enlevés) ; ancienne version dans archive/stage-avec-voix.js ---------- */

  /* ---------- main : jouer dans l'air (MediaPipe) ----------
     La détection (hands.js) donne pour chaque main un état déjà fiabilisé :
       idle · pointing · pinching · dragging · released
     Ici, la machine d'état GLOBALE décide de ce que fait chaque pincement :

     1. Une main pince seule → un segment lié à cette main (« vecteur »).
        Il reste « en attente » pendant pairWindow (aucun son) : si l'autre main pince
        dans ce délai, c'est une barre à deux mains, pas deux segments.
        Relâché → le segment est fixé (pincement bref sans bouger = pincer la corde proche).
     2. Les deux mains pincent en même temps (peu importe laquelle a commencé, peu importe
        les autres doigts) → UNE barre tendue entre les deux pinces.
        Elle reste modifiable tant qu'une pince la tient. Une pince relâchée : son bout se fige
        (re-pincer près de lui le reprend). Les DEUX relâchées → la barre est fixée.
        Secouer la barre la fixe aussi (là où elle était juste avant la secousse).
     3. Index pointé seul → lecture uniquement : le bout de l'index joue les cordes,
        aucune création possible (hands.js bloque le pincement pendant et juste après).
     4. Main ouverte → les doigts grattent.

     Fluidité : MediaPipe détecte ~30 fois/s, l'écran se redessine 60 à 120 fois/s.
     On lisse donc les points à CHAQUE image (poursuite exponentielle, indépendante du
     nombre d'images par seconde). Au relâchement, on garde la position d'un instant avant
     (les doigts qui s'ouvrent faisaient dériver le bout de la corde). */
  const TIP_IDX = [4, 8, 12, 16, 20];
  const anyDraft = () => !!draft || !!hand.bridge || Object.keys(hand.drafts).length > 0;

  function viewHands(dt) {
    const k = 1 - Math.exp(-dt * SETTINGS.hand.follow);
    const out = [], seen = {};
    for (const h of HANDS.hands) {
      seen[h.key] = true;
      let v = hand.sm[h.key];
      if (!v) v = hand.sm[h.key] = h.points.map((p) => ({ x: p.x, y: p.y }));
      else for (let i = 0; i < 21; i++) { v[i].x += (h.points[i].x - v[i].x) * k; v[i].y += (h.points[i].y - v[i].y) * k; }
      out.push({
        key: h.key, points: v, pinching: h.pinching,
        state: h.state || (h.pinching ? 'pinching' : 'idle'),
        pointing: !!h.pointing, pose: h.pose, pinchRatio: h.pinchRatio, fingers: h.fingers,
        tips: TIP_IDX.map((i) => v[i]),
        pinchPoint: { x: (v[4].x + v[8].x) / 2, y: (v[4].y + v[8].y) / 2 },
      });
    }
    for (const key of Object.keys(hand.sm)) if (!seen[key]) delete hand.sm[key];
    return out;
  }

  // historique court des positions : au relâchement on revient un instant en arrière
  function remember(hist, x, y) {
    hist.push({ t: time, x, y });
    while (hist.length > 2 && time - hist[0].t > 1) hist.shift();
  }
  function before(hist, t, fx, fy) {
    for (let i = hist.length - 1; i >= 0; i--) if (hist[i].t <= t) return hist[i];
    return hist[0] || { x: fx, y: fy };
  }

  /* secousse : allers-retours rapides (vitesse > shakeSpeed, demi-tour > 120°),
     shakeFlips demi-tours dans shakeWindow → secousse */
  const newShake = () => ({ px: null, py: 0, pt: 0, ux: 0, uy: 0, flips: [] });
  function shakeStep(sh, x, y) {
    const S = SETTINGS.hand;
    if (sh.px == null) { sh.px = x; sh.py = y; sh.pt = time; return false; }
    const dt = time - sh.pt;
    if (dt < 0.03) return false;   // vitesse mesurée sur ≥ 30 ms : moins de bruit
    const vx = (x - sh.px) / dt, vy = (y - sh.py) / dt;
    sh.px = x; sh.py = y; sh.pt = time;
    while (sh.flips.length && time - sh.flips[0] > S.shakeWindow) sh.flips.shift();
    const sp = Math.hypot(vx, vy);
    if (sp < S.shakeSpeed) return false;
    const ux = vx / sp, uy = vy / sp;
    if ((sh.ux || sh.uy) && ux * sh.ux + uy * sh.uy < -0.5) sh.flips.push(time);
    sh.ux = ux; sh.uy = uy;
    return sh.flips.length >= S.shakeFlips;
  }

  function commitString(x0, y0, x1, y1, two) {
    const st = addString(x0, y0, x1, y1);
    pluck(st, 0.5, 0.7, (x0 + x1) / 2, (y0 + y1) / 2);
    const count = strings.filter((s) => !s.dying).length;
    status(`${noteName(st.midi)} · corde ${count} / ${SETTINGS.maxStrings}${two ? ' · à deux mains' : ''}`);
    return st;
  }

  /* ---------- 1. segment à une main ---------- */
  function finishHandDraft(key, cancel) {
    const d = hand.drafts[key];
    if (!d) return;
    delete hand.drafts[key];
    if (!anyDraft()) SE.previewOff();
    if (cancel) return;
    const e = before(d.hist, (d.rel != null ? d.rel : time) - SETTINGS.hand.releaseBack, d.x, d.y);
    const len = Math.hypot(e.x - d.x0, e.y - d.y0);
    if (len >= SETTINGS.hand.minLine) commitString(d.x0, d.y0, e.x, e.y, false);
    else if (len < SETTINGS.minLength) {   // pincement bref, sans bouger : on pince la corde la plus proche
      const n = nearest(d.x0, d.y0, SETTINGS.tapRadius * 1.5);
      if (n) pluck(n.st, n.u, 0.6, d.x0, d.y0);
    }
  }

  /* ---------- 2. barre à deux mains ----------
     La barre POSSÈDE ses deux mains jusqu'à sa fixation : tant qu'elle existe, aucune de ces
     mains ne peut créer un segment à une main (c'était la source des « barres à une main »).
     - main pincée → son bout suit la pince
     - pince qui décroche (même une fraction de seconde) → son bout attend, figé ; dès qu'elle
       re-pince (n'importe où), il la suit de nouveau
     - main perdue par la caméra → l'autre main visible non liée reprend ce bout
     - fixation : les DEUX pinces relâchées en même temps depuis bridgeRelease, ou secousse */
  const ownedByBridge = (key) => !!hand.bridge && hand.bridge.ends.some((e) => e.key === key);

  function startBridge(A, B) {
    finishHandDraft(A.key, true); finishHandDraft(B.key, true);   // les segments en cours deviennent UNE barre
    const end = (h) => ({ key: h.key, x: h.pinchPoint.x, y: h.pinchPoint.y, rel: null, frozen: false, hist: [], sh: newShake() });
    hand.bridge = { ends: [end(A), end(B)], midi: null, t0: time };
    status('Barre à deux mains : écarte-les. Relâche les deux pinces (ou secoue) pour la fixer.');
  }

  function finishBridge(at) {
    const b = hand.bridge;
    if (!b) return;
    hand.bridge = null;
    if (!anyDraft()) SE.previewOff();
    const S = SETTINGS.hand;
    const pts = b.ends.map((e) => {
      hand.cool[e.key] = time + S.afterCommit;   // les doigts qui s'ouvrent ne relancent pas un segment
      if (e.rel == null) {                        // encore pincée (fixée par secousse) : doit s'ouvrir avant de retracer
        hand.lock[e.key] = true;
        return before(e.hist, at != null ? at : time - S.releaseBack, e.x, e.y);
      }
      return before(e.hist, e.rel - S.releaseBack, e.x, e.y);
    });
    const [A, B] = pts;
    if (Math.hypot(B.x - A.x, B.y - A.y) >= S.minLine) commitString(A.x, A.y, B.x, B.y, true);
  }

  function updateBridge(view, byKey) {
    const S = SETTINGS.hand;
    const b = hand.bridge;
    let shakeAt = null;
    for (const e of b.ends) {
      const other = b.ends.find((o) => o !== e);
      let h = byKey[e.key];
      if (!h) {
        // main perdue (la caméra lui a donné une nouvelle identité) : on rattache la main visible libre
        const cand = view.filter((v) => v.key !== other.key && !hand.drafts[v.key] && !hand.lock[v.key])
          .sort((u, v) => Math.hypot(u.pinchPoint.x - e.x, u.pinchPoint.y - e.y) - Math.hypot(v.pinchPoint.x - e.x, v.pinchPoint.y - e.y))[0]
          || view.find((v) => v.key !== other.key && hand.drafts[v.key] && v.pinching);
        if (cand) { finishHandDraft(cand.key, true); e.key = cand.key; h = cand; }
      }
      if (h && h.pinching) {
        e.x = h.pinchPoint.x; e.y = h.pinchPoint.y; e.rel = null; e.frozen = false;
        remember(e.hist, e.x, e.y);
        if (shakeStep(e.sh, e.x, e.y)) shakeAt = Math.min(shakeAt == null ? Infinity : shakeAt, e.sh.flips[0]);
      } else {
        if (e.rel == null) { e.rel = time; e.sh = newShake(); }
        if (!e.frozen && time - e.rel > S.grace) {   // affiché là où était la pince juste avant de s'ouvrir
          const p = before(e.hist, e.rel - S.releaseBack, e.x, e.y);
          e.x = p.x; e.y = p.y; e.frozen = true;
          if (other.rel == null) status('Une pince relâchée : relâche l\'autre pour fixer la barre (ou re-pince).');
        }
      }
    }
    if (shakeAt != null) { finishBridge(shakeAt - S.shakeBack); return; }
    // les DEUX pinces relâchées, ensemble, depuis bridgeRelease → fixée
    if (b.ends.every((e) => e.rel != null && time - e.rel > S.bridgeRelease)) { finishBridge(); return; }
    const [A, B] = b.ends;
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    b.midi = len >= SETTINGS.minLength ? lengthToMidi(len) : null;
    if (b.midi) SE.preview(mtof(b.midi), ((A.x + B.x) / W) - 1);
  }

  // les DEUX mains pincent en même temps → UNE barre (les segments en cours sont abandonnés)
  function tryPair(byKey) {
    const S = SETTINGS.hand;
    const live = Object.keys(hand.drafts).filter((k) => byKey[k] && byKey[k].pinching).map((k) => ({ key: k, d: hand.drafts[k], h: byKey[k] }));
    if (live.length < 2) return;
    live.sort((a, b) => b.d.t0 - a.d.t0);   // le plus récent d'abord
    const B = live[0];
    for (const A of live.slice(1)) {
      const gap = B.d.t0 - A.d.t0;
      const short = Math.hypot(A.d.x - A.d.x0, A.d.y - A.d.y0) <= S.pairMaxDrag;
      if (gap <= S.pairWindow || short) { startBridge(A.h, B.h); return; }
    }
  }

  /* ---------- boucle : une étape par image ---------- */
  function updateHands(view) {
    const S = SETTINGS.hand;
    const now = performance.now();
    const byKey = {};
    for (const h of view) byKey[h.key] = h;
    // une main verrouillée se libère quand elle s'ouvre (ou disparaît)
    for (const key of Object.keys(hand.lock)) if (!byKey[key] || !byKey[key].pinching) delete hand.lock[key];
    for (const key of Object.keys(hand.cool)) if (time >= hand.cool[key]) delete hand.cool[key];

    if (hand.bridge) updateBridge(view, byKey);

    for (const h of view) {
      const key = h.key;
      const prev = hand.prev[key];
      const d = hand.drafts[key];
      // juste après une fixation : un pincement qui traîne doit d'abord s'ouvrir
      if (hand.cool[key] && h.pinching && !d) hand.lock[key] = true;
      if (ownedByBridge(key) || hand.lock[key] || (hand.cool[key] && !d)) {
        // occupée par la barre, ou doit d'abord s'ouvrir : ni segment, ni grattage
      } else if (h.pinching) {
        const p = h.pinchPoint;
        const dd = d || (hand.drafts[key] = { x0: p.x, y0: p.y, x: p.x, y: p.y, midi: null, rel: null, hist: [], t0: time, pending: true });
        dd.x = p.x; dd.y = p.y; dd.rel = null;
        remember(dd.hist, p.x, p.y);
        if (dd.pending && time - dd.t0 >= S.pairWindow) dd.pending = false;
        const len = Math.hypot(dd.x - dd.x0, dd.y - dd.y0);
        dd.midi = len >= SETTINGS.minLength ? lengthToMidi(len) : null;
        if (dd.midi && !dd.pending) SE.preview(mtof(dd.midi), (dd.x / W) * 2 - 1);
      } else if (d) {
        // relâché (hands.js l'a déjà confirmé) : court délai pour une main qui clignote
        if (d.rel == null) d.rel = time;
        if (time - d.rel > S.grace) { finishHandDraft(key); hand.cool[key] = time + S.afterCommit; }
      } else if (prev && !prev.busy) {
        if (h.pointing) {
          // index pointé : lecture seule, seul le bout de l'index joue
          sweep(prev.tips[1], h.tips[1], now - prev.t, { minSpeed: S.pointMinSpeed, cool: S.cool });
        } else if (h.state === 'idle') {
          // main ouverte : les doigts grattent les cordes
          for (let i = 1; i < 5; i++) sweep(prev.tips[i], h.tips[i], now - prev.t, S);
        }
      }
      const busy = h.pinching || !!hand.drafts[key] || ownedByBridge(key) || !!hand.lock[key];
      hand.prev[key] = { tips: h.tips.map((t) => ({ x: t.x, y: t.y })), pinch: { x: h.pinchPoint.x, y: h.pinchPoint.y }, t: now, busy };
    }

    if (!hand.bridge) tryPair(byKey);

    // main sortie du cadre : même délai de grâce qu'un relâchement, puis on termine son segment
    for (const key of Object.keys(hand.drafts)) {
      if (byKey[key]) continue;
      const d = hand.drafts[key];
      if (d.rel == null) d.rel = time;
      if (time - d.rel > S.grace) finishHandDraft(key);
    }
    for (const key of Object.keys(hand.prev)) if (!byKey[key]) delete hand.prev[key];
  }

  async function setHand(on) {
    if (on) {
      if (!HANDS) return;
      SE.init();
      handLabel.textContent = 'Caméra…';
      try {
        await HANDS.start((msg) => status(msg));
      } catch (err) {
        handLabel.textContent = 'Main';
        status(err && err.name === 'NotAllowedError'
          ? 'Caméra refusée : autorise-la dans la barre d\'adresse.'
          : err && err.message === 'camera-unavailable'
            ? 'Ce navigateur bloque la caméra : ouvre la page dans Safari ou Chrome.'   // navigateur intégré (Instagram, QR code…)
            : 'Caméra ou modèle indisponible (connexion internet nécessaire).');
        return;
      }
      hand.on = true;
      body.classList.add('hand-on');
      handBtn.setAttribute('aria-pressed', 'true');
      handLabel.textContent = 'Main · on';
      status('Pince, étire, relâche : une corde. Pince des deux mains : une corde entre elles.');
    } else {
      if (HANDS) HANDS.stop();
      for (const key of Object.keys(hand.drafts)) delete hand.drafts[key];
      hand.bridge = null; hand.lock = {}; hand.cool = {}; hand.sm = {}; hand.view = [];
      if (!anyDraft()) SE.previewOff();
      hand.on = false; hand.prev = {};
      body.classList.remove('hand-on');
      handBtn.setAttribute('aria-pressed', 'false');
      handLabel.textContent = 'Main';
      status('Caméra coupée.');
    }
  }
  if (!HANDS) handBtn.hidden = true;
  handBtn.addEventListener('click', () => setHand(!hand.on));

  /* ---------- dessin ---------- */
  // reflet : un blanc qui respire le long du trait (plus de couleurs : sobre, lisible en projection)
  function sheen(x1, y1, x2, y2, phase) {
    const gr = g.createLinearGradient(x1, y1, x2, y2);
    const k = (Math.sin(phase) + 1) / 2;
    gr.addColorStop(0, 'rgba(242,242,240,.55)');
    gr.addColorStop(clamp(k, 0.05, 0.95), 'rgba(255,255,255,1)');
    gr.addColorStop(1, 'rgba(242,242,240,.55)');
    return gr;
  }

  function drawScope(w, amp, alpha, width, hue) {
    const step = Math.max(1, Math.floor(w.length / Math.min(W, 900)));
    g.beginPath();
    for (let i = 0, k = 0; i < w.length; i += step, k++) {
      const x = (i / (w.length - 1)) * W;
      const y = H / 2 + w[i] * amp;
      k ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.lineWidth = width;
    g.globalAlpha = alpha;
    g.strokeStyle = INK;
    g.stroke();
    g.globalAlpha = 1;
  }

  function drawWave() {
    const w = SE.wave();
    if (!w) return;
    let s = 0;
    for (let i = 0; i < w.length; i += 4) s += w[i] * w[i];
    level += (Math.min(1, Math.sqrt(s / (w.length / 4)) * 5) - level) * 0.15;
    root.style.setProperty('--lvl', level.toFixed(3));
    drawScope(w, H * 0.3, 0.1 + level * 0.3, 1, time * 30);
    // la voix, dessinée par-dessus pendant le chant
    if (voice.on && voice.rms > 0.01) {
      const mw = SE.micWave();
      if (mw) drawScope(mw, H * 0.45, clamp(voice.rms * 14, 0, 0.8), 1.6, time * 60 + 120);
    }
  }

  function drawPeg(x, y, nx, ny) {
    if (nx != null) {   // petit repère perpendiculaire, comme une cheville de règle
      g.beginPath(); g.moveTo(x - nx * 8, y - ny * 8); g.lineTo(x + nx * 8, y + ny * 8);
      g.lineWidth = 1; g.strokeStyle = 'rgba(246,244,255,.75)'; g.stroke();
    }
    g.beginPath(); g.arc(x, y, 3.8, 0, Math.PI * 2);
    g.fillStyle = 'rgba(8,6,20,.55)'; g.fill();
    g.lineWidth = 1.3; g.strokeStyle = INK; g.stroke();
  }

  function drawString(st) {
    const { S, n, ticks } = geom(st);
    const A = S[0], B = S[n], M = S[n >> 1];
    const nx = M.nx, ny = M.ny;   // normale au milieu (décalage chromatique, étiquette)

    // corde coupée : les deux moitiés se rétractent vers leurs chevilles en tremblant
    if (st.dying != null) {
      const k = easeOut(clamp((time - st.dying) / 0.45, 0, 1));
      const half = n >> 1, keep = Math.max(1, Math.round(half * (1 - k)));
      g.globalAlpha = 1 - k;
      g.lineWidth = 1.25; g.strokeStyle = INK; g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath();
      for (const [from, dir] of [[0, 1], [n, -1]]) {
        for (let j = 0; j <= keep; j++) {
          const p = S[from + dir * j];
          const wob = Math.sin(k * 20 + j * 0.3) * (1 - k) * 8 * (j / keep);
          const x = p.x + p.nx * wob * dir, y = p.y + p.ny * wob * dir;
          j ? g.lineTo(x, y) : g.moveTo(x, y);
        }
      }
      g.stroke();
      drawPeg(A.x, A.y, A.nx, A.ny); drawPeg(B.x, B.y, B.nx, B.ny);
      g.globalAlpha = 1;
      return;
    }

    const t = time - st.t0;
    const env = st.amp * Math.exp(-t / st.tau);
    const energy = clamp(st.vel * Math.exp(-t / (st.tau * 1.7)), 0, 1);
    const tip = pointAt(st, st.grow);

    // la corde vibre le long de sa normale locale : une courbe ondule comme une corde droite
    const path = new Path2D();
    const vibrating = env > 0.08 && st.grow >= 1;
    const last = st.grow >= 1 ? n : Math.floor(st.grow * n);
    for (let i = 0; i <= last; i++) {
      const p = S[i];
      const d = vibrating ? shape(st, p.u, t) * env : 0;
      const x = p.x + p.nx * d, y = p.y + p.ny * d;
      i ? path.lineTo(x, y) : path.moveTo(x, y);
    }
    if (st.grow < 1) path.lineTo(tip.x, tip.y);
    g.lineCap = 'round'; g.lineJoin = 'round';

    // graduations : la corde est aussi une règle (la longueur fait la note)
    if (st.grow >= 1) {
      g.globalAlpha = 0.26 + energy * 0.45;
      g.lineWidth = 1; g.strokeStyle = INK; g.stroke(ticks);
      g.globalAlpha = 1;
    }

    // halo lumineux (additif) : plusieurs traits larges et transparents, bien moins coûteux qu'un shadowBlur
    const h = st.hue + time * 70;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = energy > 0.02 ? sheen(A.x, A.y, B.x, B.y, h * 0.05) : INK;
    g.globalAlpha = 0.03 + energy * 0.12; g.lineWidth = 8 + energy * 10; g.stroke(path);
    g.globalAlpha = 0.06 + energy * 0.25; g.lineWidth = 3 + energy * 3; g.stroke(path);
    g.restore();

    g.lineWidth = 1.3 + energy * 1.1;
    g.strokeStyle = INK;
    g.stroke(path);

    drawPeg(A.x, A.y, A.nx, A.ny);
    if (st.grow >= 1) drawPeg(B.x, B.y, B.nx, B.ny); else drawPeg(tip.x, tip.y);

    // nom de la note : apparaît quand on joue, puis s'efface
    const since = time - st.labelT;
    const a = clamp(1 - (since - 1.4) / 0.8, 0, 1) * (st.grow >= 1 ? 1 : 0) * (hovered === st ? 0 : 1);
    if (a > 0.01) {
      const side = ny > 0 ? -1 : 1;
      const lx = M.x + nx * 26 * side, ly = M.y + ny * 26 * side;
      g.globalAlpha = a * 0.95;
      g.fillStyle = INK;
      g.font = `500 15px ${MONO}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(noteName(st.midi), lx, ly);
      g.globalAlpha = 1;
    }
  }

  // tracé en cours. Une main : un vecteur (trait + pointe de flèche).
  // Deux mains : un fil en pointillés qui file entre les deux pinces, chevilles aux deux bouts.
  function drawDraft(d, two) {
    if (!d || !d.midi) return;
    const dx = d.x - d.x0, dy = d.y - d.y0;
    const len = Math.hypot(dx, dy);
    if (len < SETTINGS.minLength) return;
    const ux = dx / len, uy = dy / len;
    const end = two ? 0 : 3;
    g.save();
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = INK;
    g.globalAlpha = 0.1; g.lineWidth = 7;
    g.beginPath(); g.moveTo(d.x0, d.y0); g.lineTo(d.x - ux * end, d.y - uy * end); g.stroke();
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1; g.lineWidth = 1.6; g.strokeStyle = INK;
    if (two) { g.setLineDash([9, 7]); g.lineDashOffset = -time * 46; }
    g.beginPath(); g.moveTo(d.x0, d.y0); g.lineTo(d.x - ux * end, d.y - uy * end); g.stroke();
    g.setLineDash([]);
    if (!two) {
      const ah = 12, aw = 5.5;   // pointe
      g.beginPath();
      g.moveTo(d.x, d.y);
      g.lineTo(d.x - ux * ah - uy * aw, d.y - uy * ah + ux * aw);
      g.lineTo(d.x - ux * ah + uy * aw, d.y - uy * ah - ux * aw);
      g.closePath();
      g.fillStyle = INK; g.fill();
    }
    g.restore();
    drawPeg(d.x0, d.y0, -uy, ux);
    if (two) drawPeg(d.x, d.y, -uy, ux);
    g.fillStyle = INK;
    g.font = `500 22px ${MONO}`;
    g.textBaseline = 'middle';
    if (two) {
      const side = ux > 0 ? -1 : 1;
      g.textAlign = 'center';
      g.fillText(noteName(d.midi), (d.x0 + d.x) / 2 - uy * 34 * side, (d.y0 + d.y) / 2 + ux * 34 * side);
    } else {
      g.textAlign = 'left';
      g.fillText(noteName(d.midi), d.x + 22, d.y - 24);
    }
  }

  // deux pinces qui se frôlent : un arc électrique crépite entre elles
  function drawArc() {
    const v = hand.view;
    if (v.length < 2 || !(v[0].pinching || v[1].pinching)) return;
    const A = v[0].pinchPoint, B = v[1].pinchPoint;
    const d = Math.hypot(B.x - A.x, B.y - A.y);
    if (d > SETTINGS.hand.arcDist || d < 6) return;
    const k = 1 - d / SETTINGS.hand.arcDist;
    const nx = -(B.y - A.y) / d, ny = (B.x - A.x) / d;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = INK; g.globalAlpha = 0.08 * k; g.lineWidth = 12;
    g.beginPath(); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); g.stroke();
    for (let s2 = 0; s2 < 3; s2++) {
      g.beginPath(); g.moveTo(A.x, A.y);
      for (let i = 1; i < 9; i++) {
        const f = i / 9, j = (Math.random() - 0.5) * d * 0.4 * Math.sin(Math.PI * f);
        g.lineTo(A.x + (B.x - A.x) * f + nx * j, A.y + (B.y - A.y) * f + ny * j);
      }
      g.lineTo(B.x, B.y);
      g.strokeStyle = INK;
      g.globalAlpha = (0.4 + 0.6 * k) * (s2 ? 0.55 : 1); g.lineWidth = s2 ? 1 : 2;
      g.stroke();
    }
    g.restore();
    const f = Math.random();
    if (Math.random() < k) splash(A.x + (B.x - A.x) * f, A.y + (B.y - A.y) * f, nx * (Math.random() - 0.5), ny * (Math.random() - 0.5) - 0.3, 0.35 * k, 290 + Math.random() * 40);
  }

  // vignette caméra en bas à droite : image entière en miroir, et le suivi posé exactement sur les mains
  const camEl = $('.cam'), cg = camEl.getContext('2d');
  function drawCam() {
    if (!hand.on || !HANDS.video) return;
    const v = HANDS.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    const cw = camEl.clientWidth, ch = camEl.clientHeight;
    if (!cw || !ch) return;
    const bw = Math.round(cw * DPR), bh = Math.round(ch * DPR);
    if (camEl.width !== bw || camEl.height !== bh) { camEl.width = bw; camEl.height = bh; }
    cg.setTransform(DPR, 0, 0, DPR, 0, 0);
    // « cover » : remplit la vignette sans déformer l'image
    const vw = v.videoWidth, vh = v.videoHeight;
    const k = Math.max(cw / vw, ch / vh);
    const iw = vw * k, ih = vh * k, ox = (cw - iw) / 2, oy = (ch - ih) / 2;
    cg.save();
    cg.translate(cw, 0); cg.scale(-1, 1);
    cg.drawImage(v, ox, oy, iw, ih);
    cg.restore();
    const X = (p) => ox + p.x * iw, Y = (p) => oy + p.y * ih;
    for (const h of HANDS.hands) {
      const R = h.raw;
      if (!R) continue;
      cg.lineWidth = 1.2; cg.strokeStyle = 'rgba(255,255,255,.9)';
      cg.beginPath();
      for (const [a, b] of HANDS.CONNECTIONS) { cg.moveTo(X(R[a]), Y(R[a])); cg.lineTo(X(R[b]), Y(R[b])); }
      cg.stroke();
      cg.fillStyle = '#fff';
      for (let i = 0; i < 21; i++) { cg.beginPath(); cg.arc(X(R[i]), Y(R[i]), i % 4 === 0 && i ? 2.2 : 1.4, 0, Math.PI * 2); cg.fill(); }
      if (h.pinching) {   // pincement : point coloré entre le pouce et l'index
        const px = (X(R[4]) + X(R[8])) / 2, py = (Y(R[4]) + Y(R[8])) / 2;
        cg.beginPath(); cg.arc(px, py, 4, 0, Math.PI * 2);
        cg.fillStyle = '#fff'; cg.fill();
      }
    }
  }

  // G : état de chaque main, pour régler les seuils (hands.js → SETTINGS)
  function drawHandDebug(h) {
    const w = h.points[0], f = h.fingers;
    const lines = [h.key + ' · ' + h.state + (hand.lock[h.key] ? ' · verrou' : '')];
    if (h.pinchRatio != null) lines.push('pince ' + h.pinchRatio.toFixed(2));
    if (f) lines.push('i ' + f.index.toFixed(2) + ' m ' + f.middle.toFixed(2) + ' a ' + f.ring.toFixed(2) + ' o ' + f.pinky.toFixed(2));
    g.save();
    g.font = '11px ' + MONO; g.fillStyle = INK; g.globalAlpha = 0.85; g.textAlign = 'center';
    lines.forEach((l, i) => g.fillText(l, w.x, w.y + 28 + i * 14));
    g.restore();
  }

  function drawHands() {
    if (!hand.on) return;
    // squelette léger, lissé à chaque image (la vignette caméra garde le suivi brut)
    g.save();
    g.lineCap = 'round';
    for (const h of hand.view) {
      const P = h.points;
      const busy = h.pinching || !!hand.drafts[h.key] || !!hand.lock[h.key] || ownedByBridge(h.key);
      g.globalAlpha = 0.34; g.lineWidth = 1.2; g.strokeStyle = INK;
      g.beginPath();
      for (const [a, b] of HANDS.CONNECTIONS) { g.moveTo(P[a].x, P[a].y); g.lineTo(P[b].x, P[b].y); }
      g.stroke();
      g.globalAlpha = 0.6; g.fillStyle = INK;
      for (let i = 0; i < 21; i++) {
        if (TIP_IDX.includes(i)) continue;
        g.beginPath(); g.arc(P[i].x, P[i].y, 1.8, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
      if (hand.debug) drawHandDebug(h);
      if (h.pointing && !busy) {
        // index pointé : seul le bout de l'index joue → un viseur, pas d'anneau de pince
        const t = h.tips[1];
        g.beginPath(); g.arc(t.x, t.y, 5, 0, Math.PI * 2); g.fillStyle = INK; g.fill();
        g.beginPath(); g.arc(t.x, t.y, 11, 0, Math.PI * 2); g.lineWidth = 1; g.strokeStyle = INK; g.stroke();
        continue;
      }
      // main ouverte : bouts des doigts (c'est eux qui grattent)
      if (!busy) {
        h.tips.forEach((t, i) => {
          if (i === 0) return;
          g.beginPath(); g.arc(t.x, t.y, 4, 0, Math.PI * 2);
          g.fillStyle = INK; g.fill();
        });
      }
      // la pointe entre pouce et index : anneau qui se ferme quand on pince
      const p = h.pinchPoint;
      g.beginPath(); g.arc(p.x, p.y, busy ? 6 : 14, 0, Math.PI * 2);
      g.lineWidth = 1.5; g.strokeStyle = INK; g.stroke();
      if (busy) { g.fillStyle = INK; g.fill(); }
    }
    g.restore();
  }

  function drawRipples() {
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      const age = time - r.t;
      if (age > 1.2) { ripples.splice(i, 1); continue; }
      for (let k = 0; k < 2; k++) {
        const a = age - k * 0.12;
        if (a < 0) continue;
        const p = a / 1.2;
        const rad = 4 + (26 + 80 * r.v) * easeOut(p);
        g.beginPath(); g.arc(r.x, r.y, rad, 0, Math.PI * 2);
        g.globalAlpha = Math.pow(1 - p, 2) * (0.35 + 0.65 * r.v) * (k ? 0.5 : 1);
        g.lineWidth = 1.2;
        g.strokeStyle = INK;
        g.stroke();
      }
    }
    g.globalAlpha = 1;
  }

  function drawSparks() {
    g.lineCap = 'round';
    for (const s of sparks) {
      const k = (time - s.t) / s.life;
      g.globalAlpha = 1 - k;
      g.lineWidth = 1.6 * (1 - k) + 0.4;
      g.strokeStyle = INK;
      g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.x - s.vx * 0.018, s.y - s.vy * 0.018); g.stroke();
    }
    g.globalAlpha = 1;
  }

  function drawDrops() {
    g.lineCap = 'round';
    for (const d of drops) {
      const fade = clamp((time - d.born) / 0.3, 0, 1);
      const tr = d.trail;
      if (tr.length > 4) {
        const gr = g.createLinearGradient(tr[0], tr[1], d.x, d.y);
        gr.addColorStop(0, 'rgba(246,244,255,0)');
        gr.addColorStop(1, `rgba(246,244,255,${0.4 * fade})`);
        g.beginPath();
        g.moveTo(tr[0], tr[1]);
        for (let i = 2; i < tr.length; i += 2) g.lineTo(tr[i], tr[i + 1]);
        g.lineWidth = d.r * 1.1; g.strokeStyle = gr; g.stroke();
      }
      g.globalAlpha = fade;
      g.beginPath(); g.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      g.fillStyle = INK; g.fill();
    }
    g.globalAlpha = 1;
  }

  /* ---------- curseur magnétique ---------- */
  const cur = { x: -100, y: -100, tx: -100, ty: -100 };
  function updateCursor() {
    let tx = cur.tx, ty = cur.ty;
    if (hovered && !draft) {
      const n = nearestOn(hovered, cur.tx, cur.ty);
      tx += (n.x - tx) * 0.45; ty += (n.y - ty) * 0.45;
    }
    cur.x += (tx - cur.x) * 0.32; cur.y += (ty - cur.y) * 0.32;
    cursorEl.style.transform = `translate3d(${cur.x.toFixed(1)}px, ${cur.y.toFixed(1)}px, 0)`;
  }

  /* ---------- boucle ---------- */
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now; time += dt; frameN++;

    for (let i = strings.length - 1; i >= 0; i--) {
      const st = strings[i];
      if (st.dying != null && time - st.dying > 0.5) { strings.splice(i, 1); continue; }
      if (st.grow < 1 && st.growAt != null && time >= st.growAt) {
        st.grow = easeOut(clamp((time - st.growAt) / 0.6, 0, 1));
        if (time - st.growAt >= 0.6) {
          st.grow = 1;
          const m = pointAt(st, 0.5);
          pluck(st, 0.5, 0.5, m.x, m.y);
        }
      }
    }
    if (hand.on && !infoOpen()) { hand.view = viewHands(dt); updateHands(hand.view); }   // page « i » ouverte : les mains ne jouent plus
    updateDrops(dt);

    g.clearRect(0, 0, W, H);
    drawCam();
    if (started) { drawWave(); updateLetters(); }
    drawRipples();
    for (const st of strings) drawString(st);
    drawDraft(draft);
    for (const key in hand.drafts) if (!hand.drafts[key].pending) drawDraft(hand.drafts[key]);
    if (hand.bridge) { const [A, B] = hand.bridge.ends; drawDraft({ x0: A.x, y0: A.y, x: B.x, y: B.y, midi: hand.bridge.midi }, true); }
    if (hand.on) drawArc();
    drawSparks();
    drawDrops();
    drawHands();
    updateCursor();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  /* ---------- géométrie du pointeur ---------- */
  // intersection du geste (p0→p1) avec une corde : renvoie la position le long de la corde, ou -1
  // (testé contre chaque segment de la corde : marche pour les cordes courbes)
  function crossing(p0, p1, st) {
    const { S, n, box } = geom(st);
    if (Math.max(p0.x, p1.x) < box[0] || Math.min(p0.x, p1.x) > box[2]
        || Math.max(p0.y, p1.y) < box[1] || Math.min(p0.y, p1.y) > box[3]) return -1;
    const rx = p1.x - p0.x, ry = p1.y - p0.y;
    for (let k = 0; k < n; k++) {
      const a = S[k], b = S[k + 1];
      const sx = b.x - a.x, sy = b.y - a.y;
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-9) continue;
      const qx = a.x - p0.x, qy = a.y - p0.y;
      const t = (qx * sy - qy * sx) / den;
      const s = (qx * ry - qy * rx) / den;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) {
        const u = a.u + (b.u - a.u) * s;
        return u > 0.02 && u < 0.98 ? u : -1;
      }
    }
    return -1;
  }

  function nearestOn(st, x, y) {
    const { S, n } = geom(st);
    let best = { x: S[0].x, y: S[0].y, u: 0, d: Infinity };
    for (let k = 0; k < n; k++) {
      const a = S[k], b = S[k + 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const f = clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const px = a.x + dx * f, py = a.y + dy * f;
      const d = Math.hypot(x - px, y - py);
      if (d < best.d) best = { x: px, y: py, u: a.u + (b.u - a.u) * f, d };
    }
    return best;
  }

  function nearest(x, y, maxDist) {
    let best = null, bd = maxDist, bu = 0;
    for (const st of liveStrings()) {
      const n = nearestOn(st, x, y);
      if (n.d < bd) { bd = n.d; best = st; bu = n.u; }
    }
    return best ? { st: best, u: bu } : null;
  }

  function sweep(p0, p1, dtMs, opts) {
    const speed = Math.hypot(p1.x - p0.x, p1.y - p0.y) / Math.max(dtMs, 4);
    if (opts && speed < opts.minSpeed) return;
    const vel = clamp(speed / SETTINGS.crossSpeed, 0.15, 1);
    for (const st of liveStrings()) {
      const u = crossing(p0, p1, st);
      if (u >= 0) {
        if (opts && time - st.cool < opts.cool) continue;
        const p = pointAt(st, u);
        pluck(st, u, vel, p.x, p.y);
      }
    }
  }

  /* ---------- pointeur : tracer, gratter, pincer ---------- */
  const pointers = new Map();
  let hoverPrev = null;

  function moveCursor(e) {
    if (e.pointerType !== 'mouse') return;
    body.classList.add('has-mouse');
    cursorEl.classList.add('is-in');
    cur.tx = e.clientX; cur.ty = e.clientY;
    if (cur.x < -50) { cur.x = cur.tx; cur.y = cur.ty; }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!started) return;
    SE.init();
    canvas.setPointerCapture(e.pointerId);
    const now = performance.now();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: now, x0: e.clientX, y0: e.clientY, t0: now });
    cursorEl.classList.add('is-down');
  });

  canvas.addEventListener('pointermove', (e) => {
    moveCursor(e);
    if (!started) return;
    const now = performance.now();
    const p = pointers.get(e.pointerId);
    if (p) {
      sweep(p, { x: e.clientX, y: e.clientY }, now - p.t);
      p.x = e.clientX; p.y = e.clientY; p.t = now;
      const len = Math.hypot(p.x - p.x0, p.y - p.y0);
      if (len >= SETTINGS.minLength) {
        const midi = lengthToMidi(len);
        draft = { x0: p.x0, y0: p.y0, x: p.x, y: p.y, midi, id: e.pointerId };
        SE.preview(mtof(midi), (p.x / W) * 2 - 1);
        hovered = null; cursorEl.classList.remove('is-near');
      } else if (draft && draft.id === e.pointerId) {
        draft = null; if (!anyDraft()) SE.previewOff();
      }
    } else if (e.pointerType !== 'touch') {
      // souris / stylet en survol : on gratte les cordes comme une harpe
      const c = { x: e.clientX, y: e.clientY, t: now };
      if (hoverPrev) sweep(hoverPrev, c, now - hoverPrev.t);
      hoverPrev = c;
      const n = nearest(c.x, c.y, 26);
      hovered = n ? n.st : null;
      cursorEl.classList.toggle('is-near', !!hovered);
      if (hovered) cNote.textContent = noteName(hovered.midi);
    }
  });

  function endPointer(e, cancelled) {
    cursorEl.classList.remove('is-down');
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (draft && draft.id === e.pointerId) { draft = null; if (!anyDraft()) SE.previewOff(); }
    if (cancelled) return;
    const len = Math.hypot(p.x - p.x0, p.y - p.y0);
    if (len >= SETTINGS.minLength) {
      const st = addString(p.x0, p.y0, p.x, p.y);
      pluck(st, 0.5, 0.65, (p.x0 + p.x) / 2, (p.y0 + p.y) / 2);
      const count = strings.filter((s) => !s.dying).length;
      status(`${noteName(st.midi)} · corde ${count} / ${SETTINGS.maxStrings}`);
    } else {
      const n = nearest(p.x, p.y, SETTINGS.tapRadius);
      if (n) pluck(n.st, n.u, 0.6, p.x, p.y);
    }
    hoverPrev = { x: e.clientX, y: e.clientY, t: performance.now() };
  }
  canvas.addEventListener('pointerup', (e) => endPointer(e, false));
  canvas.addEventListener('pointercancel', (e) => endPointer(e, true));
  canvas.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    hoverPrev = null; hovered = null;
    cursorEl.classList.remove('is-in', 'is-near');
  });

  canvas.addEventListener('dblclick', (e) => {
    const n = nearest(e.clientX, e.clientY, 16);
    if (n) { removeString(n.st); status('Corde coupée.'); }
  });

  /* ---------- interface ---------- */
  function setScale(i, animate) {
    scaleIndex = (i + SCALES.length) % SCALES.length;
    scaleName.classList.add('is-out');
    setTimeout(() => {
      scaleName.textContent = SCALES[scaleIndex].name;
      scaleCount.textContent = `${pad(scaleIndex + 1)} / ${pad(SCALES.length)}`;
      scaleName.classList.remove('is-out');
    }, 220);
    // on réaccorde toutes les cordes selon leur longueur, puis on les fait entendre
    for (const st of strings) { if (!st.dying) { st.midi = lengthToMidi(lenPx(st)); tune(st); } }
    glitch = 1;
    if (animate) strum(1);
  }
  $('.scale-nav .prev').addEventListener('click', () => setScale(scaleIndex - 1, true));
  $('.scale-nav .next').addEventListener('click', () => setScale(scaleIndex + 1, true));

  function setRain(on) {
    rainOn = on;
    body.classList.toggle('rain-on', on);
    $('.rain-btn').setAttribute('aria-pressed', String(on));
    rainLabel.textContent = on ? 'Pluie · on' : 'Pluie';
    if (on) { rainTimer = 0.2; status(strings.length ? 'La pluie joue pour toi.' : 'Trace des cordes sous la pluie.'); }
    else status('Pluie arrêtée.');
  }
  $('.rain-btn').addEventListener('click', () => setRain(!rainOn));

  function clearAll() {
    strings.filter((s) => !s.dying).forEach((st, i) => setTimeout(() => removeString(st), i * 45));
    status('Silence. Trace une nouvelle corde.');
  }
  $('.clear-btn').addEventListener('click', clearAll);

  // enregistrement
  const recBtn = $('.rec-btn');
  let recStart = 0, recTick = null;
  if (!SE.canRecord()) recBtn.hidden = true;
  recBtn.addEventListener('click', async () => {
    if (!body.classList.contains('rec-on')) {
      if (!SE.startRec()) return;
      body.classList.add('rec-on'); recBtn.setAttribute('aria-pressed', 'true');
      recStart = performance.now();
      const tick = () => {
        const s = Math.floor((performance.now() - recStart) / 1000);
        recTime.textContent = `${Math.floor(s / 60)}:${pad(s % 60)}`;
      };
      tick(); recTick = setInterval(tick, 500);
      status('Enregistrement en cours…');
    } else {
      clearInterval(recTick); recTime.textContent = '';
      body.classList.remove('rec-on'); recBtn.setAttribute('aria-pressed', 'false');
      const blob = await SE.stopRec();
      if (!blob) return;
      const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `resonance-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      status('Ta composition est téléchargée.');
    }
  });

  const infoOpen = () => !!(window.Info && window.Info.isOpen());
  addEventListener('keydown', (e) => {
    if (infoOpen()) return;   // page « i » ouverte : le clavier sert à la lire (Espace, flèches…)
    if (e.key === 'i' || e.key === 'I') { e.preventDefault(); window.Info && window.Info.open(); return; }
    if (!started) {
      if (e.key === 'Enter' || e.code === 'Space') { e.preventDefault(); start(); }
      return;
    }
    if (e.target.closest && e.target.closest('button')) return;
    if (e.code === 'Space') { e.preventDefault(); strum(e.shiftKey ? -1 : 1); }
    else if (e.key === 'ArrowRight') setScale(scaleIndex + 1, true);
    else if (e.key === 'ArrowLeft') setScale(scaleIndex - 1, true);
    else if (e.key === 'r' || e.key === 'R') setRain(!rainOn);
    else if (e.key === 'h' || e.key === 'H') setHand(!hand.on);
    else if (e.key === 'd' || e.key === 'D') diagnose();
    else if (e.key === 'g' || e.key === 'G') { hand.debug = !hand.debug; status(hand.debug ? 'Diagnostic main : on (G)' : 'Diagnostic main : off'); }
    else if (e.key === 'Backspace' || e.key === 'z' || e.key === 'Z') {
      const live = strings.filter((s) => !s.dying);
      if (live.length) removeString(live[live.length - 1]);
    } else if (e.key === 'c' || e.key === 'C') clearAll();
  });

  /* ---------- entrée ---------- */
  $('.intro').addEventListener('pointermove', moveCursor);

  // un « arbre » de cordes inclinées en zigzag : les gouttes ricochent de l'une à l'autre
  function demo() {
    const notes = [50, 54, 57, 59, 62, 64, 66, 69];     // Ré pentatonique, du grave (en bas) à l'aigu (en haut)
    let top = H * 0.2, bottom = H * 0.8;
    if (W <= 760 && H > W) {   // téléphone : les cordes de départ restent entre la note (en haut) et le statut (en bas)
      const tilt = (Math.sin(0.2) * midiToLength(notes[0])) / 2 + 20;   // les cordes sont penchées : marge = leur demi-hauteur
      top = Math.max(top, $('.now').getBoundingClientRect().bottom + tilt);
      bottom = Math.min(bottom, $('.guide').getBoundingClientRect().top - tilt);
    }
    const gap = (bottom - top) / (notes.length - 1);
    notes.forEach((m, i) => {
      const L = midiToLength(m);
      const side = i % 2 ? 1 : -1;
      const ang = side * 0.2;
      const cx = W / 2 + side * L * 0.1;
      const cy = bottom - i * gap;
      const hx = (Math.cos(ang) * L) / 2, hy = (Math.sin(ang) * L) / 2;
      addString(cx - hx, cy - hy, cx + hx, cy + hy, { growAt: time + 0.35 + i * 0.13 });
    });
  }

  /* ---------- son bloqué ? ----------
     Sous Windows surtout, le navigateur peut garder l'audio suspendu (autoplay,
     casque branché/débranché, sortie changée…). On relance à chaque geste, et si
     ça reste bloqué, une alerte rouge propose de le réactiver d'un clic. */
  const soundAlert = $('.sound-alert');
  function checkSound() {
    if (!started) return;
    const s = SE.state();
    body.classList.toggle('sound-blocked', s !== 'running' && s !== 'none' && !document.hidden);
  }
  SE.onstate = checkSound;
  ['pointerdown', 'keydown', 'touchend'].forEach((type) =>
    addEventListener(type, () => { if (started) SE.resume().then(checkSound); }, true));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && started) SE.resume().then(checkSound);
  });
  soundAlert.addEventListener('click', () => {
    SE.init();
    SE.resume().then(() => { checkSound(); SE.testTone(); });
  });

  // D : diagnostic — un bip direct (sans effets), puis une corde, + l'état du son à l'écran
  function diagnose() {
    SE.init();
    SE.resume().then(() => {
      const i = SE.info();
      if (!i) return;
      status(`Son : ${i.state} · ${i.sampleRate} Hz · ${i.channels} canaux · latence ${i.latency} ms`);
      SE.testTone();
      setTimeout(() => SE.pluck('diag', 440, { vel: 0.8, pos: 0.3 }), 650);
      checkSound();
    });
  }

  /* ---------- mode exposition (festival) ----------
     - la caméra démarre seule à l'entrée (si elle est refusée : souris / tactile)
     - personne ne joue depuis un moment → la scène se remet à zéro pour le visiteur suivant
     - F : plein écran · l'écran ne se met pas en veille · pas de menu clic droit */
  const EXPO = { idleReset: 75 };   // s sans interaction avant remise à zéro
  let lastInteract = 0, idleDone = true;
  function touch() { lastInteract = time; idleDone = false; }
  ['pointerdown', 'keydown'].forEach((type) => addEventListener(type, touch, true));
  canvas.addEventListener('pointermove', touch);
  setInterval(() => {
    if (!started) return;
    if ((hand.on && HANDS.hands.length) || voice.active || anyDraft()) touch();
    if (!idleDone && time - lastInteract > EXPO.idleReset) {
      idleDone = true;
      strings.filter((s) => !s.dying).forEach((st, i) => setTimeout(() => removeString(st), i * 45));
      setTimeout(() => { demo(); status(hand.on ? 'Pince le vide, étire, relâche. Ou pince des deux mains.' : 'Trace une ligne pour tendre une corde.'); }, 1400);
    }
  }, 1000);

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  }
  addEventListener('keydown', (e) => { if (started && !infoOpen() && (e.key === 'f' || e.key === 'F')) toggleFullscreen(); });
  addEventListener('contextmenu', (e) => e.preventDefault());
  let wakeLock = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !document.hidden) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* refusé : pas grave */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && started) keepAwake(); });

  function start() {
    if (started) return;
    started = true;
    SE.init();
    body.classList.add('is-started');
    demo();
    glitch = 1;
    touch();
    keepAwake();
    status('Trace une ligne pour tendre une corde.');
    setTimeout(() => { if (!rainOn) setRain(true); }, 2600);
    setTimeout(checkSound, 800);
    // ordinateur : la caméra démarre seule ; refusée → on joue à la souris.
    // téléphone : on joue au doigt, la caméra attend le bouton « Main » (pas de demande d'accès ni de 10 Mo de modèle d'office)
    if (HANDS && !matchMedia('(pointer: coarse)').matches) setHand(true);
  }
  $('.intro').addEventListener('click', start);
})();

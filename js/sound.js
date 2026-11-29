/* =========================================================================
   Résonance — moteur audio
   Web Audio API pure, aucune librairie, aucun fichier son :
   chaque note est calculée à la volée (synthèse Karplus-Strong).

   Chaîne :  voix (corde) → gain → panoramique ─┐
                                                ├→ bus ─┬→ master → compresseur → analyseur → sortie
             « fil qui chante » (aperçu) ───────┘       ├→ passe-haut → réverbération (convolution) ─┘
                                                        └→ delay ping-pong (gauche / droite) ────────┘
   ========================================================================= */
(function () {
  'use strict';

  const SE = {};
  let ctx = null;
  let bus, master, comp, analyser, wave, freqData, recDest, recorder, chunks = [];
  let mic = null;
  let prevOsc1, prevOsc2, prevGain, prevPan;
  const voices = new Map();   // id de corde → voix en cours (une corde ne joue qu'une note à la fois)
  const cache = new Map();    // buffers Karplus-Strong déjà calculés
  const CACHE_MAX = 140;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ---------- réverbération : réponse impulsionnelle générée ----------
     Du bruit qui décroît, de plus en plus filtré (les aigus meurent avant les graves,
     comme dans une vraie salle). */
  function makeImpulse(seconds, decay) {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const ir = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const k = 0.6 - 0.52 * t;                       // filtre qui se ferme
        lp += k * ((Math.random() * 2 - 1) - lp);
        const fadeIn = Math.min(1, i / (rate * 0.012));
        d[i] = lp * Math.pow(1 - t, decay) * fadeIn;
      }
    }
    return ir;
  }

  /* ---------- Karplus-Strong ----------
     Un court burst de bruit tourne dans une ligne à retard ; à chaque tour il est
     moyenné (perte d'aigus) et atténué → ça devient une corde pincée.
     - période fractionnaire via un filtre passe-tout (accordage juste, même dans les aigus)
     - « pos » = où la corde est pincée : un filtre en peigne retire les harmoniques
       qui ont un nœud à cet endroit (près du bord = son métallique, au milieu = son rond)
     - « bright » = force du pincement : excitation plus ou moins filtrée */
  function ksBuffer(freq, bright, pos) {
    const sr = ctx.sampleRate;
    const oct = Math.log2(freq / 110);
    const t60 = clamp(5.2 - oct * 1.1, 1.3, 6);         // les graves sonnent plus longtemps
    const dur = t60 + 0.3;
    const len = Math.floor(sr * dur);

    const P = sr / freq;
    const N = Math.max(2, Math.floor(P - 0.5 - 0.1));
    const frac = P - 0.5 - N;                           // ∈ [0.1, 1.1[
    const C = (1 - frac) / (1 + frac);                  // coefficient du passe-tout
    const rho = Math.pow(0.001, 1 / (t60 * freq));      // perte par période → T60 voulu

    // excitation : bruit filtré + peigne de position
    const ex = new Float32Array(N);
    let lp = 0;
    const a = 0.12 + bright * 0.85;
    for (let i = 0; i < N; i++) { lp += a * ((Math.random() * 2 - 1) - lp); ex[i] = lp; }
    const buf = new Float32Array(N);
    const pd = Math.max(1, Math.round(pos * N));
    let mean = 0;
    for (let i = 0; i < N; i++) { buf[i] = ex[i] - (i >= pd ? ex[i - pd] : 0); mean += buf[i]; }
    mean /= N;
    let peak = 1e-6;
    for (let i = 0; i < N; i++) { buf[i] -= mean; peak = Math.max(peak, Math.abs(buf[i])); }
    for (let i = 0; i < N; i++) buf[i] *= 0.9 / peak;

    const out = ctx.createBuffer(1, len, sr);
    const o = out.getChannelData(0);
    let idx = 0, apX = 0, apY = 0;
    for (let t = 0; t < len; t++) {
      const x0 = buf[idx];
      const x1 = buf[idx + 1 === N ? 0 : idx + 1];
      o[t] = x0;
      const v = rho * 0.5 * (x0 + x1);
      const ap = C * v + apX - C * apY;
      apX = v; apY = ap;
      buf[idx] = ap;
      idx = idx + 1 === N ? 0 : idx + 1;
    }
    // fondu de sortie pour éviter le clic
    const fade = Math.floor(sr * 0.08);
    for (let i = 0; i < fade; i++) o[len - 1 - i] *= i / fade;
    return out;
  }

  function getBuffer(freq, bright, pos) {
    const key = freq.toFixed(2) + '|' + bright + '|' + pos;
    let b = cache.get(key);
    if (b) { cache.delete(key); cache.set(key, b); return b; }   // LRU
    b = ksBuffer(freq, bright, pos);
    cache.set(key, b);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return b;
  }

  function makePanner(pan) {
    if (!ctx.createStereoPanner) return null;
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    return p;
  }

  /* ---------- initialisation (doit suivre un geste de l'utilisateur) ---------- */
  SE.init = function () {
    if (ctx) { SE.resume(); return; }
    // iPhone : sans ça, le son est coupé quand le bouton silencieux est activé (Safari 17+)
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* ancien Safari */ }
    const AC = window.AudioContext || window.webkitAudioContext;
    try { ctx = new AC({ latencyHint: 'interactive' }); }
    catch (e) { ctx = new AC(); }   // anciens navigateurs : pas d'options
    ctx.onstatechange = () => { if (SE.onstate) SE.onstate(ctx.state); };
    // déblocage : un échantillon de silence joué pendant le geste (Chrome/Edge Windows, Safari)
    const unlock = ctx.createBufferSource();
    unlock.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    unlock.connect(ctx.destination); unlock.start(0);
    SE.resume();

    bus = ctx.createGain(); bus.gain.value = 0.75;
    master = ctx.createGain();
    master.gain.value = 0;
    master.gain.setTargetAtTime(1, ctx.currentTime, 0.35);   // fondu d'ouverture

    // réverbération
    const pre = ctx.createBiquadFilter(); pre.type = 'highpass'; pre.frequency.value = 200;
    const reverb = ctx.createConvolver(); reverb.buffer = makeImpulse(4.6, 3.2);
    const wet = ctx.createGain(); wet.gain.value = 0.55;
    bus.connect(pre); pre.connect(reverb); reverb.connect(wet); wet.connect(master);

    // delay ping-pong : l'écho rebondit d'une oreille à l'autre
    const send = ctx.createGain(); send.gain.value = 0.2;
    const dL = ctx.createDelay(2), dR = ctx.createDelay(2);
    dL.delayTime.value = 0.42; dR.delayTime.value = 0.42;
    const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 2400;
    const fb = ctx.createGain(); fb.gain.value = 0.42;
    const merger = ctx.createChannelMerger(2);
    bus.connect(send); send.connect(dL);
    dL.connect(merger, 0, 0); dL.connect(dR);
    dR.connect(merger, 0, 1); dR.connect(tone); tone.connect(fb); fb.connect(dL);
    merger.connect(master);

    bus.connect(master);   // son direct

    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 14; comp.ratio.value = 4;
    comp.attack.value = 0.004; comp.release.value = 0.3;
    master.connect(comp);

    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0.82;
    analyser.minDecibels = -92; analyser.maxDecibels = -22;
    comp.connect(analyser); analyser.connect(ctx.destination);
    wave = new Float32Array(analyser.fftSize);
    freqData = new Uint8Array(analyser.frequencyBinCount);

    // « fil qui chante » : un son de verre qui suit la note pendant qu'on trace
    prevOsc1 = ctx.createOscillator(); prevOsc1.type = 'sine';
    prevOsc2 = ctx.createOscillator(); prevOsc2.type = 'sine';
    const o2g = ctx.createGain(); o2g.gain.value = 0.28;
    prevGain = ctx.createGain(); prevGain.gain.value = 0;
    prevPan = makePanner(0);
    prevOsc1.connect(prevGain); prevOsc2.connect(o2g); o2g.connect(prevGain);
    if (prevPan) { prevGain.connect(prevPan); prevPan.connect(bus); } else prevGain.connect(bus);
    prevOsc1.start(); prevOsc2.start();
  };

  SE.ready = () => !!ctx;

  /* ---------- état du son ----------
     Le navigateur peut suspendre l'audio (politique d'autoplay, changement de
     périphérique de sortie sous Windows, onglet en arrière-plan…). On relance
     à chaque geste, et la scène affiche une alerte si ça reste bloqué. */
  SE.state = () => (ctx ? ctx.state : 'none');
  SE.resume = function () {
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return Promise.resolve();
    return ctx.resume().catch(() => {});
  };
  SE.info = function () {
    if (!ctx) return null;
    return {
      state: ctx.state,
      sampleRate: ctx.sampleRate,
      latency: Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000),
      channels: ctx.destination.maxChannelCount,
    };
  };

  /* ---------- test : un bip envoyé DIRECTEMENT à la sortie ----------
     (sans réverb, compresseur, etc.) : si on entend le bip mais pas les cordes,
     le problème est dans la chaîne ; si on n'entend rien, c'est le navigateur / Windows. */
  SE.testTone = function () {
    if (!ctx) return;
    SE.resume();
    const t = ctx.currentTime + 0.05;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 660;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.3, t + 0.02);
    g.gain.setValueAtTime(0.3, t + 0.35);
    g.gain.linearRampToValueAtTime(0, t + 0.45);
    o.connect(g); g.connect(ctx.destination);
    o.start(t); o.stop(t + 0.5);
    o.onended = () => g.disconnect();
  };

  /* ---------- pincer une corde ---------- */
  SE.pluck = function (id, freq, opts) {
    if (!ctx) return;
    if (ctx.state !== 'running') SE.resume();
    opts = opts || {};
    const vel = clamp(opts.vel == null ? 0.6 : opts.vel, 0.05, 1);
    const pos = clamp(opts.pos == null ? 0.3 : opts.pos, 0.02, 0.98);
    const bright = Math.round((0.2 + vel * 0.8) * 4) / 4;                  // 4 niveaux (cache)
    const posQ = Math.round(clamp(Math.min(pos, 1 - pos), 0.06, 0.5) * 10) / 10;
    const buffer = getBuffer(freq, bright, posQ);
    const now = ctx.currentTime;

    // re-pincer une corde étouffe la note précédente, comme une vraie corde
    const old = voices.get(id);
    if (old) {
      voices.delete(id);
      old.gain.gain.cancelScheduledValues(now);
      old.gain.gain.setTargetAtTime(0, now, 0.012);
      try { old.src.stop(now + 0.1); } catch (e) { /* déjà arrêtée */ }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.detune.value = (Math.random() - 0.5) * 5;                         // un peu de vie
    const g = ctx.createGain();
    g.gain.value = 0.16 + vel * 0.5;
    const p = makePanner((opts.pan || 0) * 0.85);
    src.connect(g);
    if (p) { g.connect(p); p.connect(bus); } else g.connect(bus);
    src.start(now);

    const v = { src, gain: g };
    voices.set(id, v);
    src.onended = () => {
      if (voices.get(id) === v) voices.delete(id);
      g.disconnect(); if (p) p.disconnect();
    };
  };

  SE.mute = function (id) {
    const v = voices.get(id);
    if (!v || !ctx) return;
    voices.delete(id);
    const now = ctx.currentTime;
    v.gain.gain.cancelScheduledValues(now);
    v.gain.gain.setTargetAtTime(0, now, 0.03);
    try { v.src.stop(now + 0.3); } catch (e) { /* déjà arrêtée */ }
  };

  /* ---------- corde coupée : chute de hauteur + souffle ---------- */
  SE.snap = function (pan) {
    if (!ctx) return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(1300, now);
    o.frequency.exponentialRampToValueAtTime(70, now + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.2, now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);

    const nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.12), ctx.sampleRate);
    const nd = nb.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / nd.length, 3);
    const n = ctx.createBufferSource(); n.buffer = nb;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000;
    const ng = ctx.createGain(); ng.gain.value = 0.12;

    const p = makePanner(pan || 0);
    const out = p || bus;
    o.connect(g); g.connect(out);
    n.connect(hp); hp.connect(ng); ng.connect(out);
    if (p) p.connect(bus);
    o.start(now); o.stop(now + 0.3); n.start(now);
    o.onended = () => { g.disconnect(); ng.disconnect(); if (p) p.disconnect(); };
  };

  /* ---------- aperçu pendant le tracé ---------- */
  SE.preview = function (freq, pan) {
    if (!ctx) return;
    const now = ctx.currentTime;
    prevOsc1.frequency.setTargetAtTime(freq, now, 0.035);
    prevOsc2.frequency.setTargetAtTime(freq * 2.003, now, 0.035);
    prevGain.gain.setTargetAtTime(0.055, now, 0.08);
    if (prevPan) prevPan.pan.setTargetAtTime(clamp(pan * 0.85, -1, 1), now, 0.05);
  };
  SE.previewOff = function () {
    if (!ctx) return;
    prevGain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
  };

  /* ---------- analyse (pour les visuels) ---------- */
  SE.wave = function () {
    if (!analyser) return null;
    analyser.getFloatTimeDomainData(wave);
    return wave;
  };
  SE.level = function () {
    if (!wave) return 0;
    let s = 0;
    for (let i = 0; i < wave.length; i += 4) s += wave[i] * wave[i];
    return Math.sqrt(s / (wave.length / 4));
  };

  SE.freq = function () {
    if (!analyser) return null;
    analyser.getByteFrequencyData(freqData);
    return freqData;
  };
  SE.binHz = () => (ctx ? ctx.sampleRate / analyser.fftSize : 23.4);

  /* ---------- voix : micro + détection de hauteur (YIN) ----------
     Le micro n'est jamais envoyé vers les haut-parleurs (pas de larsen) :
     il ne sert qu'à l'analyse, entièrement dans le navigateur. */
  SE.micStart = async function () {
    if (mic) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('getUserMedia indisponible');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    });
    const src = ctx.createMediaStreamSource(stream);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 70;
    const an = ctx.createAnalyser(); an.fftSize = 2048;
    src.connect(hp); hp.connect(an);
    mic = { stream, src, hp, an, buf: new Float32Array(an.fftSize), yin: new Float32Array(an.fftSize / 2) };
    return true;
  };
  SE.micStop = function () {
    if (!mic) return;
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.src.disconnect(); mic.hp.disconnect();
    mic = null;
  };
  SE.micWave = () => (mic ? mic.buf : null);

  // YIN (de Cheveigné & Kawahara) : différence cumulée normalisée → période fondamentale
  SE.micPitch = function () {
    if (!mic) return null;
    const buf = mic.buf, d = mic.yin, sr = ctx.sampleRate;
    mic.an.getFloatTimeDomainData(buf);
    const n = buf.length, W = n >> 1;
    let rms = 0;
    for (let i = 0; i < n; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / n);
    if (rms < 0.008) return { rms, freq: 0, clarity: 0 };
    const minT = Math.floor(sr / 1100), maxT = Math.min(W - 2, Math.floor(sr / 70));
    d[0] = 1;
    let run = 0;
    for (let t = 1; t <= maxT; t++) {
      let s = 0;
      for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + t]; s += x * x; }
      run += s;
      d[t] = run ? (s * t) / run : 1;
    }
    let tau = -1;
    for (let t = minT; t <= maxT; t++) {
      if (d[t] < 0.15) { while (t + 1 <= maxT && d[t + 1] < d[t]) t++; tau = t; break; }
    }
    if (tau < 1) return { rms, freq: 0, clarity: 0 };
    const a = d[tau - 1], b = d[tau], c = d[tau + 1];
    const den = 2 * (a - 2 * b + c);
    const shift = den ? (a - c) / den : 0;
    return { rms, freq: sr / (tau + clamp(shift, -1, 1)), clarity: 1 - b };
  };

  /* ---------- enregistrement de la sortie (MediaStream → fichier) ---------- */
  SE.canRecord = () => typeof window.MediaRecorder !== 'undefined';
  SE.startRec = function () {
    if (!ctx || !SE.canRecord()) return false;
    if (!recDest) { recDest = ctx.createMediaStreamDestination(); comp.connect(recDest); }
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const type = types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(recDest.stream, type ? { mimeType: type } : undefined);
    chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.start(250);
    return true;
  };
  SE.stopRec = function () {
    return new Promise((resolve) => {
      if (!recorder || recorder.state === 'inactive') return resolve(null);
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
      recorder.stop();
    });
  };

  window.SoundEngine = SE;
})();

/* =========================================================================
   Résonance — jouer dans l'air
   Adapté du module main de Gesture Lab : MediaPipe Hand Landmarker (Google),
   ici avec DEUX mains. 21 points par main, analysés dans le navigateur :
   aucune image n'est envoyée.

   Expose window.Hands :
     await Hands.start()  /  Hands.stop()
     Hands.hands  → [{
        key        identité stable « h1 », « h2 »…
        label      'Left' / 'Right' selon MediaPipe (peu fiable, ne pas s'y fier)
        points     [{x,y}]×21 px écran, miroir, lissés (One Euro)
        tips       [{x,y}]×5 (pouce, index, majeur, annulaire, auriculaire)
        pinching   true si state === 'pinching' || 'dragging'  (déjà confirmé, hystérésis)
        pinchPoint {x,y} milieu pouce-index
        pinchRatio distance pouce↔index ÷ taille de la paume (3D, lissée)
        state      'idle' | 'pointing' | 'pinching' | 'dragging' | 'released'
        pose       'pinch' | 'point' | 'open' | 'fist' | 'other'
        pointing   true si state === 'pointing' (lecture seule : jamais de création)
        fingers    { index, middle, ring, pinky } rectitude 0..1 (1 = tendu)
        pinchStart {x,y,t} | null  point où le pincement a commencé
        raw        [{x,y}]×21 (0..1 dans l'image caméra entière, miroir : pour la vignette)
     }]
     Hands.SETTINGS  → réglages, modifiables à chaud dans la console (sauf filtres : au prochain démarrage)

   Machine d'état par main (une étape par image caméra, ~30 i/s) :

        ┌──────────── pointage stable (POINT_ENTER_MS) ───────────┐
        ▼                                                         │
     pointing ── pose perdue (POINT_EXIT_MS) ──► idle ◄── released ◄──┐
     (aucun pincement possible,                    │                  │ relâché confirmé
      puis POINT_DEBOUNCE_MS de                    │ pincement        │ (RELEASE_CONFIRM_MS)
      pincements ignorés)                          ▼ confirmé         │
                                               pinching ── bouge > DRAG_START_PX ──► dragging

   Script classique : marche en double-cliquant le fichier (librairie chargée au clic).
   ========================================================================= */
(function () {
  'use strict';

  /* ---------- RÉGLAGES ----------
     Repère : la détection tourne à ~30 i/s → 1 image ≈ 33 ms.
     Appuie sur G dans la scène pour afficher en direct l'état, le ratio et la rectitude des doigts. */
  const SETTINGS = {
    MEDIAPIPE_VERSION: '1.1.1',
    MODEL_URL: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    MIN_DETECTION: 0.6,        // confiance mini pour détecter une nouvelle main (0.5 par défaut chez MediaPipe)
    MIN_PRESENCE: 0.6,         // confiance mini pour garder une main suivie
    MIN_TRACKING: 0.5,

    // --- zone utile de l'image (on ignore les bords pour atteindre les coins de l'écran) ---
    MARGIN_X: 0.12,
    MARGIN_Y: 0.1,

    // --- lissage des points (One Euro) ---
    FILTER_MIN_CUTOFF: 1.6,    // Hz : plus bas = plus lisse au repos (mais plus de retard)
    FILTER_BETA: 0.01,         // plus haut = moins de retard quand la main va vite
    // --- lissage des mesures (ratio de pincement, rectitude des doigts) ---
    FEATURE_MIN_CUTOFF: 3,     // Hz : supprime le tremblement qui faisait « clignoter » le pincement
    FEATURE_BETA: 0.4,

    // --- pincement pouce ↔ index ---
    // ratio = distance 3D pouce↔index ÷ taille moyenne de la paume (insensible à la distance caméra)
    PINCH_ON: 0.34,            // en dessous → candidat pincement   (↓ = moins de faux pincements)
    PINCH_OFF: 0.50,           // au-dessus → candidat relâchement  (écart ON/OFF = hystérésis)
    PINCH_ON_2D: 0.55,         // garde-fou 2D image (même ratio, à plat) ; Infinity pour désactiver
    PINCH_INDEX_MAX: 0.94,     // index plus droit que ça ET majeur + annulaire repliés → doigt pointé, pas un pincement
                               // (majeur / annulaire tendus = pincement « OK », toujours accepté)
    // aide : quand l'AUTRE main pince déjà, celle-ci pince plus facilement et décroche moins
    // (pour que la barre à deux mains prenne du premier coup et tienne pendant qu'on écarte vite)
    PINCH_ON_ASSIST: 0.45,
    PINCH_OFF_ASSIST: 0.62,
    PINCH_CONFIRM_MS: 30,      // le candidat doit tenir ce temps (≈ 2 images) avant d'être un pincement
    RELEASE_CONFIRM_MS: 60,    // les doigts doivent rester décollés ce temps (≈ 3 images) avant le relâchement
    DRAG_START_PX: 28,         // px écran : au-delà, 'pinching' devient 'dragging'

    // --- index pointé seul ---
    // rectitude d'un doigt = distance base→bout ÷ longueur des 3 phalanges (1 = tendu, ~0.4 = replié)
    POINT_INDEX_MIN: 0.88,     // index au moins aussi droit pour ENTRER en pointage
    POINT_INDEX_KEEP: 0.80,    // index en dessous → on SORT du pointage (hystérésis)
    CURLED: 0.72,              // majeur / annulaire en dessous = repliés
    EXTENDED: 0.86,            // au-dessus = tendu (main ouverte, et l'auriculaire ne doit pas l'être pour pointer)
    POINT_ENTER_MS: 120,       // pose tenue ce temps → état 'pointing' (assez long pour ne pas « voler » un pincement qui se forme)
    POINT_TO_PINCH_MS: 120,    // depuis le pointage : un vrai pincement (index plié) doit tenir ce temps pour passer
    POINT_EXIT_MS: 120,        // pose perdue ce temps → retour 'idle'
    POINT_DEBOUNCE_MS: 300,    // après un pointage : pincements ignorés ce temps (≈ 9 images)

    KEEP_LOST_MS: 280,         // une main qui « clignote » garde son identité (et son état) ce temps
  };
  const TIPS = [4, 8, 12, 16, 20];
  const FINGERS = { index: [5, 6, 7, 8], middle: [9, 10, 11, 12], ring: [13, 14, 15, 16], pinky: [17, 18, 19, 20] };

  /* One Euro filter (Casiez et al., 2012) : lisse sans « traîner » */
  class LowPass { constructor() { this.y = null; } filter(x, a) { this.y = this.y === null ? x : a * x + (1 - a) * this.y; return this.y; } }
  class OneEuro {
    constructor(minCutoff, beta) { this.minCutoff = minCutoff; this.beta = beta; this.x = new LowPass(); this.dx = new LowPass(); this.t = null; }
    static alpha(c, dt) { const tau = 1 / (2 * Math.PI * c); return 1 / (1 + tau / dt); }
    filter(v, tMs) {
      const dt = this.t === null ? 1 / 30 : Math.max((tMs - this.t) / 1000, 1e-3);
      this.t = tMs;
      const prev = this.x.y === null ? v : this.x.y;
      const d = this.dx.filter((v - prev) / dt, OneEuro.alpha(1, dt));
      return this.x.filter(v, OneEuro.alpha(this.minCutoff + this.beta * Math.abs(d), dt));
    }
  }

  const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const remap = (v, m) => clamp01((v - m) / (1 - 2 * m));

  const H = { hands: [], running: false, video: null };
  let landmarker = null, stream = null, raf = 0, lastVideoTime = -1;
  const filters = {};   // par main : { pts: 21×[fx,fy], feat: {nom: OneEuro} }
  const machines = {};  // par main : état de la machine

  function filtersFor(key) {
    if (!filters[key]) {
      const S = SETTINGS;
      const pts = [];
      for (let i = 0; i < 21; i++) pts.push([new OneEuro(S.FILTER_MIN_CUTOFF, S.FILTER_BETA), new OneEuro(S.FILTER_MIN_CUTOFF, S.FILTER_BETA)]);
      const feat = {};
      for (const k of ['ratio', 'ratio2', 'index', 'middle', 'ring', 'pinky']) feat[k] = new OneEuro(S.FEATURE_MIN_CUTOFF, S.FEATURE_BETA);
      filters[key] = { pts, feat };
    }
    return filters[key];
  }
  function machineFor(key) {
    return machines[key] || (machines[key] = { state: 'idle', since: {}, lockUntil: 0, start: null });
  }

  async function loadModel() {
    const base = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${SETTINGS.MEDIAPIPE_VERSION}`;
    const { FilesetResolver, HandLandmarker } = await import(`${base}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${base}/wasm`);
    const make = H._make = (delegate) => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: SETTINGS.MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: SETTINGS.MIN_DETECTION,
      minHandPresenceConfidence: SETTINGS.MIN_PRESENCE,
      minTrackingConfidence: SETTINGS.MIN_TRACKING,
    });
    try { H._delegate = 'GPU'; return await make('GPU'); }
    catch (e) { H._delegate = 'CPU'; return await make('CPU'); }
  }

  H.start = async function (onStatus) {
    if (H.running) return;
    const say = onStatus || function () {};
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('camera-unavailable');
    say('Autorise la caméra…');
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;
    v.setAttribute('playsinline', '');   // iOS : sinon la vidéo veut s'ouvrir en plein écran
    // iOS Safari ne décode pas toujours une vidéo hors de la page : on la garde dans le DOM, invisible
    v.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.appendChild(v);
    v.srcObject = stream;
    await v.play().catch(() => {});
    H.video = v;
    try {
      say('Chargement du modèle de la main…');
      landmarker = landmarker || await loadModel();
    } catch (e) {
      H.stop();
      throw e;
    }
    H.running = true;
    lastVideoTime = -1;
    loop();
  };

  H.stop = function () {
    H.running = false;
    cancelAnimationFrame(raf);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    if (H.video) { H.video.srcObject = null; H.video.remove(); }
    H.hands = [];
    tracks.forEach(dropTrack); tracks = [];
  };

  /* Identité stable des mains : on ne se fie pas à l'étiquette « Left / Right » de MediaPipe
     (elle s'inverse parfois, ou les deux mains reçoivent la même) → les filtres se mélangeaient
     et les points sautaient. Chaque main détectée est rattachée à la piste la plus proche
     (centre de la paume), une main perdue un court instant garde sa piste. */
  let tracks = [];          // { id, cx, cy, lost }
  let nextTrack = 1;

  function dropTrack(t) {
    const key = 'h' + t.id;
    delete filters[key]; delete machines[key];
  }

  function assign(lms, now) {
    // centre de paume (poignet + base du majeur) ; on écarte les doublons (même main détectée deux fois)
    const dets = [];
    lms.forEach((lm, i) => {
      const cx = (lm[0].x + lm[9].x) / 2, cy = (lm[0].y + lm[9].y) / 2;
      if (dets.some((d) => Math.hypot(d.cx - cx, d.cy - cy) < 0.04)) return;
      dets.push({ i, cx, cy, track: null });
    });
    const pairs = [];
    dets.forEach((d, di) => tracks.forEach((t, ti) => pairs.push([Math.hypot(d.cx - t.cx, d.cy - t.cy), di, ti])));
    pairs.sort((a, b) => a[0] - b[0]);
    const usedT = new Set();
    for (const [dist, di, ti] of pairs) {
      if (dist > 0.3 || dets[di].track || usedT.has(ti)) continue;
      dets[di].track = tracks[ti]; usedT.add(ti);
    }
    for (const d of dets) {
      if (!d.track) { d.track = { id: nextTrack++, cx: d.cx, cy: d.cy, lost: 0 }; tracks.push(d.track); }
      d.track.cx = d.cx; d.track.cy = d.cy; d.track.lost = 0;
    }
    const seen = new Set(dets.map((d) => d.track));
    tracks = tracks.filter((t) => {
      if (seen.has(t)) return true;
      if (!t.lost) t.lost = now;
      if (now - t.lost < SETTINGS.KEEP_LOST_MS) return true;
      dropTrack(t);
      return false;
    });
    return dets;
  }

  /* ---------- mesures ---------- */
  // rectitude d'un doigt : 1 = tendu, ~0.4 = replié. Indépendant de la taille et de l'orientation.
  function straightness(w, [a, b, c, d]) {
    const bones = dist3(w[a], w[b]) + dist3(w[b], w[c]) + dist3(w[c], w[d]);
    return bones > 0 ? dist3(w[a], w[d]) / bones : 1;
  }
  // taille de la paume : moyenne poignet → base de chaque doigt (plus stable qu'une seule mesure)
  function palmSize(w, d) { return (d(w[0], w[5]) + d(w[0], w[9]) + d(w[0], w[13]) + d(w[0], w[17])) / 4 || 1; }

  function measure(lm, world, aspect, f, now) {
    const w = world || lm.map((p) => ({ x: p.x * aspect, y: p.y, z: p.z * aspect }));   // repli si pas de coordonnées 3D
    const d2 = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
    const raw = {
      ratio: dist3(w[4], w[8]) / palmSize(w, dist3),
      ratio2: d2(lm[4], lm[8]) / palmSize(lm, d2),
      index: straightness(w, FINGERS.index),
      middle: straightness(w, FINGERS.middle),
      ring: straightness(w, FINGERS.ring),
      pinky: straightness(w, FINGERS.pinky),
    };
    const out = {};
    for (const k in raw) out[k] = f.feat[k].filter(raw[k], now);
    return out;
  }

  /* ---------- machine d'état ----------
     held(m, nom, condition) : depuis combien de ms la condition est vraie sans interruption. */
  function held(m, name, cond, now) {
    if (!cond) { m.since[name] = null; return -1; }
    if (m.since[name] == null) m.since[name] = now;
    return now - m.since[name];
  }

  function step(m, f, pinchPoint, now, assist) {
    const S = SETTINGS;
    const pointShape = f.index > S.POINT_INDEX_MIN && f.middle < S.CURLED && f.ring < S.CURLED && f.pinky < S.EXTENDED;
    const pointKept = f.index > S.POINT_INDEX_KEEP && f.middle < S.EXTENDED && f.ring < S.EXTENDED;
    // index très droit + majeur et annulaire repliés = forme d'un doigt pointé → refusé comme pincement.
    // Avec les autres doigts tendus (pincement « OK »), l'index peut rester droit : accepté.
    const pointLike = f.index >= S.PINCH_INDEX_MAX && f.middle < S.EXTENDED && f.ring < S.EXTENDED;
    const pinchIn = !pointLike && (assist ? f.ratio < S.PINCH_ON_ASSIST : f.ratio < S.PINCH_ON && f.ratio2 < S.PINCH_ON_2D);
    const pinchOut = f.ratio > (assist ? S.PINCH_OFF_ASSIST : S.PINCH_OFF);

    if (m.state === 'released') m.state = 'idle';   // 'released' ne dure qu'une image : l'appli voit le front

    switch (m.state) {
      case 'idle': {
        // le pointage est testé AVANT le pincement : un doigt pointé ne peut pas devenir une corde
        if (held(m, 'point', pointShape && !pinchIn, now) >= S.POINT_ENTER_MS) {
          m.state = 'pointing'; m.since = {};
          break;
        }
        if (now < m.lockUntil) { held(m, 'pinch', false, now); break; }   // anti-rebond après pointage
        if (held(m, 'pinch', pinchIn, now) >= S.PINCH_CONFIRM_MS) {
          m.state = 'pinching'; m.since = {};
          m.start = { x: pinchPoint.x, y: pinchPoint.y, t: now };
        }
        break;
      }
      case 'pointing': {
        // lecture seule. Un faux pincement (index droit vers la caméra) est exclu par pointLike ;
        // un VRAI pincement (index plié contre le pouce) qui tient POINT_TO_PINCH_MS sort du pointage.
        if (held(m, 'pinch', pinchIn, now) >= S.POINT_TO_PINCH_MS) {
          m.state = 'pinching'; m.since = {};
          m.start = { x: pinchPoint.x, y: pinchPoint.y, t: now };
          break;
        }
        if (held(m, 'unpoint', !pointKept, now) >= S.POINT_EXIT_MS) {
          m.state = 'idle'; m.since = {};
          m.lockUntil = now + S.POINT_DEBOUNCE_MS;
        }
        break;
      }
      case 'pinching':
      case 'dragging': {
        if (held(m, 'release', pinchOut, now) >= S.RELEASE_CONFIRM_MS) {
          m.state = 'released'; m.since = {};
          break;
        }
        if (m.state === 'pinching' && m.start && Math.hypot(pinchPoint.x - m.start.x, pinchPoint.y - m.start.y) > S.DRAG_START_PX) m.state = 'dragging';
        break;
      }
    }
    if (m.state === 'idle' || m.state === 'pointing') m.start = null;
  }

  function poseOf(m, f) {
    const S = SETTINGS;
    if (m.state === 'pinching' || m.state === 'dragging') return 'pinch';
    if (m.state === 'pointing') return 'point';
    const fs = [f.index, f.middle, f.ring, f.pinky];
    if (fs.every((s) => s > S.EXTENDED)) return 'open';
    if (fs.every((s) => s < S.CURLED)) return 'fist';
    return 'other';
  }

  function loop() {
    if (!H.running) return;
    raf = requestAnimationFrame(loop);
    const v = H.video;
    if (v.readyState < 2 || v.currentTime === lastVideoTime) return;
    lastVideoTime = v.currentTime;
    const now = performance.now();
    let res;
    try { res = landmarker.detectForVideo(v, now); }
    catch (err) { gpuFailed(err); return; }
    const W = innerWidth, Ht = innerHeight;
    const aspect = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 4 / 3;
    const lms = res.landmarks || [];
    const out = [];
    for (const d of assign(lms, now)) {
      const i = d.i, lm = lms[i];
      const world = res.worldLandmarks && res.worldLandmarks[i];
      const key = 'h' + d.track.id;
      const f = filtersFor(key);
      const points = lm.map((p, j) => ({
        x: f.pts[j][0].filter(remap(1 - p.x, SETTINGS.MARGIN_X) * W, now),   // 1 - x : effet miroir
        y: f.pts[j][1].filter(remap(p.y, SETTINGS.MARGIN_Y) * Ht, now),
      }));
      const pinchPoint = { x: (points[4].x + points[8].x) / 2, y: (points[4].y + points[8].y) / 2 };
      const feat = measure(lm, world, aspect, f, now);
      const m = machineFor(key);
      const assist = Object.keys(machines).some((k) => k !== key && (machines[k].state === 'pinching' || machines[k].state === 'dragging'));
      step(m, feat, pinchPoint, now, assist);
      out.push({
        key,
        label: (res.handedness && res.handedness[i] && res.handedness[i][0] && res.handedness[i][0].categoryName) || '',
        points,
        tips: TIPS.map((t) => points[t]),
        pinching: m.state === 'pinching' || m.state === 'dragging',
        pinchRatio: feat.ratio,
        pinchPoint,
        state: m.state,
        pose: poseOf(m, feat),
        pointing: m.state === 'pointing',
        fingers: { index: feat.index, middle: feat.middle, ring: feat.ring, pinky: feat.pinky },
        pinchStart: m.start,
        raw: lm.map((p) => ({ x: 1 - p.x, y: p.y })),   // non filtré : colle exactement à l'image
      });
    }
    H.hands = out;
  }

  // Certains téléphones acceptent le mode GPU mais échouent à la détection : on bascule une fois sur le CPU.
  let switching = false;
  async function gpuFailed(err) {
    H.running = false;
    cancelAnimationFrame(raf);
    if (H._delegate !== 'GPU' || switching) { console.warn('[hands]', err); return; }
    switching = true;
    try {
      if (landmarker.close) landmarker.close();
      H._delegate = 'CPU';
      landmarker = await H._make('CPU');
      if (stream) { H.running = true; lastVideoTime = -1; loop(); }
    } catch (e) { console.warn('[hands]', e); }
    switching = false;
  }

  H.CONNECTIONS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
  H.SETTINGS = SETTINGS;
  window.Hands = H;
})();

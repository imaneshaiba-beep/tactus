/* =========================================================================
   Résonance — effet liquide sur le titre de l'accueil (même fichier dans Tactus et Auditus)
   Le grand titre est redessiné dans une texture WebGL2. Une petite simulation de fluide
   (Navier-Stokes simplifié : advection, tourbillons, pression) suit la souris ;
   le titre est déformé par le champ de déplacement, avec une légère séparation
   des couleurs. Au repos, l'image est identique au texte HTML.
   Pas de WebGL2 ou mouvement réduit demandé → le titre HTML reste tel quel.
   ========================================================================= */
(function () {
  'use strict';
  const intro = document.querySelector('.intro');
  const title = document.querySelector('.intro-title');
  if (!intro || !title) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const canvas = document.createElement('canvas');
  canvas.className = 'liquid';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return;

  /* ---------- réglages ---------- */
  const S = {
    simRes: 192,          // côté court de la grille de simulation (plus fin = plus fluide)
    force: 2.2,           // élan donné par la souris
    radius: 95,           // px : taille de la « goutte » sous la souris (large = coulée douce)
    // pendant le survol du titre : le liquide coule ; hors du titre : il se calme et le titre reprend sa place
    velDecayHover: 1.2, velDecayRest: 6,     // /s
    offDecayHover: 1.4, offDecayRest: 5.5,   // /s
    gain: 1.3,            // vitesse → déplacement
    maxOff: 7,            // déplacement maximal (cases de la grille, ≈ 30 px) : le titre reste lisible
    curl: 2,              // tourbillons légers : une coulée, pas des éclaboussures
    pressureIters: 18,
    split: 0.3,          // séparation des couleurs (proportionnelle au déplacement)
  };

  /* ---------- shaders ---------- */
  const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;
  const HEAD = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform vec2 uTexel;
#define L(t) texture(t, vUv - vec2(uTexel.x, 0.0))
#define R(t) texture(t, vUv + vec2(uTexel.x, 0.0))
#define B(t) texture(t, vUv - vec2(0.0, uTexel.y))
#define T(t) texture(t, vUv + vec2(0.0, uTexel.y))
`;
  const FRAG = {
    splat: `uniform sampler2D uTarget; uniform float uAspect; uniform vec2 uPoint; uniform vec2 uForce; uniform float uRadius;
void main() { vec2 p = vUv - uPoint; p.x *= uAspect; float g = exp(-dot(p, p) / uRadius);
  o = vec4(texture(uTarget, vUv).xy + uForce * g, 0.0, 1.0); }`,
    curl: `uniform sampler2D uVel;
void main() { o = vec4(0.5 * ((R(uVel).y - L(uVel).y) - (T(uVel).x - B(uVel).x)), 0.0, 0.0, 1.0); }`,
    vorticity: `uniform sampler2D uVel; uniform sampler2D uCurl; uniform float uCurlK; uniform float uDt;
void main() {
  vec2 f = 0.5 * vec2(abs(T(uCurl).x) - abs(B(uCurl).x), abs(R(uCurl).x) - abs(L(uCurl).x));
  f /= length(f) + 1e-4; f *= uCurlK * texture(uCurl, vUv).x; f.y *= -1.0;
  o = vec4(texture(uVel, vUv).xy + f * uDt, 0.0, 1.0); }`,
    advect: `uniform sampler2D uVel; uniform sampler2D uSrc; uniform float uDt; uniform float uDecay;
void main() { vec2 c = vUv - uDt * texture(uVel, vUv).xy * uTexel; o = vec4(texture(uSrc, c).xy * uDecay, 0.0, 1.0); }`,
    divergence: `uniform sampler2D uVel;
void main() {
  vec2 C = texture(uVel, vUv).xy;
  float l = L(uVel).x, r = R(uVel).x, b = B(uVel).y, t = T(uVel).y;
  if (vUv.x - uTexel.x < 0.0) l = -C.x; if (vUv.x + uTexel.x > 1.0) r = -C.x;
  if (vUv.y - uTexel.y < 0.0) b = -C.y; if (vUv.y + uTexel.y > 1.0) t = -C.y;
  o = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0); }`,
    pressure: `uniform sampler2D uP; uniform sampler2D uDiv;
void main() { o = vec4((L(uP).x + R(uP).x + B(uP).x + T(uP).x - texture(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0); }`,
    gradient: `uniform sampler2D uP; uniform sampler2D uVel;
void main() { o = vec4(texture(uVel, vUv).xy - 0.5 * vec2(R(uP).x - L(uP).x, T(uP).x - B(uP).x), 0.0, 1.0); }`,
    offset: `uniform sampler2D uVel; uniform sampler2D uOff; uniform float uDt; uniform float uDecay; uniform float uGain; uniform float uMax;
void main() { vec2 v = texture(uVel, vUv).xy;
  vec2 d = texture(uOff, vUv - uDt * v * uTexel).xy * uDecay + v * uDt * uGain;
  float m = length(d); if (m > uMax) d *= uMax / m;
  o = vec4(d, 0.0, 1.0); }`,
    display: `uniform sampler2D uText; uniform sampler2D uOff; uniform vec2 uSimTexel; uniform vec3 uBg; uniform vec3 uInk; uniform float uSplit;
void main() {
  vec2 e = uSimTexel * 1.5;
  vec2 d = (texture(uOff, vUv).xy * 2.0
          + texture(uOff, vUv + vec2(e.x, 0.0)).xy + texture(uOff, vUv - vec2(e.x, 0.0)).xy
          + texture(uOff, vUv + vec2(0.0, e.y)).xy + texture(uOff, vUv - vec2(0.0, e.y)).xy) / 6.0 * uSimTexel;
  float r = texture(uText, vUv - d * (1.0 + uSplit)).a;
  float g = texture(uText, vUv - d).a;
  float b = texture(uText, vUv - d * (1.0 - uSplit)).a;
  o = vec4(mix(uBg, uInk, vec3(r, g, b)), 1.0); }`,
  };

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const P = {};
  try {
    for (const k of Object.keys(FRAG)) {
      const p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, HEAD + FRAG[k]));
      gl.bindAttribLocation(p, 0, 'aPos');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
      P[k] = { p, u };
    }
  } catch (e) { return; }   // carte graphique capricieuse : on garde le titre HTML

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  /* ---------- textures de simulation ---------- */
  function target(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fb, w, h };
  }
  function double(w, h) {
    const d = { read: target(w, h), write: target(w, h) };
    d.swap = () => { const t = d.read; d.read = d.write; d.write = t; };
    return d;
  }
  function free(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } }

  let vel, off, pres, div, curl, simW = 0, simH = 0;
  const textTex = gl.createTexture();
  let bg = [1, 1, 1], ink = [0, 0, 0];

  // passe : programme + uniformes → cible (null = écran)
  function run(name, uniforms, out) {
    const { p, u } = P[name];
    gl.useProgram(p);
    let unit = 0;
    for (const k in uniforms) {
      const loc = u[k];
      if (loc == null) continue;
      const v = uniforms[k];
      if (v && v.tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.tex); gl.uniform1i(loc, unit++); }
      else if (v instanceof WebGLTexture) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v); gl.uniform1i(loc, unit++); }
      else if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
      else if (v.length === 3) gl.uniform3f(loc, v[0], v[1], v[2]);
    }
    if (out) { gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb); gl.viewport(0, 0, out.w, out.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /* ---------- le titre, redessiné exactement à sa place ---------- */
  const rgb = (c) => { const m = c.match(/[\d.]+/g) || [0, 0, 0]; return [m[0] / 255, m[1] / 255, m[2] / 255]; };
  let marker = null;
  function drawTitle() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = intro.clientWidth, H = intro.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const ir = intro.getBoundingClientRect();
    const cs = getComputedStyle(title);
    if (!marker) {   // repère invisible posé sur la ligne de base du texte
      marker = document.createElement('span');
      marker.setAttribute('aria-hidden', 'true');
      marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      title.appendChild(marker);
    }
    const tr = title.getBoundingClientRect();
    const baseline = marker.getBoundingClientRect().top - ir.top;
    const x0 = tr.left - ir.left + parseFloat(cs.paddingLeft || 0);
    const text = title.textContent;

    const c2 = document.createElement('canvas');
    c2.width = canvas.width; c2.height = canvas.height;
    const g = c2.getContext('2d');
    g.scale(dpr, dpr);
    g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    g.fillStyle = '#fff';
    g.textBaseline = 'alphabetic';
    if ('fontKerning' in g) g.fontKerning = 'normal';
    const ls = parseFloat(cs.letterSpacing) || 0;
    if ('letterSpacing' in g) { g.letterSpacing = `${ls}px`; g.fillText(text, x0, baseline); }
    else { let x = x0; for (const ch of text) { g.fillText(ch, x, baseline); x += g.measureText(ch).width + ls; } }

    gl.bindTexture(gl.TEXTURE_2D, textTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c2);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    bg = rgb(getComputedStyle(intro).backgroundColor);
    ink = rgb(getComputedStyle(intro).color);   // pas cs.color : le titre devient transparent quand l'effet est actif (→ titre noir au redimensionnement)

    const k = S.simRes / Math.min(W, H);
    const w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k));
    if (w !== simW || h !== simH) {
      [vel, off, pres].forEach((d) => d && (free(d.read), free(d.write)));
      free(div); free(curl);
      simW = w; simH = h;
      vel = double(w, h); off = double(w, h); pres = double(w, h);
      div = target(w, h); curl = target(w, h);
    }
  }

  /* ---------- souris ---------- */
  const splats = [];
  let lastP = null, lastMove = -1e9;
  intro.addEventListener('pointermove', (e) => {
    const r = intro.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (lastP) {
      // un saut brusque (souris qui revient dans la fenêtre) ne doit pas exploser le titre
      const dist = Math.hypot(x - lastP.x, y - lastP.y) || 1;
      const k = Math.min(1, 60 / dist);
      const n = Math.max(1, Math.ceil(dist / 14));   // un grand geste = plusieurs petites gouttes alignées
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        splats.push({ x: lastP.x + (x - lastP.x) * t, y: lastP.y + (y - lastP.y) * t, dx: (x - lastP.x) * k / n, dy: (y - lastP.y) * k / n });
      }
    }
    lastP = { x, y };
    lastMove = performance.now();
    pointerIn = true;
  });
  intro.addEventListener('pointerleave', () => { lastP = null; pointerIn = false; });
  intro.addEventListener('pointerenter', () => { pointerIn = true; });

  // la souris est-elle (encore) sur le titre ? marge de 40 px autour des lettres
  let pointerIn = false;
  function onTitle(now) {
    if (!pointerIn || !lastP || now - lastMove > 160) return false;
    const r = title.getBoundingClientRect(), ir = intro.getBoundingClientRect();
    const x = lastP.x + ir.left, y = lastP.y + ir.top;
    return x > r.left - 40 && x < r.right + 40 && y > r.top - 40 && y < r.bottom + 40;
  }
  let calm = 1;   // 0 = survol (ça coule), 1 = repos (ça revient)

  function step(dt, now) {
    const W = intro.clientWidth, H = intro.clientHeight;
    calm += ((onTitle(now) ? 0 : 1) - calm) * Math.min(1, dt * 6);   // passage doux entre les deux régimes
    const velDecay = S.velDecayHover + (S.velDecayRest - S.velDecayHover) * calm;
    const offDecay = S.offDecayHover + (S.offDecayRest - S.offDecayHover) * calm;
    const texel = [1 / simW, 1 / simH];
    for (const s of splats.splice(0)) {
      const k = simW / W;   // px → cases de la grille
      run('splat', {
        uTarget: vel.read, uAspect: W / H, uPoint: [s.x / W, 1 - s.y / H],
        uForce: [s.dx * k * S.force, -s.dy * k * S.force], uRadius: (S.radius / H) ** 2,
      }, vel.write);
      vel.swap();
    }
    run('curl', { uTexel: texel, uVel: vel.read }, curl);
    run('vorticity', { uTexel: texel, uVel: vel.read, uCurl: curl, uCurlK: S.curl, uDt: dt }, vel.write); vel.swap();
    run('divergence', { uTexel: texel, uVel: vel.read }, div);
    for (let i = 0; i < S.pressureIters; i++) { run('pressure', { uTexel: texel, uP: pres.read, uDiv: div }, pres.write); pres.swap(); }
    run('gradient', { uTexel: texel, uP: pres.read, uVel: vel.read }, vel.write); vel.swap();
    run('advect', { uTexel: texel, uVel: vel.read, uSrc: vel.read, uDt: dt, uDecay: Math.exp(-dt * velDecay) }, vel.write); vel.swap();
    run('offset', { uTexel: texel, uVel: vel.read, uOff: off.read, uDt: dt, uDecay: Math.exp(-dt * offDecay), uGain: S.gain, uMax: S.maxOff }, off.write); off.swap();
  }
  function render() {
    run('display', { uText: textTex, uOff: off.read, uSimTexel: [1 / simW, 1 / simH], uBg: bg, uInk: ink, uSplit: S.split }, null);
  }

  /* ---------- boucle : tourne seulement quand le fluide bouge ---------- */
  let raf = 0, last = 0, running = false;
  function frame(now) {
    const dt = Math.min(0.033, (now - last) / 1000 || 0.016);
    last = now;
    step(dt, now);
    render();
    // 4 s sans mouvement : le titre est revenu en place, on laisse la carte graphique se reposer
    if (now - lastMove > 4000 || document.body.classList.contains('is-started')) { running = false; return; }
    raf = requestAnimationFrame(frame);
  }
  let ready = false;   // la texture du titre et la grille existent
  function wake() {
    if (!ready || running || document.body.classList.contains('is-started')) return;
    running = true; last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  intro.addEventListener('pointermove', wake);

  let resizeT = 0;
  addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => { if (ready && !document.body.classList.contains('is-started')) { drawTitle(); render(); } }, 150);
  });

  /* ---------- départ : quand le titre a fini d'apparaître ---------- */
  function init() {
    if (document.body.classList.contains('is-started')) return;
    drawTitle();
    render();
    intro.insertBefore(canvas, intro.firstChild);
    intro.classList.add('liquid-on');   // le titre HTML devient transparent, la texture prend le relais
    ready = true;
  }
  const fonts = (document.fonts && document.fonts.ready) || Promise.resolve();
  const appeared = new Promise((res) => {
    if (getComputedStyle(title).animationName === 'none') return res();
    title.addEventListener('animationend', res, { once: true });
  });
  Promise.all([fonts, appeared]).then(init);

  canvas.addEventListener('webglcontextlost', () => { intro.classList.remove('liquid-on'); cancelAnimationFrame(raf); });
})();

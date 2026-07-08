/* =============================================================================
   tweaks.js  —  swap Morty for a random (or custom) face
   -----------------------------------------------------------------------------
   The Elastic Man engine derives the whole face from three RGB colours:
       skin   -> face + (the eyes auto-derive a complementary tint from it)
       hair   -> the hair cap
       mouth  -> the open mouth interior
   face.js reads them from  window.FACE_TWEAK  (set below) and falls back to the
   original Morty palette if this file is missing.

   Colours are plain [r, g, b] arrays, each channel 0-255.

   HOW TO TWEAK
   ------------
   0. Default: a fresh load shows classic Morty; the New Face button (and a
      face "dying") reload with a ?seed, which is what triggers a random face.
   1. Random every reload            -> set MODE = "random"
   2. Always the same custom face    -> set MODE = "custom" and edit CUSTOM below
   3. Pick a built-in preset         -> set MODE = "preset:<name>" (see PRESETS)
   4. Override from the URL, e.g.
        ?face=alien           (a preset)
        ?face=random          (force random)
        ?skin=90,200,120      (raw rgb; hair/mouth optional)
        ?skin=200,120,90&hair=40,20,10&mouth=120,10,10
        ?seed=42              (repeatable random)

   Also in here:
   - a soft-knee limiter patched in front of the engine's audio output, so hard
     pulls can't clip the speakers
   - the pitch randomizer: one hand-built sound kit (the replica of the shipped
     originals) whose whole voice is pitch-shifted per face — every random face
     rolls its pitch on the same seed as its colours (window.FACE_SOUND); the
     snap is deliberately left unshifted
   - the on-screen "New Face" button (R key works too) — colours are baked into
     the shaders at boot, so it reloads with a fresh ?seed
   ============================================================================= */

/* ---- audio limiter -----------------------------------------------------------
   face.js wires its Pure-Data synth (a ScriptProcessor) STRAIGHT into
   context.destination; violent pulls overshoot 0 dBFS and clip. This runs before
   face.js loads and quietly re-routes any connect(destination) through
   trim gain -> compressor(20:1, fast attack) -> destination. */
(function () {
  if (typeof AudioNode === "undefined" || typeof AudioDestinationNode === "undefined") return;
  var origConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest) {
    if (dest instanceof AudioDestinationNode) {
      var ctx = this.context;
      if (!ctx.__faceLimiter) {
        var trim = ctx.createGain();
        trim.gain.value = 0.7;                    // headroom before the knee
        var comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 12;
        comp.ratio.value = 20;                    // limiter-grade squash
        comp.attack.value = 0.001;                // catch the pull-snap transient
        comp.release.value = 0.18;
        origConnect.call(trim, comp);
        origConnect.call(comp, ctx.destination);
        ctx.__faceLimiter = trim;
      }
      return origConnect.call(this, ctx.__faceLimiter);
    }
    return origConnect.apply(this, arguments);
  };
})();

/* ---- the sound: the replica kit, pitch-randomized ---------------------------------
   ONE hand-built kit lives here — the clean-room REPLICA of the shipped originals
   (friction rub + climbing squeak while pulling, the same voice zipping home on
   let-go, a thwack on the snap-back). The compiled Pure-Data synth stays muted for
   good (face.js sends vol_master:0): its DSP lived inside the WASM where a bug
   couldn't be fixed, so we own the sound instead.

   THE RANDOMIZER: every random face rolls a per-load PITCH (window.FACE_SOUND, set
   by the colour module below from the same seeded rng as the palette — so a shared
   ?seed URL reproduces the voice with the face). It multiplies every frequency in
   the stretch + let-go voice, spreading the original's character ±8 semitones
   around its true pitch. The classic-Morty default sits at neutral (unshifted).
   The SNAP is deliberately left out of the randomizer — it's the one constant
   across every face, so a yank always lands the same thwack.

   THE RULES (why no pitch can ever clip or hard-bloop):
   1. one master bus ending in a tanh soft-clip waveshaper — output is
      MATHEMATICALLY bounded; overload saturates gushy instead of clipping
      (the page-wide limiter above still sits behind it, belt & braces)
   2. every AudioParam change is smoothed (setTargetAtTime / ramps) and every
      one-shot fades in over a few ms — no discontinuities, no clicks
   3. every voice gain is hard-capped in code, at every pitch
   4. the stretch layers ride stretch VELOCITY, so a held pull decays to silence
   5. non-finite input is discarded at the door

   face.js feeds the clamped drag parameters here every frame
   (window.__elasticAudio) and fires window.__elasticSnap on real snap-backs. */
(function () {
  if (typeof window.AudioContext === "undefined" && typeof window.webkitAudioContext === "undefined") return;

  var ctx = null, bus = null, voice = null, pVal = null;
  function P() {                                        // the per-load pitch multiplier, read lazily once
    if (pVal === null) {
      var v = +window.FACE_SOUND;
      var s = isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5;
      pVal = Math.pow(2, ((s - 0.5) * 16) / 12);        // ±8 semitones, 0.5 = unshifted
    }
    return pVal;
  }

  function getBus() {
    if (bus) return bus;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    var sum = ctx.createGain();
    var shaper = ctx.createWaveShaper();
    var curve = new Float32Array(1024);
    for (var i = 0; i < 1024; i++) {
      var x = (i / 1023) * 4 - 2;                        // input -2..2
      curve[i] = Math.tanh(x * 1.5) / Math.tanh(3);      // normalised soft knee
    }
    shaper.curve = curve;
    shaper.oversample = "2x";
    var out = ctx.createGain();
    out.gain.value = 0.8;
    sum.connect(shaper);
    shaper.connect(out);
    out.connect(ctx.destination);                        // → page limiter too
    bus = { ctx: ctx, input: sum };
    return bus;
  }
  function unlock() { getBus(); if (ctx.state !== "running") ctx.resume(); }
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("touchstart", unlock, true);
  window.addEventListener("keydown", unlock, true);

  // ---- the stretch voice: the replica kit, every frequency scaled by P() -------
  //   noise → rubBP → gRub   the friction rub (a resonant formant that climbs)
  //   osc   → sqBP  → gSq     the rounded triangle squeak (warbled so it never
  //                           reads as a flat beep)
  function getVoice() {
    if (voice) return voice;
    var B = getBus(), c = B.ctx, k = P();

    var len = 2 * c.sampleRate, buf = c.createBuffer(1, len, c.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    var noise = c.createBufferSource(); noise.buffer = buf; noise.loop = true;
    var rubBP = c.createBiquadFilter(); rubBP.type = "bandpass"; rubBP.frequency.value = 320 * k; rubBP.Q.value = 6;
    var gRub = c.createGain(); gRub.gain.value = 0;
    noise.connect(rubBP); rubBP.connect(gRub); gRub.connect(B.input);
    noise.start();

    var osc = c.createOscillator(); osc.type = "triangle"; osc.frequency.value = 240 * k;
    var sqBP = c.createBiquadFilter(); sqBP.type = "bandpass"; sqBP.frequency.value = 480 * k; sqBP.Q.value = 2.2;
    var gSq = c.createGain(); gSq.gain.value = 0;
    var lfo = c.createOscillator(); lfo.frequency.value = 6;
    var lg = c.createGain(); lg.gain.value = 0;
    lfo.connect(lg); lg.connect(osc.frequency);
    osc.connect(sqBP); sqBP.connect(gSq); gSq.connect(B.input);
    osc.start(); lfo.start();

    voice = { c: c, rubBP: rubBP, gRub: gRub, osc: osc, sqBP: sqBP, gSq: gSq, lg: lg };
    return voice;
  }

  var last = { t: 0, dist: 0, dragging: 0 };
  window.__elasticAudio = function (p) {
    if (!isFinite(p.drag_distance) || !isFinite(p.dragging)) return;      // rule 5
    if (!p.dragging && !last.dragging && !voice) return;                  // idle before the first pull
    var v = getVoice(), c = v.c, k = P();
    if (c.state !== "running") { last.dragging = p.dragging ? 1 : 0; return; }
    var now = performance.now();
    var dt = Math.min(Math.max((now - last.t) / 1000, 1 / 240), 0.1);
    last.t = now;
    var dist = Math.min(Math.abs(p.drag_distance), 4);                    // face.js clamps too
    var vel = Math.min(Math.abs(dist - last.dist) / dt, 8);               // stretch speed, capped

    var T = c.currentTime;
    if (p.dragging) {
      var tight = Math.min(dist / 3.5, 1);
      // rub (rules 3+4): motion-driven, tension-weighted; formant climbs with pull
      var rub = Math.min(0.26, vel * 0.055) * (0.4 + tight * 0.6);
      v.gRub.gain.setTargetAtTime(rub, T, 0.03);
      v.rubBP.frequency.setTargetAtTime((260 + dist * 260) * k, T, 0.05);
      // squeak: velocity-gated triangle through a climbing bandpass, warbled
      var sq = Math.min(0.17, vel * 0.045) * (0.15 + tight * 0.85);
      v.gSq.gain.setTargetAtTime(sq, T, 0.045);
      v.osc.frequency.setTargetAtTime((210 + dist * 340) * k, T, 0.055);
      v.sqBP.frequency.setTargetAtTime((420 + dist * 480) * k, T, 0.055);
      v.lg.gain.setTargetAtTime((6 + dist * 14) * k, T, 0.08);            // warble depth tracks pitch
    } else {
      if (last.dragging) {
        // let-go: the stretch voice zips back home — pitch glides down, layers fade
        var relTight = Math.min(last.dist / 3.5, 1);
        v.gRub.gain.setTargetAtTime(Math.min(0.22, 0.05 + relTight * 0.17), T, 0.02);
        v.gSq.gain.setTargetAtTime(Math.min(0.15, 0.03 + relTight * 0.12), T, 0.02);
        v.osc.frequency.setTargetAtTime(160 * k, T, 0.09);
        v.sqBP.frequency.setTargetAtTime(360 * k, T, 0.09);
        v.rubBP.frequency.setTargetAtTime(240 * k, T, 0.09);
        v.gRub.gain.setTargetAtTime(0, T + 0.1, 0.09);
        v.gSq.gain.setTargetAtTime(0, T + 0.1, 0.09);
      } else {
        v.gRub.gain.setTargetAtTime(0, T, 0.05);
        v.gSq.gain.setTargetAtTime(0, T, 0.05);
      }
    }
    last.dist = dist; last.dragging = p.dragging ? 1 : 0;
  };

  // ---- the snap: the replica thwack — the one voice the randomizer leaves alone
  window.__elasticSnap = function () {
    var B = getBus(), c = B.ctx;
    if (c.state !== "running") return;
    var t0 = c.currentTime;

    var osc = c.createOscillator(); osc.type = "triangle";
    osc.frequency.setValueAtTime(200, t0);
    osc.frequency.exponentialRampToValueAtTime(52, t0 + 0.095);
    var lp0 = c.createBiquadFilter(); lp0.type = "lowpass"; lp0.frequency.value = 1100;
    var og = c.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(0.48, t0 + 0.007);               // 7ms attack — thwack, no click
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);
    osc.connect(lp0); lp0.connect(og); og.connect(B.input);
    osc.start(t0); osc.stop(t0 + 0.18);

    var len = Math.floor(c.sampleRate * 0.028), buf = c.createBuffer(1, len, c.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var noise = c.createBufferSource(); noise.buffer = buf;
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1500;
    var ng = c.createGain();
    ng.gain.setValueAtTime(0.0001, t0);
    ng.gain.exponentialRampToValueAtTime(0.28, t0 + 0.004);
    ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.05);
    noise.connect(lp); lp.connect(ng); ng.connect(B.input);
    noise.start(t0);
  };
})();

(function () {
  "use strict";

  // ---- choose behaviour here ------------------------------------------------
  var MODE = "preset:morty";           // fresh load = classic Morty; New Face / ?seed randomizes. ("random" | "custom" | "preset:<name>")
  var CUSTOM = { skin: [120, 200, 120], hair: [30, 60, 30], mouth: [120, 20, 20] };

  // ---- named presets --------------------------------------------------------
  var PRESETS = {
    morty:   { skin: [255, 201, 167], hair: [152, 100, 52], mouth: [126, 13, 12] }, // original
    alien:   { skin: [120, 210, 130], hair: [40,  90,  50], mouth: [90,  30, 60] },
    zombie:  { skin: [150, 170, 130], hair: [70,  60,  40], mouth: [60,  10, 10] },
    demon:   { skin: [200, 70,  60],  hair: [30,  20,  20], mouth: [20,  10, 10] },
    smurf:   { skin: [90,  150, 230], hair: [20,  40,  90], mouth: [140, 40, 80] },
    ghost:   { skin: [225, 225, 235], hair: [200, 200, 210], mouth: [120, 90, 120] },
    tan:     { skin: [225, 170, 120], hair: [60,  35,  20], mouth: [130, 30, 30] },
    gold:    { skin: [235, 200, 90],  hair: [150, 110, 20], mouth: [120, 60, 20] }
  };

  // ---- helpers --------------------------------------------------------------
  // small seedable RNG so ?seed= is repeatable
  function makeRng(seed) {
    var s = (seed >>> 0) || (Math.random() * 4294967296) >>> 0;
    return function () {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }
  function hsv(h, s, v) {                       // h,s,v in 0..1 -> [r,g,b] 0..255
    var i = Math.floor(h * 6), f = h * 6 - i;
    var p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    var r, g, b;
    switch (i % 6) {
      case 0: r = v; g = t; b = p; break;
      case 1: r = q; g = v; b = p; break;
      case 2: r = p; g = v; b = t; break;
      case 3: r = p; g = q; b = v; break;
      case 4: r = t; g = p; b = v; break;
      default: r = v; g = p; b = q;
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  // a random-but-good-looking face palette
  function randomFace(rng) {
    var hue = rng();                                   // any hue on the wheel
    var skin = hsv(hue, 0.25 + rng() * 0.45, 0.75 + rng() * 0.2);
    // hair: shift hue a touch, much darker + a bit more saturated
    var hair = hsv((hue + (rng() - 0.5) * 0.15 + 1) % 1, 0.4 + rng() * 0.4, 0.25 + rng() * 0.25);
    // mouth: a dark red-ish interior, only loosely tied to skin hue
    var mouth = hsv((0.98 + (rng() - 0.5) * 0.06 + 1) % 1, 0.8, 0.35 + rng() * 0.15);
    return { skin: skin, hair: hair, mouth: mouth };
  }

  // ---- URL overrides --------------------------------------------------------
  function parseRgb(str) {
    if (!str) return null;
    var p = str.split(",").map(function (n) { return Math.max(0, Math.min(255, parseInt(n, 10))); });
    return (p.length === 3 && p.every(function (n) { return !isNaN(n); })) ? p : null;
  }
  var qs = new URLSearchParams(location.search);
  var seed = qs.get("seed");
  var rng = makeRng(seed != null ? parseInt(seed, 10) : undefined);
  if (seed != null) MODE = "random"; // a seed means New Face / death / a shared link -> randomize

  var faceParam = qs.get("face");
  if (faceParam) {
    if (faceParam === "random") MODE = "random";
    else if (PRESETS[faceParam]) MODE = "preset:" + faceParam;
  }

  // ---- resolve the final palette --------------------------------------------
  var result;
  if (MODE.indexOf("preset:") === 0) {
    result = PRESETS[MODE.slice(7)] || PRESETS.morty;
  } else if (MODE === "custom") {
    result = CUSTOM;
  } else {
    result = randomFace(rng);
  }

  // raw ?skin= / ?hair= / ?mouth= always win, layered on top
  result = { skin: result.skin.slice(), hair: result.hair.slice(), mouth: result.mouth.slice() };
  var oskin = parseRgb(qs.get("skin")), ohair = parseRgb(qs.get("hair")), omouth = parseRgb(qs.get("mouth"));
  if (oskin) result.skin = oskin;
  if (ohair) result.hair = ohair;
  if (omouth) result.mouth = omouth;

  window.FACE_TWEAK = result;
  // the voice roll: random faces get a per-load pitch anywhere in range (same
  // seeded rng, so a shared ?seed URL reproduces the voice with the face); the
  // classic default face sits at 0.5 → neutral, unshifted (its true pitch)
  window.FACE_SOUND = MODE === "random" ? rng() : 0.5;
  console.log("[tweaks] FACE_TWEAK =", JSON.stringify(result), "mode:", MODE);

  // ---- "New Face" button ------------------------------------------------------
  // The palette is baked into the GLSL shader source when the engine boots, so a
  // live recolour isn't possible without a full re-init — instead reload with a
  // fresh ?seed (which also makes every face shareable by URL).
  function newFace() {
    var q = new URLSearchParams(location.search);
    q.delete("face"); q.delete("skin"); q.delete("hair"); q.delete("mouth");
    q.set("seed", String((Math.random() * 4294967296) >>> 0));
    location.search = q.toString();
  }
  var btn = document.createElement("button");
  btn.id = "randomize";
  btn.type = "button";
  btn.textContent = "🎲 New Face";
  btn.title = "Random face (R)";
  btn.addEventListener("click", newFace);
  document.body.appendChild(btn);
  window.addEventListener("keydown", function (e) {
    if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey && !e.altKey) newFace();
  });

  // ---- Elastic health ---------------------------------------------------------
  // Every hard pull-and-release ("snap") does elastic damage proportional to how
  // far you yanked the skin. Drain the bar to zero and the face gives out — a
  // fresh one loads (via the same seed-reload as New Face). Tunables:
  var MAX_HP    = 100;    // full health
  var DEADZONE  = 0.05;   // pulls shorter than this (frac of screen diagonal) don't hurt
  var DMG_SCALE = 110;    // overall damage per snap
  var DMG_POWER = 1.35;   // >1 -> violent yanks hurt disproportionately more
  var GRAB_W    = 0.36;   // grab must land within this half-width  of centre (frac of viewport)
  var GRAB_H    = 0.44;   // ...and this half-height — i.e. actually on the face, not the far edges

  var hp = MAX_HP, dead = false;

  var hb = document.createElement("div");
  hb.id = "healthbar";
  hb.innerHTML = '<div class="hb-label">HEALTH</div><div class="hb-track"><div class="hb-fill"></div></div>';
  document.body.appendChild(hb);
  var fill = hb.querySelector(".hb-fill");

  var flash = document.createElement("div");
  flash.id = "death-flash";
  document.body.appendChild(flash);

  function renderHealth() {
    var pct = Math.max(0, hp) / MAX_HP;
    fill.style.width = (pct * 100) + "%";
    fill.style.background = "hsl(" + Math.round(120 * pct) + ",70%,45%)"; // green -> red
  }
  renderHealth();

  function die() {
    if (dead) return;
    dead = true;
    flash.className = "on";
    setTimeout(newFace, 420); // whiteout, then reload with a fresh face + full health
  }

  function damage(frac) {
    if (dead) return;
    var f = frac - DEADZONE;
    if (f <= 0) return;
    var dmg = Math.pow(f, DMG_POWER) * DMG_SCALE;
    if (dmg < 0.5) return;
    hp -= dmg;
    renderHealth();
    hb.classList.remove("hb-hit"); void hb.offsetWidth; hb.classList.add("hb-hit"); // restart shake
    if (hp <= 0) die();
  }

  // Track a drag as a "snap": measure the peak pointer travel from the grab point.
  var dragging = false, sx = 0, sy = 0, peak = 0;
  function diag() { return Math.sqrt(innerWidth * innerWidth + innerHeight * innerHeight); }
  function isUI(t) { return t && t.closest && t.closest("#randomize,#quality-container,#healthbar,#credits"); }
  function onDown(x, y, target) {
    if (isUI(target)) return;
    // only count grabs that land on the face (near screen centre), not empty edges
    if (Math.abs(x - innerWidth / 2) > innerWidth * GRAB_W) return;
    if (Math.abs(y - innerHeight / 2) > innerHeight * GRAB_H) return;
    dragging = true; sx = x; sy = y; peak = 0;
  }
  function onMove(x, y) {
    if (!dragging) return;
    var d = Math.sqrt((x - sx) * (x - sx) + (y - sy) * (y - sy));
    if (d > peak) peak = d;
  }
  function onUp() {
    if (!dragging) return;
    dragging = false;
    damage(peak / diag());
  }

  window.addEventListener("mousedown", function (e) { onDown(e.clientX, e.clientY, e.target); });
  window.addEventListener("mousemove", function (e) { onMove(e.clientX, e.clientY); });
  window.addEventListener("mouseup", onUp);
  window.addEventListener("touchstart", function (e) { var t = e.touches[0]; if (t) onDown(t.clientX, t.clientY, e.target); }, { passive: true });
  window.addEventListener("touchmove", function (e) { var t = e.touches[0]; if (t) onMove(t.clientX, t.clientY); }, { passive: true });
  window.addEventListener("touchend", onUp);
  window.addEventListener("touchcancel", onUp);
})();

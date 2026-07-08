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
   - the voice range: two hand-built sound kits (replica ↔ rubber remix) as the
     poles of one morphable synth — every random face rolls its voice between
     them on the same seed as its colours (window.FACE_SOUND)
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

/* ---- the voice range -------------------------------------------------------------
   TWO sound kits live here as the poles of one morphable synth, and every face
   rolls its voice between them (window.FACE_SOUND, set by the colour module
   below — seeded, so a shared ?seed URL reproduces the voice with the face):
     0.0 = the REPLICA kit — clean-room recreation of the shipped defaults
           (friction rub + climbing squeak, stretch-zip on let-go, thwack slap)
     1.0 = the RUBBER-REMIX kit — the custom set (dual creak formants + low
           warbling tension body, pitch-wobble boing on let-go, softer thwap)
   The fresh classic-Morty load stays at 0 (default face, default voice); every
   New Face / death / shared seed lands somewhere on the dial. The compiled
   Pure-Data synth stays muted for good (face.js sends vol_master:0).

   THE RULES (why no roll of the dial can ever clip or hard-bloop):
   1. one master bus ending in a tanh soft-clip waveshaper — output is
      MATHEMATICALLY bounded; overload saturates gushy instead of clipping
      (the page-wide limiter above still sits behind it, belt & braces)
   2. every AudioParam change is smoothed (setTargetAtTime / ramps) and every
      one-shot fades in over a few ms — no discontinuities, no clicks
   3. every voice gain is hard-capped in code, at every morph position
   4. the stretch layers ride stretch VELOCITY, so a held pull decays to
      near-silence (the remix pole keeps its soft ≤0.11 tension body while
      dragging, by design — it releases with the pull)
   5. non-finite input is discarded at the door

   face.js feeds the clamped drag parameters here every frame
   (window.__elasticAudio) and fires window.__elasticSnap on real snap-backs. */
(function () {
  if (typeof window.AudioContext === "undefined" && typeof window.webkitAudioContext === "undefined") return;

  var ctx = null, bus = null, voice = null, mVal = null;
  function M() {                                        // the morph dial, read lazily once
    if (mVal === null) {
      var v = +window.FACE_SOUND;
      mVal = isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
    return mVal;
  }
  function mix(a, b) { return a + (b - a) * M(); }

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

  // ---- the stretch voice: a superset graph both kits share ---------------------
  //   noise → bandA → gA   the rub (replica) / first creak formant (remix)
  //   noise → bandB → gB   the second creak formant — remix-only, gain scales with m
  //   osc   → tonalBP → gT the squeak (replica) ↔ the low tension body (remix)
  //   lfo   → osc.freq     organic warble on the tonal layer, both kits
  function getVoice() {
    if (voice) return voice;
    var B = getBus(), c = B.ctx;

    var len = 2 * c.sampleRate, buf = c.createBuffer(1, len, c.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    var noise = c.createBufferSource(); noise.buffer = buf; noise.loop = true;
    var bandA = c.createBiquadFilter(); bandA.type = "bandpass"; bandA.frequency.value = mix(320, 220); bandA.Q.value = mix(6, 5);
    var gA = c.createGain(); gA.gain.value = 0;
    var bandB = c.createBiquadFilter(); bandB.type = "bandpass"; bandB.frequency.value = 560; bandB.Q.value = 7;
    var gB = c.createGain(); gB.gain.value = 0;
    noise.connect(bandA); bandA.connect(gA); gA.connect(B.input);
    noise.connect(bandB); bandB.connect(gB); gB.connect(B.input);
    noise.start();

    var osc = c.createOscillator(); osc.type = "triangle"; osc.frequency.value = mix(240, 50);
    var tonalBP = c.createBiquadFilter(); tonalBP.type = "bandpass"; tonalBP.frequency.value = mix(480, 220); tonalBP.Q.value = mix(2.2, 0.8);
    var gT = c.createGain(); gT.gain.value = 0;
    var lfo = c.createOscillator(); lfo.frequency.value = mix(6, 4.2);
    var lg = c.createGain(); lg.gain.value = 0;
    lfo.connect(lg); lg.connect(osc.frequency);
    osc.connect(tonalBP); tonalBP.connect(gT); gT.connect(B.input);
    osc.start(); lfo.start();

    voice = { c: c, bandA: bandA, gA: gA, bandB: bandB, gB: gB, osc: osc, tonalBP: tonalBP, gT: gT, lg: lg };
    return voice;
  }

  var last = { t: 0, dist: 0, dragging: 0 };
  window.__elasticAudio = function (p) {
    if (!isFinite(p.drag_distance) || !isFinite(p.dragging)) return;      // rule 5
    if (!p.dragging && !last.dragging && !voice) return;                  // idle before the first pull
    var v = getVoice(), c = v.c;
    if (c.state !== "running") { last.dragging = p.dragging ? 1 : 0; return; }
    var now = performance.now();
    var dt = Math.min(Math.max((now - last.t) / 1000, 1 / 240), 0.1);
    last.t = now;
    var dist = Math.min(Math.abs(p.drag_distance), 4);                    // face.js clamps too
    var vel = Math.min(Math.abs(dist - last.dist) / dt, 8);               // stretch speed, capped

    var T = c.currentTime;
    if (p.dragging) {
      var tight = Math.min(dist / 3.5, 1);
      // noise layers (rules 3+4): motion-driven, tension-weighted
      var rub = Math.min(mix(0.26, 0.28), vel * mix(0.055, 0.06)) * (mix(0.4, 0.35) + tight * mix(0.6, 0.65));
      v.gA.gain.setTargetAtTime(rub, T, 0.03);
      v.bandA.frequency.setTargetAtTime(mix(260, 180) + dist * mix(260, 95), T, 0.05);
      v.gB.gain.setTargetAtTime(M() * rub * 0.55, T, 0.045);
      v.bandB.frequency.setTargetAtTime(430 + dist * 210, T, 0.05);
      // tonal layer: squeak (velocity-gated) ↔ tension body (distance-bedded)
      var tonal = mix(Math.min(0.17, vel * 0.045) * (0.15 + tight * 0.85),
                      Math.min(0.11, 0.02 + dist * 0.028));
      v.gT.gain.setTargetAtTime(tonal, T, 0.045);
      v.osc.frequency.setTargetAtTime(mix(210, 46) + dist * mix(340, 16), T, 0.055);
      v.tonalBP.frequency.setTargetAtTime(mix(420, 240) + dist * mix(480, 60), T, 0.055);
      v.lg.gain.setTargetAtTime(mix(6, 1.5) + dist * mix(14, 3.5), T, 0.08);
    } else {
      if (last.dragging) {
        // let-go crossfade: the replica end zips the stretch voice back home,
        // the remix end hands off to the boing — weights sum to one dial
        var relTight = Math.min(last.dist / 3.5, 1), zip = 1 - M();
        v.gA.gain.setTargetAtTime(zip * Math.min(0.22, 0.05 + relTight * 0.17), T, 0.02);
        v.gT.gain.setTargetAtTime(zip * Math.min(0.15, 0.03 + relTight * 0.12), T, 0.02);
        v.gB.gain.setTargetAtTime(0, T, 0.05);
        v.osc.frequency.setTargetAtTime(mix(160, 60), T, 0.09);
        v.tonalBP.frequency.setTargetAtTime(mix(360, 220), T, 0.09);
        v.bandA.frequency.setTargetAtTime(mix(240, 190), T, 0.09);
        v.gA.gain.setTargetAtTime(0, T + 0.1, 0.09);
        v.gT.gain.setTargetAtTime(0, T + 0.1, 0.09);
        if (M() > 0.02) boing(last.dist);
      } else {
        v.gA.gain.setTargetAtTime(0, T, 0.05);
        v.gB.gain.setTargetAtTime(0, T, 0.05);
        v.gT.gain.setTargetAtTime(0, T, 0.05);
      }
    }
    last.dist = dist; last.dragging = p.dragging ? 1 : 0;
  };

  // ---- release boing (the remix pole): pitch-wobbling glub, gain rides the dial
  function boing(dist) {
    var B = getBus(), c = B.ctx;
    if (c.state !== "running") return;
    var t0 = c.currentTime;
    var depth = 0.25 + Math.min(dist / 4, 1) * 0.75;
    var f0 = 150 - 55 * depth;
    var osc = c.createOscillator(); osc.type = "sine";
    osc.frequency.setValueAtTime(f0, t0);
    var wob = c.createOscillator(); wob.type = "sine";
    wob.frequency.setValueAtTime(9 + 5 * depth, t0);
    wob.frequency.exponentialRampToValueAtTime(4, t0 + 0.6);
    var wg = c.createGain();
    wg.gain.setValueAtTime(f0 * 0.45, t0);
    wg.gain.exponentialRampToValueAtTime(0.5, t0 + 0.6);
    wob.connect(wg); wg.connect(osc.frequency);
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900;
    var g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, M() * Math.min(0.34, 0.06 + 0.28 * depth)), t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.65);
    osc.connect(lp); lp.connect(g); g.connect(B.input);
    osc.start(t0); osc.stop(t0 + 0.7);
    wob.start(t0); wob.stop(t0 + 0.7);
  }

  // ---- the slap: thwack (replica) ↔ thwap (remix), lerped like everything else
  window.__elasticSnap = function () {
    var B = getBus(), c = B.ctx;
    if (c.state !== "running") return;
    var t0 = c.currentTime;

    var osc = c.createOscillator(); osc.type = "triangle";
    osc.frequency.setValueAtTime(mix(200, 230), t0);
    osc.frequency.exponentialRampToValueAtTime(mix(52, 50), t0 + mix(0.095, 0.1));
    var lp0 = c.createBiquadFilter(); lp0.type = "lowpass"; lp0.frequency.value = mix(1100, 1200);
    var og = c.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(mix(0.48, 0.5), t0 + 0.007);     // 7ms attack — thwack, no click
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + mix(0.15, 0.16));
    osc.connect(lp0); lp0.connect(og); og.connect(B.input);
    osc.start(t0); osc.stop(t0 + 0.18);

    var len = Math.floor(c.sampleRate * 0.028), buf = c.createBuffer(1, len, c.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var noise = c.createBufferSource(); noise.buffer = buf;
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = mix(1500, 1400);
    var ng = c.createGain();
    ng.gain.setValueAtTime(0.0001, t0);
    ng.gain.exponentialRampToValueAtTime(mix(0.28, 0.3), t0 + 0.004);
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
  // the voice roll: random faces land anywhere on the replica↔remix dial (same
  // seeded rng, so a shared ?seed URL reproduces the voice with the face);
  // the classic default face keeps the pure replica voice
  window.FACE_SOUND = MODE === "random" ? rng() : 0;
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

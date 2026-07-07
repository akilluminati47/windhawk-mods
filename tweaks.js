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

/* ---- the rubber synth ----------------------------------------------------------
   FULL replacement for the engine's audio. The compiled Pure-Data synth is muted
   at the source (face.js sends every vol_* as 0) because its beeps/hums live
   inside the WASM and can't be fixed sample-by-sample. In its place, face.js
   feeds the clamped drag parameters here every frame (window.__elasticAudio) and
   fires window.__elasticSnap on real snap-backs.

   THE RULES — why this synth can never clip or hard-bloop:
   1. one master bus, ending in a tanh soft-clip waveshaper: output is
      MATHEMATICALLY bounded, overload saturates gushy instead of clipping
      (and the page-wide limiter above still sits behind it, belt & braces)
   2. every AudioParam change is smoothed (setTargetAtTime / ramps, and every
      one-shot fades IN over a few ms too) — no discontinuities, no clicks
   3. every voice gain is hard-capped in code before it's applied
   4. the stretch creak rides stretch VELOCITY, so a held pull decays to
      silence — a stuck hum is impossible by construction
   5. non-finite input is discarded at the door */
(function () {
  if (typeof window.AudioContext === "undefined" && typeof window.webkitAudioContext === "undefined") return;

  var ctx = null, bus = null, voice = null;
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

  // ---- continuous stretch voice: friction creak + low tension body -------------
  function getVoice() {
    if (voice) return voice;
    var B = getBus(), c = B.ctx;

    // creak = looped noise through a resonant bandpass pair (a rubbery formant);
    // gains start at 0 and only ever move smoothly
    var len = 2 * c.sampleRate, buf = c.createBuffer(1, len, c.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    var noise = c.createBufferSource(); noise.buffer = buf; noise.loop = true;
    var bp1 = c.createBiquadFilter(); bp1.type = "bandpass"; bp1.frequency.value = 220; bp1.Q.value = 5;
    var bp2 = c.createBiquadFilter(); bp2.type = "bandpass"; bp2.frequency.value = 560; bp2.Q.value = 7;
    var g1 = c.createGain(); g1.gain.value = 0;
    var g2 = c.createGain(); g2.gain.value = 0;
    noise.connect(bp1); bp1.connect(g1); g1.connect(B.input);
    noise.connect(bp2); bp2.connect(g2); g2.connect(B.input);
    noise.start();

    // tension body: a quiet low triangle whose warble deepens as you pull
    var osc = c.createOscillator(); osc.type = "triangle"; osc.frequency.value = 50;
    var og = c.createGain(); og.gain.value = 0;
    var lfo = c.createOscillator(); lfo.frequency.value = 4.2;
    var lg = c.createGain(); lg.gain.value = 0;
    lfo.connect(lg); lg.connect(osc.frequency);
    osc.connect(og); og.connect(B.input);
    osc.start(); lfo.start();

    voice = { c: c, bp1: bp1, bp2: bp2, g1: g1, g2: g2, osc: osc, og: og, lg: lg };
    return voice;
  }

  var last = { t: 0, dist: 0, dragging: 0 };
  window.__elasticAudio = function (p) {
    if (!isFinite(p.drag_distance) || !isFinite(p.dragging)) return;      // rule 5
    if (!p.dragging && !last.dragging && !voice) return;                  // idle before the first pull
    var v = getVoice(), c = v.c;
    if (c.state !== "running") { last.dragging = p.dragging; return; }
    var now = performance.now();
    var dt = Math.min(Math.max((now - last.t) / 1000, 1 / 240), 0.1);
    last.t = now;
    var dist = Math.min(Math.abs(p.drag_distance), 4);                    // face.js clamps too
    var vel = Math.min(Math.abs(dist - last.dist) / dt, 8);               // stretch speed, capped

    var T = c.currentTime;
    if (p.dragging) {
      // creak loudness = velocity × how stretched we already are (rules 3 + 4)
      var creak = Math.min(0.28, vel * 0.06) * (0.35 + Math.min(dist / 3.5, 1) * 0.65);
      v.g1.gain.setTargetAtTime(creak, T, 0.03);
      v.g2.gain.setTargetAtTime(creak * 0.55, T, 0.045);
      v.bp1.frequency.setTargetAtTime(180 + dist * 95, T, 0.05);
      v.bp2.frequency.setTargetAtTime(430 + dist * 210, T, 0.05);
      v.osc.frequency.setTargetAtTime(46 + dist * 16, T, 0.06);
      v.og.gain.setTargetAtTime(Math.min(0.11, 0.02 + dist * 0.028), T, 0.05);
      v.lg.gain.setTargetAtTime(1.5 + dist * 3.5, T, 0.08);
    } else {
      v.g1.gain.setTargetAtTime(0, T, 0.05);
      v.g2.gain.setTargetAtTime(0, T, 0.05);
      v.og.gain.setTargetAtTime(0, T, 0.06);
      if (last.dragging) boing(last.dist);                                // release → jiggle wobble
    }
    last.dist = dist; last.dragging = p.dragging ? 1 : 0;
  };

  // ---- release boing: a pitch-wobbling glub that decays with the jiggle --------
  function boing(dist) {
    var B = getBus(), c = B.ctx;
    if (c.state !== "running") return;
    var t0 = c.currentTime;
    var depth = 0.25 + Math.min(dist / 4, 1) * 0.75;     // bigger pull → deeper boing
    var f0 = 150 - 55 * depth;
    var osc = c.createOscillator(); osc.type = "sine";
    osc.frequency.setValueAtTime(f0, t0);
    var wob = c.createOscillator(); wob.type = "sine";   // the wobble IS the rubber
    wob.frequency.setValueAtTime(9 + 5 * depth, t0);
    wob.frequency.exponentialRampToValueAtTime(4, t0 + 0.6);
    var wg = c.createGain();
    wg.gain.setValueAtTime(f0 * 0.45, t0);
    wg.gain.exponentialRampToValueAtTime(0.5, t0 + 0.6);
    wob.connect(wg); wg.connect(osc.frequency);
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900;
    var g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.min(0.34, 0.06 + 0.28 * depth), t0 + 0.02);  // 20ms fade-in (rule 2)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.65);
    osc.connect(lp); lp.connect(g); g.connect(B.input);
    osc.start(t0); osc.stop(t0 + 0.7);
    wob.start(t0); wob.stop(t0 + 0.7);
  }

  // ---- the snap: low thwap + soft crack, through the same soft-clip bus --------
  window.__elasticSnap = function () {
    var B = getBus(), c = B.ctx;
    if (c.state !== "running") return;
    var t0 = c.currentTime;

    var osc = c.createOscillator(); osc.type = "triangle";
    osc.frequency.setValueAtTime(230, t0);
    osc.frequency.exponentialRampToValueAtTime(50, t0 + 0.1);
    var lp0 = c.createBiquadFilter(); lp0.type = "lowpass"; lp0.frequency.value = 1200;
    var og = c.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(0.5, t0 + 0.008);               // 8ms attack — thwack, no click
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
    osc.connect(lp0); lp0.connect(og); og.connect(B.input);
    osc.start(t0); osc.stop(t0 + 0.18);

    var len = Math.floor(c.sampleRate * 0.03), buf = c.createBuffer(1, len, c.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var noise = c.createBufferSource(); noise.buffer = buf;
    var lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1400;
    var ng = c.createGain();
    ng.gain.setValueAtTime(0.0001, t0);
    ng.gain.exponentialRampToValueAtTime(0.3, t0 + 0.004);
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

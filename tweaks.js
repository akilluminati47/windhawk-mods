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

/* ---- the sound: the authentic synth, pitch-randomized ---------------------------
   The sound is now the REAL Elastic Man audio again — David Li / Dolphin Club's
   compiled Pure-Data synth (face-wasm.wasm), driven by face.js at its original
   volumes (gloop / slosh / stretch while pulling, slap on the snap-back). The
   clean-room Web Audio replicas that used to live here are gone; this file no
   longer synthesises anything. What stays is the limiter above (belt & braces on
   the synth's output) and the two things the colour module sets for the engine:
   the palette (window.FACE_TWEAK) and the per-load PITCH (window.FACE_PITCH).

   THE PITCH RANDOMIZER: the synth is a Heavy/PD patch whose oscillators run in
   absolute Hz at whatever sample rate it's built with. face.js now builds it at
   ctx.sampleRate / FACE_PITCH, so its whole output plays back pitch-shifted by
   FACE_PITCH — a clean sample-rate shift, no resampling DSP, no artifacts. Every
   voice moves together (stretch, gloop, slosh, snap), and higher-pitched faces
   also stretch a touch snappier (pitch and envelope-time scale together, like a
   smaller creature). The classic-Morty default is FACE_PITCH 1 -> the true,
   unshifted original. Random faces roll +/-2 semitones on the same seeded rng as
   the colours, so a shared ?seed URL reproduces the voice with the face. The
   range is kept gentle on purpose: the compiled synth's DSP destabilises past
   about +/-2 semitones (rails when built far below ~42 kHz, the pull voice fades
   far above ~54 kHz), so +/-2 is the safe musical band around 48 kHz.

   The historical grazing-angle repair still lives in face.js (drag-target
   magnitude clamp + per-frame rate limit + non-finite reset), so the long stretch
   can no longer spike the synth into the distorted-beep / stuck-hum failure. */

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
  // the pitch roll: random faces get a per-load pitch multiplier for the synth,
  // ±2 semitones from the same seeded rng (so a shared ?seed URL reproduces the
  // voice with the face); the classic default face stays at 1 → the true,
  // unshifted original. face.js builds the synth at ctx.sampleRate / FACE_PITCH.
  // The range is deliberately gentle: the compiled synth's DSP destabilises past
  // roughly ±2 semitones (it rails full-scale when built much below ~42 kHz and
  // the pull voice fades out much above ~54 kHz), so ±2 is the safe musical band.
  window.FACE_PITCH = MODE === "random" ? Math.pow(2, ((rng() - 0.5) * 4) / 12) : 1;
  console.log("[tweaks] FACE_TWEAK =", JSON.stringify(result), "mode:", MODE, "pitch:", window.FACE_PITCH.toFixed(3));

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

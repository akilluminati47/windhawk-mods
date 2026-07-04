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
   1. Random every reload            -> leave MODE = "random" (default)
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

(function () {
  "use strict";

  // ---- choose behaviour here ------------------------------------------------
  var MODE = "random";                 // "random" | "custom" | "preset:<name>"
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
})();

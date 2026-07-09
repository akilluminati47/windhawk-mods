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
   - a soft-knee limiter patched in front of the page's audio output, so hard
     pulls can't clip the speakers
   - the sound: three ElevenLabs-generated samples (sounds/, regenerate with
     tools/sounds-generate.js) behaving like the original — stretch creak while
     pulling, wobbly boing on let-go, rubber-band slap on snap-backs — with a
     per-face pitch randomizer (window.FACE_PITCH, ±5 semitones on the same seed
     as the colours)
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

/* ---- the sound: an ElevenLabs voice + the real synth's own slap ------------------
   The compiled Pure-Data synth is muted for good in the LIVE page (face.js sends
   every vol_* as 0) but its "slap" layer — the actual original David Li / Dolphin
   Club Audio sound — was captured straight from the same synth run headless in
   Node (tools/render-snap.js drives face-asm.js directly: hv_facesynth_new_with_
   options + hv_sendFloatToReceiver, no browser involved) and bounced to
   sounds/snap.mp3. stretch/letgo are still ElevenLabs sound-effects samples
   (tools/sounds-generate.js) living in sounds/:
     stretch.mp3 — loopable rubbery creak. Runs as a trimmed loop whose gain rides
                   pull VELOCITY (plus a JERK kick on quick reversals, so rubbing
                   the face back and forth reads as friction texture, not just a
                   flat hum), so it behaves like the original: sound while the
                   skin is moving, silence when you hold still. Its rate also eases
                   up slightly the further — and the more jerkily — you pull.
     letgo.mp3   — latex creak snapping back, one-shot on release, played fast
                   (playbackRate) so it's a quick reflex, and force-completed the
                   instant __elasticSnap's real impact lands (see `activeLetgo`)
                   instead of trailing over the smack on its own schedule. Louder
                   the more VICIOUS the stretch-and-release was (peak distance +
                   peak speed of that grab, see `vicious()`).
     snap.mp3    — the ORIGINAL synth's slap, rendered once by tools/render-snap.js
                   (not regenerated at runtime) — one-shot fired by face.js on
                   real snap-backs, volume scaled by `vicious()`.

   THE PITCH RANDOMIZER: every random face rolls window.FACE_PITCH (±5 semitones,
   same seeded rng as the colours — a shared ?seed URL reproduces the voice with
   the face) and it multiplies the playbackRate of ALL THREE samples. Classic
   Morty stays at 1 → the samples exactly as generated. Samples don't have the
   compiled synth's stability limits, so the range is wide and musical.

   THE RULES (kept from every previous kit — why this can't clip or hard-bloop):
   1. one master bus ending in a tanh soft-clip waveshaper — output is
      MATHEMATICALLY bounded (the page limiter above still sits behind it)
   2. every gain change is smoothed and every one-shot fades in over a few ms
   3. every gain is hard-capped in code
   4. the stretch loop rides VELOCITY, so a held pull decays to silence
   5. non-finite input is discarded at the door
   Missing/undecodable samples degrade to silence, never to an exception.

   face.js feeds the clamped drag parameters here every frame
   (window.__elasticAudio) and fires window.__elasticSnap on real snap-backs. */
(function () {
  if (typeof window.AudioContext === "undefined" && typeof window.webkitAudioContext === "undefined") return;

  var ctx = new (window.AudioContext || window.webkitAudioContext)();   // created suspended; resumed on first gesture
  var pVal = null;
  function P() {                                       // the per-load pitch multiplier, read lazily once
    if (pVal === null) {
      var v = +window.FACE_PITCH;
      pVal = isFinite(v) && v > 0.25 && v < 4 ? v : 1;
    }
    return pVal;
  }

  // ---- master bus: sum → tanh soft-clip → out → destination (→ page limiter) --
  var sum = ctx.createGain();
  (function () {
    var shaper = ctx.createWaveShaper();
    var curve = new Float32Array(1024);
    for (var i = 0; i < 1024; i++) {
      var x = (i / 1023) * 4 - 2;                      // input -2..2
      curve[i] = Math.tanh(x * 1.5) / Math.tanh(3);    // normalised soft knee
    }
    shaper.curve = curve;
    shaper.oversample = "2x";
    var out = ctx.createGain();
    out.gain.value = 0.85;
    sum.connect(shaper); shaper.connect(out); out.connect(ctx.destination);
  })();

  // ---- load the kit (starts immediately; page works silently until it lands) --
  var kit = { stretch: null, letgo: null, snap: null };
  Object.keys(kit).forEach(function (name) {
    fetch("sounds/" + name + ".mp3?v=4")
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (ab) { return ctx.decodeAudioData(ab); })
      .then(function (buf) { kit[name] = buf; })
      .catch(function (e) { console.warn("[sound] " + name + " unavailable:", e && e.message); });
  });

  function unlock() { if (ctx.state !== "running") ctx.resume(); }
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("touchstart", unlock, true);
  window.addEventListener("keydown", unlock, true);

  // ---- the stretch loop: starts once, gain rides velocity ----------------------
  var loop = null;
  function getLoop() {
    if (loop || !kit.stretch) return loop;
    var src = ctx.createBufferSource();
    src.buffer = kit.stretch;
    src.loop = true;
    // trim the loop to the middle of the sample so the mp3's edges never seam
    src.loopStart = kit.stretch.duration * 0.12;
    src.loopEnd = kit.stretch.duration * 0.88;
    src.playbackRate.value = P();
    var g = ctx.createGain(); g.gain.value = 0;
    src.connect(g); g.connect(sum);
    src.start(0, src.loopStart);
    loop = { src: src, g: g };
    return loop;
  }

  function oneShot(buf, gain, rate) {
    if (!buf || ctx.state !== "running") return null;
    var t0 = ctx.currentTime;
    var src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, Math.min(gain, 0.9)), t0 + 0.008);  // 8ms fade-in (rule 2)
    src.connect(g); g.connect(sum);
    src.start(t0);
    return { src: src, g: g };
  }

  // peak stretch distance + speed seen since the current/last drag started —
  // read by the letgo and snap one-shots to scale volume to how vicious the
  // pull-and-release actually was, not just a fixed loudness.
  var dragPeak = { dist: 0, vel: 0 };
  function vicious(peak) { return Math.min(1, (peak.dist / 3.5) * 0.55 + (peak.vel / 8) * 0.45); }

  // the let-go creak plays right on release, but the real "impact" (the mesh
  // physically snapping back past rest, __elasticSnap below) lands some
  // physics-dependent moment later. Keep a handle on the playing letgo so
  // the snap can force it to finish exactly when the impact hits, instead of
  // the two overlapping or the creak trailing off on its own schedule.
  var activeLetgo = null;

  var last = { t: 0, dist: 0, dragging: 0, vel: 0 };
  window.__elasticAudio = function (p) {
    if (!isFinite(p.drag_distance) || !isFinite(p.dragging)) return;      // rule 5
    if (!p.dragging && !last.dragging) return;                            // idle
    var now = performance.now();
    var dt = Math.min(Math.max((now - last.t) / 1000, 1 / 240), 0.1);
    last.t = now;
    var dist = Math.min(Math.abs(p.drag_distance), 4);                    // face.js clamps too
    var vel = Math.min(Math.abs(dist - last.dist) / dt, 8);               // stretch speed, capped
    if (p.dragging && !last.dragging) { dragPeak.dist = 0; dragPeak.vel = 0; }  // fresh grab

    var L = getLoop();
    if (L && ctx.state === "running") {
      var T = ctx.currentTime;
      if (p.dragging) {
        var tight = Math.min(dist / 3.5, 1);
        var jerk = Math.min(Math.abs(vel - last.vel), 8);                 // quick reversals = "rub" texture
        // gain rides velocity (+ a jerk kick for rubbing motion), weighted by how stretched we already are (rules 3+4)
        var target = Math.min(0.85, vel * 0.26 + jerk * 0.16) * (0.35 + tight * 0.65);
        L.g.gain.setTargetAtTime(target, T, 0.02);                        // snappier attack picks up quick rubs
        L.src.playbackRate.setTargetAtTime(P() * (0.9 + tight * 0.35 + jerk * 0.05), T, 0.045);
        dragPeak.dist = Math.max(dragPeak.dist, dist);
        dragPeak.vel = Math.max(dragPeak.vel, vel);
      } else {
        L.g.gain.setTargetAtTime(0, T, 0.04);                             // release → loop fades fast
        if (last.dragging) {
          var v = vicious(dragPeak);
          // let-go creak: louder the more vicious the stretch-and-release was, and
          // played fast (playbackRate, not just gain) so it's a quick snap-back
          // reflex rather than a lingering boing — __elasticSnap below cuts it
          // short anyway the instant the real impact lands.
          activeLetgo = oneShot(kit.letgo, 0.22 + v * 0.6, P() * (1.4 - v * 0.2));
          if (activeLetgo) {
            var thisLetgo = activeLetgo;
            activeLetgo.src.onended = function () { if (activeLetgo === thisLetgo) activeLetgo = null; };
          }
        }
      }
    }
    last.dist = dist; last.dragging = p.dragging ? 1 : 0; last.vel = vel;
  };

  // ---- the snap: fired by face.js on real snap-backs ---------------------------
  window.__elasticSnap = function () {
    if (activeLetgo) {
      // the impact just landed — force the still-playing letgo creak to
      // finish right now instead of trailing over the smack (rule 2: fade,
      // never a hard cut, so it's a fast completion, not a click)
      var t0 = ctx.currentTime;
      activeLetgo.g.gain.cancelScheduledValues(t0);
      activeLetgo.g.gain.setTargetAtTime(0, t0, 0.006);
      activeLetgo = null;
    }
    var v = vicious(dragPeak);
    // sharp smack, volume scaled by how far/fast the pull-and-release was
    oneShot(kit.snap, 0.4 + v * 0.5, P() * (0.96 + v * 0.12));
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
  // NOTE: a direct visit to the plain link is always deterministic classic
  // Morty — the 15% chance of landing on it lives on the RANDOMIZER's side
  // (newFace, below): rolling sometimes lands you back on plain Morty instead
  // of a new seed. Visiting the bare URL yourself never rolls anything.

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
  // the pitch roll: random faces get a per-load pitch multiplier, ±5 semitones
  // from the same seeded rng (so a shared ?seed URL reproduces the voice with
  // the face); the classic default face stays at 1 → the samples as generated.
  // It scales the playbackRate of all three ElevenLabs samples in the sound
  // module above — samples have no synth stability limits, so the range is wide.
  window.FACE_PITCH = MODE === "random" ? Math.pow(2, ((rng() - 0.5) * 10) / 12) : 1;
  // the quality roll (0 = Medium, 1 = High — face.js reads window.FACE_QUALITY
  // in place of its baked-in default):
  //   random/seeded face (including the plainLink 15% roll above) -> a
  //     straight coin flip, off the SAME seeded rng as the palette/pitch, so a
  //     shared ?seed URL reproduces the render too
  //   any non-random face (classic Morty "canon", or an explicit ?face=preset)
  //     -> Medium, always — the light default the plain link mostly shows
  window.FACE_QUALITY = MODE === "random" ? (rng() < 0.5 ? 0 : 1) : 0;
  console.log("[tweaks] FACE_TWEAK =", JSON.stringify(result), "mode:", MODE, "pitch:", window.FACE_PITCH.toFixed(3), "quality:", window.FACE_QUALITY === 0 ? "medium" : "high");

  // ---- "New Face" hotkey (button removed — R is the only way to trigger it) ---
  // The palette is baked into the GLSL shader source when the engine boots, so a
  // live recolour isn't possible without a full re-init — instead reload with a
  // fresh ?seed (which also makes every face shareable by URL). The roll has its
  // own 15% chance of landing back on classic Morty instead — the plain bare
  // link, no ?seed= attached, so that outcome stays exactly as short/clean as a
  // direct visit (a direct visit itself never rolls this — see the MODE setup
  // above).
  function newFace() {
    if (Math.random() < 0.15) { location.href = location.pathname; return; }
    var q = new URLSearchParams(location.search);
    q.delete("face"); q.delete("skin"); q.delete("hair"); q.delete("mouth");
    q.set("seed", String((Math.random() * 4294967296) >>> 0));
    location.search = q.toString();
  }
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
  var DEATH_FOV = 0.985 * Math.PI; // death zoom-out target — fixed, NOT tied to r.maxFOV (the
                          // manual wheel-zoom cap, which is now lower), so dying always pulls back
                          // further than scrolling ever can. Stays under Math.PI (the degenerate limit).

  var HEART_COUNT = 9;
  var HEART_VALUE = MAX_HP / HEART_COUNT;

  var hp = MAX_HP, dead = false;

  var hb = document.createElement("div");
  hb.id = "healthbar";
  var heartsMarkup = "";
  for (var hgi = 0; hgi < HEART_COUNT; hgi++) heartsMarkup += '<div class="heart-slot"></div>';
  hb.innerHTML = heartsMarkup;
  document.body.appendChild(hb);
  var heartEls = Array.prototype.slice.call(hb.querySelectorAll(".heart-slot"));

  // ---- heart Lotties -----------------------------------------------------------
  // Each of the 9 hearts is a tiny state machine over 3 shared animation sources
  // (fetched once, same pattern as the sounds/ kit above):
  //   "spawn"  -> hearts/heart.json,       plays ONCE   -> auto-advances to "alive"
  //   "alive"  -> hearts/red-heart.json,   LOOPS forever (the steady/full state)
  //   "broken" -> hearts/broken-heart.json, plays ONCE  -> freezes on its last frame
  // Fresh page load / respawn always starts every heart at "spawn" (hp is always
  // MAX_HP right after a reload, since death always reloads the page — see die()).
  var HEART_JSON = { spawn: null, alive: null, broken: null };
  var heartsAssetsReady = Promise.all([
    fetch("hearts/heart.json").then(function (r) { return r.json(); }),
    fetch("hearts/red-heart.json").then(function (r) { return r.json(); }),
    fetch("hearts/broken-heart.json").then(function (r) { return r.json(); })
  ]).then(function (data) {
    HEART_JSON.spawn = data[0];
    HEART_JSON.alive = data[1];
    HEART_JSON.broken = data[2];
  }).catch(function (e) { console.warn("[hearts] assets unavailable:", e && e.message); });

  function Heart(el) {
    this.el = el;
    this.anim = null;
    this.state = null;
  }
  Heart.prototype.set = function (state) {
    if (this.state === state || !window.lottie || !HEART_JSON.spawn) return;
    this.state = state;
    if (this.anim) { this.anim.destroy(); this.anim = null; }
    var self = this;
    if (state === "spawn") {
      this.anim = lottie.loadAnimation({ container: this.el, renderer: "svg", loop: false, autoplay: true, animationData: HEART_JSON.spawn });
      this.anim.addEventListener("complete", function () { if (self.state === "spawn") self.set("alive"); });
    } else if (state === "alive") {
      this.anim = lottie.loadAnimation({ container: this.el, renderer: "svg", loop: true, autoplay: true, animationData: HEART_JSON.alive });
    } else if (state === "broken") {
      this.anim = lottie.loadAnimation({ container: this.el, renderer: "svg", loop: false, autoplay: true, animationData: HEART_JSON.broken });
      this.anim.addEventListener("complete", function () { if (self.anim) self.anim.goToAndStop(self.anim.totalFrames - 1, true); });
    }
  };

  var hearts = heartEls.map(function (el) { return new Heart(el); });
  heartsAssetsReady.then(function () {
    hearts.forEach(function (h) { h.set("spawn"); });
    renderHealth(); // covers the rare case damage() already fired while assets were still loading
  });

  var flash = document.createElement("div");
  flash.id = "death-flash";
  document.body.appendChild(flash);

  function renderHealth() {
    // No half-broken hearts: hp is approximated onto 9 slots, and the first hit
    // that dips into a heart's range breaks that heart immediately, however
    // small the hit — it's either full/alive or gone/broken, nothing between.
    var alive = Math.max(0, Math.min(HEART_COUNT, Math.floor(Math.max(0, hp) / HEART_VALUE + 1e-6)));
    for (var i = 0; i < HEART_COUNT; i++) {
      var wantBroken = i >= alive;
      var h = hearts[i];
      if (wantBroken && h.state !== "broken") h.set("broken");
      else if (!wantBroken && h.state === "broken") h.set("spawn"); // safety net if hp is ever restored
    }
  }
  renderHealth();

  function die() {
    if (dead) return;
    dead = true;
    // the face gives out: force-release any in-flight grab, then make the
    // canvas ungrabbable so a 0-health morty can't be stretched — or wheel-
    // zoomed — mid-death (pointer-events:none also blocks the wheel listener).
    // The engine binds mousedown/touchstart to the canvas (mouseup lives on
    // document and ignores its event), so a synthetic release is safe.
    document.dispatchEvent(new MouseEvent("mouseup"));
    var cv = document.querySelector("canvas");
    if (cv) {
      try { cv.dispatchEvent(new TouchEvent("touchcancel", { cancelable: true })); } catch (e) {}
      cv.style.pointerEvents = "none";
    }
    // Death = a real camera ZOOM-OUT, driven on the engine's own FOV — NOT a
    // CSS pixel-shrink of the canvas. A CSS scale only shrinks whatever crop is
    // on screen, so dying while zoomed IN just shrank the close-up and revealed
    // nothing behind it. Widening the FOV instead pulls the camera back through
    // the actual 3D scene: the head recedes and the whole head + sky come into
    // view, exactly like zooming out by hand, from wherever you were. The canvas
    // stays full-screen the whole time, so its real background always fills the
    // frame — no black to cover, no CSS sky needed. Already zoomed out? fovEnd
    // isn't wider than now, so it just white-flashes (nothing to reveal).
    // fovEnd is DEATH_FOV, a fixed constant deliberately wider than r.maxFOV (the
    // manual wheel-zoom cap) — death always shrinks Morty further than you can
    // ever get by scrolling out yourself.
    // Flash + reload are fired from INSIDE the zoom loop's own last frame — not
    // a parallel setTimeout — so there's no independent clock racing the zoom.
    // The instant Morty finishes shrinking, this same frame whites out and
    // kicks off the next seed. No hang, no gap.
    function finish() {
      // face.css's #death-flash.on animation is now a fast .09s fade to a SOLID
      // held white (no more fade-back-out pulse). Listen for animationend (this
      // is a CSS animation, not a transition) so the reload fires the instant
      // it's actually fully white — not a guessed delay that could cut in early
      // (while still translucent) or late (a visible hang on solid white).
      flash.classList.add("on");
      var rolled = false;
      function roll() {
        if (rolled) return;
        rolled = true;
        flash.removeEventListener("animationend", roll);
        newFace();
      }
      flash.addEventListener("animationend", roll);
      setTimeout(roll, 150); // safety net if animationend never fires
    }
    var r = window.__faceRenderer;
    if (r && typeof r.fov === "number") {
      var fov0 = r.fov;
      var fovEnd = DEATH_FOV;
      if (fovEnd > fov0 + 1e-3) {
        var t0 = performance.now(), DUR = 460;
        (function zoom() {
          var k = Math.min((performance.now() - t0) / DUR, 1);
          var e = k * k * k;                       // easeInCubic — keeps accelerating right up
                                                     // to the last frame, so it never visibly
                                                     // decelerates/"stops" before the flash fires
          // set BOTH so the engine's own fov→targetFOV lerp can't fight it
          r.fov = r.targetFOV = fov0 + (fovEnd - fov0) * e;
          if (k < 1 && dead) requestAnimationFrame(zoom);
          else finish();                           // fully shrunk THIS frame -> flash + reload now
        })();
        return;
      }
    }
    finish(); // nothing to zoom out (already at/past DEATH_FOV) -> flash + reload immediately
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
  function isUI(t) { return t && t.closest && t.closest("#quality-container,#healthbar,#credits"); }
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

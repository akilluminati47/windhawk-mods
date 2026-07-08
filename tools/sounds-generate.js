#!/usr/bin/env node
/**
 * Elastic Face — ElevenLabs Sound Effects Generator
 *
 * Usage:
 *   node tools/sounds-generate.js            (key from ../.elevenlabs-key or env)
 *   node tools/sounds-generate.js <KEY>
 *   node tools/sounds-generate.js --force    (regenerate even if files exist)
 *
 * Generates the three gameplay sounds into sounds/ as mp3:
 *   stretch.mp3  — loopable rubbery creak, gain rides pull VELOCITY in tweaks.js
 *   letgo.mp3    — wobbly rubber boing, one-shot on release
 *   snap.mp3     — rubber-band slap, one-shot on real snap-backs
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT_DIR = path.join(ROOT, "sounds");
const KEY_FILE = path.join(ROOT, ".elevenlabs-key");
const FORCE = process.argv.includes("--force");
const argKey = process.argv.find((a) => /^sk_/.test(a));
const API_KEY = argKey || process.env.ELEVENLABS_API_KEY ||
  (fs.existsSync(KEY_FILE) ? fs.readFileSync(KEY_FILE, "utf8").trim() : null);
const API_URL = "https://api.elevenlabs.io/v1/sound-generation";

if (!API_KEY) {
  console.error("ERROR: no key — put it in .elevenlabs-key, pass as arg, or set ELEVENLABS_API_KEY");
  process.exit(1);
}
if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

// dur: duration_seconds (0.5–22), pi: prompt_influence (0–1, higher = more literal)
const SOUNDS = [
  {
    name: "stretch",
    dur: 3.0,
    pi: 0.8,
    loop: true,
    prompt:
      "Continuous rubbery stretching creak, elastic skin pulled taut and still stretching, " +
      "squeaky rubber balloon friction groan, constant sustained tension, seamless loop, " +
      "no silence, no impacts, no beginning or end",
  },
  {
    name: "letgo",
    dur: 0.9,
    pi: 0.85,
    peakDb: -3,
    prompt:
      "Stretched latex rubber skin recoiling and snapping back into place, the same " +
      "squeaky rubbery friction creak texture as a taut balloon skin but running quickly " +
      "in reverse, tight elastic release with a brief springy flutter at the very end, " +
      "dry and tactile, no cartoon boing, no jelly wobble, short",
  },
  {
    name: "snap",
    dur: 0.5,
    pi: 0.95,
    peakDb: -1,
    prompt:
      "Single sharp dry rubber band slap against bare skin, very loud punchy smack with a " +
      "hard crisp transient attack, tight percussive thwack, forceful high-energy impact, " +
      "no reverb, no tail, instant decay",
  },
];

// Re-encode to a consistent peak level so API loudness variance (esp. on short
// one-shots like snap) can't leave a sample nearly inaudible at runtime.
function normalize(outPath, targetPeakDb) {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); }
  catch (e) { console.warn("  (ffmpeg not found — skipping loudness normalization)"); return; }

  const probe = spawnSync("ffmpeg", ["-i", outPath, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  const report = (probe.stderr || "") + (probe.stdout || "");
  const m = report.match(/max_volume:\s*(-?\d+(\.\d+)?) dB/);
  if (!m) { console.warn("  (couldn't measure loudness — skipping normalization)"); return; }
  const maxDb = parseFloat(m[1]);
  const gainDb = targetPeakDb - maxDb;
  if (Math.abs(gainDb) < 0.3) return; // already close enough
  const tmpPath = outPath + ".tmp.mp3";
  execFileSync("ffmpeg", ["-y", "-i", outPath, "-af", `volume=${gainDb}dB`, tmpPath], { stdio: "ignore" });
  fs.renameSync(tmpPath, outPath);
  console.log("  norm  gain " + gainDb.toFixed(1) + "dB (peak was " + maxDb.toFixed(1) + "dB -> " + targetPeakDb + "dB)");
}

async function generate(sound) {
  const outPath = path.join(OUT_DIR, sound.name + ".mp3");
  if (fs.existsSync(outPath) && !FORCE) {
    console.log("  skip  " + sound.name + ".mp3 (exists; --force to regen)");
    return;
  }
  console.log("  gen   " + sound.name + ".mp3 (" + sound.dur + "s) ...");
  const resp = await fetch(API_URL, {
    method: "POST",
    headers: { "xi-api-key": API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      text: sound.prompt,
      duration_seconds: sound.dur,
      prompt_influence: sound.pi,
    }),
  });
  if (!resp.ok) throw new Error("API " + resp.status + ": " + (await resp.text()));
  const buf = Buffer.from(await resp.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  console.log("  saved " + sound.name + ".mp3 (" + buf.length + " bytes)");
  if (sound.peakDb !== undefined) normalize(outPath, sound.peakDb);
}

(async () => {
  console.log("\nElastic Face sound generator — " + SOUNDS.length + " sounds -> sounds/\n");
  let failed = 0;
  for (const s of SOUNDS) {
    try { await generate(s); }
    catch (e) { console.error("  ERROR " + s.name + ": " + e.message); failed++; }
    await new Promise((r) => setTimeout(r, 600));
  }
  console.log(failed ? "\nDone with " + failed + " failure(s)." : "\nDone.");
  process.exit(failed ? 1 : 0);
})();

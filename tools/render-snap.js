#!/usr/bin/env node
/**
 * Elastic Face — headless render of the REAL Elastic Man snap/slap sound
 *
 * The compiled Pure-Data synth (David Li / Dolphin Club Audio's original
 * face-wasm.wasm patch) is muted in the live page, but its actual "slap"
 * layer is still the authentic original sound. This drives the same synth
 * headless via the asm.js build (face-asm.js, runs outside the browser) to
 * capture just that layer in isolation and bounce it to sounds/snap.mp3 —
 * no AI generation involved, this IS the original.
 *
 * Usage: node tools/render-snap.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT_WAV = path.join(ROOT, "sounds", "snap.wav");
const OUT_MP3 = path.join(ROOT, "sounds", "snap.mp3");

// receiver name -> hash, lifted straight from face.js's own table
const RECV = {
  area: 4151558017, average_eye_speed_left: 3085292019, average_eye_speed_right: 3570594550,
  average_speed: 391381125, drag_delta_x: 3329552188, drag_delta_y: 267539172,
  drag_delta_z: 3741941297, drag_distance: 920435809, dragging: 308932237,
  eye_volume_left: 4022162512, eye_volume_right: 268517835, init: 3057527446,
  quality: 2140652628, slap: 1362531630, vol_gloop: 2641398440, vol_master: 101509169,
  vol_slap: 1010567384, vol_slosh: 4260744706, vol_stretch: 4033315804, volume: 2976130901,
};

const FaceLibAsm = require(path.join(ROOT, "face-asm.js"));

FaceLibAsm({}).then(function (Module) {
  const SR = 44100;
  const BLOCK = 2048;
  const ctx = Module._hv_facesynth_new_with_options(SR, 1000, 1000, 0);
  const nOut = Module._hv_getNumOutputChannels(ctx);
  const bufLen = BLOCK * nOut;
  const ptr = Module._malloc(bufLen * Float32Array.BYTES_PER_ELEMENT);
  const buf = new Float32Array(Module.HEAPF32.buffer, ptr, bufLen);

  function setParam(name, val) {
    Module._hv_sendFloatToReceiver(ctx, RECV[name], val);
  }
  function processBlock() {
    Module._hv_processInline(ctx, null, buf.byteOffset, BLOCK);
    // channel 0 only (planar layout: chan t occupies [t*BLOCK, (t+1)*BLOCK))
    return buf.slice(0, BLOCK);
  }

  // the compiled patch needs one "init" bang to wake its internal state up
  // (the browser only sends this on a NaN-recovery path, but headless we
  // start cold) — without it every receiver is silently ignored.
  setParam("init", 500);
  for (let i = 0; i < 3; i++) processBlock();

  // authentic original mix (from the pre-mute build): vol_master .6, vol_slap .4 —
  // isolate the slap layer by muting the other three drone/creak layers.
  setParam("vol_master", 0.6);
  setParam("vol_slap", 0.4);
  setParam("vol_gloop", 0);
  setParam("vol_slosh", 0);
  setParam("vol_stretch", 0);
  setParam("area", 25);
  setParam("volume", 25);

  const chunks = [];
  // the slap layer only fires from a real release: ramp a drag up first
  // (dragging=1, growing distance + a delta vector), then release + bang
  // "slap" together, exactly like face.js's own audioParameters sequence.
  setParam("dragging", 1);
  for (let d = 1; d <= 10; d++) {
    setParam("drag_distance", d * 0.3);
    setParam("drag_delta_x", 0.05);
    setParam("drag_delta_y", 0.02);
    setParam("drag_delta_z", 0.01);
    chunks.push(processBlock());
  }
  setParam("dragging", 0);
  setParam("slap", 1); // the bang that fires the slap hit
  // capture ~1.2s of decay after the trigger
  const blocksNeeded = Math.ceil((SR * 1.2) / BLOCK);
  for (let i = 0; i < blocksNeeded; i++) chunks.push(processBlock());

  let samples = new Float32Array(chunks.length * BLOCK);
  chunks.forEach((c, i) => samples.set(c, i * BLOCK));

  // trim leading silence up to just before the transient, and trailing silence after decay
  const THRESH = 0.001;
  let start = 0;
  while (start < samples.length && Math.abs(samples[start]) < THRESH) start++;
  start = Math.max(0, start - Math.round(SR * 0.005)); // keep a hair of pre-roll
  let end = samples.length;
  while (end > start && Math.abs(samples[end - 1]) < THRESH) end--;
  end = Math.min(samples.length, end + Math.round(SR * 0.02));
  samples = samples.slice(start, end);

  console.log("captured", (samples.length / SR).toFixed(3) + "s after trim");

  writeWav(OUT_WAV, samples, SR);
  console.log("wrote", OUT_WAV);

  const enc = spawnSync("ffmpeg", ["-y", "-i", OUT_WAV, "-ar", "44100", "-b:a", "192k", OUT_MP3]);
  if (enc.status !== 0) {
    console.error(enc.stderr.toString());
    process.exit(1);
  }
  fs.unlinkSync(OUT_WAV);
  console.log("encoded", OUT_MP3);

  normalize(OUT_MP3, -1);
});

// bring the raw synth capture (a real recorded transient, well below 0dBFS)
// up to the same peak level as the rest of the kit.
function normalize(outPath, targetPeakDb) {
  const probe = spawnSync("ffmpeg", ["-i", outPath, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  const report = (probe.stderr || "") + (probe.stdout || "");
  const m = report.match(/max_volume:\s*(-?\d+(\.\d+)?) dB/);
  if (!m) { console.warn("couldn't measure loudness — leaving as-is"); return; }
  const maxDb = parseFloat(m[1]);
  const gainDb = targetPeakDb - maxDb;
  console.log("measured peak " + maxDb.toFixed(1) + "dB -> gain " + gainDb.toFixed(1) + "dB -> " + targetPeakDb + "dB");
  if (Math.abs(gainDb) < 0.3) return;
  const tmp = outPath + ".tmp.mp3";
  spawnSync("ffmpeg", ["-y", "-i", outPath, "-af", `volume=${gainDb}dB`, tmp]);
  fs.renameSync(tmp, outPath);
}

function writeWav(outPath, floatSamples, sampleRate) {
  const int16 = new Int16Array(floatSamples.length);
  for (let i = 0; i < floatSamples.length; i++) {
    const s = Math.max(-1, Math.min(1, floatSamples[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const dataSize = int16.length * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  fs.writeFileSync(outPath, Buffer.concat([header, Buffer.from(int16.buffer)]));
}

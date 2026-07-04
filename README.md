# .face — Elastic Man clone with a random face

A self-contained clone of David Li's **Elastic Man** (the stretchy Morty face from
adultswim.com/etcetera/elastic-man), tweaked so the face is a **random colour every
reload** instead of Morty.

**Live:** https://elastic-man-randomizer.pages.dev/ — also playable in-world on the
east wall of the [gallery](https://github.com/akilluminati47/frutiger-gallery) as an
interactive live screen.

## Run it
Double-click `serve.bat` (serves at http://localhost:8137 and opens the browser),
or run `python -m http.server 8137` in this folder. It needs a local server —
opening `index.html` directly via `file://` won't load the WebAssembly.

## Files
| file | what it is |
|------|------------|
| `index.html` | page shell (loads `tweaks.js` **before** `face.js`) |
| `face.css` | styling |
| `face.js` | game engine + all GLSL shaders (inlined). Patched to read colours from `window.FACE_TWEAK` |
| `face-wasm.wasm` | compiled physics/render engine (used by modern browsers) |
| `face-asm.js` | asm.js fallback for browsers without WebAssembly |
| `pull.png` | the "pull the skin" hint image |
| `tweaks.js` | **the tweak** — sets `window.FACE_TWEAK = { skin, hair, mouth }`, adds the 🎲 New Face button and the output limiter |

## How the tweak works
The engine builds the whole face from three RGB colours. The eye tint and the
background gradient auto-derive from the skin colour, so changing `skin` recolours
most of the face for free. `face.js` now reads them from `window.FACE_TWEAK` and
falls back to the original Morty palette if `tweaks.js` is absent.

## Applying your own tweaks
Everything lives in `tweaks.js` (top of file):

- **Random each reload** — default (`MODE = "random"`).
- **A fixed custom face** — set `MODE = "custom"` and edit `CUSTOM`.
- **A built-in preset** — set `MODE = "preset:alien"` (also: `zombie`, `demon`,
  `smurf`, `ghost`, `tan`, `gold`, `morty`).

Or override from the URL without editing anything:
- `?face=alien` — load a preset · `?face=random` — force random
- `?skin=90,200,120` — raw RGB (each channel 0-255); `hair` / `mouth` optional
- `?seed=42` — repeatable random palette

## In-page extras
- **🎲 New Face button** (bottom-left, or press **R**) — rolls a fresh random face.
  Colours are baked into the shaders at boot, so it reloads with a new `?seed`,
  which also means every face you land on is shareable by copying the URL.
- **Output limiter** — the engine used to wire its synth straight into the
  speakers, so hard pulls clipped. `tweaks.js` now slips a trim + 20:1 fast-attack
  compressor in front of the output, so big stretches stay loud but clean.

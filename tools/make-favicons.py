#!/usr/bin/env python3
"""
Build a robust favicon/PWA icon set from morty-cutout.png (the transparent
flat-cartoon Morty cutout) plus a new OG/Twitter card that mimics the live
page's own look: black background, Helvetica/Arial text, the face large.
"""
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = r"C:\Users\Mini PC\Desktop\Webpages - Projects\.face"
SRC = ROOT + r"\morty-cutout.png"
BG = (0, 0, 0, 255)  # matches face.css body{background:#000}

face = Image.open(SRC).convert("RGBA")

# tight-crop to the opaque content so every derived icon has consistent,
# minimal padding instead of inheriting the source's own margins
alpha = np.array(face)[:, :, 3]
ys, xs = np.where(alpha > 10)
x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
face = face.crop((x0, y0, x1 + 1, y1 + 1))
fw, fh = face.size


def square_on_black(size, pad_frac=0.09):
    """Solid-black square canvas (matches the page background) with the
    face centered and padded — used for icons that get their own chrome
    (home-screen tiles, PWA icons) where transparency looks bad."""
    canvas = Image.new("RGBA", (size, size), BG)
    inner = int(size * (1 - 2 * pad_frac))
    scale = inner / max(fw, fh)
    resized = face.resize((round(fw * scale), round(fh * scale)), Image.LANCZOS)
    ox = (size - resized.width) // 2
    oy = (size - resized.height) // 2
    canvas.alpha_composite(resized, (ox, oy))
    return canvas


def transparent_square(size, pad_frac=0.04):
    """Transparent square — for browser-tab favicons, which should adapt to
    the browser's own light/dark chrome rather than carry a black box."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = int(size * (1 - 2 * pad_frac))
    scale = inner / max(fw, fh)
    resized = face.resize((max(1, round(fw * scale)), max(1, round(fh * scale))), Image.LANCZOS)
    ox = (size - resized.width) // 2
    oy = (size - resized.height) // 2
    canvas.alpha_composite(resized, (ox, oy))
    return canvas


# ---- browser-tab favicons (transparent, adapt to tab chrome) ----
fav16 = transparent_square(16)
fav32 = transparent_square(32)
fav48 = transparent_square(48)
fav16.save(ROOT + r"\favicon-16x16.png")
fav32.save(ROOT + r"\favicon-32x32.png")
fav48.save(ROOT + r"\favicon-48x48.png")
# multi-res .ico
fav16.save(ROOT + r"\favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)],
           append_images=[fav32, fav48])

# ---- home-screen / PWA icons (solid black, matches page bg) ----
apple = square_on_black(180)
apple.convert("RGB").save(ROOT + r"\apple-touch-icon.png")  # iOS ignores alpha; keep it opaque RGB

icon192 = square_on_black(192)
icon512 = square_on_black(512)
icon192.save(ROOT + r"\icon-192.png")
icon512.save(ROOT + r"\icon-512.png")

# ---- site.webmanifest ----
import json
manifest = {
    "name": "Elastic Face",
    "short_name": "Elastic Face",
    "icons": [
        {"src": "icon-192.png", "sizes": "192x192", "type": "image/png"},
        {"src": "icon-512.png", "sizes": "512x512", "type": "image/png"},
    ],
    "theme_color": "#000000",
    "background_color": "#000000",
    "display": "standalone",
}
with open(ROOT + r"\site.webmanifest", "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)

print("favicons written")

# ============================================================================
# OG / Twitter card — 1200x630, dark navy radial gradient (matches the
# original OG card's backdrop), face centered large, "pull the skin" caption
# centered underneath in white Arial (matches the page's own font stack).
# ============================================================================
W, H = 1200, 630

def make_navy_gradient(w, h):
    cx, cy = w / 2, h / 2
    max_dist = (cx ** 2 + cy ** 2) ** 0.5
    center_c = np.array([36, 80, 144.0])
    edge_c = np.array([8, 20, 40.0])
    yy, xx = np.mgrid[0:h, 0:w]
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / max_dist
    dist = np.clip(dist, 0, 1)[:, :, None]
    grad = center_c * (1 - dist) + edge_c * dist
    return Image.fromarray(grad.astype(np.uint8), "RGB")

card = make_navy_gradient(W, H)
draw = ImageDraw.Draw(card)

# face centered, large
target_h = 420
scale = target_h / fh
face_big = face.resize((round(fw * scale), round(fh * scale)), Image.LANCZOS)
face_x = (W - face_big.width) // 2
face_y = 55
card.paste(face_big, (face_x, face_y), face_big)

subtitle_font = ImageFont.truetype(r"C:\Windows\Fonts\arial.ttf", 46)
caption = "pull the skin"
bbox = draw.textbbox((0, 0), caption, font=subtitle_font)
cap_w = bbox[2] - bbox[0]
draw.text(((W - cap_w) // 2, face_y + face_big.height + 34), caption, font=subtitle_font, fill=(255, 255, 255))

OUT_OG = ROOT + r"\og-card.png"
card.save(OUT_OG)
print("saved", OUT_OG, card.size)

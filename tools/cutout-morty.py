#!/usr/bin/env python3
"""
Cut the white background out of the Morty mask reference image, then reseal
the black outline ring at its own established thickness so it reads as a
clean, unbroken band — which also erases the brand-watermark text sitting
on top of it, since that text is just interrupting the same band.
"""
import numpy as np
from PIL import Image
from scipy import ndimage

SRC = r"C:\Users\Mini PC\Downloads\rick-and-morty-mouse-mat-morty-113698_1024x1024.webp"
OUT = r"C:\Users\Mini PC\Desktop\Webpages - Projects\.face\morty-cutout.png"

im = Image.open(SRC).convert("RGBA")
arr = np.array(im).astype(np.float32)
rgb = arr[:, :, :3]
h, w = rgb.shape[:2]

min_ch = rgb.min(axis=2)

# ---- 1. cut the background: flood the near-white region connected to the
# image border (so the white EYES, which aren't touching the border, are
# left alone), then feather a soft ring at the true silhouette edge so there
# is no white/dark fringe.
core_bg = min_ch >= 250
labeled, _ = ndimage.label(core_bg, structure=np.ones((3, 3)))
border_labels = set(labeled[0, :]) | set(labeled[-1, :]) | set(labeled[:, 0]) | set(labeled[:, -1])
border_labels.discard(0)
bg_mask = np.isin(labeled, list(border_labels))

alpha = np.full((h, w), 255.0, dtype=np.float32)
alpha[bg_mask] = 0.0

dilated = ndimage.binary_dilation(bg_mask, iterations=3)
ring = dilated & ~bg_mask
ring_alpha = np.clip((250.0 - min_ch) / (250.0 - 170.0), 0.0, 1.0) * 255.0
alpha[ring] = ring_alpha[ring]

arr[:, :, 3] = alpha

# ---- 2. reseal the black outline ring at its own thickness ----------------
# measured off two clean spots (top of head, side of head) at ~12-13px in
# this 800x800 source — every pixel within that distance of the outer
# silhouette edge gets forced to pure black, which re-covers the watermark
# text sitting on the band without needing to hunt down its exact glyphs.
BAND_T = 13
object_mask = alpha > 0
dist_to_edge = ndimage.distance_transform_edt(object_mask)
band = object_mask & (dist_to_edge <= BAND_T)
arr[band, 0] = 0
arr[band, 1] = 0
arr[band, 2] = 0

out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")
out.save(OUT)
print("saved", OUT, out.size)

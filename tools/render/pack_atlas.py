"""
Pack rendered FX frames into flipbook atlases for the game.

    python3 tools/render/pack_atlas.py <frames_root> <out_dir> [--cell 256] [--quality 82] [--skip 1] [--soften explosion=7]

<frames_root> holds one folder per flipbook (e.g. explosion_0/0001.png … + meta.json, as written by
tools/render/fx.py). Writes <out_dir>/<name>.webp (frames left→right, top→bottom) and
<out_dir>/manifest.json: { "<effect>": [ {file, cols, rows, frames, anchor}, … ] }.
`anchor` is the source point's vertical offset from the frame centre, in frame heights.

--skip drops each flipbook's first frames: Mantaflow's first frame is the raw source fill (an opaque,
uncoloured blob). --soften blurs the solid core of an effect's first K frames, fading out over them:
the explosion's early fire comes from the coarse base grid before the noise upres has detail, so its
core shows voxel blocks.
"""
import argparse
import json
import math
import os

import numpy as np
from PIL import Image, ImageFilter

ap = argparse.ArgumentParser()
ap.add_argument("root")
ap.add_argument("out")
ap.add_argument("--cell", type=int, default=256)
ap.add_argument("--quality", type=int, default=82)
ap.add_argument("--skip", type=int, default=1)
ap.add_argument("--soften", action="append", default=[], help="effect=K: blur the core of the first K frames")
ap.add_argument("--merge", action="store_true", help="merge into existing out/manifest.json instead of replacing it")
a = ap.parse_args()
soften = {k: int(v) for k, v in (x.split("=") for x in a.soften)}


def soften_core(im: Image.Image, radius: float) -> Image.Image:
    """Blur where the frame is (nearly) opaque; keep the wispy edges sharp. Premultiplied, so no halos."""
    px = np.asarray(im, dtype=np.float32) / 255
    alpha = px[..., 3:4]
    pre = np.concatenate([px[..., :3] * alpha, alpha], axis=-1)
    blur = np.asarray(Image.fromarray((pre * 255).astype(np.uint8), "RGBA").filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255
    mask = np.clip((alpha - 0.6) / 0.35, 0, 1) ** 1.5
    out = pre * (1 - mask) + blur * mask
    a_ = np.clip(out[..., 3:4], 1e-4, 1)
    rgb = np.clip(out[..., :3] / a_, 0, 1)
    return Image.fromarray((np.concatenate([rgb, out[..., 3:4]], axis=-1) * 255).round().astype(np.uint8), "RGBA")

os.makedirs(a.out, exist_ok=True)

manifest_path = os.path.join(a.out, "manifest.json")
manifest: dict = json.load(open(manifest_path)) if a.merge and os.path.isfile(manifest_path) else {}
for name in sorted(os.listdir(a.root)):
    d = os.path.join(a.root, name)
    meta_path = os.path.join(d, "meta.json")
    if not os.path.isfile(meta_path):
        continue
    meta = json.load(open(meta_path))
    frames = sorted(f for f in os.listdir(d) if f.endswith(".png"))[a.skip :]
    soft = soften.get(meta["effect"], 0)
    if len(frames) < 2:
        print(f"skip {name}: {len(frames)} frames")
        continue
    cols = math.ceil(math.sqrt(len(frames)))
    rows = math.ceil(len(frames) / cols)
    atlas = Image.new("RGBA", (cols * a.cell, rows * a.cell), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        im = Image.open(os.path.join(d, f)).convert("RGBA")
        if im.size != (a.cell, a.cell):
            im = im.resize((a.cell, a.cell), Image.LANCZOS)
        if i < soft:
            im = soften_core(im, (a.cell / 256) * (6.0 * (1 - i / soft) + 0.8))
        atlas.paste(im, ((i % cols) * a.cell, (i // cols) * a.cell))
    file = f"{name}.webp"
    atlas.save(os.path.join(a.out, file), "WEBP", quality=a.quality, method=6, exact=False)
    anchor = (meta["src_z"] - meta["center_z"]) * math.cos(math.radians(meta["tilt"])) / meta["side"]
    entry = dict(file=file, cols=cols, rows=rows, frames=len(frames), anchor=round(anchor, 4))
    arr = [e for e in manifest.get(meta["effect"], []) if e["file"] != file]
    arr.append(entry)
    arr.sort(key=lambda e: e["file"])
    manifest[meta["effect"]] = arr
    kb = os.path.getsize(os.path.join(a.out, file)) / 1024
    print(f"{file}: {len(frames)} frames, {cols}x{rows} @ {a.cell}px, {kb:.0f} KB")
json.dump(manifest, open(manifest_path, "w"), indent=1)
print("manifest:", {k: len(v) for k, v in manifest.items()})

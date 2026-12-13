"""
Tileable surface-detail textures for the diorama (stone, plaster, wood, roof tiles, metal, concrete).

    python3 tools/render/surfaces.py [--size 512] [--out app/public/tex] [--preview preview.png]

Each layer is RGB: R = albedo detail (0.5 = neutral; the game multiplies it into the existing colour),
G/B = tangent-space normal x/y. Everything is built from periodic noise (FFT-filtered white noise,
wrapped Voronoi) so every layer tiles seamlessly. Layers are stacked vertically into one image;
their order is LAYERS below and must match app/src/scene/world/surface.ts.
"""
import argparse
import os

import numpy as np
from PIL import Image

LAYERS = ["plaster", "stone", "wood", "tile", "metal", "concrete"]

ap = argparse.ArgumentParser()
ap.add_argument("--size", type=int, default=512)
ap.add_argument("--out", default="app/public/tex")
ap.add_argument("--preview", default="")
a = ap.parse_args()
N = a.size
yy, xx = np.mgrid[0:N, 0:N] / N  # v (rows), u (cols) in [0, 1)


def fbm(seed, lo, hi, beta=1.0):
    """Periodic band-limited noise, unit variance. lo/hi are in cycles per tile."""
    rng = np.random.default_rng(seed)
    f = np.fft.fftfreq(N) * N
    fr = np.sqrt(f[None, :] ** 2 + f[:, None] ** 2)
    amp = np.where((fr >= lo) & (fr <= hi), np.maximum(fr, 1e-6) ** -beta, 0.0)
    out = np.real(np.fft.ifft2(np.fft.fft2(rng.standard_normal((N, N))) * amp))
    return out / (out.std() + 1e-9)


def voronoi(seed, cells):
    """Wrapped Voronoi: returns (F1, F2) distances in tile units."""
    rng = np.random.default_rng(seed)
    pts = rng.random((cells, 2))
    f1 = np.full((N, N), 9.0)
    f2 = np.full((N, N), 9.0)
    for px, py in pts:
        dx = np.abs(xx - px)
        dx = np.minimum(dx, 1 - dx)
        dy = np.abs(yy - py)
        dy = np.minimum(dy, 1 - dy)
        d = np.sqrt(dx * dx + dy * dy)
        f2 = np.where(d < f1, f1, np.minimum(f2, d))
        f1 = np.minimum(f1, d)
    return f1, f2


def normal_xy(h, strength):
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5 * N / 64
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 0.5 * N / 64
    nx, ny, nz = -dx * strength, dy * strength, np.ones_like(h)  # image rows grow downwards; +v is up
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    return nx / ln, ny / ln


def layer_plaster():
    lumps = fbm(1, 2, 24, 1.6)
    fine = fbm(2, 60, N / 2, 0.3)
    stain = fbm(3, 1, 6, 2.0)
    alb = 0.5 + 0.05 * stain + 0.025 * fine + 0.02 * lumps
    h = 0.5 * lumps + 0.3 * fine
    return alb, h, 0.9


def layer_stone():
    grain = fbm(11, 6, N / 2, 0.9)
    broad = fbm(12, 1, 6, 2.0)
    f1, f2 = voronoi(13, 26)
    crack = np.exp(-(f2 - f1) / 0.006)
    pits = np.clip(fbm(14, 40, 160, 0.2) - 2.1, 0, None)
    alb = 0.5 + 0.07 * grain + 0.06 * broad - 0.22 * crack - 0.1 * pits
    h = 0.35 * grain + 0.2 * broad - 1.2 * crack - 0.6 * pits
    return alb, h, 1.3


def layer_wood():
    planks = 4
    row = np.floor(yy * planks)
    rng = np.random.default_rng(21)
    tone = rng.uniform(-1, 1, planks)[row.astype(int)]
    vloc = yy * planks - row
    seam = np.exp(-np.minimum(vloc, 1 - vloc) / 0.012)
    warp = fbm(22, 1, 5, 2.0)
    grain = np.sin(2 * np.pi * (yy * 46 + 0.35 * warp + 0.15 * fbm(23, 2, 12, 1.5)))
    fibres = fbm(24, 30, N / 2, 0.5)
    alb = 0.5 + 0.06 * grain + 0.07 * tone + 0.025 * fibres - 0.28 * seam
    h = 0.12 * grain + 0.1 * fibres - 1.0 * seam
    return alb, h, 1.0


def layer_tile():
    rows, per_row = 8, 6
    r = np.floor(yy * rows)
    vloc = yy * rows - r
    shift = (r % 2) * 0.5
    ucell = xx * per_row + shift
    c = np.floor(ucell) % per_row
    uloc = ucell - np.floor(ucell)
    rng = np.random.default_rng(31)
    tone = rng.uniform(-1, 1, (rows, per_row))[r.astype(int), c.astype(int)]
    # rounded rows with dark seams between rows and between tiles: direction-agnostic,
    # so it reads the same on both slopes of a roof
    bump = np.sqrt(np.clip(np.sin(np.pi * vloc), 0, 1))
    side = np.exp(-np.minimum(uloc, 1 - uloc) / 0.025)
    gap = np.exp(-np.minimum(vloc, 1 - vloc) / 0.02)
    grit = fbm(32, 40, N / 2, 0.4)
    alb = 0.5 + 0.08 * tone + 0.08 * (bump - 0.7) - 0.18 * gap - 0.12 * side + 0.02 * grit
    h = 0.9 * bump - 0.5 * side + 0.08 * grit
    return alb, h, 1.4


def layer_metal():
    rng = np.random.default_rng(41)
    dirt = np.clip(fbm(42, 2, 10, 1.8), 0, None)
    speck = fbm(43, 50, N / 2, 0.3)
    scratch = Image.new("L", (N, N), 0)
    from PIL import ImageDraw

    dr = ImageDraw.Draw(scratch)
    for _ in range(140):
        x0, y0 = rng.random(2) * N
        ang = rng.normal(0.3, 0.6)
        ln = rng.uniform(8, 60) * N / 512
        x1, y1 = x0 + np.cos(ang) * ln, y0 + np.sin(ang) * ln
        for ox in (-N, 0, N):  # draw wrapped copies so the layer still tiles
            for oy in (-N, 0, N):
                dr.line([(x0 + ox, y0 + oy), (x1 + ox, y1 + oy)], fill=int(rng.uniform(90, 200)), width=1)
    sc = np.asarray(scratch, dtype=np.float64) / 255
    alb = 0.5 + 0.02 * speck - 0.1 * dirt + 0.16 * sc
    h = 0.15 * speck - 0.3 * sc
    return alb, h, 0.7


def layer_concrete():
    blot = fbm(51, 1, 8, 1.8)
    fine = fbm(52, 40, N / 2, 0.3)
    pores = np.clip(fbm(53, 60, 200, 0.1) - 2.0, 0, None)
    vloc = (yy * 2) % 1
    form = np.exp(-np.minimum(vloc, 1 - vloc) / 0.006)
    alb = 0.5 + 0.05 * blot + 0.03 * fine - 0.18 * pores - 0.08 * form
    h = 0.25 * fine - 0.9 * pores - 0.5 * form + 0.1 * blot
    return alb, h, 1.0


BUILD = dict(plaster=layer_plaster, stone=layer_stone, wood=layer_wood, tile=layer_tile, metal=layer_metal, concrete=layer_concrete)
out = np.zeros((N * len(LAYERS), N, 3), dtype=np.uint8)
for i, name in enumerate(LAYERS):
    alb, h, strength = BUILD[name]()
    nx, ny = normal_xy(h, strength)
    rgb = np.stack([np.clip(alb, 0, 1), nx * 0.5 + 0.5, ny * 0.5 + 0.5], axis=-1)
    out[i * N : (i + 1) * N] = np.round(rgb * 255).astype(np.uint8)
    print(f"{name}: albedo {alb.min():.2f}..{alb.max():.2f}")

os.makedirs(a.out, exist_ok=True)
path = os.path.join(a.out, "surfaces.webp")
Image.fromarray(out, "RGB").save(path, "WEBP", quality=88, method=6)
print(f"{path}: {os.path.getsize(path) / 1024:.0f} KB ({N}px × {len(LAYERS)} layers)")
if a.preview:
    # 2×2 repeats of each layer's albedo, lit with its normal, to check tiling and look
    tiles = []
    L = np.array([-0.5, 0.6, 0.62])
    L /= np.linalg.norm(L)
    for i in range(len(LAYERS)):
        blk = out[i * N : (i + 1) * N].astype(np.float64) / 255
        nx, ny = blk[..., 1] * 2 - 1, blk[..., 2] * 2 - 1
        nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0, 1))
        shade = np.clip(nx * L[0] + ny * L[1] + nz * L[2], 0, 1)
        img = np.clip(blk[..., 0] * 1.6 * (0.35 + 0.65 * shade), 0, 1)
        tiles.append(np.tile(img, (2, 2)))
    grid = np.concatenate([np.concatenate(tiles[:3], axis=1), np.concatenate(tiles[3:], axis=1)], axis=0)
    Image.fromarray((grid * 255).astype(np.uint8), "L").resize((grid.shape[1] // 2, grid.shape[0] // 2)).save(a.preview)
    print("preview:", a.preview)

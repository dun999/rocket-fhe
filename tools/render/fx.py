"""
Volumetric FX flipbooks for the game: Mantaflow smoke/fire sims rendered with Cycles into
transparent frames, later packed into an atlas (tools/render/pack_atlas.py).

    blender -b -P tools/render/fx.py -- --effect explosion [--variant 0] [--sim-res 96]
        [--noise 0] [--frames 64] [--px 256] [--samples 64] [--out assets/fx] [--only-frames 1,32]

Effects:
  explosion  fireball that rolls up into dark smoke
  smoke      a dark, dense puff that rises and thins out (lingering smoke after a hit)
  dust       a low, light-brown dust burst that rolls outwards along the ground

Each sim is seeded by --variant so several distinct flipbooks can be made from one effect.
"""
import argparse
import math
import os
import random
import sys
import time

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--effect", required=True, choices=["explosion", "smoke", "dust", "fire"])
ap.add_argument("--variant", type=int, default=0)
ap.add_argument("--sim-res", type=int, default=96)
ap.add_argument("--noise", type=int, default=0, help="noise upres factor (0 = off)")
ap.add_argument("--frames", type=int, default=64)
ap.add_argument("--px", type=int, default=256)
ap.add_argument("--samples", type=int, default=64)
ap.add_argument("--out", default="assets/fx")
ap.add_argument("--only-frames", default="", help="comma list of frames to render (preview)")
ap.add_argument("--bake-only", action="store_true")
ap.add_argument("--reuse-cache", action="store_true", help="skip fluid bake if cache already exists")
ap.add_argument("--engine", default="CYCLES", choices=["CYCLES", "BLENDER_EEVEE"], help="render engine (BLENDER_EEVEE uses OpenGL/Vulkan GPU)")
ap.add_argument("--density", type=float, default=0, help="override the density multiplier")
ap.add_argument("--emission", type=float, default=0, help="override the fire emission strength")
ap.add_argument("--view", default="Standard", help="colour view transform (Standard, AgX, …)")
args = ap.parse_args(argv)

OUT = os.path.abspath(os.path.join(args.out, f"{args.effect}_{args.variant}"))
CACHE = os.path.abspath(os.path.join(args.out, "cache", f"{args.effect}_{args.variant}"))
os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)
rng = random.Random(1000 + args.variant * 7919 + hash(args.effect) % 1000)

# ── scene ────────────────────────────────────────────────────────────────────────────
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_start = 1
scene.frame_end = args.frames
scene.render.fps = 24

# per-effect setup: domain size (x, y, z) and where the source sits
SPEC = {
    # domain is tall so the fireball can rise into smoke
    "explosion": dict(domain=(5.0, 5.0, 6.0), src_z=1.7, src_r=0.85, kind="BOTH", emit=4, vel=13.0, temp=3.0, fuel=2.6, color=(0.11, 0.1, 0.095)),
    "smoke": dict(domain=(4.0, 4.0, 6.0), src_z=1.7, src_r=0.6, kind="SMOKE", emit=7, vel=1.0, up=2.6, temp=1.6, fuel=0.0, color=(0.34, 0.32, 0.3)),
    "dust": dict(domain=(8.0, 8.0, 3.2), src_z=0.3, src_r=0.9, kind="SMOKE", emit=4, vel=9.0, temp=0.2, fuel=0.0, color=(0.98, 0.88, 0.7)),
    # sustained licking flames for burning village roofs (soft soot tips, continuous pulsing fuel)
    "fire": dict(domain=(3.4, 3.4, 4.8), src_z=0.55, src_r=0.52, kind="BOTH", emit=0, vel=1.0, up=2.6, temp=2.4, fuel=1.9, color=(0.14, 0.12, 0.11)),
}[args.effect]
dx, dy, dz = SPEC["domain"]

# domain (its bottom on z = 0)
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, dz / 2))
domain = bpy.context.object
domain.name = "Domain"
domain.scale = (dx, dy, dz)
bpy.ops.object.transform_apply(scale=True)
dm = domain.modifiers.new("Fluid", "FLUID")
dm.fluid_type = "DOMAIN"
d = dm.domain_settings
d.domain_type = "GAS"
d.resolution_max = args.sim_res
d.cache_directory = CACHE
d.cache_type = "ALL"
d.cache_frame_start = 1
d.cache_frame_end = args.frames
d.use_adaptive_domain = False
d.vorticity = 0.12 + rng.random() * 0.1
d.use_dissolve_smoke = True
d.use_dissolve_smoke_log = True
if hasattr(d, "use_collision_border_bottom"):
    d.use_collision_border_bottom = True
if args.effect == "explosion":
    d.alpha = -0.001
    d.beta = 0.9
    d.burning_rate = 0.55
    d.flame_smoke = 3.0
    d.flame_vorticity = 0.7
    d.flame_max_temp = 2.6
    d.flame_smoke_color = SPEC["color"]
    d.dissolve_speed = 60
elif args.effect == "smoke":
    d.alpha = -0.0005
    d.beta = 0.35
    d.dissolve_speed = 45
elif args.effect == "fire":
    d.alpha = -0.0008
    d.beta = 1.15
    d.burning_rate = 0.85
    d.flame_smoke = 0.65
    d.flame_vorticity = 1.35
    d.flame_max_temp = 3.0
    d.flame_smoke_color = SPEC["color"]
    d.dissolve_speed = 24
    d.vorticity = 0.45 + rng.random() * 0.2
else:  # dust: heavy, barely buoyant, settles
    d.alpha = 0.25
    d.beta = 0.02
    d.dissolve_speed = 50
    d.vorticity = 0.3
if args.noise:
    d.use_noise = True
    d.noise_scale = args.noise
    d.noise_strength = 1.2

# flow source: a slightly lumpy sphere (dust: a flat ring, so its side normals blast outwards)
loc = (rng.uniform(-0.15, 0.15), rng.uniform(-0.15, 0.15), SPEC["src_z"])
if args.effect == "dust":
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=SPEC["src_r"], depth=0.4, location=loc)
else:
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=SPEC["src_r"], location=loc)
src = bpy.context.object
src.name = "Source"
for v in src.data.vertices:
    v.co *= 0.85 + rng.random() * 0.3
fm = src.modifiers.new("Fluid", "FLUID")
fm.fluid_type = "FLOW"
f = fm.flow_settings
f.flow_type = SPEC["kind"]
f.flow_behavior = "INFLOW"
f.flow_source = "MESH"
f.surface_distance = 0.6
f.volume_density = 1.0
f.density = 1.0
f.smoke_color = SPEC["color"]
f.temperature = SPEC["temp"]
if SPEC["kind"] == "BOTH":
    f.fuel_amount = SPEC["fuel"]
f.use_initial_velocity = True
f.velocity_normal = SPEC["vel"]
f.velocity_random = 0.9
if SPEC.get("up"):
    f.velocity_coord = (0.0, 0.0, SPEC["up"])
f.subframes = 2
# emit only for the first few frames (or continuously with flicker for fire)
f.use_inflow = True
f.keyframe_insert("use_inflow", frame=1)
if SPEC["emit"] > 0:
    f.use_inflow = False
    f.keyframe_insert("use_inflow", frame=1 + SPEC["emit"])
else:
    # gentle pulsing fuel for organic dancing flames; fade out at the tail so the sprite exits cleanly
    for fr in range(1, max(2, args.frames - 12), 6):
        f.fuel_amount = SPEC["fuel"] * (0.7 + rng.random() * 0.7)
        f.keyframe_insert("fuel_amount", frame=fr)
    f.use_inflow = False
    f.keyframe_insert("use_inflow", frame=max(2, args.frames - 10))
src.hide_render = True

# ── bake ─────────────────────────────────────────────────────────────────────────────
if args.reuse_cache and os.path.isdir(CACHE) and any(os.scandir(CACHE)):
    print(f"[fx] reusing cached sim for {args.effect}_{args.variant}", flush=True)
else:
    t0 = time.time()
    bpy.context.view_layer.objects.active = domain
    with bpy.context.temp_override(object=domain, active_object=domain, scene=scene):
        bpy.ops.fluid.bake_all()
    print(f"[fx] baked {args.effect}_{args.variant} res={args.sim_res} noise={args.noise} in {time.time() - t0:.1f}s", flush=True)
if args.bake_only:
    sys.exit(0)

# ── look ─────────────────────────────────────────────────────────────────────────────
mat = bpy.data.materials.new("Volume")
domain.data.materials.append(mat)
nt = mat.node_tree
nt.nodes.clear()
out = nt.nodes.new("ShaderNodeOutputMaterial")
pv = nt.nodes.new("ShaderNodeVolumePrincipled")
nt.links.new(pv.outputs[0], out.inputs["Volume"])
dens = nt.nodes.new("ShaderNodeAttribute")
dens.attribute_name = "density"
mul = nt.nodes.new("ShaderNodeMath")
mul.operation = "MULTIPLY"
mul.inputs[1].default_value = args.density or {"explosion": 8.0, "smoke": 2.4, "dust": 4.5, "fire": 2.8}[args.effect]
nt.links.new(dens.outputs["Fac"], mul.inputs[0])
nt.links.new(mul.outputs[0], pv.inputs["Density"])
col = nt.nodes.new("ShaderNodeAttribute")
col.attribute_name = "color"
nt.links.new(col.outputs["Color"], pv.inputs["Color"])
pv.inputs["Anisotropy"].default_value = 0.25
if args.effect in ("explosion", "fire"):
    flame = nt.nodes.new("ShaderNodeAttribute")
    flame.attribute_name = "flame"
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    els = ramp.color_ramp.elements
    els[0].position = 0.0
    els[0].color = (0, 0, 0, 1)
    els[1].position = 1.0
    els[1].color = (1.0, 0.78, 0.25, 1) if args.effect == "fire" else (1.0, 0.8, 0.35, 1)
    stops = ((0.12, (0.38, 0.02, 0.0)), (0.42, (0.95, 0.16, 0.01)), (0.74, (1.0, 0.45, 0.04))) if args.effect == "fire" else ((0.12, (0.4, 0.04, 0.0)), (0.4, (1.0, 0.22, 0.01)), (0.7, (1.0, 0.5, 0.06)))
    for pos, rgb in stops:
        e = els.new(pos)
        e.color = (*rgb, 1)
    nt.links.new(flame.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], pv.inputs["Emission Color"])
    strength = nt.nodes.new("ShaderNodeMath")
    strength.operation = "MULTIPLY"
    strength.inputs[1].default_value = args.emission or (3.6 if args.effect == "fire" else 6.0)
    nt.links.new(flame.outputs["Fac"], strength.inputs[0])
    nt.links.new(strength.outputs[0], pv.inputs["Emission Strength"])
    # burning gas is mostly glow, not soot: thin the smoke where the flame is strong
    thin = nt.nodes.new("ShaderNodeMath")
    thin.operation = "MULTIPLY_ADD"
    thin.inputs[1].default_value = -0.85
    thin.inputs[2].default_value = 1.0
    nt.links.new(flame.outputs["Fac"], thin.inputs[0])
    dmul = nt.nodes.new("ShaderNodeMath")
    dmul.operation = "MULTIPLY"
    dmul.use_clamp = True
    nt.links.new(mul.outputs[0], dmul.inputs[0])
    nt.links.new(thin.outputs[0], dmul.inputs[1])
    dmul.use_clamp = False
    nt.links.new(dmul.outputs[0], pv.inputs["Density"])

# lights: warm key from upper front-left, cool sky fill
sun = bpy.data.lights.new("Key", "SUN")
sun.energy = 3.2
sun.color = (1.0, 0.95, 0.88)
sun.angle = math.radians(4)
so = bpy.data.objects.new("Key", sun)
scene.collection.objects.link(so)
so.rotation_euler = (math.radians(50), 0, math.radians(-35))
world = bpy.data.worlds.new("World")
scene.world = world
wn = world.node_tree
bg = wn.nodes.get("Background") or wn.nodes.new("ShaderNodeBackground")
bg.inputs[0].default_value = (0.55, 0.65, 0.8, 1)
bg.inputs[1].default_value = 0.9

# orthographic side camera, slightly above, framing the whole domain
cam_data = bpy.data.cameras.new("Cam")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("Cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
# frame tightly around where each effect lives over its lifetime: (ortho size, centre height, tilt°)
side, cz, tilt_deg = {"explosion": (4.4, 2.6, 8), "smoke": (4.2, 3.0, 8), "dust": (5.2, 0.9, 22), "fire": (4.9, 2.55, 6)}[args.effect]
cam_data.ortho_scale = side
tilt = math.radians(tilt_deg)
dist = 30
cam.location = (0, -dist * math.cos(tilt), cz + dist * math.sin(tilt))
cam.rotation_euler = (math.pi / 2 - tilt, 0, 0)
cam_data.clip_end = 100

# framing metadata for the atlas packer / game: the source point's offset from the frame centre
import json

with open(os.path.join(OUT, "meta.json"), "w") as fh:
    json.dump(
        dict(effect=args.effect, variant=args.variant, frames=args.frames, px=args.px, side=side, center_z=cz, src_z=SPEC["src_z"] if args.effect != "dust" else 0.0, tilt=tilt_deg),
        fh,
    )

# render: Cycles or EEVEE (OpenGL/Vulkan GPU), transparent film, square frames, straight-alpha PNG
r = scene.render
r.engine = args.engine
r.resolution_x = r.resolution_y = args.px
r.resolution_percentage = 100
r.film_transparent = True
r.image_settings.file_format = "PNG"
r.image_settings.color_mode = "RGBA"
r.image_settings.color_depth = "8"
if args.engine == "BLENDER_EEVEE":
    ee = scene.eevee
    ee.taa_render_samples = max(16, args.samples)
    if hasattr(ee, "volumetric_tile_size"):
        ee.volumetric_tile_size = "2"
    if hasattr(ee, "volumetric_samples"):
        ee.volumetric_samples = 128
    print("[fx] rendering on BLENDER_EEVEE (GPU)", flush=True)
else:
    c = scene.cycles
    c.samples = args.samples
    c.use_denoising = True
    c.volume_step_rate = 0.5
    c.volume_max_steps = 512
    c.max_bounces = 4
    c.volume_bounces = 1
    c.transparent_max_bounces = 8
    # GPU when available
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            devs = [x for x in prefs.devices if x.type == kind]
            if devs:
                for x in prefs.devices:
                    x.use = x.type == kind
                c.device = "GPU"
                print(f"[fx] rendering on {kind}: {[x.name for x in devs]}", flush=True)
                break
        except Exception:
            pass
    else:
        c.device = "CPU"
        print("[fx] rendering on CPU", flush=True)
scene.view_settings.view_transform = args.view
scene.view_settings.look = "None"
scene.view_settings.exposure = 0.0

frames = [int(x) for x in args.only_frames.split(",") if x] or list(range(1, args.frames + 1))
t0 = time.time()
for fr in frames:
    scene.frame_set(fr)
    r.filepath = os.path.join(OUT, f"{fr:04d}.png")
    bpy.ops.render.render(write_still=True)
print(f"[fx] rendered {len(frames)} frames of {args.effect}_{args.variant} in {time.time() - t0:.1f}s", flush=True)

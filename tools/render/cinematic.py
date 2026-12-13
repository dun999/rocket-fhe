"""
Rocket! title-screen cinematic: builds a Cycles scene from the game's exported world and renders a
20 s loop (24 fps). Everything animated here (rocket, trail, explosion, smoke, cameras) is keyframed
from Python, so the scene is deterministic and needs no add-ons or handlers.

  blender -b -P tools/render/cinematic.py -- --variant day [--preview] [--save out.blend]
          [--render --out assets/render/frames/day --frames 1-480 --res 1920x1080 --samples 96]

Inputs: the game world exported from the running app as glTF plus instance tables
  assets/render/<variant>.glb, <variant>.inst.json, <variant>.inst.bin
(the in-browser exporter that writes them is a dev-only tool and is not part of this repository).
"""
import json
import math
import os
import random
import struct
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

# ───────────────────────── args ─────────────────────────
argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []


def arg(name, default=None, flag=False):
    if name in argv:
        if flag:
            return True
        return argv[argv.index(name) + 1]
    return False if flag else default


VARIANT = arg("--variant", "day")
PREVIEW = arg("--preview", flag=True)
RES = [int(v) for v in arg("--res", "960x540" if PREVIEW else "1920x1080").split("x")]
SAMPLES = int(arg("--samples", "12" if PREVIEW else "96"))
FRAMES = [int(v) for v in arg("--frames", "1-480").split("-")]
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(arg("--assets", os.path.join(HERE, "..", "..", "assets", "render")))
OUT = os.path.abspath(arg("--out", os.path.join(ROOT, "frames", VARIANT)))
NIGHT = VARIANT == "night"
FPS = 24
random.seed(7)

# three.js (y-up) → Blender (z-up)
C3 = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
C3i = C3.inverted()


def v3(x, y, z):
    """A three.js world position as a Blender vector."""
    return Vector((x, -z, y))


# ───────────────────────── scene + import ─────────────────────────
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS
scene.frame_start, scene.frame_end = FRAMES
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, f"{VARIANT}.glb"))
meta = json.load(open(os.path.join(ROOT, f"{VARIANT}.inst.json")))
ENV = meta["env"]


def lin(c):
    return (c[0], c[1], c[2], 1.0)


def mix_rgb(a, b, t):
    return [a[i] + (b[i] - a[i]) * t for i in range(3)]


HAZE = mix_rgb(ENV["skyHorizon"], ENV["skyTop"], 0.6)

# ───────────────────────── materials ─────────────────────────


def principled(mat):
    return next((n for n in mat.node_tree.nodes if n.bl_idname == "ShaderNodeBsdfPrincipled"), None)


def output(mat):
    return next(n for n in mat.node_tree.nodes if n.bl_idname == "ShaderNodeOutputMaterial")


def add_haze(mat, amount=0.45, near=300.0, far=2600.0):
    """Aerial perspective like the game's: blend towards the haze colour with camera distance."""
    nt = mat.node_tree
    out = output(mat)
    if not out.inputs["Surface"].links:
        return
    src = out.inputs["Surface"].links[0].from_socket
    cam = nt.nodes.new("ShaderNodeCameraData")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.interpolation_type = "SMOOTHSTEP"
    mr.inputs["From Min"].default_value = near
    mr.inputs["From Max"].default_value = far
    mr.inputs["To Max"].default_value = amount
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = lin(HAZE)
    em.inputs["Strength"].default_value = 1.0
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(cam.outputs["View Distance"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], mix.inputs["Fac"])
    nt.links.new(src, mix.inputs[1])
    nt.links.new(em.outputs["Emission"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])


def tint_by_instance(mat):
    """Multiply the base colour by the per-instance colour carried by the geometry-nodes instancer."""
    nt = mat.node_tree
    bsdf = principled(mat)
    if not bsdf:
        return
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_type = "INSTANCER"
    attr.attribute_name = "inst_color"
    mul = nt.nodes.new("ShaderNodeMix")
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    sock = bsdf.inputs["Base Color"]
    if sock.links:
        nt.links.new(sock.links[0].from_socket, mul.inputs[6])
    else:
        mul.inputs[6].default_value = sock.default_value
    nt.links.new(attr.outputs["Color"], mul.inputs[7])
    nt.links.new(mul.outputs[2], sock)


def new_mat(name, color=(1, 1, 1), rough=0.9, emit=None, emit_strength=0.0):
    m = bpy.data.materials.new(name)
    b = principled(m)
    b.inputs["Base Color"].default_value = lin(color)
    b.inputs["Roughness"].default_value = rough
    if emit is not None:
        b.inputs["Emission Color"].default_value = lin(emit)
        b.inputs["Emission Strength"].default_value = emit_strength
    return m


def lake_material():
    m = bpy.data.materials.new("LakeWater")
    nt = m.node_tree
    b = principled(m)
    deep = (0.02, 0.30, 0.38) if not NIGHT else (0.01, 0.05, 0.09)
    b.inputs["Base Color"].default_value = lin(deep)
    b.inputs["Roughness"].default_value = 0.06
    b.inputs["IOR"].default_value = 1.33
    # moving ripples: 4D noise whose W follows the frame
    tc = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.noise_dimensions = "4D"
    noise.inputs["Scale"].default_value = 0.09
    noise.inputs["Detail"].default_value = 4
    w = noise.inputs["W"]
    w.default_value = 0.0
    w.keyframe_insert("default_value", frame=1)
    w.default_value = 480 / FPS * 0.35
    w.keyframe_insert("default_value", frame=481)
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.18
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    linear_fcurves(m.node_tree)
    return m


def waterfall_material():
    m = bpy.data.materials.new("Waterfall")
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (9.0, 4.0, 1.0)
    loc = mp.inputs["Location"]
    loc.default_value = (0, 0, 0)
    loc.keyframe_insert("default_value", frame=1)
    loc.default_value = (0, -2.2 * 480 / FPS, 0)  # streaks run down the cliff
    loc.keyframe_insert("default_value", frame=481)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Detail"].default_value = 3
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.42
    ramp.color_ramp.elements[1].position = 0.62
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    edge = nt.nodes.new("ShaderNodeMapRange")  # fade the ribbon's sides
    edge.inputs["From Min"].default_value = 0.0
    edge.inputs["From Max"].default_value = 0.22
    edge.interpolation_type = "SMOOTHSTEP"
    edge2 = nt.nodes.new("ShaderNodeMapRange")
    edge2.inputs["From Min"].default_value = 1.0
    edge2.inputs["From Max"].default_value = 0.78
    edge2.interpolation_type = "SMOOTHSTEP"
    m1 = nt.nodes.new("ShaderNodeMath")
    m1.operation = "MULTIPLY"
    m2 = nt.nodes.new("ShaderNodeMath")
    m2.operation = "MULTIPLY"
    m2.inputs[1].default_value = 0.92
    white = nt.nodes.new("ShaderNodeBsdfPrincipled")
    white.inputs["Base Color"].default_value = lin((0.9, 0.96, 1.0))
    white.inputs["Roughness"].default_value = 0.5
    white.inputs["Emission Color"].default_value = lin((0.85, 0.92, 1.0))
    white.inputs["Emission Strength"].default_value = 0.35 if not NIGHT else 0.05
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    L = nt.links.new
    L(tc.outputs["UV"], mp.inputs["Vector"])
    L(mp.outputs["Vector"], noise.inputs["Vector"])
    L(noise.outputs["Fac"], ramp.inputs["Fac"])
    L(tc.outputs["UV"], sep.inputs["Vector"])
    L(sep.outputs["X"], edge.inputs["Value"])
    L(sep.outputs["X"], edge2.inputs["Value"])
    L(edge.outputs["Result"], m1.inputs[0])
    L(edge2.outputs["Result"], m1.inputs[1])
    L(m1.outputs["Value"], m2.inputs[0])
    mfin = nt.nodes.new("ShaderNodeMath")
    mfin.operation = "MULTIPLY"
    L(m2.outputs["Value"], mfin.inputs[0])
    L(ramp.outputs["Color"], mfin.inputs[1])
    L(mfin.outputs["Value"], mix.inputs["Fac"])
    L(tr.outputs["BSDF"], mix.inputs[1])
    L(white.outputs["BSDF"], mix.inputs[2])
    L(mix.outputs["Shader"], out.inputs["Surface"])
    linear_fcurves(nt)
    return m


def linear_fcurves(idblock):
    ad = idblock.animation_data
    if not ad or not ad.action:
        return
    for fc in all_fcurves(ad.action):
        for k in fc.keyframe_points:
            k.interpolation = "LINEAR"


def all_fcurves(action):
    """F-curves of an action (Blender 4.4+ layered actions keep them in channelbags)."""
    if hasattr(action, "fcurves") and len(getattr(action, "fcurves", [])):
        return list(action.fcurves)
    out = []
    for layer in getattr(action, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                out.extend(bag.fcurves)
    return out


LAKE_MAT = lake_material()
FALL_MAT = waterfall_material()

protos = {o.name[5:]: o for o in bpy.data.objects if o.name.startswith("INST:")}
for o in list(bpy.data.objects):
    if o.type != "MESH":
        continue
    mat = o.active_material
    if not mat:
        continue
    if mat.name.startswith("LAKE"):
        o.data.materials[0] = LAKE_MAT
    elif mat.name.startswith("WATERFALL"):
        o.data.materials[0] = FALL_MAT
        o.visible_shadow = False

# prototype materials get their own copy with the per-instance tint
inst_rows = {r["id"]: r for r in meta["instances"]}
for pid, proto in protos.items():
    if proto.active_material and inst_rows[pid]["colors"]:
        mcopy = proto.active_material.copy()
        tint_by_instance(mcopy)
        proto.data.materials[0] = mcopy

for mat in bpy.data.materials:
    if mat.node_tree and mat.name not in ("Waterfall",):
        add_haze(mat)

# ───────────────────────── instancing (forests, grass, flowers) ─────────────────────────
blob = open(os.path.join(ROOT, f"{VARIANT}.inst.bin"), "rb").read()


def instancer_group(proto):
    ng = bpy.data.node_groups.new(f"Instancer_{proto.name}", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    n = ng.nodes
    gi = n.new("NodeGroupInput")
    go = n.new("NodeGroupOutput")
    info = n.new("GeometryNodeObjectInfo")
    info.transform_space = "ORIGINAL"
    info.inputs["As Instance"].default_value = True
    rot = n.new("GeometryNodeInputNamedAttribute")
    rot.data_type = "QUATERNION"
    rot.inputs["Name"].default_value = "rot"
    scl = n.new("GeometryNodeInputNamedAttribute")
    scl.data_type = "FLOAT_VECTOR"
    scl.inputs["Name"].default_value = "scl"
    iop = n.new("GeometryNodeInstanceOnPoints")
    L = ng.links.new
    info.inputs["Object"].default_value = proto
    L(gi.outputs["Geometry"], iop.inputs["Points"])
    L(info.outputs["Geometry"], iop.inputs["Instance"])
    L(rot.outputs["Attribute"], iop.inputs["Rotation"])
    L(scl.outputs["Attribute"], iop.inputs["Scale"])
    L(iop.outputs["Instances"], go.inputs["Geometry"])
    return ng


for row in meta["instances"]:
    proto = protos.get(row["id"])
    if not proto:
        continue
    n = row["count"]
    mats = struct.unpack_from(f"<{n * 16}f", blob, row["offset"])
    cols = struct.unpack_from(f"<{n * 3}f", blob, row["offset"] + n * 64) if row["colors"] else None
    me = bpy.data.meshes.new(f"pts_{row['name'] or row['id']}")
    me.vertices.add(n)
    a_rot = me.attributes.new("rot", "QUATERNION", "POINT")
    a_scl = me.attributes.new("scl", "FLOAT_VECTOR", "POINT")
    a_col = me.attributes.new("inst_color", "FLOAT_COLOR", "POINT")
    co, rq, sc, cl = [], [], [], []
    for i in range(n):
        e = mats[i * 16 : i * 16 + 16]
        m3 = Matrix((e[0:4], e[4:8], e[8:12], e[12:16])).transposed()  # three stores column-major
        mb = C3 @ m3 @ C3i
        loc, q, s = mb.decompose()
        co.extend(loc)
        rq.extend((q.w, q.x, q.y, q.z))
        sc.extend(s)
        c = cols[i * 3 : i * 3 + 3] if cols else (1, 1, 1)
        cl.extend((c[0], c[1], c[2], 1.0))
    me.vertices.foreach_set("co", co)
    a_rot.data.foreach_set("value", rq)
    a_scl.data.foreach_set("vector", sc)
    a_col.data.foreach_set("color", cl)
    ob = bpy.data.objects.new(f"inst_{row['name'] or row['id']}", me)
    scene.collection.objects.link(ob)
    mod = ob.modifiers.new("instances", "NODES")
    mod.node_group = instancer_group(proto)
    proto.hide_render = True
    proto.hide_set(True)
    if row["name"] == "fireflies" and not NIGHT:
        ob.hide_render = True

# ───────────────────────── world: the game's gradient sky (+ sun glow / stars) ─────────────────────────


def build_world():
    w = bpy.data.worlds.new("Sky")
    scene.world = w
    nt = w.node_tree
    nt.nodes.clear()
    n, L = nt.nodes, nt.links.new
    out = n.new("ShaderNodeOutputWorld")
    tc = n.new("ShaderNodeTexCoord")
    sep = n.new("ShaderNodeSeparateXYZ")
    L(tc.outputs["Generated"], sep.inputs["Vector"])
    # up: horizon → top with pow(h, 0.55); down: horizon → bottom
    up = n.new("ShaderNodeMath")
    up.operation = "MAXIMUM"
    up.inputs[1].default_value = 0.0
    L(sep.outputs["Z"], up.inputs[0])
    pw = n.new("ShaderNodeMath")
    pw.operation = "POWER"
    pw.inputs[1].default_value = 0.55
    L(up.outputs["Value"], pw.inputs[0])
    top = ENV["skyTop"]
    hor = ENV["skyHorizon"]
    bottom = (0.6, 0.69, 0.8) if not NIGHT else (0.01, 0.017, 0.05)
    mixa = n.new("ShaderNodeMix")
    mixa.data_type = "RGBA"
    mixa.inputs[6].default_value = lin(hor)
    mixa.inputs[7].default_value = lin(top)
    L(pw.outputs["Value"], mixa.inputs["Factor"])
    dn = n.new("ShaderNodeMath")
    dn.operation = "MULTIPLY"
    dn.inputs[1].default_value = -2.5
    dn.use_clamp = True
    L(sep.outputs["Z"], dn.inputs[0])
    mixb = n.new("ShaderNodeMix")
    mixb.data_type = "RGBA"
    mixb.inputs[7].default_value = lin(bottom)
    L(mixa.outputs[2], mixb.inputs[6])
    L(dn.outputs["Value"], mixb.inputs["Factor"])
    sky = mixb.outputs[2]
    # camera-only extras: sun disc + glow by day, stars by night
    dirb = v3(*ENV["sunDir"]) if not NIGHT else v3(*ENV["moonDir"])
    dot = n.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = dirb.normalized()
    L(tc.outputs["Generated"], dot.inputs[0])
    cl = n.new("ShaderNodeMath")
    cl.operation = "MAXIMUM"
    cl.inputs[1].default_value = 0.0
    L(dot.outputs["Value"], cl.inputs[0])
    disc = n.new("ShaderNodeMath")
    disc.operation = "POWER"
    disc.inputs[1].default_value = 900.0 if not NIGHT else 2500.0
    L(cl.outputs["Value"], disc.inputs[0])
    glow = n.new("ShaderNodeMath")
    glow.operation = "POWER"
    glow.inputs[1].default_value = 60.0
    L(cl.outputs["Value"], glow.inputs[0])
    dsc = n.new("ShaderNodeMath")
    dsc.operation = "MULTIPLY_ADD"
    dsc.inputs[1].default_value = 6.0 if not NIGHT else 4.0
    L(disc.outputs["Value"], dsc.inputs[0])
    gl2 = n.new("ShaderNodeMath")
    gl2.operation = "MULTIPLY"
    gl2.inputs[1].default_value = 0.35 if not NIGHT else 0.12
    L(glow.outputs["Value"], gl2.inputs[0])
    L(gl2.outputs["Value"], dsc.inputs[2])
    sunc = n.new("ShaderNodeMix")
    sunc.data_type = "RGBA"
    sunc.blend_type = "ADD"
    L(sky, sunc.inputs[6])
    scol = n.new("ShaderNodeMix")  # scale the sun colour by the disc+glow amount
    scol.data_type = "RGBA"
    scol.blend_type = "MULTIPLY"
    scol.inputs["Factor"].default_value = 1.0
    scol.inputs[6].default_value = lin((1.0, 0.92, 0.75) if not NIGHT else (0.85, 0.9, 1.0))
    comb = n.new("ShaderNodeCombineXYZ")
    for k in "XYZ":
        L(dsc.outputs["Value"], comb.inputs[k])
    L(comb.outputs["Vector"], scol.inputs[7])
    sunc.inputs["Factor"].default_value = 1.0
    L(scol.outputs[2], sunc.inputs[7])
    cam_col = sunc.outputs[2]
    if NIGHT:
        vor = n.new("ShaderNodeTexVoronoi")
        vor.inputs["Scale"].default_value = 260.0
        vor.feature = "F1"
        L(tc.outputs["Generated"], vor.inputs["Vector"])
        st = n.new("ShaderNodeMath")
        st.operation = "LESS_THAN"
        st.inputs[1].default_value = 0.035
        L(vor.outputs["Distance"], st.inputs[0])
        upm = n.new("ShaderNodeMath")
        upm.operation = "MULTIPLY"
        L(st.outputs["Value"], upm.inputs[0])
        L(up.outputs["Value"], upm.inputs[1])
        stars = n.new("ShaderNodeMix")
        stars.data_type = "RGBA"
        stars.blend_type = "ADD"
        L(cam_col, stars.inputs[6])
        stars.inputs[7].default_value = (1.4, 1.45, 1.6, 1)
        L(upm.outputs["Value"], stars.inputs["Factor"])
        cam_col = stars.outputs[2]
    lp = n.new("ShaderNodeLightPath")
    sel = n.new("ShaderNodeMix")
    sel.data_type = "RGBA"
    L(lp.outputs["Is Camera Ray"], sel.inputs["Factor"])
    L(sky, sel.inputs[6])
    L(cam_col, sel.inputs[7])
    bg = n.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 1.15 if not NIGHT else 1.4
    L(sel.outputs[2], bg.inputs["Color"])
    L(bg.outputs["Background"], out.inputs["Surface"])


build_world()

# ───────────────────────── lights ─────────────────────────


def aim(obj, direction):
    """Point a light's -Z along direction."""
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = (-direction).to_track_quat("-Z", "Y")


def add_light(kind, name, energy, color, loc=(0, 0, 0)):
    ld = bpy.data.lights.new(name, kind)
    ld.energy = energy
    ld.color = color[:3]
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    scene.collection.objects.link(ob)
    return ob


key_dir = v3(*ENV["keyDir"]).normalized()
sun = add_light("SUN", "Key", ENV["keyIntensity"] * (1.55 if not NIGHT else 2.6), ENV["keyColor"])
sun.data.angle = math.radians(2.0 if not NIGHT else 1.0)
aim(sun, -key_dir)
# the game's hemisphere fill: soft, shadowless light from the opposite sky so shaded cliffs stay stone-grey
fill = add_light("SUN", "SkyFill", 1.1 if not NIGHT else 0.7, (0.78, 0.86, 1.0) if not NIGHT else (0.45, 0.55, 0.95))
fill.data.use_shadow = False
aim(fill, -Vector((-key_dir.x, -key_dir.y, 0.9)).normalized())

if NIGHT:
    # flood light on the target, as in the game
    flood = add_light("SPOT", "Flood", 30000, (1.0, 0.85, 0.66), v3(120 - 30, 34, 26))
    flood.data.spot_size = 0.84
    flood.data.spot_blend = 0.8
    aim(flood, (v3(120, 3, 0) - flood.location).normalized())
    for x, z in [[131, -3.2], [140, 3.2], [147.4, -3.2], [153.4, 3.2], [160.2, -3.2], [166.5, 3.2], [174.5, -3.2], [-4, 6.5], [-4, -6.5]]:
        lamp = add_light("POINT", "Lamp", 120, (1.0, 0.75, 0.42), v3(x, 3.3, z))
        lamp.data.shadow_soft_size = 0.25

# ───────────────────────── chimney smoke ─────────────────────────
SMOKE_MAT = new_mat("Smoke", (0.86, 0.84, 0.8) if not NIGHT else (0.3, 0.32, 0.38), 1.0, emit=(1, 1, 1) if not NIGHT else (0.34, 0.38, 0.55), emit_strength=0.12 if not NIGHT else 0.06)
add_haze(SMOKE_MAT)
PUFF_MESH = None


def puff_mesh():
    global PUFF_MESH
    if PUFF_MESH is None:
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=1.0)
        tmp = bpy.context.active_object
        PUFF_MESH = tmp.data
        PUFF_MESH.materials.append(None)  # one slot, filled per object
        bpy.data.objects.remove(tmp)
    return PUFF_MESH


def puff(name, mat):
    ob = bpy.data.objects.new(name, puff_mesh())
    ob.material_slots[0].link = "OBJECT"
    ob.material_slots[0].material = mat
    scene.collection.objects.link(ob)
    ob.scale = (0, 0, 0)
    return ob


def key(ob, f, loc=None, s=None, rot=None):
    if loc is not None:
        ob.location = loc
        ob.keyframe_insert("location", frame=f)
    if s is not None:
        ob.scale = (s, s, s) if isinstance(s, (int, float)) else s
        ob.keyframe_insert("scale", frame=f)
    if rot is not None:
        ob.rotation_euler = rot
        ob.keyframe_insert("rotation_euler", frame=f)


def linear(ob):
    if ob.animation_data and ob.animation_data.action:
        for fc in all_fcurves(ob.animation_data.action):
            for k in fc.keyframe_points:
                k.interpolation = "LINEAR"


PUFFS = 7
for ci, at in enumerate(meta.get("chimneys", [])):
    base = v3(*at)
    seed = random.random()
    for i in range(PUFFS):
        ob = puff(f"smoke{ci}_{i}", SMOKE_MAT)
        for f in range(FRAMES[0], FRAMES[1] + 2, 2):
            t = f / FPS
            ph = (t * 0.12 + seed + i / PUFFS) % 1
            rise = ph * 6.5
            sway = math.sin(t * 0.9 + ci * 1.7 + ph * 5) * 0.25 * ph
            loc = base + Vector((0.5 * rise * rise * 0.22 + sway, -sway * 0.6, rise))
            size = (0.22 + ph * 0.5) * min(1, ph * 6) * min(1, (1 - ph) * 2.5)
            key(ob, f, loc=loc, s=size)
        linear(ob)

# ───────────────────────── the shot: launch → flight → impact ─────────────────────────
F_IGNITE, F_LAUNCH, F_IMPACT = 128, 134, 210
rail = bpy.data.objects.get("railRocket")
rail_world = rail.matrix_world.copy()
S = rail_world.translation.copy()
d0 = (rail_world.to_quaternion() @ Vector((1, 0, 0))).normalized()
E = v3(113.2, 5.2, 0.0)  # front face of the target
incoming = Vector((math.cos(math.radians(32)), 0, -math.sin(math.radians(32))))
P1 = S + d0 * 62
P2 = E - incoming * 58


def bez(t):
    u = 1 - t
    return S * u**3 + P1 * 3 * u * u * t + P2 * 3 * u * t * t + E * t**3


def bez_d(t):
    u = 1 - t
    return (P1 - S) * 3 * u * u + (P2 - P1) * 6 * u * t + (E - P2) * 3 * t * t


def flight_t(f):
    u = (f - F_LAUNCH) / (F_IMPACT - F_LAUNCH)
    u = min(1, max(0, u))
    return u**1.35  # accelerating off the rail


# the flying rocket: a copy of the rail rocket's meshes under a new empty
fly = bpy.data.objects.new("FlyRocket", None)
scene.collection.objects.link(fly)
for ch in rail.children_recursive:
    if ch.type == "MESH":
        cp = ch.copy()
        scene.collection.objects.link(cp)
        cp.parent = fly
        cp.matrix_parent_inverse = Matrix.Identity(4)
        cp.matrix_basis = rail_world.inverted() @ ch.matrix_world
fly.rotation_mode = "QUATERNION"
FLAME = new_mat("Flame", (1, 0.6, 0.2), 1.0, emit=(1.0, 0.55, 0.18), emit_strength=40)
bpy.ops.mesh.primitive_cone_add(vertices=10, radius1=0.32, depth=1.6)
flame = bpy.context.active_object
flame.name = "Flame"
flame.data.materials.append(FLAME)
flame.parent = fly
flame.rotation_euler = (0, math.radians(-90), 0)  # cone tip along -x (behind the rocket)
flame.location = (-1.6, 0, 0)
fl = add_light("POINT", "FlameLight", 0, (1.0, 0.55, 0.2))
fl.parent = fly
fl.location = (-1.8, 0, 0)

for f in range(FRAMES[0], FRAMES[1] + 1):
    if f < F_IGNITE:
        pos, q, sc = S, rail_world.to_quaternion(), 0.0
    elif f < F_LAUNCH:  # burning on the rail
        pos, q, sc = S, rail_world.to_quaternion(), 1.0
    elif f <= F_IMPACT:
        t = flight_t(f)
        pos = bez(t)
        q = Vector((1, 0, 0)).rotation_difference(bez_d(max(t, 0.01)).normalized())
        sc = 1.0
    else:
        pos, q, sc = E, Quaternion(), 0.0
    if F_IGNITE - 1 <= f <= F_IMPACT + 1 or f in (FRAMES[0], FRAMES[1]):
        fly.location = pos
        fly.rotation_quaternion = q
        fly.scale = (sc, sc, sc)
        fly.keyframe_insert("location", frame=f)
        fly.keyframe_insert("rotation_quaternion", frame=f)
        fly.keyframe_insert("scale", frame=f)
for f, e in [(F_IGNITE - 1, 0), (F_IGNITE, 3000), (F_LAUNCH, 6000), (F_IMPACT, 6000), (F_IMPACT + 1, 0)]:
    fl.data.energy = e
    fl.data.keyframe_insert("energy", frame=f)
for f, s in [(FRAMES[0], 0), (F_IGNITE - 1, 0), (F_IGNITE, 1), (F_IMPACT, 1), (F_IMPACT + 1, 0)]:
    key(flame, f, s=s)
# the rail rocket leaves
for f, s in [(FRAMES[0], 1), (F_IGNITE - 1, 1), (F_IGNITE, 0.001)]:
    rail.scale = (s, s, s)
    rail.keyframe_insert("scale", frame=f)
for ob in (fly, rail, flame):
    for fc in all_fcurves(ob.animation_data.action):
        for k in fc.keyframe_points:
            k.interpolation = "CONSTANT" if fc.data_path == "scale" else "LINEAR"

# exhaust trail
TRAIL_MAT = new_mat("Exhaust", (0.95, 0.93, 0.9) if not NIGHT else (0.5, 0.5, 0.55), 1.0, emit=(1, 1, 1) if not NIGHT else (0.55, 0.5, 0.48), emit_strength=0.05 if not NIGHT else 0.08)
add_haze(TRAIL_MAT)
prev_tail = None
for f in range(F_IGNITE, F_IMPACT + 1):
    t = flight_t(f)
    tail = bez(t) - bez_d(max(t, 0.01)).normalized() * 1.8
    seg = [tail] if prev_tail is None else [prev_tail.lerp(tail, (k + 1) / max(1, math.ceil((tail - prev_tail).length / 0.7))) for k in range(max(1, math.ceil((tail - prev_tail).length / 0.7)))]
    prev_tail = tail
    for k, at in enumerate(seg):
        ob = puff(f"trail{f}_{k}", TRAIL_MAT)
        jitter = Vector((random.uniform(-0.25, 0.25), random.uniform(-0.25, 0.25), random.uniform(-0.2, 0.25)))
        life = random.randint(40, 60)
        drift = Vector((0.4, random.uniform(-0.3, 0.3), 0.8)) / FPS
        key(ob, f - 1, loc=at + jitter, s=0)
        key(ob, f, loc=at + jitter, s=random.uniform(0.2, 0.3))
        key(ob, f + 10, loc=at + jitter + drift * 10, s=random.uniform(0.75, 0.95))
        key(ob, f + life, loc=at + jitter + drift * life, s=random.uniform(1.05, 1.35))
        key(ob, f + life + 16, loc=at + jitter + drift * (life + 16), s=0)
        linear(ob)

# launch blast around the pad
for i in range(22):
    ob = puff(f"blast{i}", TRAIL_MAT)
    a = random.uniform(0, math.tau)
    v = Vector((math.cos(a), math.sin(a), 0)) * random.uniform(4, 8) + Vector((0, 0, random.uniform(0.3, 1.5)))
    p0 = S - d0 * 1.5 + Vector((0, 0, -1.6))
    f0 = F_LAUNCH + random.randint(-2, 2)
    key(ob, f0 - 1, loc=p0, s=0)
    key(ob, f0, loc=p0, s=0.5)
    key(ob, f0 + 12, loc=p0 + v * 0.45, s=random.uniform(0.8, 1.2))
    key(ob, f0 + 40, loc=p0 + v * 0.8 + Vector((0, 0, 1.2)), s=random.uniform(1.2, 1.6))
    key(ob, f0 + 62, loc=p0 + v * 0.95 + Vector((0, 0, 2.0)), s=0)
    linear(ob)

# explosion
FIRE_MAT = new_mat("Fireball", (1, 0.35, 0.06), 1.0, emit=(1.0, 0.3, 0.04), emit_strength=3.2)
CORE_MAT = new_mat("Core", (1, 0.7, 0.3), 1.0, emit=(1.0, 0.62, 0.22), emit_strength=4.5)
SMOKE2 = new_mat("BlastSmoke", (0.6, 0.57, 0.54) if not NIGHT else (0.2, 0.19, 0.19), 1.0)
DUST = new_mat("Dust", (0.52, 0.4, 0.26) if not NIGHT else (0.2, 0.17, 0.14), 1.0)
STONE = new_mat("Stone", (0.55, 0.5, 0.44), 0.9)
for m in (SMOKE2, DUST, STONE):
    add_haze(m)
flash = add_light("POINT", "Flash", 0, (1.0, 0.7, 0.4), E + Vector((-3, 0, 2)))
flash.data.shadow_soft_size = 2.0
for f, e in [(F_IMPACT - 1, 0), (F_IMPACT, 2.2e5), (F_IMPACT + 4, 1.1e5), (F_IMPACT + 16, 2e4), (F_IMPACT + 34, 0)]:
    flash.data.energy = e
    flash.data.keyframe_insert("energy", frame=f)
core = puff("core", CORE_MAT)
key(core, F_IMPACT - 1, loc=E, s=0)
key(core, F_IMPACT, loc=E, s=1.2)
key(core, F_IMPACT + 3, loc=E, s=3.0)
key(core, F_IMPACT + 9, loc=E, s=0)
linear(core)
for i in range(12):
    ob = puff(f"fire{i}", FIRE_MAT)
    off = Vector((random.uniform(-2.5, 0.5), random.uniform(-2, 2), random.uniform(-0.5, 2.5)))
    f0 = F_IMPACT + random.randint(0, 3)
    key(ob, f0 - 1, loc=E + off * 0.3, s=0)
    key(ob, f0, loc=E + off * 0.3, s=0.6)
    key(ob, f0 + 5, loc=E + off, s=random.uniform(2.2, 3.4))
    key(ob, f0 + random.randint(12, 18), loc=E + off * 1.3 + Vector((0, 0, 1.5)), s=0)
    linear(ob)
for i in range(46):
    ob = puff(f"bsmoke{i}", SMOKE2 if i % 3 else SMOKE_MAT)
    dirv = Vector((random.uniform(-1.0, 0.25), random.uniform(-1, 1), random.uniform(0.15, 1.2))).normalized()
    speed = random.uniform(7, 14)
    f0 = F_IMPACT + random.randint(1, 5)
    life = random.randint(70, 120)
    p = E.copy()
    v = dirv * speed
    key(ob, f0 - 1, loc=p, s=0)
    key(ob, f0, loc=p, s=0.8)
    for k in range(3, life, 3):
        tt = k / FPS
        drag = (1 - math.exp(-2.2 * tt)) / 2.2
        pos = E + v * drag + Vector((0.6 * tt, 0, 0.9 * tt))
        grow = 0.9 + 1.5 * min(1, tt / 1.2)
        fade = min(1, (life - k) / 24)
        key(ob, f0 + k, loc=pos, s=grow * fade * random.uniform(0.85, 1.1))
    key(ob, f0 + life, loc=pos, s=0)
    linear(ob)
for i in range(18):  # dust skirt racing out along the ground
    ob = puff(f"dust{i}", DUST)
    ang = random.uniform(0, math.tau)
    d = Vector((math.cos(ang), math.sin(ang), 0))
    p0 = Vector((E.x + 1.0, E.y, 0.4))
    reach = random.uniform(7, 11)
    f0 = F_IMPACT + random.randint(0, 2)
    key(ob, f0 - 1, loc=p0, s=0)
    key(ob, f0, loc=p0, s=0.5)
    key(ob, f0 + 10, loc=p0 + d * reach * 0.7 + Vector((0, 0, 0.4)), s=random.uniform(0.7, 1.0))
    key(ob, f0 + 34, loc=p0 + d * reach + Vector((0, 0, 0.9)), s=random.uniform(1.0, 1.3))
    key(ob, f0 + 56, loc=p0 + d * reach * 1.05 + Vector((0, 0, 1.4)), s=0)
    linear(ob)
bpy.ops.mesh.primitive_cube_add(size=1)
chunk_src = bpy.context.active_object
chunk_mesh = chunk_src.data
bpy.data.objects.remove(chunk_src)
chunk_mesh.materials.append(STONE)
for i in range(28):
    ob = bpy.data.objects.new(f"debris{i}", chunk_mesh)
    scene.collection.objects.link(ob)
    s = random.uniform(0.25, 0.7)
    v = Vector((random.uniform(-9, 1), random.uniform(-7, 7), random.uniform(5, 14)))
    spin = Vector([random.uniform(-12, 12) for _ in range(3)])
    p = E + Vector((0.5, random.uniform(-2, 2), random.uniform(-1, 2)))
    key(ob, F_IMPACT - 1, loc=p, s=0, rot=(0, 0, 0))
    landed = None
    rot = Vector((0, 0, 0))
    for k in range(0, 80, 2):
        tt = k / FPS
        if landed is None:
            pos = p + v * tt + Vector((0, 0, -9.8 * tt * tt / 2))
            rot = spin * tt
            if pos.z < s / 2:
                pos.z = s / 2
                landed = pos.copy()
        else:
            pos = landed
        key(ob, F_IMPACT + k, loc=pos, s=s if k < 70 else s * (80 - k) / 10, rot=tuple(rot))
    linear(ob)

# ───────────────────────── cameras: five shots, switched by timeline markers ─────────────────────────


def camera(name, lens):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.clip_start = 0.3
    cd.clip_end = 8000
    ob = bpy.data.objects.new(name, cd)
    scene.collection.objects.link(ob)
    ob.rotation_mode = "QUATERNION"
    return ob


def look(ob, f, pos, target, shake=0.0):
    p = Vector(pos) + Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-1, 1))) * shake
    ob.location = p
    ob.rotation_quaternion = (Vector(target) - p).to_track_quat("-Z", "Y")
    ob.keyframe_insert("location", frame=f)
    ob.keyframe_insert("rotation_quaternion", frame=f)


def ease(u):
    return u * u * (3 - 2 * u)


def lerpv(a, b, u):
    return Vector(a).lerp(Vector(b), u)


def dof(cam, dist, fstop):
    cam.data.dof.use_dof = True
    cam.data.dof.focus_distance = dist
    cam.data.dof.aperture_fstop = fstop


shots = []
# A — establishing: the whole valley, cliffs and waterfalls, the duel laid out below
A = camera("A_valley", 26)
for f in range(1, 121, 4):
    u = ease((f - 1) / 119)
    look(A, f, lerpv((-74, 66, 46), (-50, 50, 37), u), lerpv((112, -4, 22), (118, -2, 18), u))
dof(A, 150, 11)
shots.append((1, A))
# B — the launcher: ignition and lift-off
B = camera("B_launch", 35)
for f in range(121, 173, 2):
    u = (f - 121) / 51
    sh = 0.06 * max(0, 1 - abs(f - F_LAUNCH) / 14) if f >= F_IGNITE else 0
    pan = ease(min(1, max(0, (f - F_LAUNCH) / 30)))
    look(B, f, lerpv((2.5, -14, 2.6), (2.0, -15, 2.4), u), lerpv((3, 0, 4.0), (26, 0, 15), pan), shake=sh)
dof(B, 14, 5.6)
shots.append((121, B))
# the red wind flag next to the launcher sits right in this shot's line of sight: hide it for the shot
FLAG_AT = v3(5, 0, 10)
for ob in bpy.data.objects:
    if ob.type != "MESH" or ob.name.startswith(("INST:", "inst_")):
        continue
    cs = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
    ctr = sum(cs, Vector()) / 8
    size = max((c - ctr).length for c in cs)
    if (Vector((ctr.x, ctr.y)) - Vector((FLAG_AT.x, FLAG_AT.y))).length < 1.6 and size < 6:
        for f, h in [(1, False), (121, True), (173, False)]:
            ob.hide_render = h
            ob.keyframe_insert("hide_render", frame=f)
        print("[cinematic] hiding in shot B:", ob.name)
# C — side tracking: the rocket arcs over the field
Ccam = camera("C_track", 55)
for f in range(173, 205):
    t = flight_t(f)
    rp = bez(t)
    look(Ccam, f, (rp.x - 14, -42, 11 + rp.z * 0.25), rp)
dof(Ccam, 44, 8)
shots.append((173, Ccam))
# D — impact: the hit, fire and debris
D = camera("D_impact", 30)
for f in range(205, 301):
    u = ease((f - 205) / 95)
    sh = 0.35 * max(0, 1 - (f - F_IMPACT) / 20) if f >= F_IMPACT else 0
    look(D, f, lerpv((93, -27, 5.5), (97, -23, 6.5), u), lerpv((118, 0, 6), (118, 0, 8), u), shake=sh)
dof(D, 32, 6.3)
shots.append((205, D))
# E — pull back and orbit as the smoke drifts over the village
Ecam = camera("E_orbit", 28)
for f in range(301, 481, 3):
    u = ease((f - 301) / 179)
    a = math.radians(-120 + 75 * u)
    r = 70 + 50 * u
    h = 16 + 34 * u
    look(Ecam, f, (124 + math.cos(a) * r, math.sin(a) * r, h), (124, 0, 7 + 6 * u))
dof(Ecam, 95, 11)
shots.append((301, Ecam))
for cam in (A, B, Ccam, D, Ecam):
    linear(cam)
for f0, cam in shots:
    mk = scene.timeline_markers.new(cam.name, frame=f0)
    mk.camera = cam
scene.camera = A

# ───────────────────────── render settings ─────────────────────────
r = scene.render
r.engine = "CYCLES"
r.resolution_x, r.resolution_y = RES
r.resolution_percentage = 100
r.use_motion_blur = True
r.motion_blur_shutter = 0.45
r.use_persistent_data = True
r.image_settings.file_format = "PNG"
r.image_settings.color_mode = "RGB"
r.image_settings.color_depth = "8"
r.filepath = os.path.join(OUT, "f_####")
cy = scene.cycles
cy.samples = SAMPLES
cy.use_adaptive_sampling = True
cy.adaptive_threshold = 0.03 if PREVIEW else 0.015
cy.use_denoising = True
cy.max_bounces = 6
cy.diffuse_bounces = 3
cy.glossy_bounces = 3
cy.transmission_bounces = 2
cy.transparent_max_bounces = 12
cy.sample_clamp_indirect = 8.0
cy.caustics_reflective = False
cy.caustics_refractive = False
try:
    scene.view_settings.view_transform = "Khronos PBR Neutral"
except TypeError:
    try:
        scene.view_settings.view_transform = "Standard"
    except TypeError:
        pass
scene.view_settings.exposure = 0.3 if not NIGHT else 0.8

prefs = bpy.context.preferences.addons["cycles"].preferences
for kind in ("OPTIX", "CUDA", "HIP"):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices:
                d.use = d.type == kind
            cy.device = "GPU"
            print(f"[cinematic] rendering on {kind}: {[d.name for d in gpus]}")
            break
    except TypeError:
        continue
else:
    cy.device = "CPU"
    print("[cinematic] no GPU backend — CPU render")

save = arg("--save")
if save:
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(save), compress=True)
    print(f"[cinematic] saved {save}")
if arg("--render", flag=True):
    os.makedirs(OUT, exist_ok=True)
    stills = arg("--stills")
    if stills:
        for f in [int(x) for x in stills.split(",")]:
            scene.frame_set(f)
            r.filepath = os.path.join(OUT, f"still_{f:04d}.png")
            bpy.ops.render.render(write_still=True)
    else:
        bpy.ops.render.render(animation=True)

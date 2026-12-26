# Procedural unit models rendered top-down with Cycles (OptiX) for Death From Above.
# Run: blender -b --factory-startup -P tools/blender/bake_units.py -- --models mbt,ifv,truck,gunship --frames 64 --out build/units
# Output per sprite set: <set>.rgba.f16 (linear colour, straight alpha, float16, atlas rows top-down),
# <set>.shadow.f16 (ground shadow opacity, float16 single channel), and <set>.json (layout). The Chrome bake page
# (bake/units.html) downsamples, grades and writes the final PNG atlases to assets/units/.
#
# Conventions: model forward is +Y (north, screen up) at frame 0; frame i is turned i/frames of a turn clockwise as
# seen from above. The light never moves: the model turns, so every frame is lit by the same sun as the terrain.
# Units are metres. Nothing here copies a real vehicle: proportions are generic for each class (docs/UNITS.md).
import bpy, bmesh, math, sys, os, json, time
import numpy as np
from mathutils import Vector, Euler

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default):
    return argv[argv.index(name) + 1] if name in argv else default
MODELS = arg('--models', 'mbt,ifv,truck,gunship').split(',')
FRAMES = int(arg('--frames', '64'))
OUT = os.path.abspath(arg('--out', 'build/units'))
PPM = float(arg('--ppm', '10'))
SS = int(arg('--ss', '2'))
SAMPLES = int(arg('--samples', '160'))
os.makedirs(OUT, exist_ok=True)
REF = [None]  # texture space object: the model root, so camouflage and dust are continuous across parts and turn with the model

# ---- shared lighting (must match src/gfx/bake/common.js)
SUN_AZ, SUN_EL = math.radians(305), math.radians(47)  # keep in step with src/gfx/bake/common.js
SUN_COLOUR, SUN_INTENSITY = (1.0, 0.9, 0.76), 2.55
SKY = tuple(c * 0.62 for c in (0.5, 0.6, 0.78))
# game axes: x east, y south; Blender: x east, y north
SUN_DIR = Vector((math.sin(SUN_AZ) * math.cos(SUN_EL), math.cos(SUN_AZ) * math.cos(SUN_EL), math.sin(SUN_EL)))

def reset():
    REF[0] = None
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for dev_type in ('OPTIX', 'CUDA'):
        try:
            prefs.compute_device_type = dev_type
            prefs.get_devices()
            if any(d.type == dev_type for d in prefs.devices):
                for d in prefs.devices: d.use = d.type == dev_type
                sc.cycles.device = 'GPU'
                print('device', dev_type, [d.name for d in prefs.devices if d.use])
                break
        except Exception as e:
            print('device', dev_type, 'unavailable', e)
    sc.cycles.samples = SAMPLES
    sc.cycles.use_denoising = True
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.max_bounces = 6
    sc.cycles.seed = 7
    sc.render.film_transparent = True
    sc.render.use_persistent_data = True
    sc.view_settings.view_transform = 'Standard'
    sc.render.image_settings.file_format = 'OPEN_EXR'
    sc.render.image_settings.color_depth = '32'
    sc.render.image_settings.color_mode = 'RGBA'
    sc.render.image_settings.exr_codec = 'ZIP'
    # sun: radiance of a lambert surface = albedo/pi * irradiance, the terrain uses albedo * SUNC * n.l, so irradiance = pi * SUNC
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy = math.pi * SUN_INTENSITY
    sun.color = SUN_COLOUR
    sun.angle = math.radians(1.5)
    so = bpy.data.objects.new('sun', sun)
    so.rotation_euler = SUN_DIR.to_track_quat('Z', 'Y').to_euler()
    sc.collection.objects.link(so)
    # sky: uniform background radiance SKY gives albedo * SKY on an up-facing surface, as the terrain's ambient term
    w = bpy.data.worlds.new('sky'); sc.world = w
    try: w.use_nodes = True
    except Exception: pass
    bg = w.node_tree.nodes.get('Background') or w.node_tree.nodes.new('ShaderNodeBackground')
    bg.inputs['Color'].default_value = (*SKY, 1)
    bg.inputs['Strength'].default_value = 1.0
    if not any(l.to_node == w.node_tree.nodes.get('World Output') for l in w.node_tree.links):
        out = w.node_tree.nodes.get('World Output') or w.node_tree.nodes.new('ShaderNodeOutputWorld')
        w.node_tree.links.new(bg.outputs['Background'], out.inputs['Surface'])
    # ground: invisible to the camera but bounces grass-coloured light and catches the shadow in the shadow pass
    bpy.ops.mesh.primitive_plane_add(size=300, location=(0, 0, 0))
    g = bpy.context.active_object; g.name = 'ground'
    g.data.materials.append(material('ground', (0.085, 0.1, 0.045), rough=1.0))
    cam = bpy.data.cameras.new('cam'); cam.type = 'ORTHO'
    co = bpy.data.objects.new('cam', cam); co.location = (0, 0, 60); sc.collection.objects.link(co); sc.camera = co
    cam.clip_start, cam.clip_end = 1, 100
    return sc

# ------------------------------------------------------------------ materials
def socket(node, ident, outputs=False):
    for s in (node.outputs if outputs else node.inputs):
        if s.identifier == ident: return s
    raise KeyError(ident)

def mix_rgb(nt, fac, a, b):
    """Colour mix that works with the current Mix node (A_Color/B_Color sockets)."""
    m = nt.nodes.new('ShaderNodeMix'); m.data_type = 'RGBA'; m.clamp_factor = True
    L = nt.links
    if isinstance(fac, float): socket(m, 'Factor_Float').default_value = fac
    else: L.new(fac, socket(m, 'Factor_Float'))
    for s, v in (('A_Color', a), ('B_Color', b)):
        if isinstance(v, tuple): socket(m, s).default_value = (*v, 1) if len(v) == 3 else v
        else: L.new(v, socket(m, s))
    return socket(m, 'Result_Color', True)

def map_range(nt, val, a, b, c=0.0, d=1.0):
    m = nt.nodes.new('ShaderNodeMapRange'); m.clamp = True
    nt.links.new(val, m.inputs['Value'])
    m.inputs['From Min'].default_value, m.inputs['From Max'].default_value = a, b
    m.inputs['To Min'].default_value, m.inputs['To Max'].default_value = c, d
    return m.outputs['Result']

def noise(nt, vec, scale, detail=2.0, rough=0.5, seed_w=0.0):
    n = nt.nodes.new('ShaderNodeTexNoise')
    try: n.noise_dimensions = '4D'; n.inputs['W'].default_value = seed_w
    except Exception: pass
    nt.links.new(vec, n.inputs['Vector'])
    n.inputs['Scale'].default_value, n.inputs['Detail'].default_value, n.inputs['Roughness'].default_value = scale, detail, rough
    return n.outputs['Fac']

def material(name, base, rough=0.8, metal=0.0, camo=None, wear=0.0, dust=0.0, spec=0.35, coat=0.0, glass=False):
    """Principled paint: base colour (linear) or a camouflage triple, edge wear on convex edges (pointiness),
    dust from the bottom up and in a broad patchy layer, small specular. Values are linear albedo."""
    m = bpy.data.materials.new(name)
    try: m.use_nodes = True
    except Exception: pass
    nt = m.node_tree; L = nt.links
    p = nt.nodes.get('Principled BSDF')
    tc = nt.nodes.new('ShaderNodeTexCoord'); obj = tc.outputs['Object']
    if REF[0] is not None: tc.object = REF[0]
    col = base
    if camo:
        ramp = nt.nodes.new('ShaderNodeValToRGB'); ramp.color_ramp.interpolation = 'CONSTANT'
        e = ramp.color_ramp.elements
        e[0].position, e[0].color = 0.0, (*camo[2], 1)
        e[1].position, e[1].color = 0.43, (*camo[1], 1)
        e.new(0.53).color = (*camo[0], 1)
        warp = noise(nt, obj, 0.9, 1.0, 0.5, 3.0)
        vm = nt.nodes.new('ShaderNodeVectorMath'); vm.operation = 'ADD'
        L.new(obj, vm.inputs[0]); L.new(map_range(nt, warp, 0, 1, -0.6, 0.6), vm.inputs[1])
        L.new(noise(nt, vm.outputs['Vector'], 0.32, 1.5, 0.45, 1.0), ramp.inputs['Fac'])
        col = ramp.outputs['Color']
    # fine paint variation
    var = noise(nt, obj, 6.0, 4.0, 0.6, 5.0)
    col = mix_rgb(nt, map_range(nt, var, 0.3, 0.7, 0.0, 0.12), col, (0.0, 0.0, 0.0)) if not glass else col
    if wear > 0:
        geo = nt.nodes.new('ShaderNodeNewGeometry')
        f = map_range(nt, geo.outputs['Pointiness'], 0.56, 0.66, 0.0, wear * 0.6)
        col = mix_rgb(nt, f, col, (0.16, 0.15, 0.12))
    if dust > 0:
        sep = nt.nodes.new('ShaderNodeSeparateXYZ'); L.new(obj, sep.inputs['Vector'])
        low = map_range(nt, sep.outputs['Z'], 0.2, 1.4, dust, 0.0)
        patch = map_range(nt, noise(nt, obj, 1.4, 3.0, 0.6, 9.0), 0.58, 0.78, 0.0, dust * 0.35)
        mx = nt.nodes.new('ShaderNodeMath'); mx.operation = 'MAXIMUM'; L.new(low, mx.inputs[0]); L.new(patch, mx.inputs[1])
        col = mix_rgb(nt, mx.outputs['Value'], col, (0.15, 0.13, 0.095))
    if isinstance(col, tuple): p.inputs['Base Color'].default_value = (*col, 1)
    else: L.new(col, p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    for nm in ('Specular IOR Level', 'Specular'):
        if nm in p.inputs: p.inputs[nm].default_value = spec; break
    if coat and 'Coat Weight' in p.inputs: p.inputs['Coat Weight'].default_value = coat
    if glass:
        p.inputs['Roughness'].default_value = 0.04
        for nm in ('Specular IOR Level', 'Specular'):
            if nm in p.inputs: p.inputs[nm].default_value = 1.0; break
    return m

# temperate three-tone for the Northern Federation; olive drab for coalition aircraft (docs/UNITS.md)
CAMO = ((0.062, 0.075, 0.032), (0.075, 0.052, 0.03), (0.016, 0.016, 0.014))
OLIVE = (0.052, 0.058, 0.03)
# coalition paint (--paint tan): desert tan with olive patches; output sets get a _tan suffix
PAINT = arg('--paint', 'fed')
SUFFIX = '' if PAINT == 'fed' else '_' + PAINT
if PAINT == 'tan':
    CAMO = ((0.30, 0.235, 0.135), (0.27, 0.215, 0.125), (0.12, 0.12, 0.065))
    OLIVE = (0.26, 0.205, 0.12)
def mats(ref=None, tag=''):
    REF[0] = ref
    return {k: v for k, v in _mats().items()}
def _mats():
    return {
        'camo': material('camo', None, 0.72, camo=CAMO, wear=0.9, dust=0.75),
        'camoDark': material('camoDark', None, 0.8, camo=tuple(tuple(c * 0.7 for c in t) for t in CAMO), wear=0.5, dust=0.8),
        'olive': material('olive', OLIVE, 0.6, wear=0.6, dust=0.25, spec=0.4),
        'oliveDark': material('oliveDark', tuple(c * 0.6 for c in OLIVE), 0.7, wear=0.3, dust=0.2),
        'track': material('track', (0.028, 0.026, 0.024), 0.85, metal=0.3, wear=1.0, dust=0.9),
        'rubber': material('rubber', (0.02, 0.02, 0.02), 0.9, dust=0.6),
        'metal': material('metal', (0.08, 0.08, 0.075), 0.45, metal=0.7, wear=0.6),
        'grille': material('grille', (0.012, 0.012, 0.011), 0.9),
        'glass': material('glass', (0.012, 0.016, 0.02), glass=True),
        'canvas': material('canvas', (0.085, 0.085, 0.052), 0.95, dust=0.5),
        'wood': material('wood', (0.12, 0.08, 0.045), 0.85),
        'tarpGreen': material('tarpGreen', (0.05, 0.06, 0.035), 0.95, dust=0.4),
        'jerry': material('jerry', (0.06, 0.07, 0.035), 0.6),
        'optic': material('optic', (0.01, 0.012, 0.016), glass=True),
        'black': material('black', (0.01, 0.01, 0.01), 0.8),
        'rotorHub': material('rotorHub', (0.03, 0.03, 0.03), 0.5, metal=0.6),
        'marking': material('marking', (0.25, 0.25, 0.22), 0.7),
    }

# ------------------------------------------------------------------ geometry helpers
def _finish(o, mat, parent, bevel, seg=2, smooth=False):
    if mat: o.data.materials.append(mat)
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL'); b.width = bevel; b.segments = seg; b.limit_method = 'ANGLE'
        try: b.harden_normals = True
        except Exception: pass
    if smooth:
        for p in o.data.polygons: p.use_smooth = True
    if parent: o.parent = parent
    return o

def box(size, loc, mat, parent=None, bevel=0.04, rot=(0, 0, 0), taper=None, seg=2):
    """Box of size (x, y, z) centred at loc. taper=(top_x_scale, top_y_scale, top_y_shift) slopes the sides."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    for v in o.data.vertices:
        v.co.x *= size[0]; v.co.y *= size[1]; v.co.z *= size[2]
        if taper and v.co.z > 0:
            v.co.x *= taper[0]; v.co.y = v.co.y * taper[1] + taper[2]
    return _finish(o, mat, parent, bevel, seg)

def cyl(r, depth, loc, mat, parent=None, rot=(0, 0, 0), verts=24, bevel=0.02, r2=None):
    if r2 is None: bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=depth, location=loc, rotation=rot, vertices=verts)
    else: bpy.ops.mesh.primitive_cone_add(radius1=r, radius2=r2, depth=depth, location=loc, rotation=rot, vertices=verts)
    o = bpy.context.active_object
    return _finish(o, mat, parent, bevel, 2, smooth=True)

def blob(size, loc, mat, parent=None, rot=(0, 0, 0), level=2, shape=None, round_=0.38, ellipsoid=False):
    """Smooth body that keeps its full size: an ellipsoid, or a box with large rounded edges (bevel) and a light
    subdivision. shape(v) may move verts in unit-box coordinates (-0.5..0.5) before scaling."""
    if ellipsoid:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=loc, rotation=rot, segments=32, ring_count=16)
    else:
        bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    for v in o.data.vertices:
        if shape: shape(v)
        v.co.x *= size[0]; v.co.y *= size[1]; v.co.z *= size[2]
    if not ellipsoid:
        b = o.modifiers.new('round', 'BEVEL'); b.width = round_ * min(size); b.segments = 5; b.limit_method = 'NONE'
        try: b.clamp_overlap = True
        except Exception: pass
    return _finish(o, mat, parent, 0, smooth=True)

def empty(name, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None); e.location = loc; bpy.context.scene.collection.objects.link(e); return e

def tracks(M, root, L, W, x, h=0.95, skirt=True):
    """Track run seen from above: shoes with grousers, sprocket/idler bulges, side skirt panels."""
    for s in (-1, 1):
        cx = s * x
        box((W, L, h * 0.55), (cx, 0, h * 0.42), M['track'], root, 0.06)
        # shoe grousers: thin ribs across the top run
        n = int(L / 0.16)
        for i in range(n):
            y = -L / 2 + 0.08 + i * L / n
            box((W * 0.98, 0.05, 0.04), (cx, y, h * 0.7 + 0.01), M['track'], root, 0.0)
        if skirt:
            box((0.06, L * 0.86, h * 0.55), (cx + s * (W / 2 + 0.02), -0.05, h * 0.62), M['camo'], root, 0.02)

# ------------------------------------------------------------------ models
def build_mbt(_):
    hull, tur = empty('hull'), empty('turret')
    M, MT = mats(hull), mats(tur)
    L = 7.0
    tracks(M, hull, L, 0.62, 1.48)
    # hull body with a sloped glacis and a flat engine deck
    box((2.36, 6.5, 0.85), (0, -0.1, 1.05), M['camo'], hull, 0.05, taper=(1.0, 0.96, -0.12))
    box((3.5, 6.9, 0.08), (0, -0.05, 1.0), M['camo'], hull, 0.02)        # track guards / fenders
    box((2.2, 1.2, 0.35), (0, 2.85, 0.92), M['camo'], hull, 0.06, rot=(math.radians(-14), 0, 0))  # glacis plate
    # engine deck: grilles and louvres
    for i in range(6):
        box((1.7, 0.12, 0.05), (0, -1.65 - i * 0.26, 1.5), M['grille'], hull, 0.0)
    box((1.9, 1.6, 0.06), (0, -2.3, 1.48), M['camoDark'], hull, 0.02)
    # exhaust louvre on the left rear fender, rear fuel drums, tool boxes and tow cables on the fenders
    box((0.5, 1.1, 0.08), (-1.45, -2.6, 1.08), M['grille'], hull, 0.01)
    for s in (-1, 1):
        cyl(0.3, 1.3, (s * 0.75, -3.45, 1.12), M['jerry'], hull, rot=(0, math.radians(90), 0))
        box((0.4, 1.4, 0.3), (s * 1.48, 0.9, 1.15), M['camoDark'], hull, 0.03)
        box((0.35, 0.8, 0.22), (s * 1.48, -1.0, 1.13), M['metal'], hull, 0.02)
        cyl(0.025, 3.6, (s * 1.25, 0.2, 1.08), M['metal'], hull, rot=(math.radians(90), 0, 0), verts=8)
    # driver hatch and periscopes
    cyl(0.32, 0.08, (0, 2.45, 1.5), M['camo'], hull, verts=20)
    for i in range(3): box((0.12, 0.06, 0.06), (-0.18 + i * 0.18, 2.75, 1.5), M['optic'], hull, 0.0)
    # turret: low, wide, faceted, centred forward of the hull middle (pivot = ring centre)
    ring = (0, 0.45, 1.48)
    tz = 1.48
    box((2.9, 3.0, 0.62), (0, -0.2, tz + 0.31), MT['camo'], tur, 0.07, taper=(0.86, 0.9, -0.1))
    box((3.1, 1.15, 0.58), (0, 1.15, tz + 0.29), MT['camo'], tur, 0.06, taper=(0.75, 0.75, -0.18))  # cheek armour
    for s in (-1, 1):
        for i in range(3):   # add-on armour blocks on the turret front
            box((0.42, 0.34, 0.16), (s * (0.65 + i * 0.36), 1.45 - i * 0.12, tz + 0.66), MT['camoDark'], tur, 0.02)
        for i in range(4):   # smoke dischargers
            cyl(0.05, 0.28, (s * (1.32 - i * 0.07), 0.85 - i * 0.14, tz + 0.55), MT['metal'], tur, rot=(math.radians(-50), 0, s * math.radians(30)), verts=10)
    # bustle stowage basket and kit at the rear
    box((2.5, 0.75, 0.35), (0, -1.95, tz + 0.35), MT['canvas'], tur, 0.08)
    box((2.6, 0.85, 0.05), (0, -1.95, tz + 0.55), MT['metal'], tur, 0.0)
    box((0.7, 0.45, 0.25), (-0.6, -1.95, tz + 0.68), MT['tarpGreen'], tur, 0.08)
    cyl(0.18, 0.5, (0.65, -1.95, tz + 0.68), MT['jerry'], tur, rot=(0, math.radians(90), 0))
    # commander cupola with sight, gunner sight box, loader hatch, antenna bases
    cyl(0.4, 0.28, (-0.6, -0.4, tz + 0.76), MT['camo'], tur, verts=24)
    cyl(0.33, 0.06, (-0.6, -0.4, tz + 0.92), MT['camoDark'], tur, verts=24)
    box((0.3, 0.3, 0.3), (-0.6, -0.05, tz + 0.95), MT['camoDark'], tur, 0.03)
    box((0.22, 0.12, 0.06), (-0.6, 0.12, tz + 1.05), MT['optic'], tur, 0.0)
    box((0.55, 0.45, 0.32), (0.8, 0.7, tz + 0.78), MT['camoDark'], tur, 0.04)
    box((0.4, 0.06, 0.18), (0.8, 0.94, tz + 0.82), MT['optic'], tur, 0.0)
    cyl(0.33, 0.07, (0.6, -0.55, tz + 0.66), MT['camo'], tur, verts=20)
    cyl(0.12, 0.25, (0.5, -0.55, tz + 0.8), MT['metal'], tur, verts=12)  # loader's MG mount
    box((0.07, 1.0, 0.07), (0.5, -0.1, tz + 0.88), MT['metal'], tur, 0.0)
    for s in (-1, 1): cyl(0.012, 2.4, (s * 1.0, -1.45, tz + 1.8), MT['black'], tur, rot=(math.radians(-12), 0, 0), verts=6)
    # main gun: mantlet, thermal sleeve, fume extractor, muzzle
    box((0.75, 0.6, 0.5), (0, 1.75, tz + 0.36), MT['camo'], tur, 0.06)
    cyl(0.12, 2.0, (0, 3.0, tz + 0.38), MT['camo'], tur, rot=(math.radians(90), 0, 0), verts=20)
    cyl(0.17, 0.75, (0, 3.9, tz + 0.38), MT['camo'], tur, rot=(math.radians(90), 0, 0), verts=20)
    cyl(0.105, 1.85, (0, 5.2, tz + 0.38), MT['camo'], tur, rot=(math.radians(90), 0, 0), verts=20)
    cyl(0.12, 0.12, (0, 6.1, tz + 0.38), MT['metal'], tur, rot=(math.radians(90), 0, 0), verts=20)
    tur.location = Vector(ring) - Vector((0, 0, ring[2]))
    for c in tur.children: c.location -= Vector((0, ring[1], 0))
    return {'hull': hull, 'turret': tur, 'ring': (0.0, ring[1]), 'dims': (3.6, 9.5, 2.4)}

def build_ifv(_):
    hull, tur = empty('hull'), empty('turret')
    M, MT = mats(hull), mats(tur)
    L = 6.4
    tracks(M, hull, L, 0.48, 1.36, h=0.9)
    box((2.3, 6.2, 1.1), (0, -0.15, 1.15), M['camo'], hull, 0.05, taper=(0.95, 0.97, -0.08))
    box((3.2, 6.6, 0.07), (0, -0.1, 0.98), M['camo'], hull, 0.02)
    box((2.3, 1.5, 0.5), (0, 2.65, 1.0), M['camo'], hull, 0.06, rot=(math.radians(-24), 0, 0))   # steep sloped nose
    box((2.4, 0.15, 0.32), (0, 3.25, 0.98), M['camoDark'], hull, 0.03, rot=(math.radians(-40), 0, 0))  # trim vane
    # engine at front right with grille, driver front left
    for i in range(5): box((0.75, 0.1, 0.05), (0.62, 2.0 - i * 0.22, 1.73), M['grille'], hull, 0.0)
    cyl(0.28, 0.07, (-0.62, 2.1, 1.72), M['camo'], hull, verts=20)
    for i in range(3): box((0.1, 0.06, 0.05), (-0.78 + i * 0.16, 2.38, 1.73), M['optic'], hull, 0.0)
    # troop compartment roof: four hatches, rear doors, firing-port bumps, stowage
    for s in (-1, 1):
        for j in range(2):
            box((0.7, 0.85, 0.06), (s * 0.5, -1.5 - j * 0.95, 1.73), M['camo'], hull, 0.03)
            box((0.08, 0.06, 0.06), (s * 0.2, -1.5 - j * 0.95, 1.78), M['metal'], hull, 0.0)
        box((0.36, 1.9, 0.26), (s * 1.38, -1.2, 1.12), M['camoDark'], hull, 0.04)
        for k in range(3): cyl(0.07, 0.12, (s * 1.12, -0.5 - k * 0.85, 1.5), M['metal'], hull, rot=(0, math.radians(90), 0), verts=10)
    box((1.8, 0.2, 0.9), (0, -3.25, 1.2), M['camo'], hull, 0.04)
    box((0.5, 0.5, 0.35), (0.6, -2.9, 1.9), M['tarpGreen'], hull, 0.1)
    cyl(0.18, 0.5, (-0.6, -2.9, 1.88), M['jerry'], hull, rot=(0, math.radians(90), 0))
    # one-man turret with 30 mm autocannon and coaxial launcher rail
    ring = (0, 0.15, 1.72)
    tz = ring[2]
    box((1.45, 1.6, 0.48), (0, 0.0, tz + 0.24), MT['camo'], tur, 0.06, taper=(0.82, 0.86, -0.06))
    cyl(0.32, 0.12, (-0.35, -0.3, tz + 0.53), MT['camo'], tur, verts=20)
    box((0.3, 0.26, 0.24), (0.4, 0.25, tz + 0.6), MT['camoDark'], tur, 0.03)
    box((0.22, 0.06, 0.12), (0.4, 0.39, tz + 0.62), MT['optic'], tur, 0.0)
    cyl(0.07, 1.6, (0, 1.6, tz + 0.3), MT['camo'], tur, rot=(math.radians(90), 0, 0), verts=14)
    cyl(0.055, 0.9, (0, 2.85, tz + 0.3), MT['metal'], tur, rot=(math.radians(90), 0, 0), verts=14)
    cyl(0.075, 0.2, (0, 3.3, tz + 0.3), MT['metal'], tur, rot=(math.radians(90), 0, 0), verts=14)
    box((0.22, 1.1, 0.18), (-0.82, 0.25, tz + 0.4), MT['camoDark'], tur, 0.03)   # missile launcher tube on the side
    for s in (-1, 1):
        for i in range(3): cyl(0.045, 0.24, (s * (0.62 - i * 0.07), 0.58 - i * 0.1, tz + 0.4), MT['metal'], tur, rot=(math.radians(-55), 0, s * math.radians(25)), verts=8)
    cyl(0.01, 1.8, (0.55, -0.6, tz + 1.3), MT['black'], tur, rot=(math.radians(-10), 0, 0), verts=6)
    tur.location = Vector((0, ring[1], 0))
    for c in tur.children: c.location -= Vector((0, ring[1], 0))
    return {'hull': hull, 'turret': tur, 'ring': (0.0, ring[1]), 'dims': (3.2, 6.8, 2.6)}

def build_truck(_):
    hull = empty('hull'); M = mats(hull)
    # chassis, wheels (3 axles, visible at the sides), cab-over cab with a windscreen, canvas-covered cargo bed
    box((1.0, 6.8, 0.25), (0, -0.2, 0.75), M['oliveDark'], hull, 0.02)
    for y in (2.35, -1.0, -2.45):
        for s in (-1, 1):
            cyl(0.55, 0.36, (s * 1.02, y, 0.55), M['rubber'], hull, rot=(0, math.radians(90), 0), verts=28, bevel=0.06)
            cyl(0.28, 0.38, (s * 1.02, y, 0.55), M['metal'], hull, rot=(0, math.radians(90), 0), verts=16)
    cab = box((2.45, 2.0, 1.75), (0, 2.65, 1.95), M['camo'], hull, 0.12, taper=(0.97, 0.92, -0.04))
    box((2.1, 0.08, 0.7), (0, 3.62, 2.3), M['glass'], hull, 0.02, rot=(math.radians(-8), 0, 0))
    box((2.3, 1.7, 0.05), (0, 2.6, 2.83), M['camoDark'], hull, 0.03)   # cab roof panel
    cyl(0.32, 0.06, (0.55, 2.45, 2.87), M['camo'], hull, verts=18)       # roof hatch / ring mount
    box((2.5, 0.35, 0.35), (0, 3.62, 0.95), M['camoDark'], hull, 0.04)   # bumper
    for s in (-1, 1):
        box((0.12, 0.2, 0.25), (s * 1.3, 3.3, 2.4), M['black'], hull, 0.02)  # mirrors
        box((0.45, 1.0, 0.18), (s * 1.0, 2.35, 1.12), M['camo'], hull, 0.05)  # front mudguards
    cyl(0.07, 1.1, (-1.15, 1.55, 2.1), M['metal'], hull, verts=10)          # exhaust stack
    box((0.5, 0.9, 0.5), (1.05, 1.35, 1.05), M['oliveDark'], hull, 0.04)    # fuel tank
    # cargo bed with bows under the tarp: a half-cylinder-ish cover
    box((2.5, 4.6, 0.12), (0, -1.55, 1.1), M['wood'], hull, 0.02)
    for s in (-1, 1): box((0.08, 4.6, 0.55), (s * 1.21, -1.55, 1.42), M['camo'], hull, 0.02)
    tarp = blob((2.46, 4.55, 1.45), (0, -1.55, 1.78), M['canvas'], hull, round_=0.3)
    for i in range(5): box((2.3, 0.07, 0.05), (0, -3.55 + i * 1.0, 2.49), M['canvas'], hull, 0.02)  # bow ridges showing through the tarp
    for i in range(4): box((0.04, 4.3, 0.03), (-0.9 + i * 0.6, -1.55, 2.5), M['black'], hull, 0.0)     # tie-down ropes
    box((0.5, 0.5, 0.3), (0.7, -3.4, 2.6), M['jerry'], hull, 0.05)
    return {'hull': hull, 'turret': None, 'ring': None, 'dims': (2.5, 7.5, 3.0)}

def build_gunship(_):
    body = empty('hull'); M = mats(body)
    # tandem two-seat attack helicopter, coalition olive. Fuselage along +Y; main rotor disc drawn separately.
    def fus_shape(v):
        # narrow the nose and taper to the tail boom root; flatten the belly
        if v.co.y > 0: v.co.x *= 0.7; v.co.z *= 0.85
        if v.co.z < 0: v.co.z *= 0.8
    blob((1.15, 7.0, 1.7), (0, 2.4, 1.6), M['olive'], body, shape=fus_shape, round_=0.42)
    # stepped tandem canopy: two glass humps
    blob((0.8, 1.5, 0.75), (0, 4.4, 2.2), M['glass'], body, ellipsoid=True)
    blob((0.84, 1.6, 0.85), (0, 3.05, 2.42), M['glass'], body, ellipsoid=True)
    for y in (3.8, 2.5): box((0.88, 0.06, 0.1), (0, y, 2.62 if y < 3 else 2.5), M['oliveDark'], body, 0.02)  # canopy frames
    # engine nacelles either side of the mast, exhaust deflectors, intakes
    for s in (-1, 1):
        blob((0.75, 2.6, 0.75), (s * 0.78, 0.6, 2.45), M['olive'], body)
        box((0.3, 0.55, 0.28), (s * 0.95, -0.85, 2.5), M['oliveDark'], body, 0.08, rot=(0, 0, s * math.radians(-18)))
        box((0.26, 0.2, 0.26), (s * 0.78, 1.95, 2.5), M['black'], body, 0.05)
    blob((1.0, 2.2, 0.55), (0, 0.8, 2.8), M['olive'], body)          # spine fairing
    cyl(0.18, 0.7, (0, 0.95, 3.25), M['rotorHub'], body, verts=16)   # mast
    cyl(0.45, 0.25, (0, 0.95, 3.6), M['rotorHub'], body, verts=20)   # hub
    for i in range(4):  # blade roots (the blur disc covers the rest)
        a = math.radians(45 + 90 * i)
        box((0.32, 0.9, 0.08), (math.sin(a) * 0.75, 0.95 + math.cos(a) * 0.75, 3.62), M['rotorHub'], body, 0.02, rot=(0, 0, -a))
    # tail boom, fin, stabiliser, tail rotor (blades as thin boards seen edge-on from above)
    cyl(0.42, 7.2, (0, -4.6, 1.95), M['olive'], body, rot=(math.radians(90), 0, 0), verts=24, r2=0.2)
    box((0.18, 1.3, 1.9), (0, -8.3, 2.6), M['olive'], body, 0.06, taper=(0.8, 0.7, -0.35))
    box((2.9, 0.7, 0.07), (0, -7.6, 1.95), M['olive'], body, 0.04, taper=(1.0, 0.8, 0.0))
    cyl(0.12, 0.3, (0.18, -8.45, 3.15), M['rotorHub'], body, rot=(0, math.radians(90), 0), verts=12)
    for a in (0, 90):
        box((0.04, 0.22, 2.4), (0.34, -8.45, 3.15), M['rotorHub'], body, 0.01, rot=(math.radians(a), 0, 0))
    # stub wings with pylons: rocket pods inboard, missile racks outboard; wingtip countermeasure pods
    for s in (-1, 1):
        box((1.95, 1.15, 0.14), (s * 1.55, 1.2, 1.85), M['olive'], body, 0.04, taper=(1.0, 0.75, -0.1))
        box((0.14, 0.7, 0.3), (s * 1.25, 1.15, 1.65), M['oliveDark'], body, 0.02)
        cyl(0.27, 1.75, (s * 1.25, 1.25, 1.38), M['oliveDark'], body, rot=(math.radians(90), 0, 0), verts=18)  # rocket pod
        cyl(0.2, 0.03, (s * 1.25, 2.13, 1.38), M['black'], body, rot=(math.radians(90), 0, 0), verts=18)
        box((0.14, 0.7, 0.3), (s * 2.15, 1.15, 1.65), M['oliveDark'], body, 0.02)
        for k in range(2):
            for j in range(2):
                cyl(0.09, 1.6, (s * (1.98 + k * 0.32), 1.3, 1.25 + j * 0.3), M['oliveDark'], body, rot=(math.radians(90), 0, 0), verts=12)
        box((0.22, 0.55, 0.22), (s * 2.55, 1.1, 1.88), M['oliveDark'], body, 0.04)
        box((0.5, 0.9, 0.35), (s * 0.55, 3.6, 0.65), M['oliveDark'], body, 0.08)  # landing gear fairings
        cyl(0.28, 0.2, (s * 0.7, 3.6, 0.3), M['rubber'], body, rot=(0, math.radians(90), 0), verts=18)
    # chin sensor ball and the gun turret under the nose
    blob((0.6, 0.6, 0.6), (0, 5.55, 1.2), M['oliveDark'], body, ellipsoid=True)
    box((0.3, 0.08, 0.2), (0, 5.86, 1.25), M['optic'], body, 0.02)
    cyl(0.28, 0.3, (0, 4.6, 0.75), M['oliveDark'], body, verts=20)
    cyl(0.06, 1.5, (0, 5.3, 0.72), M['metal'], body, rot=(math.radians(90), 0, 0), verts=10)
    # recognition panel and antennae on the spine
    box((0.5, 0.35, 0.02), (0, -1.4, 2.5), M['marking'], body, 0.0)
    for y in (-0.4, -2.0): box((0.04, 0.6, 0.04), (0, y, 2.6), M['black'], body, 0.0, rot=(math.radians(20), 0, 0))
    body.location.y = -0.95   # rotor mast on the frame centre (the pivot)
    return {'hull': body, 'turret': None, 'ring': None, 'dims': (5.4, 15.6, 3.9)}

def build_spaag(_):
    """Self-propelled AA: light tracked hull, wide flat turret with four 23 mm barrels and a dish radar on the rear."""
    hull, tur = empty('hull'), empty('turret')
    M, MT = mats(hull), mats(tur)
    L = 6.2
    tracks(M, hull, L, 0.45, 1.3, h=0.85)
    box((2.2, 6.0, 0.8), (0, -0.1, 1.0), M['camo'], hull, 0.05, taper=(0.96, 0.97, -0.06))
    box((3.0, 6.4, 0.06), (0, -0.1, 0.92), M['camo'], hull, 0.02)
    box((2.2, 1.0, 0.4), (0, 2.75, 0.9), M['camo'], hull, 0.05, rot=(math.radians(-20), 0, 0))
    for i in range(5): box((1.4, 0.1, 0.05), (0, -1.9 - i * 0.22, 1.42), M['grille'], hull, 0.0)
    cyl(0.28, 0.07, (-0.55, 2.2, 1.42), M['camo'], hull, verts=20)
    for s in (-1, 1): box((0.35, 1.6, 0.25), (s * 1.3, -1.3, 1.05), M['camoDark'], hull, 0.03)
    box((0.45, 0.45, 0.3), (0.7, -2.9, 1.55), M['tarpGreen'], hull, 0.1)
    ring = (0, 0.3, 1.42)
    tz = ring[2]
    # wide turret with sloped faces
    box((2.5, 2.5, 0.85), (0, 0.0, tz + 0.42), MT['camo'], tur, 0.06, taper=(0.86, 0.84, 0.05))
    box((0.5, 0.35, 0.25), (-0.65, 0.9, tz + 0.9), MT['camoDark'], tur, 0.03)
    box((0.3, 0.06, 0.12), (-0.65, 1.08, tz + 0.92), MT['optic'], tur, 0.0)
    cyl(0.28, 0.08, (0.55, -0.4, tz + 0.88), MT['camo'], tur, verts=20)
    # two pairs of barrels on the turret cheeks
    for s in (-1, 1):
        box((0.35, 0.9, 0.35), (s * 1.12, 0.6, tz + 0.55), MT['camoDark'], tur, 0.04)
        for dz in (0.0, 0.22):
            cyl(0.04, 2.0, (s * 1.12, 2.0, tz + 0.48 + dz), MT['metal'], tur, rot=(math.radians(90), 0, 0), verts=10)
            cyl(0.055, 0.25, (s * 1.12, 2.95, tz + 0.48 + dz), MT['black'], tur, rot=(math.radians(90), 0, 0), verts=10)
    # search radar dish on a short mast at the rear (seen from above as an ellipse)
    cyl(0.08, 0.5, (0, -1.25, tz + 1.05), MT['metal'], tur, verts=10)
    blob((1.4, 0.2, 0.7), (0, -1.35, tz + 1.4), MT['camoDark'], tur, rot=(math.radians(-15), 0, 0), ellipsoid=True)
    tur.location = Vector((0, ring[1], 0))
    for c in tur.children: c.location -= Vector((0, ring[1], 0))
    return {'hull': hull, 'turret': tur, 'ring': (0.0, ring[1]), 'dims': (3.1, 6.5, 3.4)}

def build_aa_towed(_):
    """Towed twin 23 mm AA in a dug-in position: cruciform carriage on outriggers, sandbag ring; the mount turns."""
    hull, tur = empty('hull'), empty('turret')
    M, MT = mats(hull), mats(tur)
    # sandbag ring (open at the rear) and the pit floor
    sand = material('sand', (0.21, 0.18, 0.12), 0.95, dust=0.6)
    for i in range(28):
        a = i / 28 * math.tau
        if abs(math.atan2(math.sin(a - math.pi), math.cos(a - math.pi))) < 0.35: continue
        r = 2.55
        blob((0.62, 0.36, 0.26), (math.sin(a) * r, math.cos(a) * r, 0.16), sand, hull, rot=(0, 0, -a), round_=0.45)
        if i % 2 == 0: blob((0.6, 0.34, 0.24), (math.sin(a + 0.11) * r, math.cos(a + 0.11) * r, 0.42), sand, hull, rot=(0, 0, -a - 0.11), round_=0.45)
    # carriage: cruciform outriggers with feet
    for a in (45, 135, 225, 315):
        r = math.radians(a)
        box((0.16, 1.9, 0.14), (math.sin(r) * 0.95, math.cos(r) * 0.95, 0.25), M['olive'], hull, 0.02, rot=(0, 0, -r))
        cyl(0.16, 0.06, (math.sin(r) * 1.85, math.cos(r) * 1.85, 0.12), M['metal'], hull, verts=12)
    for s in (-1, 1): cyl(0.36, 0.22, (s * 0.95, -0.2, 0.36), M['rubber'], hull, rot=(0, math.radians(90), 0), verts=20)
    cyl(0.55, 0.2, (0, 0, 0.42), M['oliveDark'], hull, verts=24)
    # mount: cradle, two seats, twin barrels with flash hiders, ammo boxes
    tz = 0.55
    box((1.0, 1.1, 0.45), (0, 0.1, tz + 0.35), MT['olive'], tur, 0.04)
    for s in (-1, 1):
        box((0.42, 0.42, 0.1), (s * 0.62, -0.45, tz + 0.45), MT['black'], tur, 0.04)
        box((0.32, 0.5, 0.36), (s * 0.55, 0.25, tz + 0.55), MT['oliveDark'], tur, 0.03)
        cyl(0.04, 2.3, (s * 0.15, 1.6, tz + 0.75), MT['metal'], tur, rot=(math.radians(90), 0, 0), verts=10)
        cyl(0.06, 0.28, (s * 0.15, 2.8, tz + 0.75), MT['black'], tur, rot=(math.radians(90), 0, 0), verts=10)
    box((0.25, 0.2, 0.25), (0.0, -0.2, tz + 0.85), MT['optic'], tur, 0.02)
    return {'hull': hull, 'turret': tur, 'ring': (0.0, 0.0), 'dims': (5.4, 5.4, 1.6)}


def truck_front(M, hull, axles=(2.35, -1.0, -2.45)):
    """Shared 3-axle chassis and cab-over cab (truck, tanker, radar)."""
    box((1.0, 6.8, 0.25), (0, -0.2, 0.75), M['oliveDark'], hull, 0.02)
    for y in axles:
        for s in (-1, 1):
            cyl(0.55, 0.36, (s * 1.02, y, 0.55), M['rubber'], hull, rot=(0, math.radians(90), 0), verts=28, bevel=0.06)
            cyl(0.28, 0.38, (s * 1.02, y, 0.55), M['metal'], hull, rot=(0, math.radians(90), 0), verts=16)
    box((2.45, 2.0, 1.75), (0, 2.65, 1.95), M['camo'], hull, 0.12, taper=(0.97, 0.92, -0.04))
    box((2.1, 0.08, 0.7), (0, 3.62, 2.3), M['glass'], hull, 0.02, rot=(math.radians(-8), 0, 0))
    box((2.3, 1.7, 0.05), (0, 2.6, 2.83), M['camoDark'], hull, 0.03)
    box((2.5, 0.35, 0.35), (0, 3.62, 0.95), M['camoDark'], hull, 0.04)
    for s in (-1, 1):
        box((0.12, 0.2, 0.25), (s * 1.3, 3.3, 2.4), M['black'], hull, 0.02)
        box((0.45, 1.0, 0.18), (s * 1.0, 2.35, 1.12), M['camo'], hull, 0.05)
    cyl(0.07, 1.1, (-1.15, 1.55, 2.1), M['metal'], hull, verts=10)

def build_tanker(_):
    """Fuel bowser: truck chassis with a long oval tank, a walkway on top and hose lockers."""
    hull = empty('hull'); M = mats(hull)
    truck_front(M, hull)
    box((2.3, 4.7, 0.15), (0, -1.5, 1.05), M['oliveDark'], hull, 0.02)
    tank = cyl(1.0, 4.5, (0, -1.5, 2.05), M['camo'], hull, rot=(math.radians(90), 0, 0), verts=40, bevel=0.12)
    tank.scale = (1.15, 0.85, 1.0)
    for y in (-3.75, 0.75): cyl(0.95, 0.08, (0, y, 2.05), M['camoDark'], hull, rot=(math.radians(90), 0, 0), verts=40)
    box((0.5, 4.2, 0.05), (0, -1.5, 2.93), M['grille'], hull, 0.0)
    for y in (-2.8, -1.5, -0.2): cyl(0.25, 0.12, (0.45, y, 2.9), M['metal'], hull, verts=16)
    for s in (-1, 1): box((0.35, 1.3, 0.5), (s * 1.1, -3.3, 1.0), M['camoDark'], hull, 0.03)
    box((0.6, 0.4, 0.4), (0, -3.85, 1.2), M['metal'], hull, 0.03)
    return {'hull': hull, 'turret': None, 'ring': None, 'dims': (2.5, 7.5, 3.0)}

def build_radar(_):
    """Search radar: truck chassis with an equipment shelter; the antenna (a wide flat array on a mast) turns."""
    hull, tur = empty('hull'), empty('turret')
    M, MT = mats(hull), mats(tur)
    truck_front(M, hull)
    box((2.45, 3.0, 1.6), (0, -0.45, 1.85), M['camo'], hull, 0.06)
    for s in (-1, 1): box((0.06, 0.8, 0.5), (s * 1.24, -0.2, 1.9), M['grille'], hull, 0.0)
    box((2.3, 1.6, 0.12), (0, -2.85, 1.05), M['oliveDark'], hull, 0.02)
    cyl(0.6, 0.5, (0, -2.85, 1.35), M['camoDark'], hull, verts=28)
    box((0.8, 0.8, 0.6), (0.7, -0.4, 2.95), M['camoDark'], hull, 0.04)
    for s in (-1, 1): box((0.25, 0.25, 0.9), (s * 1.3, -3.4, 0.6), M['metal'], hull, 0.02)
    ring = (0, -2.85, 1.6)
    tz = ring[2]
    cyl(0.18, 1.2, (0, 0, tz + 0.6), MT['metal'], tur, verts=14)
    arr = box((5.2, 0.35, 1.7), (0, 0.15, tz + 1.55), MT['camoDark'], tur, 0.05, rot=(math.radians(-22), 0, 0))
    for i in range(7): box((5.0, 0.05, 0.06), (0, 0.33 - i * 0.004, tz + 0.85 + i * 0.22), MT['grille'], tur, 0.0, rot=(math.radians(-22), 0, 0))
    box((5.3, 0.12, 0.12), (0, -0.25, tz + 2.3), MT['metal'], tur, 0.02)
    tur.location = Vector((0, ring[1], 0))
    for c in tur.children: c.location -= Vector((0, ring[1], 0))
    return {'hull': hull, 'turret': tur, 'ring': (0.0, ring[1]), 'dims': (5.3, 7.5, 3.9)}

def build_sam(_):
    """SAM launcher: tracked chassis, a turning launcher with four missile canisters raised a little."""
    hull, tur = empty('hull'), empty('turret')
    M, MT = mats(hull), mats(tur)
    L = 6.6
    tracks(M, hull, L, 0.45, 1.35, h=0.85)
    box((2.3, 6.4, 0.85), (0, -0.1, 1.0), M['camo'], hull, 0.05, taper=(0.96, 0.97, -0.06))
    box((3.0, 6.8, 0.06), (0, -0.1, 0.92), M['camo'], hull, 0.02)
    box((2.3, 1.1, 0.4), (0, 2.95, 0.9), M['camo'], hull, 0.05, rot=(math.radians(-20), 0, 0))
    box((1.0, 1.2, 0.5), (-0.6, 2.2, 1.6), M['camoDark'], hull, 0.06)
    box((0.7, 0.06, 0.2), (-0.6, 2.8, 1.7), M['glass'], hull, 0.0)
    for i in range(5): box((1.4, 0.1, 0.05), (0.3, -2.1 - i * 0.22, 1.45), M['grille'], hull, 0.0)
    ring = (0, -0.6, 1.45)
    tz = ring[2]
    cyl(0.9, 0.3, (0, 0, tz + 0.15), MT['camoDark'], tur, verts=28)
    box((1.6, 1.2, 0.5), (0, -0.2, tz + 0.5), MT['camo'], tur, 0.05)
    for sx in (-1, 1):
        for sz in (0, 1):
            c = box((0.6, 5.0, 0.6), (sx * 0.34, 0.9, tz + 1.05 + sz * 0.64), MT['camo'], tur, 0.05, rot=(math.radians(12), 0, 0))
            box((0.5, 0.05, 0.5), (sx * 0.34, 3.36, tz + 1.58 + sz * 0.64), MT['black'], tur, 0.0, rot=(math.radians(12), 0, 0))
    box((0.4, 0.4, 0.35), (0.95, -0.6, tz + 0.75), MT['optic'], tur, 0.03)
    tur.location = Vector((0, ring[1], 0))
    for c in tur.children: c.location -= Vector((0, ring[1], 0))
    return {'hull': hull, 'turret': tur, 'ring': (0.0, ring[1]), 'dims': (3.2, 7.0, 3.3)}

BUILDERS = {'mbt': build_mbt, 'ifv': build_ifv, 'truck': build_truck, 'gunship': build_gunship, 'spaag': build_spaag, 'aa_towed': build_aa_towed, 'tanker': build_tanker, 'radar': build_radar, 'sam': build_sam}

# ------------------------------------------------------------------ rendering
def all_children(o):
    out = []
    for c in o.children: out.append(c); out += all_children(c)
    return out

def render_exr(sc, path):
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(path, check_existing=False)
    w, h = img.size
    a = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    return a.reshape(h, w, 4)[::-1]  # rows top-down

def render_set(sc, name, root, hide, frame_m, sun_len, info):
    """Render one sprite set: colour (camera sees the model only) and shadow (camera sees the shadow catcher only)."""
    ground = bpy.data.objects['ground']
    objs = all_children(root)
    for o in hide: o.hide_render = True
    px = int(round(frame_m * PPM)) * SS
    sc.render.resolution_x = sc.render.resolution_y = px
    sc.render.resolution_percentage = 100
    sc.camera.data.ortho_scale = frame_m
    cols = int(math.ceil(math.sqrt(FRAMES))); rows = int(math.ceil(FRAMES / cols))
    colour = np.zeros((rows * px, cols * px, 4), np.float16)
    shadow = np.zeros((rows * px, cols * px), np.float16)
    tmp = os.path.join(OUT, '_tmp.exr')
    base_rot = root.rotation_euler.z
    t0 = time.time()
    edge_stats = []
    for i in range(FRAMES):
        root.rotation_euler.z = base_rot - 2 * math.pi * i / FRAMES   # clockwise seen from above
        r, c = divmod(i, cols)
        # colour: model visible, ground hidden from the camera (still bounces light and receives nothing we keep)
        ground.is_shadow_catcher = False; ground.visible_camera = False
        for o in objs: o.visible_camera = True
        sc.cycles.samples = SAMPLES
        a = render_exr(sc, tmp)
        colour[r * px:(r + 1) * px, c * px:(c + 1) * px] = a.astype(np.float16)
        if i == 0:
            al = a[..., 3]; m_edge = (al > 0.2) & (al < 0.45); m_in = al > 0.99
            if m_edge.any() and m_in.any():
                edge_stats.append(float(a[..., :3][m_edge].mean() / max(1e-6, a[..., :3][m_in].mean())))
        # shadow: the ground catches the shadow, the model is invisible to the camera but casts it
        ground.is_shadow_catcher = True; ground.visible_camera = True
        for o in objs: o.visible_camera = False
        sc.cycles.samples = max(32, SAMPLES // 4)
        s = render_exr(sc, tmp)
        shadow[r * px:(r + 1) * px, c * px:(c + 1) * px] = s[..., 3].astype(np.float16)
        print(name, 'frame', i, '%.1fs' % (time.time() - t0), flush=True)
    root.rotation_euler.z = base_rot
    for o in hide: o.hide_render = False
    ground.is_shadow_catcher = False; ground.visible_camera = False
    for o in objs: o.visible_camera = True
    colour.tofile(os.path.join(OUT, name + '.rgba.f16'))
    shadow.tofile(os.path.join(OUT, name + '.shadow.f16'))
    meta = dict(info, name=name, frames=FRAMES, cols=cols, rows=rows, framePx=px, ss=SS, ppm=PPM, frameM=frame_m,
                atlasW=cols * px, atlasH=rows * px, heading='frame i = i/frames of a turn clockwise from north (screen up); forward is screen up at frame 0',
                colour='linear, float16 RGBA, rows top-down', shadow='ground shadow opacity, float16, rows top-down',
                edgeRatio=edge_stats[0] if edge_stats else None, seconds=round(time.time() - t0, 1))
    with open(os.path.join(OUT, name + '.json'), 'w') as f: json.dump(meta, f, indent=1)
    if os.path.exists(tmp): os.remove(tmp)
    print('wrote', name, meta['atlasW'], 'x', meta['atlasH'], 'in', meta['seconds'], 's', flush=True)

for model in MODELS:
    sc = reset()
    built = BUILDERS[model](None)
    W, Lm, H = built['dims']
    sun_len = H / math.tan(SUN_EL)            # shadow reach on flat ground
    frame_m = math.ceil(max(W, Lm) + 2 * sun_len + 1.0)
    hull, tur = built['hull'], built['turret']
    if tur is not None:
        # hull set: turret hidden; turret set: hull hidden, turret moved so its ring is on the frame centre
        render_set(sc, model + SUFFIX + '_hull', hull, all_children(tur), frame_m, sun_len, {'model': model, 'part': 'hull', 'dims': built['dims'], 'ring': built['ring']})
        tur_loc = tur.location.copy(); tur.location = Vector((0, 0, 0))
        t_frame = math.ceil(Lm + 2 * sun_len)  # gun reaches far forward of the ring
        render_set(sc, model + SUFFIX + '_turret', tur, all_children(hull), t_frame, sun_len, {'model': model, 'part': 'turret', 'dims': built['dims'], 'ring': built['ring']})
        tur.location = tur_loc
    else:
        render_set(sc, model + SUFFIX, hull, [], frame_m, sun_len, {'model': model, 'part': 'body', 'dims': built['dims']})
print('done', flush=True)

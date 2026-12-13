import bpy, math

SC = "KittyMascot"
O, DK, CR, IN, EY, NOSE = "#f97316", "#c2410c", "#fff7ed", "#fdba74", "#1c1917", "#e8798a"
OLW = 0.13  # outline width


def lin(h):
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4) for x in c] + [1]


def scene(bg="#fafaf9", scale=10, cy=3.5, cx=0.0, res=800):
    s = bpy.data.scenes.get(SC) or bpy.data.scenes.new(SC)
    for o in list(s.collection.all_objects):
        bpy.data.objects.remove(o, do_unlink=True)
    s.render.engine = "BLENDER_WORKBENCH"
    sh = s.display.shading
    sh.light = "FLAT"
    sh.color_type = "MATERIAL"
    s.display.render_aa = "32"
    s.view_settings.view_transform = "Standard"
    s.render.resolution_x = s.render.resolution_y = res
    s.render.film_transparent = False
    w = bpy.data.worlds.get("KittyWorld") or bpy.data.worlds.new("KittyWorld")
    w.color = lin(bg)[:3]
    s.world = w
    cam = bpy.data.cameras.get("KCam") or bpy.data.cameras.new("KCam")
    cam.type = "ORTHO"
    cam.ortho_scale = scale
    co = bpy.data.objects.new("KCam", cam)
    s.collection.objects.link(co)
    co.location = (cx, cy, 50)
    s.camera = co
    return s


def mat(h):
    n = "K_" + h
    m = bpy.data.materials.get(n) or bpy.data.materials.new(n)
    m.diffuse_color = lin(h)
    return m


def group(s, name, loc=(0, 0, 0), rot=0, scale=1, parent=None):
    e = bpy.data.objects.new(name, None)
    s.collection.objects.link(e)
    e.parent = parent
    e.location = tuple(loc) + (0,) * (3 - len(loc))
    e.rotation_euler = (0, 0, math.radians(rot))
    e.scale = (scale, scale, scale)
    return e


def _obj(s, name, cu, h, z, parent):
    cu.materials.append(mat(h))
    ob = bpy.data.objects.new(name, cu)
    s.collection.objects.link(ob)
    ob.parent = parent
    ob.location.z = z
    return ob


def _stroke(s, name, pts, h, w, z, parent, cyclic, sharp=()):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = w / 2
    cu.bevel_resolution = 6
    cu.resolution_u = 24
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(len(pts) - 1)
    for i, (x, y) in enumerate(pts):
        bp = sp.bezier_points[i]
        bp.co = (x, y, 0)
        t = "VECTOR" if i in sharp else "AUTO"
        bp.handle_left_type = bp.handle_right_type = t
    sp.use_cyclic_u = cyclic
    ob = _obj(s, name, cu, h, z, parent)
    ob.scale.z = 0.001  # flat ribbon, so stacking order is just its z
    return ob


def shape(s, name, pts, h, z=0, parent=None, sharp=(), ol=0, ol_z=None):
    if ol:
        _stroke(s, name + "_ol", pts, DK, ol, z - 0.004 if ol_z is None else ol_z, parent, True, sharp)
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "2D"
    cu.fill_mode = "BOTH"
    cu.resolution_u = 24
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(len(pts) - 1)
    for i, (x, y) in enumerate(pts):
        bp = sp.bezier_points[i]
        bp.co = (x, y, 0)
        t = "VECTOR" if i in sharp else "AUTO"
        bp.handle_left_type = bp.handle_right_type = t
    sp.use_cyclic_u = True
    return _obj(s, name, cu, h, z, parent)


def ellipse(s, name, cx, cy, rx, ry, h, z=0, parent=None, rot=0, ol=0):
    pts = []
    for k in range(16):
        a = k * math.pi / 8
        x, y = rx * math.cos(a), ry * math.sin(a)
        r = math.radians(rot)
        pts.append((cx + x * math.cos(r) - y * math.sin(r), cy + x * math.sin(r) + y * math.cos(r)))
    return shape(s, name, pts, h, z, parent, ol=ol)


def line(s, name, pts, h, w, z=0, parent=None, ol=0):
    if ol:
        line(s, name + "_ol", pts, DK, w + 2 * ol * 0.5, z - 0.004, parent)
    ob = _stroke(s, name, pts, h, w, z, parent, False)
    for j, (x, y) in enumerate((pts[0], pts[-1])):
        ellipse(s, f"{name}_cap{j}", x, y, w / 2, w / 2, h, z, parent)
    return ob


def sample(fn, n=72):
    """Points along a closed curve t in [0, 2pi): dense and even, so AUTO handles stay smooth."""
    return [fn(2 * math.pi * k / n) for k in range(n)]


def head_pts(t):
    c, si = math.cos(t), math.sin(t)
    cheek = 1 + 0.1 * ((1 - si) / 2) ** 2  # fuller cheeks below the eyes, no kink
    ry = 1.36 + 0.06 * si
    return (2.0 * c * cheek, ry * si)


def ear(s, name, sx, h, z, g, k=1.0, ol_z=None):
    # base corners sit inside the head; convex sides and a soft, rounded tip
    pts = [(0.55, 1.1), (0.95, 1.72), (1.48, 2.18), (1.72, 1.55), (1.68, 0.75)]
    if k != 1.0:  # inner ear: shrunk toward the ear's centre
        cx, cy = 1.4, 1.45
        pts = [(cx + (x - cx) * k, cy + (y - cy) * k) for x, y in pts]
    pts = [(sx * x, y) for x, y in pts]
    if sx < 0:
        pts.reverse()
    return shape(s, name, pts, h, z, g, sharp=(0, 4), ol=OLW if ol_z is not None else 0, ol_z=ol_z)


def mitten(s, x, y, z, rot=0, parent=None, scale=1.0):
    """A paw that belongs to the cat: same orange, a soft bean, two little toe creases."""
    g = group(s, "paw", (x, y), rot, scale, parent)
    shape(s, "pawshape", sample(lambda t: (0.56 * math.cos(t), (0.4 if math.sin(t) > 0 else 0.34) * math.sin(t)), 32), O, z, g, ol=OLW)
    for tx in (-0.17, 0.17):
        line(s, "toe", [(tx, -0.32), (tx, -0.12)], DK, 0.06, z + 0.01, g)
    return g


def snout(s, g, z):
    ellipse(s, "nose", 0, -0.38, 0.17, 0.12, NOSE, z + 0.02, g)
    for sx in (-1, 1):
        line(s, "mouth", [(0, -0.5), (sx * 0.16, -0.66), (sx * 0.32, -0.56)], "#7c2d12", 0.07, z + 0.02, g)


def head(s, loc, rot=0, scale=1, eyes="open", parent=None, z=2):
    g = group(s, "Head", loc, rot, scale, parent)
    shape(s, "skull", sample(head_pts), O, z, g, ol=OLW)  # outline at z-0.004
    for sx in (-1, 1):  # ear fill covers the head outline at its base; head fill covers the ear's own outline
        ear(s, "ear", sx, O, z - 0.002, g, ol_z=z - 0.003)
        ear(s, "inner", sx, IN, z + 0.01, g, k=0.55)
    if eyes == "open":
        for sx in (-1, 1):
            ellipse(s, "eye", sx * 0.8, 0.05, 0.2, 0.3, EY, z + 0.02, g)
            ellipse(s, "glint", sx * 0.8 + 0.07, 0.15, 0.07, 0.07, "#ffffff", z + 0.03, g)
    else:
        up = eyes == "happy"
        for sx in (-1, 1):
            c = sx * 0.8
            mid = 0.25 if up else -0.12
            line(s, "eyeline", [(c - 0.27, 0.02), (c, mid), (c + 0.27, 0.02)], EY, 0.09, z + 0.02, g)
    snout(s, g, z)
    return g


def render(s, path):
    s.render.filepath = path
    win = bpy.context.window  # None when run with --background
    prev = win.scene if win else None
    if win:
        win.scene = s
    try:
        bpy.ops.render.render(write_still=True, scene=s.name)
    finally:
        if win:
            win.scene = prev
    return path

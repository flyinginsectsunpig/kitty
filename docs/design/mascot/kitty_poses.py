"""Kitty's mascot, drawn as 2D curves. Run: blender --background --python kitty_poses.py"""
import bpy, math, os, importlib.util

P = os.path.dirname(os.path.abspath(__file__))  # renders land next to this script
spec = importlib.util.spec_from_file_location("kitty_lib", os.path.join(P, "kitty_lib.py"))
K = importlib.util.module_from_spec(spec)
spec.loader.exec_module(K)
COIN, RIM = "#ffffff", "#e7e5e4"


def coin(s, cx, cy, r, z=1.5):
    K.ellipse(s, "rim", cx, cy, r, r, RIM, z)
    K.ellipse(s, "coin", cx, cy, r - 0.2, r - 0.2, COIN, z + 0.01)


def torso_pts(t):
    c, si = math.cos(t), math.sin(t)
    taper = 1 - 0.3 * (si + 1) / 2  # narrower toward the neck
    y = 1.45 + 1.45 * (si if si > 0 else -abs(si) ** 0.6)  # flatter seat
    return (1.5 * c * taper, y)


def sitting(s, z=0, legs=True):
    b = K.group(s, "Body")
    K.shape(s, "torso", K.sample(torso_pts), K.O, z + 1, b, ol=K.OLW)
    K.shape(s, "chest", K.sample(lambda t: (0.58 * math.cos(t), 2.15 + 0.78 * math.sin(t))), K.CR, z + 1.01, b)
    if legs:  # front feet are part of the outline: two soft bumps, a crease between, small toes
        for sx in (-1, 1):
            K.shape(s, "foot", K.sample(lambda t: (sx * 0.47 + 0.44 * math.cos(t), 0.2 + 0.32 * math.sin(t)), 32), K.O, z + 1.005, b, ol=K.OLW)
            for tx in (0.33, 0.6):
                K.line(s, "toe", [(sx * tx, -0.08), (sx * tx, 0.08)], K.DK, 0.06, z + 1.02, b)
        K.line(s, "crease", [(0, 0.75), (0, -0.02)], K.DK, 0.06, z + 1.02, b)
    K.line(s, "tail", [(1.25, 0.35), (2.5, 0.5), (3.0, 1.5), (2.7, 2.45), (2.25, 2.3)], K.O, 0.42, z + 0.5, b, ol=K.OLW)
    return b


def character():
    s = K.scene(scale=9, cy=3.2, cx=0.5)
    sitting(s)
    K.head(s, (0, 3.75), eyes="open")
    return s


def peek():
    s = K.scene(scale=9.6, cy=0.1)
    coin(s, 0, -3.2, 4.3, z=1.5)
    K.head(s, (0, 2.3), eyes="open", z=1)
    for sx in (-1, 1):
        K.mitten(s, sx * 1.05, 1.08, 2, rot=-sx * 6)
    return s


def asleep():  # a tall round bun arching behind a smaller, tucked-down head; tail curls round to the chin
    s = K.scene(scale=8, cy=-0.6, cx=0.2)
    coin(s, 0, -4.6, 4.0, z=0.5)
    K.shape(s, "bun", K.sample(lambda t: (0.55 + 1.85 * math.cos(t), 0.4 + (1.0 + 0.4 * math.sin(t)) * math.sin(t))), K.O, 1, ol=K.OLW)
    K.line(s, "thigh", [(0.95, -0.2), (1.0, 0.55), (1.6, 1.0), (2.2, 0.65), (2.35, 0.1)], K.DK, K.OLW * 0.7, 1.1)
    K.line(s, "tail", [(2.35, 0.05), (1.7, -0.36), (0.2, -0.42), (-1.25, -0.36), (-1.7, -0.02)], K.O, 0.36, 1.6, ol=K.OLW)
    K.head(s, (-0.85, 0.35), rot=-18, scale=0.6, eyes="sleep", z=2)
    K.mitten(s, -0.3, -0.2, 2.5, rot=-10, scale=0.62)
    return s


def icon():  # big coin held at the chest; arms come from low shoulders behind it, only the paws show over its rim
    s = K.scene(scale=8.6, cy=2.6, cx=0.3, bg="#ffedd5")
    sitting(s)
    K.head(s, (0.0, 3.8), rot=-6, eyes="happy", z=3)
    for sx in (-1, 1):  # upper arm, hidden behind the coin
        K.line(s, "arm", [(sx * 1.2, 1.95), (sx * 1.25, 1.6)], K.O, 0.46, 1.5, ol=K.OLW)
    coin(s, 0, 1.45, 1.25, z=1.6)
    cu = bpy.data.curves.new("R", "FONT")
    cu.body = "R"
    cu.align_x = "CENTER"
    cu.align_y = "CENTER"
    cu.size = 1.45
    cu.materials.append(K.mat(K.DK))
    t = bpy.data.objects.new("R", cu)
    s.collection.objects.link(t)
    t.location = (0, 1.45, 1.7)
    for sx in (-1, 1):  # paw curling over the coin's rim
        K.line(s, "paw", [(sx * 1.32, 1.55), (sx * 1.05, 1.42)], K.O, 0.46, 2.0, ol=K.OLW)
        for off in (-0.1, 0.1):
            K.line(s, "toe", [(sx * 0.93, 1.42 + off), (sx * 1.05, 1.42 + off * 1.1)], K.DK, 0.05, 2.01)
    return s


POSES = (("sit", character), ("peek", peek), ("asleep", asleep), ("icon", icon))

if __name__ == "__main__":  # rendering only when run directly; export_svg.py imports the poses
    OUT = {name: K.render(fn(), os.path.join(P, f"cat_{name}.png")) for name, fn in POSES}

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


def bezier(p0, p1, p2, p3, n=8):
    """Points along a cubic curve, without its end."""
    return [tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d for a, b, c, d in zip(p0, p1, p2, p3))
            for t in (k / n for k in range(n))]


TAILS = {
    "up": [(1.25, 0.35), (2.5, 0.5), (3.0, 1.5), (2.7, 2.45), (2.25, 2.3)],
    # Over an edge at y=-0.19, its tip curling up.
    "down": bezier((1.12, 0.4), (2.35, 0.5), (2.5, -0.1), (2.42, -0.75)) + bezier((2.42, -0.75), (2.33, -1.5), (2.85, -1.72), (3.12, -1.3)) + [(3.12, -1.3)],
}


def sitting(s, z=0, legs=True, tail="up"):
    b = K.group(s, "Body")
    K.shape(s, "torso", K.sample(torso_pts), K.O, z + 1, b, ol=K.OLW)
    K.shape(s, "chest", K.sample(lambda t: (0.58 * math.cos(t), 2.15 + 0.78 * math.sin(t))), K.CR, z + 1.01, b)
    if legs:  # front feet are part of the outline: two soft bumps, a crease between, small toes
        for sx in (-1, 1):
            K.shape(s, "foot", K.sample(lambda t: (sx * 0.47 + 0.44 * math.cos(t), 0.2 + 0.32 * math.sin(t)), 32), K.O, z + 1.005, b, ol=K.OLW)
            for tx in (0.33, 0.6):
                K.line(s, "toe", [(sx * tx, -0.08), (sx * tx, 0.08)], K.DK, 0.06, z + 1.02, b)
        K.line(s, "crease", [(0, 0.75), (0, -0.02)], K.DK, 0.06, z + 1.02, b)
    if tail:
        K.line(s, "tail", TAILS[tail], K.O, 0.42, z + 0.5, b, ol=K.OLW)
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


PX = 58  # the group screens' pieces are drawn in the mockups' pixels: this many to a unit gives the cat's usual outline


def px(*pts, per=PX):
    return [(x / per, -y / per) for x, y in pts]


def grown(pts, by):
    """A clockwise-on-screen polygon with every side moved out by `by`, keeping its corners sharp."""
    sides = []
    for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
        d = math.hypot(x1 - x0, y1 - y0)
        nx, ny = (y1 - y0) / d, -(x1 - x0) / d
        sides.append((nx, ny, nx * x0 + ny * y0 + by))
    return [((c0 * b1 - c1 * b0) / (a0 * b1 - a1 * b0), (a0 * c1 - a1 * c0) / (a0 * b1 - a1 * b0))
            for (a0, b0, c0), (a1, b1, c1) in zip(sides[-1:] + sides[:-1], sides)]


def merged(s, parts, z, g):
    """Shapes drawn as one: every outline first, then every fill, so only the outer edge shows."""
    for name, pts in parts:
        K._stroke(s, name + "_ol", pts, K.DK, K.OLW, z - 0.004, g, True)
        K.shape(s, name, pts, K.O, z, g)


def oval(cx, cy, rx, ry, rot=0, per=PX):
    r = math.radians(rot)
    return px(*[(cx + rx * math.cos(a) * math.cos(r) - ry * math.sin(a) * math.sin(r), cy + rx * math.cos(a) * math.sin(r) + ry * math.sin(a) * math.cos(r))
                for a in (k * math.pi / 12 for k in range(24))][::-1], per=per)


def tail():  # comes up from behind a card, which hides its lower end
    s = K.scene(scale=3.8, cx=1.5, cy=-1.75)
    pts = bezier((44, 200), (40, 130), (118, 132), (124, 74), 12) + bezier((124, 74), (128, 26), (70, 14), (58, 48), 12) + bezier((58, 48), (52, 70), (78, 78), (86, 62), 8) + [(86, 62)]
    K.line(s, "tail", px(*pts), K.O, 25.5 / PX, 1, ol=K.OLW)
    return s


def palm():  # a paw held out: forearm, four toes, and the pads
    per = 72  # drawn a little larger than the others in the mockups
    s = K.scene(scale=2.9, cx=0.92, cy=-1.3)
    g = K.group(s, "Palm", rot=9)
    arm = px((70, 215), (70, 86), per=per)
    K.line(s, "arm_ol", arm, K.DK, 54.5 / per + K.OLW, 1, g)
    toes = ((29, 52, 16, 20, -24), (54, 30, 17, 21, -7), (85, 30, 17, 21, 7), (111, 52, 16, 20, 24))
    merged(s, [("toe", oval(*t, per=per)) for t in toes] + [("hand", oval(70, 75, 45, 37, per=per))], 2, g)
    K.line(s, "arm", arm, K.O, 54.5 / per, 2.1, g)  # over the hand's edge, so the wrist has no line across it
    for x, y, rx, ry, rot in ((30, 50, 7.5, 9.5, -24), (54, 29, 8, 10, -7), (85, 29, 8, 10, 7), (110, 50, 7.5, 9.5, 24)):
        K.shape(s, "pad", oval(x, y, rx, ry, rot, per=per), K.IN, 3, g)
    K.shape(s, "bigpad", px(*bezier((70, 62), (83, 62), (94, 74), (94, 84)), *bezier((94, 84), (94, 93), (86, 95), (80, 93)), *bezier((80, 93), (76, 92), (74, 91), (70, 91)),
                            *bezier((70, 91), (66, 91), (64, 92), (60, 93)), *bezier((60, 93), (54, 95), (46, 93), (46, 84)), *bezier((46, 84), (46, 74), (57, 62), (70, 62)), per=per), K.IN, 3, g)
    return s


def stamp_paw():  # reaching in from the right, pressing down
    s = K.scene(scale=5, cx=2.5, cy=-1.1)
    K.line(s, "arm", px(*bezier((330, 46), (230, 40), (150, 58), (84, 68), 12), (84, 68)), K.O, 57.5 / PX, 1, ol=K.OLW)
    merged(s, [("hand", oval(66, 70, 50, 45, -8))], 1.002, None)
    K.shape(s, "wrist", oval(96, 66, 30, 27, -8), K.O, 1.1)  # hides the hand's edge where the arm joins it
    for x0, x1, y in ((19, 40, 56), (17, 39, 72), (22, 43, 88)):
        K.line(s, "toe", px((x0, y), (x1, y)), K.DK, 0.08, 1.2)
    return s


def box():  # a cat in an open cardboard box: only its ears show until it looks up
    s = K.scene(scale=3.4, cx=1.5, cy=-1.5)
    corners = (0, 1, 2, 3)

    def card(name, pts, colour, z, g):
        K.shape(s, name + "_ol", px(*grown(pts, 1.75)), "#8f5f30", z - 0.004, g, sharp=corners)
        K.shape(s, name, px(*grown(pts, -1.75)), colour, z, g, sharp=corners)

    back, inside, front = (K.group(s, n) for n in ("BoxBack", "BoxHead", "BoxFront"))
    side = [(18, 66), (158, 66), (158, 166), (18, 166)]
    card("inside", side, "#a9743f", 1, back)
    K.head(s, px((88, 80))[0], scale=0.36, eyes="open", parent=inside, z=2)
    card("flap", [(18, 66), (18, 84), (6, 96), (-4, 88)], "#e6bb85", 3.9, front)
    card("flap", [(158, 66), (180, 88), (170, 96), (158, 84)], "#e6bb85", 3.9, front)
    card("side", side, "#d9a466", 4, front)
    K.shape(s, "tape", px((78, 68), (98, 68), (98, 90), (78, 90)), "#efd0a4", 4.1, front, sharp=corners)
    return s


FISH, FISH_LINE = "#fed7aa", "#c2410c"  # the app swaps these two for each person's colours


def outlined(s, name, pts, fill, line, w, z, g, sharp=()):
    """A fill with its own outline colour, the line centred on the edge."""
    K.shape(s, name, pts, fill, z, g, sharp=sharp)
    K._stroke(s, name + "_line", pts, line, w, z + 0.01, g, True, sharp)


def catch_fish():  # comes up out of a paper bag with a fish in its mouth; the bag and the fish are in the cat's own units
    s = K.scene(scale=8.6, cy=1.75)
    back, cat, fin, fish, mouth, front = (K.group(s, n) for n in ("BagBack", "Catch", "FishTail", "FishBody", "CatchMouth", "BagFront"))
    per, floor = 270 / 7.09, -2.093  # the mockup's pixels, and how far below the cat's feet the bag stands

    def bag(*pts):
        return [((x - 135) / per, floor + (195 - y) / per) for x, y in pts]

    def opening(y, d):  # the bag's zigzag top edge
        return [(44, y)] + [p for x in range(44, 226, 14) for p in ((x + 7, y + d), (min(226, x + 14), y))]

    top = opening(38, -9) + [(222, 78), (48, 78)]
    outlined(s, "bag", bag(*top), "#a87442", "#8f6233", 4 / per, 0.1, back, sharp=range(len(top)))
    top = opening(50, 9) + [(219, 193), (51, 193)]
    outlined(s, "bag", bag(*top), "#dba568", "#8f6233", 5 / per, 5, front, sharp=range(len(top)))
    for crease in ([(200, 60), (196, 191)], [(200, 98), (223, 80)], bezier((70, 108), (84.7, 102), (98, 103), (110, 111)) + [(110, 111)], bezier((92, 136), (105, 140), (116.7, 138.7), (126, 132)) + [(126, 132)]):
        K.line(s, "crease", bag(*crease), "#b98246", 3 / per, 5.1, front)

    for ob in (sitting(s, tail=None), K.head(s, (0, 3.75), eyes="open")):
        ob.parent = cat
    tail_pts = [(1.45, 2.42), (2.5, 3.2), (2.33, 2.42), (2.5, 1.64)]
    outlined(s, "fin", tail_pts, FISH, FISH_LINE, 0.08, 3, fin, sharp=(0, 1, 3))
    side = bezier((-2.3, 2.42), (-1.7, 3.35), (0.6, 3.5), (1.75, 2.42), 12) + bezier((1.75, 2.42), (0.6, 1.34), (-1.7, 1.49), (-2.3, 2.42), 12)
    outlined(s, "side", side, FISH, FISH_LINE, 0.08, 3.1, fish, sharp=(0, 12))
    K.ellipse(s, "fisheye", -1.75, 2.6, 0.1, 0.1, K.EY, 3.2, fish)
    K.ellipse(s, "muzzle", 0, 3.2, 0.52, 0.24, K.O, 4, mouth)
    K.snout(s, K.group(s, "Snout", (0, 3.75), parent=mouth), 4)
    return s


def bell_cat():  # sitting, with a blue collar and a bell that swings on its own
    s = K.scene(scale=7, cy=3)
    cat, bell = K.group(s, "CollarCat"), K.group(s, "Bell")
    for ob in (sitting(s, tail=None), K.head(s, (0, 3.75), eyes="open")):
        ob.parent = cat
    K.line(s, "collar", [(-0.98, 2.42), (0, 2.2), (0.98, 2.42)], "#0369a1", 0.34, 1.5, cat)
    ring = K.sample(lambda t: (0.42 * math.cos(t), 1.72 + 0.42 * math.sin(t)), 24)
    outlined(s, "bell", ring, "#fbbf24", "#b45309", 0.08, 1.6, bell)
    K.line(s, "band", [(-0.38, 1.76), (0.38, 1.76)], "#b45309", 0.08, 1.62, bell)
    K.line(s, "slit", [(0, 1.66), (0, 1.42)], "#b45309", 0.08, 1.62, bell)
    return s


def bowl_cat():  # head down over a full bowl, very pleased
    s = K.scene(scale=8, cy=2.4)
    sitting(s, tail=None, legs=False)
    K.head(s, (0, 3.75), eyes="happy")
    per, top = 32.573, 1.966  # the bowl's mockup pixels, and where its food's highest point is

    def at(*pts):
        return [((x - 105) / per, top - y / per) for x, y in pts]

    heap = bezier((28, 22), (42.7, 8.7), (59.3, 6), (78, 14)) + bezier((78, 14), (96, 0.7), (114, 0.3), (132, 13)) + bezier((132, 13), (150.7, 5.7), (167.3, 8.7), (182, 22)) + [(182, 22)]
    K.shape(s, "food", at(*heap), "#92400e", 3, sharp=(0, 8, 16, 24))
    dish = [(8, 22), (202, 22)] + bezier((202, 22), (199.3, 60.7), (182, 80), (150, 80)) + bezier((60, 80), (28, 80), (10.7, 60.7), (8, 22))
    outlined(s, "dish", at(*dish), "#fef3c7", "#d97706", 5 / per, 3.1, None, sharp=(0, 1, 2))
    return s


SIGN_IN_PARTS = {"calm": (), "cover": ("PawLeft", "PawRight"), "peek": ("PawLeft", "PawRight"), "worried": ("Worried",)}


def sign_in(mood=None):
    """The cat on the sign-in card, its tail over the edge. With no mood, every part is there (export_svg.py uses that)."""
    s = K.scene(scale=9, cy=2.3, cx=0.5)
    sitting(s, tail="down")
    K.head(s, (0, 3.75), eyes="open")
    w = K.group(s, "Worried")
    for sx in (-1, 1):
        K.line(s, "brow", [(sx * 1.08, 4.26), (sx * 0.82, 4.37), (sx * 0.56, 4.5)], "#7c2d12", 0.08, 2.03, w)
    K.line(s, "frown", [(-0.24, 3.07), (0, 3.21), (0.24, 3.07)], "#7c2d12", 0.07, 2.03, w)
    for sx, name in ((-1, "PawLeft"), (1, "PawRight")):
        # Peeking lowers one paw; on the page the paw slides there.
        g = K.group(s, name, (0, -0.78) if mood == "peek" and sx > 0 else (0, 0))
        K.line(s, "arm", [(sx * 0.8, 1.75), (sx * 0.98, 2.75), (sx * 0.82, 3.72)], K.O, 0.74, 3, g, ol=K.OLW)
        K.ellipse(s, "shoulder", sx * 0.8, 1.6, 0.42, 0.32, K.O, 3.01, g)  # hides the arm's lower end: it grows out of the body
        for off in (-0.12, 0.12):
            K.line(s, "toe", [(sx * 0.82 + off, 3.86), (sx * 0.82 + off, 4.03)], K.DK, 0.06, 3.02, g)
    if mood:
        for o in s.collection.all_objects:
            group = o.parent.name.split(".")[0] if o.parent else ""
            hidden = group in ("Worried", "PawLeft", "PawRight") and group not in SIGN_IN_PARTS[mood]
            o.hide_render = hidden or (mood == "worried" and o.name.startswith("mouth"))
    return s


POSES = (("sit", character), ("peek", peek), ("asleep", asleep), ("icon", icon), ("tail", tail), ("palm", palm), ("stamp", stamp_paw), ("box", box), ("catch", catch_fish), ("bell", bell_cat), ("bowl", bowl_cat)) + tuple(
    (f"sign_in_{mood}", lambda mood=mood: sign_in(mood)) for mood in SIGN_IN_PARTS)

if __name__ == "__main__":  # rendering only when run directly; export_svg.py imports the poses
    OUT = {name: K.render(fn(), os.path.join(P, f"cat_{name}.png")) for name, fn in POSES}

"""Exports the cat's poses to apps/mobile/src/mascot/art.generated.ts as SVG path data.

It also writes the sign-in page's cat to infra/keycloak-theme/kitty/login/cat.ftl, as one SVG with a group per moving part.

Run: blender --background --python export_svg.py

Each Blender curve becomes one path, in stacking order (world z): filled 2D curves are filled paths, bevelled curves
(lines and outlines) are stroked paths with round caps. The coin is left out (the app draws its own) but its centre and
radius are kept, so the app can draw it exactly where the approved renders have it.
"""
import importlib.util
import json
import os
import re

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "..", "apps", "mobile", "src", "mascot", "art.generated.ts")
CAT = os.path.join(HERE, "..", "..", "..", "infra", "keycloak-theme", "kitty", "login", "cat.ftl")
spec = importlib.util.spec_from_file_location("kitty_poses", os.path.join(HERE, "kitty_poses.py"))
poses = importlib.util.module_from_spec(spec)
spec.loader.exec_module(poses)


def colour(ob):
    m = re.match(r"K_(#[0-9a-fA-F]{6})", ob.data.materials[0].name)  # kitty_lib names materials after their hex
    return m.group(1).lower()


def ancestors(ob):
    while ob.parent:
        ob = ob.parent
        yield ob.name


def num(v):
    s = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def path_d(ob):
    mw = ob.matrix_world
    parts = []
    for sp in ob.data.splines:
        pts = sp.bezier_points

        def p(v):
            w = mw @ Vector(v)
            return f"{num(w.x)},{num(-w.y)}"  # SVG's y points down

        parts.append(f"M{p(pts[0].co)}")
        segs = list(zip(pts, pts[1:])) + ([(pts[-1], pts[0])] if sp.use_cyclic_u else [])
        for a, b in segs:
            parts.append(f"C{p(a.handle_right)} {p(b.handle_left)} {p(b.co)}")
        if sp.use_cyclic_u:
            parts.append("Z")
    return "".join(parts)


def export(scene, keep):
    """Paths of the curves `keep(ob)` accepts, and the coin's circle (None without a coin), all in SVG units."""
    scene.view_layers[0].update()  # this scene's, not the open one's: otherwise parented parts keep stale positions
    coin = next((o for o in scene.collection.all_objects if o.name.startswith("rim")), None)
    obs = [o for o in scene.collection.all_objects if o.type == "CURVE" and not o.name.startswith(("rim", "coin")) and keep(o)]
    obs.sort(key=lambda o: o.matrix_world.translation.z)
    paths = []
    for ob in obs:
        d = path_d(ob)
        if ob.data.bevel_depth > 0:
            width = 2 * ob.data.bevel_depth * ob.matrix_world.to_scale().x
            paths.append({"d": d, "stroke": colour(ob), "width": round(width, 3)})
        else:
            paths.append({"d": d, "fill": colour(ob)})
    if coin is None:
        return paths, None
    c = coin.matrix_world.translation
    xs = [p.co.x for p in coin.data.splines[0].bezier_points]
    r = (max(xs) - min(xs)) / 2 * coin.matrix_world.to_scale().x
    return paths, {"cx": round(c.x + (max(xs) + min(xs)) / 2, 3), "cy": round(-(c.y + (sum(p.co.y for p in coin.data.splines[0].bezier_points) / len(xs))), 3), "r": round(r, 3)}


def bounds(paths, coin, pad=0.25):
    nums = [tuple(map(float, xy.split(","))) for p in paths for xy in re.findall(r"-?[\d.]+,-?[\d.]+", p["d"])]
    xs = [x for x, _ in nums] + [coin["cx"] - coin["r"], coin["cx"] + coin["r"]]
    ys = [y for _, y in nums] + [coin["cy"] - coin["r"], coin["cy"] + coin["r"]]
    x0, y0, x1, y1 = min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad
    return f"{num(x0)} {num(y0)} {num(x1 - x0)} {num(y1 - y0)}"


def points(paths):
    return [tuple(map(float, xy.split(","))) for p in paths for xy in re.findall(r"-?[\d.]+,-?[\d.]+", p["d"])]


def part_of(ob):
    """Which moving part of the sign-in cat a curve belongs to."""
    groups = [a.split(".")[0] for a in ancestors(ob)]
    for group, part in (("PawLeft", "paw-left"), ("PawRight", "paw-right"), ("Worried", "worried")):
        if group in groups:
            return part
    for start, part in (("tail", "tail"), ("eye", "eyes"), ("glint", "eyes"), ("mouth", "mouth")):
        if ob.name.startswith(start):
            return part
    return "head" if "Head" in groups else "body"


def svg_path(p):
    if "stroke" in p:
        return f'<path d="{p["d"]}" fill="none" stroke="{p["stroke"]}" stroke-width="{p["width"]}" stroke-linecap="round" stroke-linejoin="round"/>'
    return f'<path d="{p["d"]}" fill="{p["fill"]}"/>'


def write_cat(path):
    scene = poses.sign_in()
    parts = {part: export(scene, lambda o, part=part: part_of(o) == part)[0]
             for part in ("tail", "body", "head", "eyes", "mouth", "worried", "paw-left", "paw-right")}
    pad = 0.07  # half the outline
    still = points(parts["body"] + parts["head"] + parts["tail"])
    x0, x1, y0 = min(x for x, _ in still) - pad, max(x for x, _ in still) + pad, min(y for _, y in still) - pad
    y1 = max(y for _, y in points(parts["body"])) + pad  # the feet stand on the bottom edge; the tail hangs below it
    box = f"{num(x0)} {num(y0)} {num(x1 - x0)} {num(y1 - y0)}"
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("<#-- Generated by docs/design/mascot/export_svg.py from the cat's Blender source. Don't edit: re-run the script. -->\n")
        f.write(f'<svg id="kitty-cat" viewBox="{box}" aria-hidden="true" focusable="false">\n')
        for part, paths in parts.items():
            f.write(f'<g id="kitty-{part}">{"".join(map(svg_path, paths))}</g>\n')
        f.write("</svg>\n")
    print("wrote", os.path.normpath(path), box, {k: len(v) for k, v in parts.items()})


def in_paw(ob):
    return any(name.startswith("paw") for name in ancestors(ob))


s = poses.peek()
head, coin = export(s, lambda o: not in_paw(o))
paws, _ = export(s, in_paw)
peek_box = bounds(head + paws, coin)
s = poses.asleep()
asleep, asleep_coin = export(s, lambda o: True)


def frame(paths, pad=0.07):
    """A viewBox round just what the paths draw (pad: half the outline)."""
    xs, ys = zip(*points(paths))
    half = max([p.get("width", 0) / 2 for p in paths] + [pad])
    return f"{num(min(xs) - half)} {num(min(ys) - half)} {num(max(xs) - min(xs) + 2 * half)} {num(max(ys) - min(ys) + 2 * half)}"


def layers(scene, parts):
    """The scene cut into layers by `parts` (name: keep), all in one frame so they line up."""
    cut = {name: export(scene, keep)[0] for name, keep in parts.items()}
    view = frame([p for paths in cut.values() for p in paths])
    return {name: {"viewBox": view, "paths": paths} for name, paths in cut.items()}


def everything(_):
    return True


def top_ear(ob):  # the sleeping cat's upper ear; the skull's fill covers its base
    return ob.name.startswith(("ear", "inner")) and sum(p.co.x for p in ob.data.splines[0].bezier_points) < 0


SKULL = next(o for o in s.collection.all_objects if o.name.startswith("skull") and "_ol" not in o.name).matrix_world.translation.z
plain = layers(s, {
    "asleepBack": lambda o: not top_ear(o) and o.matrix_world.translation.z < SKULL - 1e-5,
    "asleepEar": top_ear,
    "asleepFront": lambda o: not top_ear(o) and o.matrix_world.translation.z >= SKULL - 1e-5,
})
plain.update(layers(poses.tail(), {"tail": everything}))
plain.update(layers(poses.palm(), {"palm": everything}))
plain.update(layers(poses.stamp_paw(), {"stampPaw": everything}))
plain.update(layers(poses.box(), {f"box{part}": lambda o, part=part: f"Box{part}" in {a.split(".")[0] for a in ancestors(o)} for part in ("Back", "Head", "Front")}))



def inside(*groups):
    """Keeps the curves that belong to one of these groups."""
    return lambda o: not {a.split(".")[0] for a in ancestors(o)}.isdisjoint(groups)


plain.update(layers(poses.catch_fish(), {
    "bagBack": inside("BagBack"), "catchHead": inside("Catch"), "fishTail": inside("FishTail"),
    "fishBody": inside("FishBody"), "catchMouth": inside("CatchMouth"), "bagFront": inside("BagFront"),
}))
plain.update(layers(poses.bell_cat(), {"collarCat": inside("CollarCat"), "bell": inside("Bell")}))
plain.update(layers(poses.bowl_cat(), {"bowl": everything}))
s = poses.icon()
hugged = export(s, everything)[1]
over = 1.6  # the coin's height in the stack: the paws and the head go over it
icon = layers(s, {"iconBack": lambda o: o.matrix_world.translation.z < over, "iconFront": lambda o: o.matrix_world.translation.z >= over})

art = {
    "peekHead": {"viewBox": peek_box, "coin": coin, "paths": head},
    "peekPaws": {"viewBox": peek_box, "coin": coin, "paths": paws},
    "asleep": {"viewBox": bounds(asleep, asleep_coin), "coin": asleep_coin, "paths": asleep},
    **{name: {"viewBox": layer["viewBox"], "coin": hugged, "paths": layer["paths"]} for name, layer in icon.items()},
}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("// Generated by docs/design/mascot/export_svg.py from the cat's Blender source. Don't edit: re-run the script.\n")
    f.write('import type { ArtLayer, CoinLayer } from "./types";\n\n')
    names, coins = (" | ".join(json.dumps(n) for n in ns) for ns in (plain, art))
    f.write(f"export const art: Record<{coins}, CoinLayer> & Record<{names}, ArtLayer> = {json.dumps({**art, **plain}, indent=2)};\n")
print("wrote", os.path.normpath(OUT), {k: len(v["paths"]) for k, v in {**art, **plain}.items()})
write_cat(CAT)

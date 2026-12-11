"""Renders the app icon (the cat hugging a coin) to apps/mobile/assets/icon/.

Run: blender --background --python export_icon.py

- icon.png: the full square icon on peach, for iOS and Android's legacy launchers.
- adaptive-foreground.png: transparent, the art scaled into Android's safe zone (the middle 66 of 108 dp), so launcher
  masks (circle, squircle, teardrop) never cut the cat.
- adaptive-monochrome.png: Android 13's themed icon. One colour: the light parts of the art in white, the outlines and
  details left see-through, so the launcher can tint it and the cat still reads.
"""
import importlib.util
import os

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, "..", "..", "..", "apps", "mobile", "assets", "icon"))
spec = importlib.util.spec_from_file_location("kitty_poses", os.path.join(HERE, "kitty_poses.py"))
poses = importlib.util.module_from_spec(spec)
spec.loader.exec_module(poses)
K = poses.K
os.makedirs(OUT, exist_ok=True)


def render(name, scale, cx, cy, transparent):
    s = poses.icon()
    s.render.resolution_x = s.render.resolution_y = 1024
    s.render.film_transparent = transparent
    s.camera.data.ortho_scale = scale
    s.camera.location.x, s.camera.location.y = cx, cy
    return K.render(s, os.path.join(OUT, name))


render("icon.png", 8.6, 0.3, 2.6, transparent=False)
fg = render("adaptive-foreground.png", 12.8, 0.7, 3.0, transparent=True)  # art inside the 66/108 safe circle

# Themed icon: from the foreground, keep light, opaque pixels as white; drop dark ones (outlines, eyes, the R).
img = bpy.data.images.load(fg, check_existing=False)
w, h = img.size
px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
lum = 0.2126 * px[..., 0] + 0.7152 * px[..., 1] + 0.0722 * px[..., 2]  # on the PNG's stored (sRGB) values
keep = np.clip((lum - 0.41) / 0.04, 0, 1) * px[..., 3]  # outlines and the R (~0.34) drop out, the body (~0.53) stays
out = np.ones_like(px)
out[..., 3] = keep
mono = bpy.data.images.new("kitty-monochrome", w, h, alpha=True)
mono.pixels = out.ravel().tolist()
mono.filepath_raw = os.path.join(OUT, "adaptive-monochrome.png")
mono.file_format = "PNG"
mono.save()
bpy.data.images.remove(img)
bpy.data.images.remove(mono)
print("wrote", OUT)

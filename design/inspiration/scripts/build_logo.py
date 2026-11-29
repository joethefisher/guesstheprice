"""Build vector logo + app icon + favicon SVGs for Guess the Price.

Text is converted to outlines (Montserrat ExtraBold, OFL), so the SVGs need no webfont.
Usage: python build_logo.py <Montserrat[wght].ttf> <outdir>
"""
import math, sys, os
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

RED, RAIL, BULB, HALO, CREAM, BG = "#D7263D", "#8E1424", "#FFF3CF", "#FFC933", "#FFF4DC", "#121416"

font_path, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
font = instantiateVariableFont(TTFont(font_path), {"wght": 800})
gs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
UPM = font["head"].unitsPerEm


def text_path(s, cx, baseline, size, tracking=0.02):
    """Centered text as one SVG path d-string."""
    scale = size / UPM
    names = [cmap[ord(c)] for c in s]
    widths = [hmtx[n][0] for n in names]
    total = (sum(widths) + tracking * UPM * (len(s) - 1)) * scale
    x = cx - total / 2
    pen = SVGPathPen(gs)
    for n, w in zip(names, widths):
        tp = TransformPen(pen, (scale, 0, 0, -scale, x, baseline))
        gs[n].draw(tp)
        x += (w + tracking * UPM) * scale
    return pen.getCommands(), total


def house(ox=0, oy=0, s=1.0):
    """House silhouette with eaves + chimney, in a 600x420 box."""
    pts = [(300, 20), (400, 80.7), (400, 40), (452, 40), (452, 111.9), (580, 190), (540, 190),
           (540, 400), (60, 400), (60, 190), (20, 190)]
    return [(ox + x * s, oy + y * s) for x, y in pts]


def d_of(pts):
    return "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts) + " Z"


def bulbs_along(pts, spacing):
    ring = pts + [pts[0]]
    segs = [(ring[i], ring[i + 1]) for i in range(len(pts))]
    total = sum(math.dist(a, b) for a, b in segs)
    n = max(3, round(total / spacing))
    step, out_pts, acc, k = total / n, [], 0.0, 0
    for a, b in segs:
        L = math.dist(a, b)
        while k * step <= acc + L and len(out_pts) < n:
            t = (k * step - acc) / L
            out_pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            k += 1
        acc += L
    return out_pts


def house_group(ox, oy, s, rail_w, bulb_r, spacing, with_bulbs=True):
    pts = house(ox, oy, s)
    d = d_of(pts)
    g = [f'<path d="{d}" fill="{RED}" stroke="{RAIL}" stroke-width="{rail_w}" stroke-linejoin="round"/>']
    if with_bulbs:
        for x, y in bulbs_along(pts, spacing):
            g.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{bulb_r * 1.55:.1f}" fill="{HALO}" opacity=".35"/>')
            g.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{bulb_r:.1f}" fill="{BULB}"/>')
    return "\n".join(g)


def svg(w, h, body, bg=None, rx=0):
    back = f'<rect width="{w}" height="{h}" rx="{rx}" fill="{bg}"/>' if bg else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{back}{body}</svg>\n'


# 1. Primary logo (transparent bg), 640x460
house_svg = house_group(20, 20, 1.0, 24, 6.5, 27)
g1, _ = text_path("GUESS", 320, 240, 92)
g2, tw = text_path("THE", 320, 302, 50, 0.08)
g3, _ = text_path("PRICE", 320, 388, 92)
rules = (f'<rect x="{320 - tw / 2 - 74}" y="280" width="56" height="7" rx="3.5" fill="{CREAM}"/>'
         f'<rect x="{320 + tw / 2 + 18}" y="280" width="56" height="7" rx="3.5" fill="{CREAM}"/>')
words = f'<path d="{g1} {g2} {g3}" fill="{CREAM}"/>' + rules
logo = svg(640, 460, house_svg + words)
open(f"{out}/logo.svg", "w").write(logo)
open(f"{out}/logo-on-dark.svg", "w").write(svg(640, 460, house_svg + words, BG))

# 2. App icon 512 (bulbs, $)
s = 0.72
ox, oy = (512 - 600 * s) / 2, (512 - 420 * s) / 2 + 10
dollar, _ = text_path("$", 256, oy + 372 * s, 250)
icon = svg(512, 512, house_group(ox, oy, s, 20, 6.2, 25) + f'<path d="{dollar}" fill="#FFFFFF"/>', BG, 112)
open(f"{out}/app-icon.svg", "w").write(icon)

# 3. Favicon (no bulbs: they turn to mush below 32px; amber rail implies the lights)
s = 0.9
ox, oy = (512 - 600 * s) / 2, (512 - 420 * s) / 2 + 8
dollar, _ = text_path("$", 256, oy + 378 * s, 300)
fav_house = (f'<path d="{d_of(house(ox, oy, s))}" fill="{RED}" stroke="{HALO}" stroke-width="30" '
             f'stroke-linejoin="round"/>')
fav = svg(512, 512, fav_house + f'<path d="{dollar}" fill="#FFFFFF"/>', BG, 112)
open(f"{out}/favicon.svg", "w").write(fav)
print("wrote", sorted(os.listdir(out)))

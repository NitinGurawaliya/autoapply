"""Builds the Wingman logo into design/logo/ (owner, 6 Dec 2026: direction C, the winged initial).
Run from the project root:
  uv run --with fonttools --with brotli --with uharfbuzz python -I design/logo/build.py
  node design/logo/export.mjs          # the PNGs, the icons, the favicon and sheet.png

The logo is the word "wingman" in Schibsted Grotesk 600 (the app's display face, tracking -0.045 em) whose first letter
is the Wings W: two ticks, the second in the accent and lifting higher. Two ticks: applied, applied; together a W with
its wings up. The Wings W alone is the symbol, the app icon and the favicon.
"""
import os
import re
import tempfile
import uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "design", "logo")
FONT = os.path.join(ROOT, "brag-output", "work", "fonts", "Jqz55SSPQuCQF3t8uOwiUL-taUTtap9Gayo.woff2")

ACCENT = "#e2733f"
INK = "#1a1814"       # the type on light
CREAM = "#efebe5"     # the type on dark
BG_DARK = "#11100e"
BG_LIGHT = "#fffaf5"

# ---- The Wings W: two ticks in a 100 x 94 box, stroke 21 with round ends.
SW = 21
LEFT = "M 11 44 L 31 83 L 50 34"
RIGHT = "M 48 40 L 69 83 L 89 11"
_n = [float(v) for v in re.findall(r"-?\d+\.?\d*", LEFT + " " + RIGHT)]
WBOX = dict(x0=min(_n[0::2]) - SW / 2, x1=max(_n[0::2]) + SW / 2, y0=min(_n[1::2]) - SW / 2, y1=max(_n[1::2]) + SW / 2)
WBOX_W, WBOX_H = WBOX["x1"] - WBOX["x0"], WBOX["y1"] - WBOX["y0"]


def wings(ink, accent):
    common = f'fill="none" stroke-width="{SW}" stroke-linecap="round" stroke-linejoin="round"'
    return f'<path d="{LEFT}" stroke="{ink}" {common}/><path d="{RIGHT}" stroke="{accent}" {common}/>'


def wings_at(x, y, scale, ink, accent):
    """The symbol with its ink's top-left corner at (x, y), `scale` symbol units -> output units."""
    return (f'<g transform="translate({x - WBOX["x0"] * scale:.2f} {y - WBOX["y0"] * scale:.2f}) scale({scale:.5f})">'
            f'{wings(ink, accent)}</g>')


# ---- The wordmark, shaped with the font's kerning.
SIZE = 100.0


def shape(text="wingman", weight=600, size=SIZE, track=None):
    """Returns (glyphs, width, metrics): glyphs are (name, SVG path at `size`, y down, baseline at 0, x offset)."""
    track = -0.045 * size if track is None else track
    vf = TTFont(FONT)
    upm = vf["head"].unitsPerEm
    ttf = os.path.join(tempfile.gettempdir(), "wingman-schibsted-vf.ttf")   # HarfBuzz does not read woff2
    vf.flavor = None
    vf.save(ttf)
    static = instancer.instantiateVariableFont(vf, {"wght": weight})
    gs = static.getGlyphSet()
    order = static.getGlyphOrder()

    font = hb.Font(hb.Face(hb.Blob.from_file_path(ttf)))
    font.set_variations({"wght": weight})
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, {"kern": True, "liga": True})

    s = size / upm
    hs = size / font.face.upem
    x = 0.0
    glyphs = []
    n = len(buf.glyph_infos)
    for i, (info, pos) in enumerate(zip(buf.glyph_infos, buf.glyph_positions)):
        name = order[info.codepoint]
        pen = SVGPathPen(gs, ntos=lambda v: f"{v:.2f}")
        gs[name].draw(TransformPen(pen, (s, 0, 0, -s, x + pos.x_offset * hs, -pos.y_offset * hs)))
        glyphs.append((name, pen.getCommands(), x))
        x += pos.x_advance * hs
        if i < n - 1:
            x += track
    bounds = {}
    for g in set(text) | {"i", "g"}:
        bp = BoundsPen(gs)
        gs[g].draw(bp)
        bounds[g] = bp.bounds
    metrics = dict(
        xh=static["OS/2"].sxHeight * s,
        top=max(b[3] for b in bounds.values()) * s,
        bottom=min(b[1] for b in bounds.values()) * s,
        stem=(bounds["i"][2] - bounds["i"][0]) * s,
    )
    return glyphs, x, metrics


def svg(w, h, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.0f}" height="{h:.0f}" viewBox="0 0 {w:.2f} {h:.2f}">'
            f'{body}</svg>\n')


def write(name, text):
    p = os.path.join(OUT, name)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    print("wrote", os.path.relpath(p, ROOT))


def main():
    os.makedirs(OUT, exist_ok=True)
    glyphs, W, m = shape()
    top, bottom, xh = m["top"], m["bottom"], m["xh"]      # y up; bottom < 0 (the g)
    pad = 0.14 * (top - bottom)
    H = (top - bottom) + 2 * pad
    base_y = pad + top

    # ---- The logo: the Wings W as the first letter, a little taller than the x-height so it lifts.
    sc = (xh * 1.38) / WBOX_H
    sym_w = WBOX_W * sc
    i_gap = 0.16 * xh
    w_adv = glyphs[1][2]                                  # where the i started after the font's own w
    shift = sym_w + i_gap - w_adv
    rest = " ".join(p for _, p, _ in glyphs[1:])
    LW = pad + sym_w + i_gap + (W - w_adv) + pad

    def logo(ink, accent, bg=None):
        body = f'<rect width="{LW:.2f}" height="{H:.2f}" fill="{bg}"/>' if bg else ""
        body += wings_at(pad, base_y - WBOX_H * sc, sc, ink, accent)
        body += f'<path transform="translate({pad + shift:.2f} {base_y:.2f})" fill="{ink}" d="{rest}"/>'
        return svg(LW, H, body)

    write("wingman-logo.svg", logo("currentColor", ACCENT))
    write("wingman-logo-on-dark.svg", logo(CREAM, ACCENT))
    write("wingman-logo-on-light.svg", logo(INK, ACCENT))
    write("wingman-logo-on-dark-bg.svg", logo(CREAM, ACCENT, bg=BG_DARK))
    write("wingman-logo-on-light-bg.svg", logo(INK, ACCENT, bg=BG_LIGHT))
    write("wingman-logo-mono.svg", logo("currentColor", "currentColor"))
    write("wingman-logo-mono-ink.svg", logo(INK, INK))
    write("wingman-logo-mono-cream.svg", logo(CREAM, CREAM))

    # ---- The symbol alone, in a 100 x 100 box.
    sy = (100 - WBOX_H) / 2
    sx = (100 - WBOX_W) / 2
    write("wingman-symbol.svg", svg(100, 100, wings_at(sx, sy, 1, "currentColor", ACCENT)))
    write("wingman-symbol-on-dark.svg", svg(100, 100, wings_at(sx, sy, 1, CREAM, ACCENT)))
    write("wingman-symbol-on-light.svg", svg(100, 100, wings_at(sx, sy, 1, INK, ACCENT)))
    write("wingman-symbol-mono.svg", svg(100, 100, wings_at(sx, sy, 1, "currentColor", "currentColor")))

    # ---- Stacked: the symbol over the plain wordmark, for square places (posters, avatars, the share card).
    word_d = " ".join(p for _, p, _ in glyphs)
    s2 = (top * 1.5) / WBOX_H
    sym2_w, sym2_h = WBOX_W * s2, WBOX_H * s2
    gap2 = 0.32 * top
    SW_ = max(W, sym2_w) + 2 * pad
    SH_ = pad + sym2_h + gap2 + (top - bottom) + pad

    def stacked(ink, accent):
        body = wings_at((SW_ - sym2_w) / 2, pad, s2, ink, accent)
        body += f'<path transform="translate({(SW_ - W) / 2:.2f} {pad + sym2_h + gap2 + top:.2f})" fill="{ink}" d="{word_d}"/>'
        return svg(SW_, SH_, body)

    write("wingman-logo-stacked.svg", stacked("currentColor", ACCENT))
    write("wingman-logo-stacked-on-dark.svg", stacked(CREAM, ACCENT))
    write("wingman-logo-stacked-on-light.svg", stacked(INK, ACCENT))

    # ---- The app icon: the symbol at 58 % of the width on the dark ground. Square: the stores round it.
    def icon(bg, ink, accent, size=1024, fill=0.58, rounded=False):
        s = size * fill / WBOX_W
        body = f'<rect width="{size}" height="{size}" rx="{size * 0.2237:.1f}" fill="{bg}"/>' if rounded else f'<rect width="{size}" height="{size}" fill="{bg}"/>'
        body += wings_at((size - WBOX_W * s) / 2, (size - WBOX_H * s) / 2, s, ink, accent)
        return svg(size, size, body)

    write("wingman-app-icon.svg", icon(BG_DARK, CREAM, ACCENT))
    write("wingman-app-icon-rounded.svg", icon(BG_DARK, CREAM, ACCENT, rounded=True))
    write("wingman-app-icon-orange.svg", icon(ACCENT, INK, CREAM))
    write("favicon.svg", icon(BG_DARK, CREAM, ACCENT, size=64, fill=0.76, rounded=True))
    print(f"logo {LW:.0f} x {H:.0f}; stacked {SW_:.0f} x {SH_:.0f}; symbol scale in the logo {sc:.3f}")


if __name__ == "__main__":
    main()

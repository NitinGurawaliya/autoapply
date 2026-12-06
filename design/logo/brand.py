"""Three brand-logo directions for Wingman, built on the shaped wordmark from build.py. Writes design/logo/brand/.
Run from the project root:
  uv run --with fonttools --with brotli --with uharfbuzz python -I design/logo/brand.py
  node design/logo/brand-export.mjs

A  Wings W: a symbol, a W drawn as two wings (the left in ink, the right in the accent and lifting), beside the wordmark.
B  Card dot: the wordmark alone; the dot of the i is the orange card, tilted the way a card goes when you swipe right.
C  Winged initial: the wordmark with the Wings W as its first letter, one piece of type.
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402

OUT = os.path.join(build.OUT, "brand")
ACCENT, INK, CREAM = build.ACCENT, build.INK, build.CREAM

# The Wings W geometry and `wings()` live in build.py; the logo there is direction C.
SW, LEFT, RIGHT, WBOX, wings = build.SW, build.LEFT, build.RIGHT, build.WBOX, build.wings


def subpaths(d):
    return [("M" + p).strip() for p in d.split("M") if p.strip()]


def path_centre(d):
    nums = [float(v) for v in re.findall(r"-?\d+\.?\d*", d)]
    xs, ys = nums[0::2], nums[1::2]
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, max(xs) - min(xs), max(ys) - min(ys)


def svg(w, h, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.0f}" height="{h:.0f}" viewBox="0 0 {w:.2f} {h:.2f}">'
            f'{body}</svg>\n')


def write(name, text):
    p = os.path.join(OUT, name)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    print("wrote", os.path.relpath(p, build.ROOT))


def main():
    os.makedirs(OUT, exist_ok=True)
    glyphs, W, m = build.shape()
    top, bottom, xh = m["top"], m["bottom"], m["xh"]   # y up; bottom is negative (the g)
    pad = 0.14 * (top - bottom)
    H = (top - bottom) + 2 * pad
    base_y = pad + top

    # ---- A: symbol + wordmark.
    sym_h = top                                   # the symbol stands on the baseline and reaches the i's dot
    sa = sym_h / (WBOX["y1"] - WBOX["y0"])
    sym_w = (WBOX["x1"] - WBOX["x0"]) * sa
    gap = 0.3 * sym_h
    wa = pad + sym_w + gap + W + pad

    def a(ink, accent, word):
        g = (f'<g transform="translate({pad - WBOX["x0"] * sa:.2f} {base_y - WBOX["y1"] * sa:.2f}) scale({sa:.4f})">'
             f'{wings(ink, accent)}</g>')
        word_d = " ".join(p for _, p, _ in glyphs)
        g += f'<path transform="translate({pad + sym_w + gap:.2f} {base_y:.2f})" fill="{word}" d="{word_d}"/>'
        return svg(wa, H, g)

    write("A-wings-w-on-dark.svg", a(CREAM, ACCENT, CREAM))
    write("A-wings-w-on-light.svg", a(INK, ACCENT, INK))
    write("A-wings-w.svg", a("currentColor", ACCENT, "currentColor"))
    write("A-symbol.svg", svg(100, 100, f'<g transform="translate(0 2)">{wings("currentColor", ACCENT)}</g>'))
    write("A-symbol-on-dark.svg", svg(100, 100, f'<g transform="translate(0 2)">{wings(CREAM, ACCENT)}</g>'))

    # ---- B: the card dot.
    parts = []
    card = ""
    for name, d, x in glyphs:
        if name == "i":
            subs = subpaths(d)
            subs.sort(key=lambda p: path_centre(p)[1])      # the dot is the highest (most negative y)
            dot, stem = subs[0], subs[1:]
            cx, cy, dw, dh = path_centre(dot)
            cw = m["stem"] * 1.3
            ch = cw * 1.22
            nums = [float(v) for v in re.findall(r"-?\d+\.?\d*", dot)]
            dot_bottom = max(nums[1::2])
            cy = dot_bottom - ch / 2 - cw * 0.06               # the card's foot where the dot's was, a hair higher
            card = (f'<rect x="{cx - cw / 2:.2f}" y="{cy - ch / 2:.2f}" width="{cw:.2f}" height="{ch:.2f}" '
                    f'rx="{cw * 0.3:.2f}" transform="rotate(12 {cx:.2f} {cy:.2f})"/>')
            parts.append(" ".join(stem))
        else:
            parts.append(d)
    wb = W + 2 * pad

    def b(word, accent):
        g = f'<g transform="translate({pad:.2f} {base_y:.2f})"><path fill="{word}" d="{" ".join(parts)}"/>'
        g += f'<g fill="{accent}">{card}</g></g>'
        return svg(wb, H, g)

    write("B-card-dot-on-dark.svg", b(CREAM, ACCENT))
    write("B-card-dot-on-light.svg", b(INK, ACCENT))
    write("B-card-dot.svg", b("currentColor", ACCENT))

    # ---- C: the Wings W as the first letter.
    sc = (xh * 1.38) / (WBOX["y1"] - WBOX["y0"])          # a little taller than the x-height: an initial that lifts
    w_adv = glyphs[1][2]                                   # where the i starts after the font's own w
    sym_w_c = (WBOX["x1"] - WBOX["x0"]) * sc
    i_gap = 0.16 * xh
    shift = (sym_w_c + i_gap) - w_adv                      # move the rest of the word to sit after the symbol
    wc = pad + sym_w_c + i_gap + (W - w_adv) + pad
    rest = " ".join(p for n, p, _ in glyphs[1:])

    def c(ink, accent, word):
        g = (f'<g transform="translate({pad - WBOX["x0"] * sc:.2f} {base_y - WBOX["y1"] * sc:.2f}) scale({sc:.4f})">'
             f'{wings(ink, accent)}</g>')
        g += f'<path transform="translate({pad + shift:.2f} {base_y:.2f})" fill="{word}" d="{rest}"/>'
        return svg(wc, H, g)

    write("C-winged-initial-on-dark.svg", c(CREAM, ACCENT, CREAM))
    write("C-winged-initial-on-light.svg", c(INK, ACCENT, INK))
    write("C-winged-initial.svg", c("currentColor", ACCENT, "currentColor"))
    print(f"word {W:.0f} wide; A {wa:.0f} x {H:.0f}; B {wb:.0f} x {H:.0f}; C {wc:.0f} x {H:.0f}")


if __name__ == "__main__":
    main()

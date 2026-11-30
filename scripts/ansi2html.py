#!/usr/bin/env python3
"""ANSI frame (truecolor SGR) -> an HTML grid of fixed cells, for a headless-browser screenshot."""
import html, re, sys, unicodedata

src, out, cols, rows = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
CELL_W, CELL_H, FONT = 18, 41, 30
BG, FG = "#1d2124", "#dee0e1"

def width(ch):
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1

def parse(line):
    cells, fg, bg, bold, dim, inv, ital, under = [], None, None, False, False, False, False, False
    pos = 0
    for match in re.finditer(r"\x1b\[([0-9;]*)m", line):
        for ch in line[pos:match.start()]:
            cells.append((ch, fg, bg, bold, dim, inv, ital, under))
        pos = match.end()
        codes = [int(code) if code else 0 for code in match.group(1).split(";")]
        index = 0
        while index < len(codes):
            code = codes[index]
            if code == 0: fg = bg = None; bold = dim = inv = ital = under = False
            elif code == 1: bold = True
            elif code == 2: dim = True
            elif code == 3: ital = True
            elif code == 4: under = True
            elif code == 7: inv = True
            elif code == 22: bold = dim = False
            elif code == 23: ital = False
            elif code == 24: under = False
            elif code == 27: inv = False
            elif code in (38, 48) and codes[index + 1] == 2:
                color = "#%02x%02x%02x" % tuple(codes[index + 2:index + 5])
                if code == 38: fg = color
                else: bg = color
                index += 4
            elif code == 39: fg = None
            elif code == 49: bg = None
            else: raise SystemExit(f"unhandled SGR {code} in {match.group(0)!r}")
            index += 1
    for ch in line[pos:]:
        cells.append((ch, fg, bg, bold, dim, inv, ital, under))
    return cells

lines = open(src, encoding="utf8").read().split("\n")
lines = [line for line in lines if not line.startswith("(")][:rows]
body = []
for y, line in enumerate(lines):
    x = 0
    for ch, fg, bg, bold, dim, inv, ital, under in parse(line):
        if "\x1b" in ch: raise SystemExit("escape left in text")
        fore, back = fg or FG, bg or BG
        if inv: fore, back = back, fore
        style = f"left:{x * CELL_W}px;top:{y * CELL_H}px;"
        if back != BG: style += f"background:{back};"
        if ch != " ":
            style += f"color:{fore};"
            if bold: style += "font-weight:bold;"
            if dim: style += "opacity:.6;"
            if ital: style += "font-style:italic;"
            if under: style += "text-decoration:underline;"
        if ch != " " or back != BG:
            body.append(f'<i style="{style}">{html.escape(ch)}</i>')
        x += width(ch)
    if x > cols: raise SystemExit(f"line {y} is {x} cells wide")
page = f"""<!doctype html><meta charset="utf8"><style>
html,body{{margin:0;background:{BG};overflow:hidden}}
#t{{position:relative;width:{cols * CELL_W}px;height:{rows * CELL_H}px;margin:23px 12px;font:{FONT}px/{CELL_H}px "Source Code Pro","Adwaita Mono","DejaVu Sans Mono",monospace}}
i{{position:absolute;display:block;width:{CELL_W}px;height:{CELL_H}px;font-style:normal;text-align:center;white-space:pre}}
</style><div id="t">{''.join(body)}</div>"""
open(out, "w", encoding="utf8").write(page)

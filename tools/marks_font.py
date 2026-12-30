#!/usr/bin/env python3
"""Draw «amemo Marks», the font of two letters for the round signs of the interface (web/src/ui/InfoTip.tsx).

    tools/marks_font.py            # writes web/src/ui/marks.woff2

A letter of the system font has its own place in the line in every system, so «!» in a ring of 20 px stands a little
to the side. Here the letter is a square of 20 units with its ink exactly in the middle, both ways: at a size of 20 px
one unit is one pixel. Needs fontTools and brotli; the written file is in the repository, so nobody else needs them.
"""
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

OUT = Path(__file__).resolve().parent.parent / "web/src/ui/marks.woff2"
SIDE = 20
#: units above the base line; the ink of both letters reaches from 5 below the top to 5 above the bottom
BASE = 15
#: left, top, right, bottom of the two bars of a letter, from the upper left corner of the square
BARS = {
    "!": ((9, 5, 11, 12), (9, 13, 11, 15)),
    "i": ((9, 5, 11, 7), (9, 8, 11, 15)),
}
#: units of the font for one unit of the drawing (a font has 16 to 16384 units to the em)
K = 50


def glyph(bars):
    pen = TTGlyphPen(None)
    for left, top, right, bottom in bars:
        x0, x1, y0, y1 = left * K, right * K, (BASE - bottom) * K, (BASE - top) * K
        pen.moveTo((x0, y0))
        pen.lineTo((x0, y1))
        pen.lineTo((x1, y1))
        pen.lineTo((x1, y0))
        pen.closePath()
    return pen.glyph()


def build(out: Path = OUT):
    names = {"!": "exclam", "i": "i"}
    font = FontBuilder(SIDE * K, isTTF=True)
    font.setupGlyphOrder([".notdef", *names.values()])
    font.setupCharacterMap({ord(sign): name for sign, name in names.items()})
    font.setupGlyf({".notdef": glyph(()), **{names[sign]: glyph(bars) for sign, bars in BARS.items()}})
    font.setupHorizontalMetrics({".notdef": (SIDE * K, 0), **{name: (SIDE * K, 9 * K) for name in names.values()}})
    # the line is as high as the square, so with line-height 1 the letter stands where it is drawn
    up, down = BASE * K, (SIDE - BASE) * K
    font.setupHorizontalHeader(ascent=up, descent=-down)
    font.setupNameTable({"familyName": "amemo Marks", "styleName": "Regular"})
    font.setupOS2(sTypoAscender=up, sTypoDescender=-down, sTypoLineGap=0, usWinAscent=up, usWinDescent=down)
    font.setupPost(keepGlyphNames=False)
    # not the time of the run: the same drawing gives the same bytes
    font.updateHead(created=3849984000, modified=3849984000)
    font.font.recalcTimestamp = False
    font.font.flavor = "woff2"
    font.save(out)


if __name__ == "__main__":
    build()
    print(f"{OUT}: {OUT.stat().st_size} bytes")

#!/usr/bin/env python3
"""生成品牌图标（与 js/icons.js 的 brandMark 保持同一套几何）：
深松石圆角底 + 奶油色表盘（圆环 + 指针）+ 琥珀色圆点。
输出 icons/ 下的 PNG 与 SVG。
"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'icons')
os.makedirs(OUT, exist_ok=True)

BRAND = (23, 63, 55, 255)
CREAM = (244, 240, 228, 255)
AMBER = (220, 239, 164, 255)


def render(size, mode='rounded', ss=4):
    """mode: rounded（圆角底，内容铺满） | maskable（直角满底，内容 72%） | glyph（透明底奶油图形）"""
    S = size * ss
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if mode == 'glyph':
        pad = 0.10
        unit = S * (1 - 2 * pad) / 64.0
        ox = oy = S * pad
        fg = CREAM
        dot = CREAM
    elif mode == 'maskable':
        d.rectangle([0, 0, S, S], fill=BRAND)
        pad = 0.17
        unit = S * (1 - 2 * pad) / 64.0
        ox = oy = S * pad
        fg = CREAM
        dot = AMBER
    else:
        r = int(S * 0.28)
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=BRAND)
        unit = S / 64.0
        ox = oy = 0.0
        fg = CREAM
        dot = AMBER

    def P(x, y):
        return (ox + x * unit, oy + y * unit)

    sw = 4.0 * unit
    # 表盘圆环
    cx, cy, rad = 32, 33, 17.5 - 2.0
    d.ellipse([cx * unit + ox - rad * unit, cy * unit + oy - rad * unit,
               cx * unit + ox + rad * unit, cy * unit + oy + rad * unit],
              outline=fg, width=max(1, int(round(sw))))
    # 指针
    w = max(1, int(round(sw * 0.9)))
    for (x1, y1, x2, y2) in [(32, 22.5, 32, 33), (32, 33, 39.2, 37.4)]:
        a = P(x1, y1)
        b = P(x2, y2)
        d.line([a, b], fill=fg, width=w)
        rr = w / 2.0
        d.ellipse([a[0] - rr, a[1] - rr, a[0] + rr, a[1] + rr], fill=fg)
        d.ellipse([b[0] - rr, b[1] - rr, b[0] + rr, b[1] + rr], fill=fg)
    # 琥珀点
    dx, dy, dr = 45.5, 18.5, 4.5
    d.ellipse([dx * unit + ox - dr * unit, dy * unit + oy - dr * unit,
               dx * unit + ox + dr * unit, dy * unit + oy + dr * unit], fill=dot)
    return img.resize((size, size), Image.LANCZOS)


def save(img, name):
    path = os.path.join(OUT, name)
    img.save(path, 'PNG', optimize=True)
    print('wrote', path, img.size)


if __name__ == '__main__':
    save(render(192, 'rounded'), 'icon-192.png')
    save(render(512, 'rounded'), 'icon-512.png')
    save(render(512, 'maskable'), 'icon-maskable-512.png')
    save(render(180, 'maskable'), 'apple-touch-icon.png')
    save(render(32, 'rounded'), 'favicon-32.png')
    save(render(72, 'glyph'), 'badge-72.png')
    save(render(144, 'rounded'), 'icon-144.png')
    render(256, 'rounded').save(os.path.join(OUT, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print('wrote favicon.ico')

    svg = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="18" fill="#173F37"/>
  <circle cx="32" cy="33" r="15.5" fill="none" stroke="#F4F0E4" stroke-width="4"/>
  <path d="M32 22.5V33l7.2 4.4" fill="none" stroke="#F4F0E4" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="45.5" cy="18.5" r="4.5" fill="#DCEFA4"/>
</svg>
'''
    with open(os.path.join(OUT, 'icon.svg'), 'w', encoding='utf-8') as f:
        f.write(svg)
    print('wrote icon.svg')

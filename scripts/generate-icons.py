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

# 桌面安装包专用浅色系配色：浅松石底 + 深松石表盘 + 暖琥珀点
LIGHT_BG = (233, 243, 238, 255)
LIGHT_BG_EDGE = (206, 226, 217, 255)
LIGHT_FG = (23, 63, 55, 255)
LIGHT_DOT = (224, 162, 64, 255)


def draw_clock_glyph(d, S, unit, ox, oy, fg, dot):
    """在已铺好底的画布上绘制表盘 + 指针 + 圆点（与 brandMark 同一套几何）。"""
    def P(x, y):
        return (ox + x * unit, oy + y * unit)

    sw = 4.0 * unit
    cx, cy, rad = 32, 33, 17.5 - 2.0
    d.ellipse([cx * unit + ox - rad * unit, cy * unit + oy - rad * unit,
               cx * unit + ox + rad * unit, cy * unit + oy + rad * unit],
              outline=fg, width=max(1, int(round(sw))))
    w = max(1, int(round(sw * 0.9)))
    for (x1, y1, x2, y2) in [(32, 22.5, 32, 33), (32, 33, 39.2, 37.4)]:
        a = P(x1, y1)
        b = P(x2, y2)
        d.line([a, b], fill=fg, width=w)
        rr = w / 2.0
        d.ellipse([a[0] - rr, a[1] - rr, a[0] + rr, a[1] + rr], fill=fg)
        d.ellipse([b[0] - rr, b[1] - rr, b[0] + rr, b[1] + rr], fill=fg)
    dx, dy, dr = 45.5, 18.5, 4.5
    d.ellipse([dx * unit + ox - dr * unit, dy * unit + oy - dr * unit,
               dx * unit + ox + dr * unit, dy * unit + oy + dr * unit], fill=dot)


def render_light(size, ss=4):
    """桌面端浅色系图标：浅松石圆角底 + 深松石表盘 + 暖琥珀点，超采样后下采样保持高清锐利。"""
    S = size * ss
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = int(S * 0.28)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=LIGHT_BG)
    # 极淡内描边，避免浅色图标在浅色桌面 / Dock 上边缘发虚
    inset = max(1, int(S * 0.012))
    d.rounded_rectangle([inset, inset, S - 1 - inset, S - 1 - inset],
                        radius=max(1, r - inset), outline=LIGHT_BG_EDGE, width=max(1, int(S * 0.008)))
    unit = S / 64.0
    draw_clock_glyph(d, S, unit, 0.0, 0.0, LIGHT_FG, LIGHT_DOT)
    return img.resize((size, size), Image.LANCZOS)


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


def png_bytes(img):
    import io
    buf = io.BytesIO()
    img.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


def write_ico(path, sized_imgs):
    """多尺寸 ICO（PNG 压缩条目，Vista+）：每个尺寸按几何重绘，小尺寸不发虚。"""
    import struct
    entries = [(s, png_bytes(im)) for s, im in sized_imgs]
    out = struct.pack('<HHH', 0, 1, len(entries))
    offset = 6 + 16 * len(entries)
    for s, data in entries:
        out += struct.pack('<BBBBHHII', s if s < 256 else 0, s if s < 256 else 0,
                           0, 0, 1, 32, len(data), offset)
        offset += len(data)
    for _, data in entries:
        out += data
    with open(path, 'wb') as f:
        f.write(out)
    print('wrote', path)


def write_icns(path, sized_imgs):
    """多尺寸 ICNS（PNG 块）：含 1024（Retina 512@2x），Dock 图标清晰不失真。"""
    import struct
    chunk_types = {16: b'icp4', 32: b'icp5', 64: b'icp6', 128: b'ic07',
                   256: b'ic08', 512: b'ic09', 1024: b'ic10'}
    body = b''
    for s, im in sized_imgs:
        data = png_bytes(im)
        body += chunk_types[s] + struct.pack('>I', len(data) + 8) + data
    with open(path, 'wb') as f:
        f.write(b'icns' + struct.pack('>I', len(body) + 8) + body)
    print('wrote', path)


if __name__ == '__main__':
    save(render(192, 'rounded'), 'icon-192.png')
    save(render(512, 'rounded'), 'icon-512.png')
    save(render(1024, 'rounded'), 'icon-1024.png')
    save(render(512, 'maskable'), 'icon-maskable-512.png')
    save(render(180, 'maskable'), 'apple-touch-icon.png')
    save(render(32, 'rounded'), 'favicon-32.png')
    save(render(72, 'glyph'), 'badge-72.png')
    save(render(144, 'rounded'), 'icon-144.png')
    render(256, 'rounded').save(os.path.join(OUT, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print('wrote favicon.ico')

    # 桌面安装包图标：逐尺寸几何重绘（细线在任意尺寸都锐利）
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    icns_sizes = [16, 32, 64, 128, 256, 512, 1024]
    write_ico(os.path.join(OUT, 'app.ico'), [(s, render(s, 'rounded')) for s in ico_sizes])
    write_icns(os.path.join(OUT, 'app.icns'), [(s, render(s, 'rounded')) for s in icns_sizes])

    # 桌面安装包专用浅色系高清图标（1024 逐尺寸重绘，macOS Retina 不发虚）
    save(render_light(1024), 'desktop-light-1024.png')
    save(render_light(512), 'desktop-light-512.png')
    write_ico(os.path.join(OUT, 'desktop-light.ico'), [(s, render_light(s)) for s in ico_sizes])
    write_icns(os.path.join(OUT, 'desktop-light.icns'), [(s, render_light(s)) for s in icns_sizes])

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

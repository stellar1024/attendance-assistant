#!/usr/bin/env python3
"""生成用于 OCR 测试的合成打卡截图（不依赖网络图片）。"""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
os.makedirs(OUT, exist_ok=True)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
FONT_B = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'


def f(path, size):
    return ImageFont.truetype(path, size, index=2)  # index 2 = SC


def make(name, date, in_t, out_t, size=(900, 560), bg=(255, 255, 255), fg=(20, 22, 26), subtitle='企业微信 · 打卡记录', blur=0.0):
    img = Image.new('RGB', size, bg)
    d = ImageDraw.Draw(img)
    d.text((60, 46), '考勤打卡', font=f(FONT_B, 44), fill=fg)
    d.text((60, 108), subtitle, font=f(FONT, 24), fill=(110, 116, 126))
    d.line([(60, 152), (size[0] - 60, 152)], fill=(225, 228, 233), width=2)
    d.text((60, 186), '日期', font=f(FONT, 30), fill=(110, 116, 126))
    d.text((250, 182), date, font=f(FONT_B, 36), fill=fg)
    d.text((60, 262), '上班打卡', font=f(FONT, 30), fill=(110, 116, 126))
    d.text((290, 252), in_t, font=f(FONT_B, 48), fill=fg)
    if out_t:
        d.text((60, 356), '下班打卡', font=f(FONT, 30), fill=(110, 116, 126))
        d.text((290, 346), out_t, font=f(FONT_B, 48), fill=fg)
    else:
        d.text((60, 356), '下班打卡', font=f(FONT, 30), fill=(170, 174, 182))
        d.text((290, 352), '未打卡', font=f(FONT, 40), fill=(170, 174, 182))
    if blur:
        img = img.filter(ImageFilter.GaussianBlur(blur))
    path = os.path.join(OUT, name)
    img.save(path, 'PNG', optimize=True)
    print('wrote', path)


make('clock-2026-12-26.png', '2026-12-26', '09:04', '18:12')
make('clock-2026-12-27.png', '2026-12-27', '09:07', '18:05')
make('clock-no-out.png', '2026-12-23', '09:01', None)
make('clock-blur.png', '2026-12-22', '09:03', '18:09', blur=1.6)


def make_no_date(name, in_t, out_t):
    img = Image.new('RGB', (900, 520), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((60, 46), '考勤打卡', font=f(FONT_B, 44), fill=(20, 22, 26))
    d.text((60, 132), '上班打卡', font=f(FONT, 30), fill=(110, 116, 126))
    d.text((290, 122), in_t, font=f(FONT_B, 48), fill=(20, 22, 26))
    d.text((60, 236), '下班打卡', font=f(FONT, 30), fill=(110, 116, 126))
    d.text((290, 226), out_t, font=f(FONT_B, 48), fill=(20, 22, 26))
    path = os.path.join(OUT, name)
    img.save(path, 'PNG', optimize=True)
    print('wrote', path)


make_no_date('clock-nodate.png', '09:02', '18:10')


def make_two_row_same_day(name, date, in_t, out_t):
    """同一天两行、日期与时刻同列（用户截图场景）：期望合并为一行既有上班也有下班。"""
    img = Image.new('RGB', (900, 520), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((60, 46), '考勤打卡', font=f(FONT_B, 44), fill=(20, 22, 26))
    d.text((60, 108), '企业微信 · 打卡记录', font=f(FONT, 24), fill=(110, 116, 126))
    d.line([(60, 152), (840, 152)], fill=(225, 228, 233), width=2)
    d.text((60, 196), f'{date} 上班 {in_t}', font=f(FONT_B, 40), fill=(20, 22, 26))
    d.text((60, 300), f'{date} 下班 {out_t}', font=f(FONT_B, 40), fill=(20, 22, 26))
    path = os.path.join(OUT, name)
    img.save(path, 'PNG', optimize=True)
    print('wrote', path)


make_two_row_same_day('clock-2026-12-25-two-row.png', '2026-12-25', '09:06', '18:20')

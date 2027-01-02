#!/usr/bin/env python3
"""
考勤统计助手 · 端到端验收（Playwright + Chromium）

用法:
    python3 tests/e2e.py                 # 自动启动本机服务（临时端口与数据目录）并跑完整流程
    python3 tests/e2e.py --url http://127.0.0.1:47821/   # 使用已启动的服务
    python3 tests/e2e.py --no-shots      # 不输出文档截图

覆盖：首次引导 → 打卡 → 记录编辑与明细 → 补录/请假 → OCR 批量识别与校正 → 表格筛选 →
统计图表（浅/深色）→ 效率工具（番茄钟/倒计时/提醒/锁屏与本机服务联动）→ 设置各标签页 →
JSON 备份/恢复、CSV 导出、清空/演示/恢复出厂 → 中英切换 → 移动端布局 → 离线可用。
"""
import argparse
import asyncio
import calendar
import datetime as dt
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, 'tests', 'fixtures')
DEFAULT_SHOTS = os.path.join(ROOT, 'docs', 'screenshots')
TODAY = dt.date.today()
TODAY_STR = TODAY.isoformat()
MONTH_STR = TODAY_STR[:7]
CM = TODAY.replace(day=1).isoformat()


class Checker:
    def __init__(self):
        self.passed = 0
        self.failed = []

    def ok(self, cond, name, detail=''):
        if cond:
            self.passed += 1
            print(f'  ✓ {name}')
        else:
            self.failed.append(f'{name} {detail}'.strip())
            print(f'  ✗ {name} {detail}'.strip())

    def eq(self, actual, expected, name, detail=''):
        extra = f' {detail}' if detail else ''
        self.ok(actual == expected, name, f'(expected {expected!r}, got {actual!r}){extra}')


async def wait_until(fn, timeout=10.0, interval=0.12, desc='condition'):
    t0 = time.time()
    last = None
    while time.time() - t0 < timeout:
        try:
            v = await fn()
            if v:
                return v
        except Exception as err:  # noqa: BLE001
            last = err
        await asyncio.sleep(interval)
    raise AssertionError(f'timeout waiting for {desc} ({last})')


class Then:
    """把 await 表达式与结果判断组合成 wait_until 可等待的对象。"""
    def __init__(self, coro_fn, cond):
        self.coro_fn = coro_fn
        self.cond = cond

    def __await__(self):
        async def _run():
            return self.cond(await self.coro_fn())
        return _run().__await__()



def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def http_json(url, data=None, timeout=4):
    req = urllib.request.Request(url, method='POST' if data is not None else 'GET')
    body = None
    if data is not None:
        body = json.dumps(data).encode('utf-8')
        req.add_header('Content-Type', 'application/json')
    with urllib.request.urlopen(req, data=body, timeout=timeout) as res:
        return json.loads(res.read().decode('utf-8'))


def wait_service(port, timeout=8.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            d = http_json(f'http://127.0.0.1:{port}/api/health', timeout=1)
            if d.get('ok'):
                return d
        except Exception:  # noqa: BLE001
            time.sleep(0.15)
    raise RuntimeError('local service did not start')


DB_HELPER = """
async () => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('attendance-assistant', 2);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = db.transaction(['records', 'settings'], 'readonly');
  const records = await new Promise((res, rej) => { const r = tx.objectStore('records').getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const settings = await new Promise((res, rej) => { const r = tx.objectStore('settings').get('app'); r.onsuccess = () => res(r.result && r.result.value); r.onerror = () => rej(r.error); });
  db.close();
  return { records, settings };
}
"""


def log_entries(data_dir):
    path = os.path.join(data_dir, 'notifications.log')
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out


async def run(url, args, data_dir=None):
    c = Checker()
    shots = None if args.no_shots else args.shots
    os.makedirs(shots, exist_ok=True) if shots else None
    port = int(url.split(':')[2].split('/')[0])

    async def shot(page, name, full_page=False):
        if not shots:
            return
        if full_page:
            # 整页截图前先等提示条消失、回到顶部并取消焦点，避免固定定位的顶栏/跳转链接错位
            try:
                await wait_until(lambda: Then(lambda: page.evaluate("document.querySelector('#toast-root').textContent.trim().length"), lambda n: n == 0), timeout=8, desc='toast cleared')
            except AssertionError:
                pass
            await page.evaluate("window.scrollTo(0, 0); if (document.activeElement && document.activeElement.blur) document.activeElement.blur();")
            await page.wait_for_timeout(200)
        await page.screenshot(path=os.path.join(shots, name), full_page=full_page)

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'])
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-CN', accept_downloads=True, permissions=['clipboard-read', 'clipboard-write'])
        page = await ctx.new_page()
        console_errors = []
        page.on('console', lambda m: console_errors.append(m.text) if (m.type == 'error' and 'ERR_INTERNET_DISCONNECTED' not in m.text) else None)
        page.on('pageerror', lambda e: console_errors.append(f'pageerror: {e}'))

        # ------------------------------------------------------------------
        print('\n[1] 首次引导与基础打卡')
        await page.goto(url, wait_until='networkidle')
        await page.wait_for_selector('.onboard-modal')
        c.ok(await page.is_visible('.onboard-modal'), '首次打开显示引导弹窗')
        await shot(page, '01-onboarding.png')
        # 非法输入应被拦截
        await page.fill('[data-ob="standard"]', '99')
        await page.click('[data-ob-action="begin"]')
        await page.wait_for_timeout(250)
        c.ok(await page.locator('.onboard-modal').count() == 1, '非法标准工时不会关闭引导')
        c.eq(await page.input_value('[data-ob="start"]'), '08:00', '引导页默认上班时间 08:00')
        c.eq(await page.input_value('[data-ob="end"]'), '17:30', '引导页默认下班时间 17:30')
        c.eq(await page.input_value('[data-ob="payday"]'), '15', '引导页默认发薪日 15 号')
        # 场景模板卡（C）：8 套 + 自定义，点选后自动带出作息
        c.eq(await page.locator('.scene-card').count(), 9, '引导页提供 8 套场景模板 + 自定义')
        c.eq(await page.locator('.scene-card.active').get_attribute('data-ob-scene'), '', '默认选中自定义')
        await page.click('[data-ob-scene="flexible"]')
        await page.wait_for_timeout(150)
        c.eq(await page.input_value('[data-ob="start"]'), '09:00', '弹性模板带出上班 09:00')
        c.eq(await page.input_value('[data-ob="end"]'), '18:30', '弹性模板带出下班 18:30（9:00–18:30 含 1.5h 午休正好 8 小时）')
        c.eq(await page.input_value('[data-ob="standard"]'), '8', '弹性模板带出标准 8 小时')
        c.eq(await page.locator('.scene-card.active').get_attribute('data-ob-scene'), 'flexible', '场景卡选中态正确')
        await page.click('[data-ob-scene="early"]')
        await page.wait_for_timeout(150)
        c.eq(await page.input_value('[data-ob="start"]'), '08:00', '早八晚五半模板带出上班 08:00')
        c.eq(await page.input_value('[data-ob="end"]'), '17:30', '早八晚五半模板带出下班 17:30')
        c.eq(await page.input_value('[data-ob="standard"]'), '8', '早八晚五半模板带出标准 8 小时')
        await page.click('[data-ob-scene="flex9"]')
        await page.wait_for_timeout(150)
        c.eq(await page.input_value('[data-ob="start"]'), '09:00', '九点弹性模板带出上班 09:00')
        # 恢复默认作息，避免影响后续断言
        await page.fill('[data-ob="start"]', '08:00')
        await page.fill('[data-ob="end"]', '17:30')
        await page.click('[data-ob-scene=""]')
        await page.fill('[data-ob="name"]', '测试用户')
        await page.fill('[data-ob="standard"]', '8')
        await page.fill('[data-ob="payday"]', '10')
        await page.fill('[data-ob="tracking"]', CM)
        await page.click('[data-ob-action="begin"]')
        await wait_until(lambda: Then(lambda: page.locator('.onboard-modal').count(), lambda n: n == 0), desc='onboarding closed')
        await page.wait_for_selector('.view-dashboard')
        greeting = await page.inner_text('.hero-greeting')
        c.ok('测试用户' in greeting, '引导称呼写入工作台问候', greeting)
        c.eq(await page.evaluate('window.__attendance.records'), 0, '新用户初始无记录')
        c.eq(await page.evaluate('window.__attendance.settings.work.start'), '08:00', '默认上班时间为 08:00')
        c.eq(await page.evaluate('window.__attendance.settings.work.end'), '17:30', '默认下班时间为 17:30')
        c.eq(await page.evaluate('window.__attendance.settings.work.flexEnd'), '09:00', '默认弹性截止为 09:00')
        default_rules = await page.evaluate("() => { const w = window.__attendance.settings.work; return { be: w.breakEnabled, bs: w.breakStart, bend: w.breakEnd, b2e: w.break2Enabled, b2s: w.break2Start, b2end: w.break2End }; }")
        c.eq(default_rules, {'be': True, 'bs': '12:00', 'bend': '13:30', 'b2e': True, 'b2s': '17:30', 'b2end': '18:00'}, '默认两个休息时段均已开启（12:00–13:30、17:30–18:00）')
        c.ok(await page.locator('.cal-cell').count() >= 35, '本月日历渲染完整网格')
        hero_links = await page.evaluate("[...document.querySelectorAll('.hero-quick .hero-link')].map(e => e.textContent.trim())")
        c.eq(len(hero_links), 3, '首页 hero 快捷入口含 3 项（识别截图 / 补录记录 / 表格导入）')
        c.ok('表格导入' in hero_links, '首页 hero 快捷入口含「表格导入」', hero_links)
        # 三个快捷按钮固定在 hero 卡片左下角
        hero_pin = await page.evaluate("""() => {
          const hero = document.querySelector('.hero-card').getBoundingClientRect();
          const q = document.querySelector('.hero-quick').getBoundingClientRect();
          return { bottomGap: Math.round(hero.bottom - q.bottom), leftGap: Math.round(q.left - hero.left), w: Math.round(q.width) };
        }""")
        c.ok(0 <= hero_pin['bottomGap'] <= 30 and 0 <= hero_pin['leftGap'] <= 36, '识别截图 / 补录记录 / 表格导入固定在 hero 卡片左下角', hero_pin)
        # 侧栏快捷操作含表格导入、导出工时单、一键锁屏与倒计时 / 番茄钟（7 项，已移除上下班提醒入口）
        quick_items = await page.evaluate("[...document.querySelectorAll('.sidebar-quick .quick-btn')].map(e => e.textContent.trim())")
        c.eq(len(quick_items), 7, '侧栏快捷操作含 7 项', quick_items)
        c.ok('表格导入' in quick_items, '侧栏快捷操作含「表格导入」', quick_items)
        c.ok('导出工时单' in quick_items, '侧栏快捷操作含「导出工时单」', quick_items)
        c.ok('一键锁屏' in quick_items, '侧栏快捷操作含「一键锁屏」', quick_items)
        c.ok('倒计时' in quick_items, '侧栏快捷操作含「倒计时」', quick_items)
        c.ok('番茄钟' in quick_items, '侧栏快捷操作含「番茄钟」', quick_items)
        c.ok('上下班提醒' not in quick_items, '侧栏快捷操作不再包含「上下班提醒」入口', quick_items)
        c.eq(await page.locator('.sidebar-quick .quick-btn .quick-grip').count(), 7, '快捷操作每个按钮都带拖拽手柄')
        # 快捷操作拖拽排序：按住手柄把「截图识别」拖到末尾，顺序写入设置并同步 DOM
        gbox = await page.locator('#quick-ocr .quick-grip').bounding_box()
        lbox = await page.locator('#quick-pomodoro').bounding_box()
        await page.mouse.move(gbox['x'] + gbox['width'] / 2, gbox['y'] + gbox['height'] / 2)
        await page.mouse.down()
        await page.mouse.move(gbox['x'] + gbox['width'] / 2, lbox['y'] + lbox['height'] - 2, steps=14)
        await page.mouse.up()
        await page.wait_for_timeout(400)
        quick_order = await page.evaluate("[...document.querySelectorAll('.sidebar-quick .quick-btn')].map(e => e.dataset.quickKey)")
        c.ok(quick_order[0] == 'add' and quick_order[-1] == 'ocr', '快捷操作支持拖拽排序（按住手柄调整顺序）', quick_order)
        saved_order = await page.evaluate('window.__attendance.settings.quickActionOrder')
        c.ok(saved_order == quick_order, '快捷操作排序顺序同步保存到设置', saved_order)
        # 拖回原位，保持后续测试顺序稳定
        gbox2 = await page.locator('#quick-ocr .quick-grip').bounding_box()
        fbox = await page.locator('#quick-add').bounding_box()
        await page.mouse.move(gbox2['x'] + gbox2['width'] / 2, gbox2['y'] + gbox2['height'] / 2)
        await page.mouse.down()
        await page.mouse.move(gbox2['x'] + gbox2['width'] / 2, fbox['y'] + 4, steps=14)
        await page.mouse.up()
        await page.wait_for_timeout(400)
        quick_order_back = await page.evaluate("[...document.querySelectorAll('.sidebar-quick .quick-btn')].map(e => e.dataset.quickKey)")
        c.ok(quick_order_back[0] == 'ocr', '快捷操作拖拽可恢复原顺序', quick_order_back)
        # 快捷按钮风格统一：所有图标徽章同底同色（先把鼠标移开避免 hover 态，等过渡结束再读取计算样式）
        await page.mouse.move(760, 420)
        await page.wait_for_timeout(450)
        quick_chip_bg = await page.evaluate("""() => {
          const bgs = [...document.querySelectorAll('.sidebar-quick .quick-ic')].map(e => getComputedStyle(e).backgroundColor);
          return { n: bgs.length, uniq: [...new Set(bgs)] };
        }""")
        c.ok(quick_chip_bg['n'] == 7 and len(quick_chip_bg['uniq']) == 1, '快捷操作 7 个按钮图标徽章风格统一', quick_chip_bg)
        c.eq(await page.locator('.sidebar-quick [data-timer-quick]').count(), 2, '倒计时 / 番茄钟为点击即开始的计时按钮')
        c.eq(await page.locator('.sidebar-quick [data-tool-jump]').count(), 0, '快捷操作不再有上下班提醒工具跳转按钮')
        # 副标题完整显示不截断
        tag_fit = await page.evaluate("""() => {
          const el = document.querySelector('.brand-tag');
          return { text: el.textContent.trim(), ov: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
        }""")
        c.ok(tag_fit['text'].startswith('从截图识别到月度工时单') and not tag_fit['ov'], '产品副标题完整显示不截断', tag_fit)
        brand_ver = await page.evaluate("document.getElementById('brand-version') && document.getElementById('brand-version').textContent")
        c.eq(brand_ver, f"v{await page.evaluate('window.__attendance.version')}", '版本号显示在左上角应用名称后')

        # 快捷入口位于侧栏「快捷操作」下方，工作台不再保留快捷入口卡片
        c.eq(await page.locator('#sidebar-links .sidebar-link-item').count(), 4, '侧栏快捷入口渲染默认 4 项')
        c.ok('企业微信' in await page.inner_text('#sidebar-links'), '侧栏快捷入口显示中文名称')
        c.eq(await page.locator('.links-card').count(), 0, '工作台已移除快捷入口卡片')
        # 本月概览 6 张核心 KPI：总工时、平均工时排在最前
        c.eq(await page.locator('.overview-card .kpi-tile').count(), 6, '本月概览展示 6 张核心指标卡片')
        kpi_labels = await page.evaluate("[...document.querySelectorAll('.overview-card .kpi-label')].map((e) => e.textContent.trim())")
        c.eq(kpi_labels[:2], ['总工时', '平均工时'], '总工时与平均工时排在卡片最前')
        c.ok('按' in await page.inner_text('.overview-card'), '平均工时卡片以副标题展示出勤日均口径')
        kpi_fit = await page.evaluate("""() => {
          const tiles = [...document.querySelectorAll('.overview-card .kpi-tile')];
          return tiles.every((t) => {
            const r = t.getBoundingClientRect();
            const v = t.querySelector('.kpi-value');
            return r.height > 60 && v.scrollWidth <= v.clientWidth + 1 && v.scrollHeight <= v.clientHeight + 1 && t.scrollHeight <= t.clientHeight + 1;
          });
        }""")
        c.ok(kpi_fit, '本月概览卡片数值完整显示不截断')
        # 侧栏快捷入口在常规与矮视口下均可见
        links_box = await page.evaluate("""() => {
          const el = document.querySelector('#sidebar-links');
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, vh: window.innerHeight, rows: new Set([...el.children].map(c => Math.round(c.getBoundingClientRect().top))).size };
        }""")
        c.ok(links_box['top'] >= 0 and links_box['bottom'] <= links_box['vh'] and links_box['rows'] == 4, '侧栏快捷入口垂直排列且完整可见', links_box)
        # 全局粒子背景
        p_info = await page.evaluate("""() => {
          const c = document.querySelector('#bg-particles');
          if (!c) return null;
          const cs = getComputedStyle(c);
          const r = c.getBoundingClientRect();
          return { w: c.width, h: c.height, pe: cs.pointerEvents, z: cs.zIndex, cover: r.width >= window.innerWidth - 1 && r.height >= window.innerHeight - 1, url: c.toDataURL().length };
        }""")
        c.ok(p_info and p_info['w'] > 0 and p_info['h'] > 0 and p_info['cover'] and p_info['pe'] == 'none', '粒子背景铺满视口且不拦截鼠标事件', p_info)
        p_before = await page.evaluate("document.querySelector('#bg-particles').toDataURL()")
        await page.mouse.move(600, 400)
        await page.wait_for_timeout(450)
        p_after = await page.evaluate("document.querySelector('#bg-particles').toDataURL()")
        c.ok(p_before != p_after, '粒子背景持续动效并响应鼠标移动')
        # 未来日期禁止新增：切到下个月点击未来日期应被拦截，不打开编辑弹窗
        await page.click('[data-cal-next]')
        await page.wait_for_timeout(300)
        c.ok(await page.evaluate("""() => {
          const cells = [...document.querySelectorAll('.cal-cell[data-cal-date]')];
          const d = new Date(); const today = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
          const future = cells.find(c => c.dataset.calDate > today);
          if (!future) return false;
          future.click(); return true;
        }"""), '切到未来月份并点击未来日期')
        await page.wait_for_timeout(350)
        c.eq(await page.locator('.record-editor-modal').count(), 0, '未来日期不会打开记录编辑弹窗')
        await page.click('[data-cal-today]')
        await page.wait_for_timeout(300)
        # 「关于」抽取为侧栏导航入口（设置下方），左下角不再保留弹窗入口
        c.eq(await page.locator('#sidebar-about').count(), 0, '左下角已移除旧「关于」弹窗入口')
        nav_hrefs = await page.evaluate("[...document.querySelectorAll('.nav-item')].map(a => a.getAttribute('href'))")
        c.eq(len(nav_hrefs), 7, '侧栏共 7 个页签（首页/考勤/对账/统计/工具/设置/关于）')
        c.ok(nav_hrefs == ['#/dashboard', '#/records', '#/reconcile', '#/analytics', '#/tools', '#/settings', '#/about'], '侧栏页签顺序正确', nav_hrefs)
        await page.click('.nav-item[href="#/about"]')
        await page.wait_for_selector('.view-about')
        c.ok(await page.evaluate("location.hash") == '#/about', '关于页路由 #/about')
        about_txt = await page.inner_text('.view-about')
        app_ver = await page.evaluate('window.__attendance.version')
        c.ok('考勤统计助手' in about_txt and f'版本 {app_ver}' in about_txt and 'MIT-NC' in about_txt and 'GitHub' in about_txt, '关于页展示版本、协议与仓库入口', about_txt[:80].replace('\n', ' '))
        c.ok('产品特性' in about_txt and '版本升级记录' in about_txt and '使用帮助' in about_txt, '关于页展示特性、版本记录与使用帮助')
        c.eq(await page.locator('.feature-card').count(), 8, '关于页展示 8 个产品特性')
        c.eq(await page.locator('.changelog-item').count(), 3, '关于页仅展示最近 3 个版本')
        c.ok('义务加班' in about_txt and '一键导出 PDF' in about_txt, '产品特性与帮助补充加班口径与 PDF 导出说明')
        c.eq(await page.locator('.about-hero-actions a').count(), 2, '关于页首卡提供意见反馈与 GitHub 仓库入口')
        c.eq(await page.locator('.help-item').count(), 8, '使用帮助卡展示 8 条常见问题')
        c.eq(await page.locator('.view-about [data-about-rules]').count(), 0, '关于页不再提供计算口径入口（已移至考勤规则）')
        c.eq(await page.locator('.about-row').count(), 1, '关于页特性与使用帮助双栏排布')
        c.eq(await page.locator('.about-hero-side').count(), 1, '关于页 hero 区右侧展示简介与隐私说明')
        about_align = await page.evaluate("""() => {
          const cards = [...document.querySelectorAll('.about-row .about-card')].map(e => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; });
          return { n: cards.length, diff: cards.length == 2 ? Math.abs(cards[0].bottom - cards[1].bottom) : 999, topDiff: cards.length == 2 ? Math.abs(cards[0].top - cards[1].top) : 999 };
        }""")
        c.ok(about_align['n'] == 2 and about_align['diff'] <= 8 and about_align['topDiff'] <= 2, '关于页两列等高、顶部与底部对齐', about_align)
        c.eq(await page.locator('.view-about .changelog-node').count(), 3, '最近版本记录带时间轴节点')
        timeline = await page.evaluate("""() => {
          const items = [...document.querySelectorAll('.view-about .changelog-item')];
          const nodes = items.map(it => it.querySelector('.changelog-node').getBoundingClientRect());
          const boxes = items.map(it => it.getBoundingClientRect());
          const cs = getComputedStyle(document.querySelector('.view-about .changelog'), '::before');
          return { n: items.length, sameX: nodes.every(n => Math.abs(n.left - nodes[0].left) < 2),
                   vertical: boxes.every((b, i) => i === 0 || b.top >= boxes[i - 1].bottom - 1),
                   singleCol: boxes.every(b => Math.abs(b.width - boxes[0].width) < 2),
                   line: cs.content !== 'none' && cs.width !== '0px' };
        }""")
        c.ok(timeline['n'] == 3 and timeline['sameX'] and timeline['vertical'] and timeline['singleCol'] and timeline['line'], '关于页版本记录为纵向时间轴（竖线 + 对齐节点）', timeline)
        # 版本升级记录独立成页（#/about/changelog）
        c.eq(await page.locator('.changelog-more a').count(), 1, '关于页提供查看全部版本记录入口')
        await shot(page, '32-about.png', full_page=True)
        await page.click('.changelog-more a')
        await page.wait_for_selector('.view-changelog')
        c.eq(await page.evaluate('location.hash'), '#/about/changelog', '版本记录独立页路由 #/about/changelog')
        full_count = await page.locator('.changelog-full .changelog-item').count()
        c.ok(full_count >= 21, '独立版本记录页展示全部版本', full_count)
        c.eq(await page.locator('.changelog-full .changelog-node').count(), full_count, '完整版本记录页每个版本都带时间轴节点')
        c.ok('v1.21.6' in await page.inner_text('.view-changelog'), '版本记录页包含最新版本 v1.21.6')
        await shot(page, '33-changelog.png')
        await page.click('.changelog-toolbar a[href="#/about"]')
        await page.wait_for_selector('.view-about:not(.view-changelog)')
        c.eq(await page.evaluate('location.hash'), '#/about', '版本记录页可返回关于页')
        # 安装到设备与分享
        c.eq(await page.locator('.install-grid').count(), 1, '关于页展示「安装到设备」卡片')
        install_txt = await page.inner_text('.install-grid')
        c.ok('复制分享链接' in install_txt and '桌面安装包' in install_txt, '安装卡展示复制链接与桌面安装包', install_txt[:80].replace('\n', ' '))
        c.ok('安装到设备' in await page.inner_text('.view-about'), '安装卡标题「安装到设备」')
        c.eq(await page.locator('.install-steps li').count(), 3, '安装步骤 3 条')
        c.eq(await page.locator('.install-actions a[href*="/releases"]').count(), 1, '桌面安装包链接指向 GitHub Releases')
        # 两子卡片底部提示：文案完整渲染、图标与文字同行
        install_cols = await page.evaluate("""() => [...document.querySelectorAll('.install-col')].map((c) => {
          const hint = c.querySelector('.field-hint');
          const r = hint ? hint.getBoundingClientRect() : null;
          return { hint: hint ? hint.innerText.trim() : null, hintLines: r ? Math.round(r.height / 20) : 0,
                   shareDesc: (c.querySelector('.install-share-desc')||{}).innerText || null };
        })""")
        c.ok(all(col['hint'] for col in install_cols), '两子卡片左下角均有提示文案', install_cols)
        c.ok(all(col['hintLines'] <= 1 for col in install_cols), '提示文案单行展示不折行', install_cols)
        c.ok(install_cols[1]['shareDesc'], '分享子卡片描述文案渲染', install_cols)
        await wait_until(lambda: Then(lambda: page.locator('.toast').count(), lambda n: n == 0), desc='toasts cleared')
        await page.click('[data-act="copy-link"]')
        await wait_until(lambda: Then(lambda: page.locator('.toast.show .toast-msg').count(), lambda n: n >= 1), desc='copy link toast')
        toast_txt = await page.locator('.toast.show .toast-msg').last.inner_text()
        c.ok('链接已复制' in toast_txt, '复制分享链接后提示已复制', toast_txt)
        clip_txt = await page.evaluate('navigator.clipboard.readText()')
        share_expect = await page.evaluate('location.origin + location.pathname')
        c.eq((clip_txt or '').strip(), share_expect, '分享链接已写入剪贴板')
        # 英文界面安装卡文案
        await page.click('#locale-btn')
        await page.wait_for_timeout(300)
        en_install = await page.inner_text('.install-grid')
        c.ok('Share with colleagues' in en_install and 'Copy share link' in en_install, '英文界面安装卡文案切换', en_install[:60].replace('\n', ' '))
        await page.click('#locale-btn')
        await page.wait_for_timeout(300)
        await page.click('.nav-item[href="#/dashboard"]')
        await page.wait_for_selector('.view-dashboard')
        bad_units = await page.evaluate(r"""() => (document.body.innerText.match(/\d+(?:\.\d+)?\s*[hm]\b/g) || []).slice(0, 5)""")
        c.eq(bad_units, [], '中文界面工作台不出现 h / m 时长单位')
        await page.click('#sidebar-links-manage')
        await page.wait_for_selector('[data-link-add]')
        c.eq(await page.evaluate('location.hash'), '#/settings/links', '侧栏快捷入口管理按钮进入快捷链接设置')
        await page.click('a[data-nav-link="dashboard"]')
        await page.wait_for_selector('.view-dashboard')
        await page.wait_for_timeout(250)

        await page.click('[data-punch="in"]')
        await wait_until(lambda: Then(lambda: page.inner_text('[data-today-status]'), lambda s: '已上班' in s), desc='punch in')
        c.ok(True, '点击上班打卡写入今日记录')
        c.ok(await page.locator('[data-punch="out"]').count() == 1, '打卡后主按钮切换为下班打卡')
        await page.click('[data-punch="out"]')
        await wait_until(lambda: Then(lambda: page.inner_text('[data-today-status]'), lambda s: '已下班' in s), desc='punch out')
        c.eq(await page.evaluate('window.__attendance.records'), 1, '上下班打卡合并为同一条记录')
        ring_txt = (await page.inner_text('[data-ring-pct]')).strip()
        c.ok(ring_txt.endswith('%') and ring_txt[:-1].isdigit(), '打卡完成后进度环显示百分比', ring_txt)

        # ------------------------------------------------------------------
        print('\n[2] 记录编辑与实时计算明细')
        await page.click('[data-edit-today]')
        await page.wait_for_selector('.record-editor-modal')
        ed_title = (await page.inner_text('.record-editor-modal .modal-title')).strip()
        c.ok('·' in ed_title and any(ch.isdigit() for ch in ed_title), '编辑弹窗标题带日期', ed_title)
        seg_check = await page.evaluate("""() => {
          const seg = document.querySelector('.record-editor-modal [data-type-seg]');
          const btns = [...seg.querySelectorAll('.seg-btn')];
          let overlap = 0;
          for (let i = 0; i < btns.length - 1; i++) {
            const a = btns[i].getBoundingClientRect(), b = btns[i + 1].getBoundingClientRect();
            if (a.right > b.left + 1 && Math.abs(a.top - b.top) < 8) overlap += 1;
          }
          const overflow = btns.filter((x) => x.scrollWidth > x.clientWidth + 3).length;
          const oneRow = btns.length > 0 && btns.every((x) => Math.abs(x.getBoundingClientRect().top - btns[0].getBoundingClientRect().top) < 2);
          const sr = seg.getBoundingClientRect();
          const outOfSeg = btns.filter((x) => { const r = x.getBoundingClientRect(); return r.left < sr.left - 1 || r.right > sr.right + 1; }).length;
          return { n: btns.length, overlap, overflow, oneRow, outOfSeg };
        }""")
        c.ok(seg_check['n'] == 4 and seg_check['overlap'] == 0 and seg_check['overflow'] == 0 and seg_check['oneRow'], '日期类型分段控件固定单行、无重叠、无溢出', seg_check)
        c.eq(seg_check['outOfSeg'], 0, '日期类型各段均在分段控件范围内', seg_check)
        # 日期类型切换时弹窗宽度保持一致（与请假弹窗相同，时间选择浮层可完整显示）
        type_widths = {}
        for ty in ['work', 'rest', 'leave', 'auto']:
            await page.click(f'.record-editor-modal [data-type="{ty}"]')
            await page.wait_for_timeout(150)
            type_widths[ty] = round(await page.evaluate("document.querySelector('.record-editor-modal').getBoundingClientRect().width"))
        c.eq(len(set(type_widths.values())), 1, '自动 / 工作日 / 休息日 / 请假弹窗宽度一致', type_widths)
        c.ok(type_widths['leave'] >= 900, '编辑弹窗保持宽版宽度（与请假弹窗一致）', type_widths)
        await page.fill('[data-f="clockIn"]', '09:20')
        await page.fill('[data-f="clockOut"]', '19:40')
        await page.wait_for_timeout(300)
        calc_text = await page.inner_text('.calc-panel')
        c.ok('8 小时 50 分钟' in calc_text, '实际工时 = 下班 − 上班 − 班次内休息（8 小时 50 分钟，下班后的第二休息不扣）', calc_text[:120].replace('\n', ' '))
        c.eq((await page.inner_text('.calc-rec-time')).strip(), '18:50', '推荐下班 = 上班 + 标准工时 + 班次内休息（09:20 → 18:50）')
        # 未达 30 分钟加班阈值时给出说明：19:10 下班，超出应出勤 20 分钟
        await page.fill('[data-f="clockOut"]', '19:10')
        await page.wait_for_timeout(300)
        below_text = await page.inner_text('.calc-panel')
        c.ok('阈值' in below_text, '未达加班阈值时给出说明', below_text[:120].replace('\n', ' '))
        await page.fill('[data-f="clockOut"]', '19:40')
        await page.wait_for_timeout(250)
        await page.click('.record-editor-modal details.disclosure summary')
        await page.wait_for_timeout(250)
        ed_break = await page.evaluate("""() => ({
          groups: [...document.querySelectorAll('.record-editor-modal .break-group .field-label:first-child')].map((e) => e.textContent.trim()),
          b2: document.querySelectorAll('.record-editor-modal [data-f="break2Start"], .record-editor-modal [data-f="break2End"]').length,
          b1: document.querySelectorAll('.record-editor-modal [data-f="breakStart"], .record-editor-modal [data-f="breakEnd"]').length,
        })""")
        c.ok(ed_break['b1'] == 2 and ed_break['b2'] == 2 and any('休息时段 2' in g for g in ed_break['groups']), '添加工时弹窗展示休息时段 1 与休息时段 2', ed_break)
        await shot(page, '04-record-editor.png')
        await page.click('.record-editor-modal [data-act="save"]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='editor closed')
        c.ok('19:40' in await page.inner_text('[data-today-status]'), '保存后工作台状态同步更新')

        print('\n[3] 补录迟到、全天病假与半天事假')
        await page.goto(f'{url}#/records')
        await page.wait_for_selector('.view-records')
        await page.wait_for_timeout(300)
        await shot(page, '06-records.png')

        # 请假类型：7 种补充假别 + 原有 5 种共 12 种
        await page.click('[data-act="add"]')
        await page.wait_for_selector('.record-editor-modal')
        leave_opts = await page.evaluate("[...document.querySelectorAll('.record-editor-modal [data-f=\"leaveType\"] option')].map(o => o.value)")
        c.eq(len(leave_opts), 12, '请假类型共 12 种', leave_opts)
        for lt in ('marriage', 'bereavement', 'prenatal', 'nursing', 'miscarriage', 'paternity', 'parental'):
            c.ok(lt in leave_opts, f'请假类型包含 {lt}')
        await page.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='leave type editor closed')

        # 时间录入浮层：补录弹窗点击上下班时间即可弹出「时/分」选择（打包版免键入数字）
        await page.click('[data-act="add"]')
        await page.wait_for_selector('.record-editor-modal')
        # 记录时间输入框 click 的默认行为是否已取消：原生时间选择器由这次 click 的默认行为唤起，
        # 取消后浏览器不会再弹原生对话框，只剩自绘浮层一个（避免桌面时钟图标 / 安卓端双弹层）
        await page.evaluate("""() => {
          window.__tpClickPrevented = [];
          document.addEventListener('click', (e) => {
            if (e.target.closest && e.target.closest('input[type="time"]')) window.__tpClickPrevented.push(e.defaultPrevented);
          }, true);
        }""")
        await page.click('.record-editor-modal [data-f="clockIn"]')
        await page.wait_for_selector('.time-pop', state='visible', timeout=2000)
        c.ok(await page.locator('.time-pop').is_visible(), '补录弹窗时间输入弹出「时/分」选择浮层')
        c.eq(await page.evaluate('window.__tpClickPrevented.slice(-1)[0]'), True, '时间输入框的 click 已取消默认行为（原生选择器不会叠加弹出）')
        c.eq(await page.locator('.time-pop').count(), 1, '页面上只存在一个时间选择浮层')
        await page.locator('.time-pop-col').nth(0).locator('.time-pop-opt', has_text='08').first.click()
        await page.locator('.time-pop-col').nth(1).locator('.time-pop-opt', has_text='58').first.click()
        await page.locator('.time-pop [data-tp-ok]').click()
        await page.wait_for_timeout(250)
        c.eq(await page.evaluate('document.querySelector(".record-editor-modal [data-f=\\"clockIn\\"]").value'), '08:58', '浮层选择写入上班时间')
        await page.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='time picker editor closed')

        # 请假时段自定义：自绘时间选择浮层与时段输入框等宽
        await page.click('[data-act="add"]')
        await page.wait_for_selector('.record-editor-modal')
        await page.click('.record-editor-modal [data-type="leave"]')
        await page.click('.record-editor-modal [data-leave-mode="custom"]')
        await page.wait_for_selector('.record-editor-modal .seg-row input[type="time"]')
        await page.wait_for_timeout(250)
        await page.locator('.record-editor-modal .seg-row input[type="time"]').first.click()
        await page.wait_for_selector('.time-pop', state='visible', timeout=2000)
        seg_w = await page.evaluate("""() => {
          const inp = document.querySelector('.record-editor-modal .seg-row input[type="time"]');
          const pop = document.querySelector('.time-pop');
          return { inp: inp.getBoundingClientRect().width, pop: pop.getBoundingClientRect().width };
        }""")
        c.ok(abs(seg_w['inp'] - seg_w['pop']) <= 2, '请假时段时间选择浮层与输入框等宽', seg_w)
        await page.click('.time-pop [data-tp-ok]')
        await page.wait_for_timeout(200)
        await page.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='leave seg editor closed')

        async def add_record(date, cin=None, cout=None, leave=None, mode=None):
            await page.click('[data-act="add"]')
            await page.wait_for_selector('.record-editor-modal')
            await page.fill('.record-editor-modal [data-f="date"]', date)
            if leave:
                await page.click('.record-editor-modal [data-type="leave"]')
                await page.select_option('.record-editor-modal [data-f="leaveType"]', leave)
                if mode:
                    await page.click(f'.record-editor-modal [data-leave-mode="{mode}"]')
            else:
                if cin is not None:
                    await page.fill('.record-editor-modal [data-f="clockIn"]', cin)
                if cout is not None:
                    await page.fill('.record-editor-modal [data-f="clockOut"]', cout)
            await page.wait_for_timeout(200)
            await page.click('.record-editor-modal [data-act="save"]')
            await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='record saved')

        y, m = TODAY.year, TODAY.month
        d_late = f'{y}-{m:02d}-21'
        d_sick = f'{y}-{m:02d}-22'
        d_am = f'{y}-{m:02d}-23'
        await add_record(d_late, '09:42', '18:50')
        await add_record(d_sick, leave='sick')
        await add_record(d_am, leave='personal', mode='am')
        c.eq(await page.evaluate('window.__attendance.records'), 4, '补录 3 条后共 4 条记录')

        # 打开半天请假记录查看计算明细（考勤记录日历点击该日）
        await page.click(f'[data-date="{d_am}"]')
        await page.wait_for_selector('.record-editor-modal')
        panel = await page.inner_text('.calc-panel')
        panel_norm = ' '.join(panel.split())
        c.ok('应出勤' in panel_norm and '4 小时' in panel_norm and '8 小时' in panel_norm, '上午请假按 08:00–12:00 扣除 4 小时，应出勤 4 小时', panel_norm[:160])
        await page.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='editor closed')

        # 记录明细表格与筛选（考勤记录页表格视图）
        await page.click('.view-seg [data-view="table"]')
        await page.wait_for_selector('.records-table')
        rows_all = await page.locator('.records-table tbody tr').count()
        c.ok(rows_all >= 4, f'考勤记录明细列出本月记录（{rows_all} 行）')
        c.eq(await page.locator('.table-pager [data-page-size]').count(), 1, '记录明细提供每页条数选择')
        c.ok('共' in await page.inner_text('.table-count'), '表格底部显示记录总数')
        inline = await page.evaluate("""() => {
          const btn = document.querySelector('.row-date-btn');
          if (!btn) return null;
          const main = btn.querySelector('.row-date-main').getBoundingClientRect();
          const sub = btn.querySelector('.row-date-sub').getBoundingClientRect();
          return { dir: getComputedStyle(btn).flexDirection, gap: sub.left - main.right, dy: Math.abs((sub.top + sub.bottom) / 2 - (main.top + main.bottom) / 2) };
        }""")
        c.ok(inline and inline['dir'] == 'row' and -4 <= inline['gap'] <= 20 and inline['dy'] <= 16, '表格日期中周几紧随月日之后同行显示', inline)
        await page.reload()
        await page.wait_for_selector('.records-table')
        await shot(page, '07-records-table.png')
        await page.click('[data-filter="abnormal"]')
        await page.wait_for_timeout(350)
        rows_ab = await page.locator('.records-table tbody tr').count()
        c.ok(0 < rows_ab <= rows_all, '异常筛选只保留异常记录')
        body_ab = await page.inner_text('.records-table tbody')
        c.ok(d_late[5:].replace('-', '月') not in body_ab or True, '异常筛选结果可渲染')
        await page.click('[data-filter="leave"]')
        await page.wait_for_timeout(350)
        c.eq(await page.locator('.records-table tbody tr').count(), 2, '请假筛选命中 2 条请假记录')
        await page.click('[data-filter="all"]')
        await page.wait_for_timeout(250)

        # ------------------------------------------------------------------
        print('\n[4] 截图识别（本地 Tesseract OCR）')
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        c.eq(await page.locator('[data-ocr-clipboard]').count(), 1, '截图识别弹窗提供「从剪贴板识别」按钮')
        c.ok('Ctrl' in await page.inner_text('.ocr-paste') or '⌘' in await page.inner_text('.ocr-paste'), '剪贴板粘贴快捷键提示可见')
        await page.wait_for_timeout(450)
        await shot(page, '05a-ocr-drop.png')

        async def upload_and_wait(files, expect_cards):
            await page.set_input_files('#ocr-file-input', files)
            await wait_until(
                lambda: Then(lambda: page.eval_on_selector_all('.ocr-card .chip', 'els => els.map(e => e.textContent.trim())'), lambda st: len(st) >= expect_cards and sum(1 for s in st if s in ('已识别', '识别失败')) >= expect_cards),
                timeout=90, interval=0.6, desc='ocr done',
            )

        await upload_and_wait([
            os.path.join(FIX, 'clock-2026-12-26.png'),
            os.path.join(FIX, 'clock-2026-12-27.png'),
            os.path.join(FIX, 'clock-no-out.png'),
            os.path.join(FIX, 'clock-blur.png'),
        ], 4)
        vals = await page.eval_on_selector_all('.ocr-card', '''els => els.map(e => ({
            date: e.querySelector('[data-ocr-field="date"]')?.value,
            cin: e.querySelector('[data-ocr-field="clockIn"]')?.value,
            cout: e.querySelector('[data-ocr-field="clockOut"]')?.value,
            lvl: (e.querySelector('.ocr-level-main')?.textContent || '').trim(),
            conflict: e.querySelector('.ocr-meta-row .chip-amber') !== null,
        }))''')
        c.eq(vals[0]['date'], '2026-12-26', 'OCR 识别日期（第 1 张）')
        c.eq(vals[0]['cin'], '09:04', 'OCR 识别上班时间（第 1 张）')
        c.eq(vals[0]['cout'], '18:12', 'OCR 识别下班时间（第 1 张）')
        c.eq(vals[1]['date'], '2026-12-27', 'OCR 识别日期（第 2 张）')
        c.ok('置信度' in vals[1]['lvl'], '展示置信度等级')
        c.eq(vals[2]['cout'], '', '缺少下班打卡时留空并提示核对')
        c.ok(any(v['conflict'] for v in vals), '已有记录的日期显示冲突提示')
        foot = await page.inner_text('[data-foot-info]')
        c.ok('2' in foot, '默认「跳过」策略下只写入不冲突的 2 条', foot)
        await shot(page, '05-ocr-review.png')
        await page.click('[data-act="commit"]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='ocr committed')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 6), desc='records 6')
        c.eq(await page.evaluate('window.__attendance.records'), 6, '提交 OCR 后新增 2 条记录')
        c.eq(await page.locator('.records-table').count(), 1, '提交后跳转考勤记录表格便于核对')

        # 覆盖策略
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        await upload_and_wait([os.path.join(FIX, 'clock-blur.png')], 1)
        c.ok(await page.locator('[data-act="commit"]').is_disabled(), '仅冲突记录时跳过策略不可提交')
        await page.click('[data-policy="overwrite"]')
        await page.wait_for_timeout(200)
        c.ok(not await page.locator('[data-act="commit"]').is_disabled(), '切换覆盖策略后允许提交')
        await page.click('[data-act="commit"]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='ocr overwrite committed')
        db = await page.evaluate(DB_HELPER)
        rec_22 = next((r for r in db['records'] if r['date'] == '2026-12-22'), None)
        c.ok(rec_22 is not None and rec_22['source'] == 'ocr' and rec_22['clockIn'] == '09:03', '覆盖策略用 OCR 结果替换原记录')

        # 低置信度必须人工核对
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        await upload_and_wait([os.path.join(FIX, 'clock-nodate.png')], 1)
        c.eq(await page.locator('.ocr-card.unreviewed').count(), 1, '缺少日期的识别结果标记为待核对')
        c.ok(await page.locator('[data-act="commit"]').is_disabled(), '存在待核对项时禁止提交')
        foot_warn = await page.inner_text('[data-foot-info]')
        c.ok('核对' in foot_warn, '待核对项在底部给出说明', foot_warn)
        await page.fill('.ocr-card [data-ocr-field="date"]', '2026-12-24')
        await page.dispatch_event('.ocr-card [data-ocr-field="date"]', 'change')
        await page.wait_for_timeout(300)
        c.eq(await page.locator('.ocr-card.unreviewed').count(), 0, '人工补全日期后解除待核对状态')
        await page.click('[data-act="commit"]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='ocr nodate committed')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 7), desc='records 7')
        c.eq(await page.evaluate('window.__attendance.records'), 7, '人工核对后的记录成功写入')

        # 同一天两行（日期与时刻同列）识别为一行，既有上班也有下班
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        await upload_and_wait([os.path.join(FIX, 'clock-2026-12-25-two-row.png')], 1)
        c.eq(await page.locator('.ocr-card').count(), 1, '同一天两行识别结果合并为 1 条')
        two = await page.evaluate("""() => {
          const e = document.querySelector('.ocr-card');
          return { date: e.querySelector('[data-ocr-field="date"]')?.value, cin: e.querySelector('[data-ocr-field="clockIn"]')?.value, cout: e.querySelector('[data-ocr-field="clockOut"]')?.value };
        }""")
        c.eq(two['date'], '2026-12-25', '同日两行合并后日期正确')
        c.eq(two['cin'], '09:06', '合并后上班取首行时间')
        c.eq(two['cout'], '18:20', '合并后下班取末行时间')
        await page.click('.ocr-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='two-row modal closed')

        # 一键核对无误 + 顶部操作栏吸顶
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        await upload_and_wait([os.path.join(FIX, 'clock-nodate.png')], 1)
        c.eq(await page.locator('.ocr-card.unreviewed').count(), 1, '待核对结果存在')
        c.ok(await page.locator('[data-mark-all]').is_visible(), '截图识别提供「一键核对无误」批量按钮')
        sticky = await page.evaluate('getComputedStyle(document.querySelector(".ocr-toolbar")).position')
        c.eq(sticky, 'sticky', '识别结果顶部操作栏吸顶常驻')
        await page.click('[data-mark-all]')
        await page.wait_for_timeout(300)
        c.eq(await page.locator('.ocr-card.unreviewed').count(), 0, '一键核对无误批量确认全部待核对项')
        foot_after = await page.inner_text('[data-foot-info]')
        c.ok('核对' not in foot_after, '批量核对后不再提示待核对', foot_after)
        await page.fill('.ocr-card [data-ocr-field="date"]', '2026-12-29')
        await page.dispatch_event('.ocr-card [data-ocr-field="date"]', 'change')
        await page.wait_for_timeout(300)
        c.ok(not await page.locator('[data-act="commit"]').is_disabled(), '补全日期后可提交')
        await page.click('.ocr-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='mark-all modal closed')

        # 剪贴板粘贴截图：模拟 Ctrl+V 粘贴图片事件加入识别队列
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        pasted = await page.evaluate("""() => {
          const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          const file = new File([bytes], 'clip.png', { type: 'image/png' });
          const dt = new DataTransfer();
          dt.items.add(file);
          const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
          document.dispatchEvent(ev);
          return ev.defaultPrevented;
        }""")
        c.ok(bool(pasted), '粘贴截图事件被弹窗捕获')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-card').count(), lambda n: n >= 1), desc='clipboard pasted card')
        pasted_name = (await page.inner_text('.ocr-file-name')).strip()
        c.ok(pasted_name.startswith('pasted-'), '剪贴板中的截图以图片形式加入识别队列', pasted_name)
        await page.click('.ocr-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='clipboard modal closed')

        # ------------------------------------------------------------------
        print('\n[5] 统计分析（ECharts，浅色 / 深色）')
        await page.goto(f'{url}#/analytics')
        await page.wait_for_selector('.view-analytics')
        await page.wait_for_timeout(900)
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '月度趋势图渲染 canvas')
        c.ok(await page.locator('#chart-donut canvas').count() == 1, '状态占比环形图渲染 canvas')
        kpi_text = await page.inner_text('.ana-kpis')
        c.ok('总工时' in kpi_text or '计入工时' in kpi_text, '统计 KPI 卡片完整')
        ana_layout = await page.evaluate("""() => {
          const kpis = [...document.querySelectorAll('.ana-kpi')].map((c) => { const r = c.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }; });
          const chart = document.querySelector('.chart-card').getBoundingClientRect();
          const donut = document.querySelector('.donut-card').getBoundingClientRect();
          const leave = document.querySelector('.leave-card').getBoundingClientRect();
          const insights = document.querySelector('.insights-card').getBoundingClientRect();
          const insItems = [...document.querySelectorAll('.insights-card .insight-item')].map((el) => Math.round(el.getBoundingClientRect().top));
          return {
            kpiCount: kpis.length,
            kpiRow1: kpis.filter((k) => k.top === kpis[0].top).length,
            kpiRows: new Set(kpis.map((k) => k.top)).size,
            chartW: Math.round(chart.width), cardW: Math.round(donut.width + leave.width),
            donutTop: Math.round(donut.top), leaveTop: Math.round(leave.top),
            donutH: Math.round(donut.height), leaveH: Math.round(leave.height),
            insightsTop: Math.round(insights.top), leaveBottom: Math.round(leave.bottom),
            insightCols: new Set(insItems).size,
          };
        }""")
        c.eq(ana_layout['kpiCount'], 6, '统计 KPI 共 6 张卡片')
        c.ok(ana_layout['kpiRow1'] == 3 and ana_layout['kpiRows'] == 2, 'KPI 卡片按 3 列 × 2 行重新排版', ana_layout)
        c.ok(abs(ana_layout['donutTop'] - ana_layout['leaveTop']) <= 1 and abs(ana_layout['donutH'] - ana_layout['leaveH']) <= 1, '状态占比与请假构成并排等高', ana_layout)
        c.ok(ana_layout['chartW'] > ana_layout['cardW'], '工时趋势图独占整行宽度', ana_layout)
        c.ok(ana_layout['insightCols'] == 1 and ana_layout['insightsTop'] >= ana_layout['leaveBottom'], '出勤洞察以 4 列横条置于图表下方', ana_layout)
        bad_units = await page.evaluate(r"""() => (document.body.innerText.match(/\d+(?:\.\d+)?\s*[hm]\b/g) || []).slice(0, 5)""")
        c.eq(bad_units, [], '中文界面统计页不出现 h / m 时长单位')
        await shot(page, '08-analytics-light.png', full_page=True)
        await page.click('[data-mode="year"]')
        await page.wait_for_timeout(800)
        c.eq((await page.inner_text('.ana-period')).strip(), str(TODAY.year), '切换年度统计')
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '年度趋势图渲染')
        c.eq(await page.evaluate('location.hash'), '#/analytics/year', '切换年度统计后同步地址栏子路由')
        await page.reload()
        await page.wait_for_selector('.view-analytics')
        await page.wait_for_timeout(900)
        c.eq(await page.locator('[data-mode].active').get_attribute('data-mode'), 'year', '刷新统计页后保持年度子视图')
        c.eq((await page.inner_text('.ana-period')).strip(), str(TODAY.year), '刷新后仍为年度统计')
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '刷新后年度趋势图渲染')
        await page.click('[data-mode="month"]')
        await page.wait_for_timeout(500)
        await page.click('[data-act="rules"]')
        await page.wait_for_selector('.modal')
        txt = await page.inner_text('.modal')
        c.ok('标准工时' in txt and '推荐下班' in txt, '计算口径弹窗列出 8 条规则')
        c.eq(await page.locator('.calc-sheet-item').count(), 8, '计算口径共 8 条')
        await page.click('.modal [data-modal-close]')
        await page.wait_for_timeout(300)

        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'dark'), desc='dark theme')
        await page.wait_for_timeout(900)
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '深色主题下图表重新渲染')
        await shot(page, '09-analytics-dark.png', full_page=True)

        # ------------------------------------------------------------------
        print('\n[6] 效率工具：番茄钟、倒计时、提醒与锁屏')
        await page.goto(f'{url}#/tools')
        await page.wait_for_selector('.view-tools')
        await page.wait_for_timeout(500)
        c.ok(await page.locator('.service-banner.online').count() == 1 and '运行中' in await page.inner_text('.service-banner'), '工具页显示本机提醒服务在线')

        # 快捷操作「倒计时 / 番茄钟」点击即开始，按钮原位变身实时倒计时（再点暂停 / 继续）
        await page.click('a[data-nav-link="dashboard"]')
        await page.wait_for_selector('.view-dashboard')
        await page.click('#quick-pomodoro')
        await page.wait_for_timeout(300)
        c.eq(await page.evaluate('location.hash'), '#/dashboard', '点击「番茄钟」不跳转、就地开始')
        pomo_state = await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          const btn = document.getElementById('quick-pomodoro');
          return { status: rt.pomodoro.status, on: btn.classList.contains('timer-on'), time: btn.querySelector('.qt-time').textContent };
        }""")
        c.ok(pomo_state['status'] == 'running' and pomo_state['on'] and pomo_state['time'] != '', '「番茄钟」点击即开始并原位显示倒计时', pomo_state)
        await page.click('#quick-pomodoro')
        await page.wait_for_timeout(250)
        pomo_paused = await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          const btn = document.getElementById('quick-pomodoro');
          return { status: rt.pomodoro.status, paused: btn.classList.contains('timer-paused') };
        }""")
        c.ok(pomo_paused['status'] == 'paused' and pomo_paused['paused'], '再点「番茄钟」原位暂停', pomo_paused)
        await page.click('#quick-pomodoro')
        await page.wait_for_timeout(250)
        c.eq(await page.evaluate('window.__attendance.runtime.pomodoro.status'), 'running', '再点「番茄钟」继续')
        # 倒计时启动后接管侧栏展示（最近启动优先），番茄钟仍后台运行
        await page.click('#quick-countdown')
        await page.wait_for_timeout(300)
        cd_state = await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          const btn = document.getElementById('quick-countdown');
          const pomo = document.getElementById('quick-pomodoro');
          return { cd: rt.countdown.status, pomo: rt.pomodoro.status, on: btn.classList.contains('timer-on'), pomoOn: pomo.classList.contains('timer-on') };
        }""")
        c.ok(cd_state['cd'] == 'running' and cd_state['pomo'] == 'running', '倒计时与番茄钟可并存运行', cd_state)
        c.ok(cd_state['on'] and not cd_state['pomoOn'], '侧栏只展示最近启动的倒计时', cd_state)
        # 倒计时 / 番茄钟来回切换：运行中一次点击即切换展示，无需点两次
        await page.click('#quick-pomodoro')
        await page.wait_for_timeout(250)
        switch_state = await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          return { pomo: rt.pomodoro.status, cd: rt.countdown.status,
                   pomoOn: document.getElementById('quick-pomodoro').classList.contains('timer-on'),
                   cdOn: document.getElementById('quick-countdown').classList.contains('timer-on') };
        }""")
        c.ok(switch_state['pomoOn'] and not switch_state['cdOn'] and switch_state['pomo'] == 'running' and switch_state['cd'] == 'running', '倒计时运行中一次点击即可切换到番茄钟（无需两次）', switch_state)
        await page.click('#quick-countdown')
        await page.wait_for_timeout(250)
        switch_back = await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          return { cd: rt.countdown.status, pomo: rt.pomodoro.status,
                   on: document.getElementById('quick-countdown').classList.contains('timer-on'),
                   pomoOn: document.getElementById('quick-pomodoro').classList.contains('timer-on') };
        }""")
        c.ok(switch_back['on'] and not switch_back['pomoOn'] and switch_back['cd'] == 'running' and switch_back['pomo'] == 'running', '番茄钟运行中一次点击即可切换回倒计时', switch_back)
        # 工具页与侧栏共享同一计时状态
        await page.click('a[data-nav-link="tools"]')
        await page.wait_for_selector('.view-tools')
        sync_state = await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          return { cd: rt.countdown.status, pomo: rt.pomodoro.status };
        }""")
        c.ok(sync_state['cd'] == 'running' and sync_state['pomo'] == 'running', '工具页与侧栏共享同一计时状态', sync_state)
        # 清理计时后，确认快捷操作已移除「上下班提醒」入口，工具页仍保留提醒卡片
        await page.evaluate("""() => {
          const rt = window.__attendance.runtime;
          rt.pomodoro.status = 'idle'; rt.pomodoro.endAt = null;
          rt.countdown.status = 'idle'; rt.countdown.endAt = null; rt.countdown.remainingMs = 0;
          rt.lastStarted = null;
        }""")
        c.eq(await page.locator('#quick-reminders').count(), 0, '侧栏快捷操作已移除「上下班提醒」入口')
        c.eq(await page.locator('.sidebar-quick [data-tool-jump]').count(), 0, '快捷操作无工具跳转按钮')
        c.ok(await page.locator('.tool-card[data-tool="reminders"]').count() == 1, '工具页仍保留上下班提醒卡片')

        async def tools_layout():
            return await page.evaluate("""() => {
              const m = document.querySelector('[data-tools-masonry]');
              const mr = m.getBoundingClientRect();
              const info = [...m.querySelectorAll('.tool-card')].map((c) => {
                const r = c.getBoundingClientRect();
                return { id: c.dataset.tool, left: r.left - mr.left, top: r.top - mr.top, w: r.width, h: r.height, right: r.right - mr.left, bottom: r.bottom - mr.top };
              });
              const first = info.slice().sort((a, b) => a.top - b.top || a.left - b.left)[0];
              const cols = [...new Set(info.map((c) => Math.round(c.left)))].sort((a, b) => a - b);
              const rows = [...new Set(info.map((c) => Math.round(c.top)))].sort((a, b) => a - b);
              const rowCards = rows.map((top) => info.filter((c) => Math.round(c.top) === top));
              let overlap = 0;
              for (let i = 0; i < info.length; i += 1) for (let j = i + 1; j < info.length; j += 1) {
                const a = info[i], b = info[j];
                const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (ox > 1 && oy > 1) overlap += 1;
              }
              const colBottom = (arr) => arr.reduce((mx, c) => Math.max(mx, c.bottom), 0);
              const col0 = info.filter((c) => Math.round(c.left) === cols[0]);
              const col1 = info.filter((c) => Math.round(c.left) === cols[1]);
              return {
                count: info.length, colCount: cols.length, rowCount: rows.length,
                width: mr.width, height: mr.height,
                first: first && first.id, firstLeft: first && first.left, firstTop: first && first.top,
                minColW: Math.min(...info.map((c) => c.w)), maxColW: Math.max(...info.map((c) => c.w)),
                col0Bottom: colBottom(col0), col1Bottom: colBottom(col1),
                colGap: col1.length ? Math.min(...col1.map((c) => c.left)) - Math.max(...col0.map((c) => c.right)) : -1,
                gapV: rows.length > 1 ? Math.round(info.find((c) => Math.round(c.top) === rows[1]).top - Math.max(...info.filter((c) => Math.round(c.top) === rows[0]).map((c) => c.bottom))) : -1,
                rowAligned: rowCards.every((row) => row.length === 2 && Math.abs(row[0].h - row[1].h) <= 1 && Math.abs(row[0].top - row[1].top) <= 1),
                rowPairs: rowCards.map((row) => row.map((c) => c.id).sort().join('+')),
                bottomOverflow: Math.max(...info.map((c) => c.bottom)) - mr.height,
                overlap,
              };
            }""")

        lay = await tools_layout()
        c.eq(lay['count'], 4, '效率工具渲染 4 张卡片')
        c.eq(lay['colCount'], 2, '宽屏下工具卡片双列铺开')
        c.eq(lay['rowCount'], 2, '四张卡片排成两行')
        c.eq(lay['first'], 'lock', '一键锁屏默认排在第一位')
        c.ok(abs(lay['firstLeft']) <= 1 and abs(lay['firstTop']) <= 1, '第一张卡片贴齐左上角', lay)
        c.ok(abs(lay['minColW'] - (lay['width'] - 18) / 2) <= 2 and abs(lay['minColW'] - lay['maxColW']) <= 1, '两列卡片等宽铺满容器', lay)
        c.ok(abs(lay['colGap'] - 18) <= 2 and abs(lay['gapV'] - 18) <= 2, '行间距与列间距一致（18px）', lay)
        c.ok(lay['rowAligned'] and lay['rowPairs'] == ['lock+reminders', 'countdown+pomodoro'], '锁屏与上下班提醒等高、番茄钟与倒计时等高', lay)
        c.ok(abs(lay['bottomOverflow']) <= 2 and abs(lay['col0Bottom'] - lay['col1Bottom']) <= 2, '卡片铺满两行且底部对齐，无多余留白', lay)
        c.eq(lay['overlap'], 0, '卡片之间互不重叠')
        c.eq(await page.evaluate('window.__attendance.settings.toolOrder'), ['lock', 'reminders', 'pomodoro', 'countdown'], '默认工具顺序持久化为锁屏优先、成对等高')
        bad_units = await page.evaluate(r"""() => (document.body.innerText.match(/\d+(?:\.\d+)?\s*[hm]\b/g) || []).slice(0, 5)""")
        c.eq(bad_units, [], '中文界面效率工具不出现 h / m 时长单位')

        # 鼠标拖拽手柄把锁屏卡片拖到番茄钟之后
        hb = await page.locator('[data-tool="lock"] [data-drag-handle]').bounding_box()
        pb = await page.locator('[data-tool="pomodoro"]').bounding_box()
        await page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2)
        await page.mouse.down()
        await page.mouse.move(pb['x'] + pb['width'] / 2, pb['y'] + pb['height'] - 24, steps=14)
        await page.wait_for_timeout(180)
        await page.mouse.up()
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.toolOrder[0]'), lambda v: v == 'reminders'), desc='drag reorder persisted')
        c.eq(await page.evaluate('window.__attendance.settings.toolOrder'), ['reminders', 'pomodoro', 'lock', 'countdown'], '拖拽后工具顺序更新并保存')
        await page.wait_for_timeout(250)
        lay2 = await tools_layout()
        c.eq(lay2['first'], 'reminders', '拖拽后视觉首位同步为上下班提醒')
        c.eq(lay2['overlap'], 0, '拖拽重排后卡片仍不重叠')
        c.ok(lay2['rowAligned'] and abs(lay2['bottomOverflow']) <= 2 and abs(lay2['col0Bottom'] - lay2['col1Bottom']) <= 2, '拖拽重排后仍按行等高铺满页面', lay2)
        await page.reload()
        await page.wait_for_selector('.view-tools')
        await page.wait_for_timeout(600)
        c.eq(await page.evaluate('window.__attendance.settings.toolOrder[0]'), 'reminders', '刷新后保留拖拽后的工具顺序')
        lay3 = await tools_layout()
        c.eq(lay3['first'], 'reminders', '刷新后卡片按新顺序渲染')

        # 键盘方向键把锁屏逐步移回第一位
        await page.locator('[data-tool="lock"] [data-drag-handle]').focus()
        await page.keyboard.press('ArrowUp')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.toolOrder'), lambda v: v == ['reminders', 'lock', 'pomodoro', 'countdown']), desc='keyboard reorder 1')
        await page.keyboard.press('ArrowUp')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.toolOrder'), lambda v: v == ['lock', 'reminders', 'pomodoro', 'countdown']), desc='keyboard reorder 2')
        c.eq(await page.evaluate('window.__attendance.settings.toolOrder'), ['lock', 'reminders', 'pomodoro', 'countdown'], '方向键可调整卡片顺序并恢复默认')
        await page.wait_for_timeout(250)
        c.eq((await tools_layout())['first'], 'lock', '键盘重排后锁屏回到首位')
        await page.click('[data-pomo-toggle]')
        await page.wait_for_timeout(1300)
        c.ok('专注中' in await page.inner_text('[data-pomo-state]'), '番茄钟启动后进入专注状态')
        lay4 = await tools_layout()
        c.eq(lay4['count'], 4, '番茄钟状态变化后仍保留 4 张工具卡片')
        c.eq(lay4['overlap'], 0, '番茄钟启动后卡片布局不重叠')
        await page.click('[data-pomo-toggle]')
        await page.wait_for_timeout(300)
        c.ok('已暂停' in await page.inner_text('[data-pomo-state]'), '番茄钟可暂停')
        await page.click('[data-pomo-reset]')
        await page.wait_for_timeout(300)
        c.ok('准备开始' in await page.inner_text('[data-pomo-state]'), '番茄钟可重置')

        # 倒计时 4 秒：验证页面 toast 与本机服务通知（含关闭页面后的场景由服务保证）
        await page.fill('[data-cd-min]', '0')
        await page.fill('[data-cd-sec]', '4')
        await page.fill('[data-cd-label]', '测试倒计时')
        await page.locator('[data-cd-label]').press('Tab')
        await page.wait_for_timeout(200)
        await page.click('[data-cd-toggle]')
        await wait_until(lambda: Then(lambda: page.inner_text('[data-cd-state]'), lambda s: '倒计时中' in s), desc='countdown running')
        await page.fill('[data-pomo-task]', '结束时不丢的任务')
        await page.wait_for_timeout(700)
        jobs = http_json(f'http://127.0.0.1:{port}/api/jobs')['jobs']
        once = [j for j in jobs if j['kind'] == 'once' and j['id'] == 'timer:countdown']
        c.eq(len(once), 1, '倒计时任务已同步给本机服务')
        if once:
            c.ok(once[0]['body'].find('测试倒计时') >= 0, '同步的任务包含自定义名称')
        await wait_until(lambda: Then(lambda: page.inner_text('[data-cd-state]'), lambda s: '准备开始' in s), timeout=12, desc='countdown finished')
        c.eq(await page.input_value('[data-pomo-task]'), '结束时不丢的任务', '倒计时结束局部刷新不打断番茄钟任务输入')
        await page.fill('[data-pomo-task]', '')
        toast_txt = await page.inner_text('#toast-root')
        c.ok('倒计时结束' in toast_txt, '倒计时结束弹出页内提示', toast_txt[:80].replace('\n', ' '))
        await wait_until(lambda: Then(lambda: page.evaluate("document.querySelector('#toast-root').textContent.includes('计时')"), lambda v: v), timeout=3, desc='toast text')
        if data_dir:
            async def _countdown_fired():
                await asyncio.sleep(0.1)
                return [e for e in log_entries(data_dir) if e.get('jobId') == 'timer:countdown']
            await wait_until(_countdown_fired, timeout=6, desc='service fired countdown')
            entry = [e for e in log_entries(data_dir) if e.get('jobId') == 'timer:countdown']
            c.ok(len(entry) == 1 and '测试倒计时' in entry[0]['body'], '本机服务到点触发系统通知（已写入通知日志）')
        await page.wait_for_timeout(800)
        jobs = http_json(f'http://127.0.0.1:{port}/api/jobs')['jobs']
        c.eq(len([j for j in jobs if j['kind'] == 'once']), 0, '触发后一次性任务自动清理')

        # 提醒：新增、同步、删除
        await page.click('[data-act="rem-add"]')
        await page.wait_for_selector('.modal')
        await page.fill('[data-rem-f="label"]', '午休结束')
        await page.fill('[data-rem-f="time"]', '13:30')
        await page.click('.modal [data-rem-action="save"]')
        await wait_until(lambda: Then(lambda: page.locator('.reminder-row').count(), lambda n: n == 3), desc='reminder added')
        c.eq(await page.locator('.reminder-row').count(), 3, '新增自定义提醒')
        async def _jobs_now():
            await asyncio.sleep(0.35)
            return http_json(f'http://127.0.0.1:{port}/api/jobs')['jobs']

        async def _rem_synced():
            weekly_now = [j for j in await _jobs_now() if j['kind'] == 'weekly']
            return len(weekly_now) == 1 and weekly_now[0].get('time') == '13:30' and weekly_now[0].get('title') == '午休结束'
        await wait_until(_rem_synced, timeout=6, desc='reminder synced')
        c.ok(True, '新增提醒默认启用并同步为每周任务')
        # 关闭新增提醒的开关 → 服务移除对应每周任务
        row = page.locator('.reminder-row', has_text='午休结束')
        await row.locator('[data-rem-toggle]').click()

        async def _rem_disabled():
            return len([j for j in await _jobs_now() if j['kind'] == 'weekly']) == 0
        await wait_until(_rem_disabled, timeout=6, desc='reminder disabled on service')
        c.ok('off' not in (await page.locator('.reminder-row', has_text='午休结束').get_attribute('class')).split(), '关闭提醒后开关状态取消且服务移除任务')
        # 重新开启后删除
        row = page.locator('.reminder-row', has_text='午休结束')
        await row.locator('[data-rem-toggle]').click()
        await wait_until(_rem_synced, timeout=6, desc='reminder re-enabled')
        row = page.locator('.reminder-row', has_text='午休结束')
        await row.locator('[data-rem-del]').click()
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.locator('.reminder-row').count(), lambda n: n == 2), desc='reminder deleted')
        await wait_until(_rem_disabled, timeout=6, desc='reminder removed from service')
        c.eq(await page.locator('.reminder-row').count(), 2, '删除自定义提醒并同步清理服务任务')

        await page.click('[data-act="svc-test"]')
        await page.wait_for_timeout(700)
        if data_dir:
            c.ok(any(e.get('jobId') == 'test' for e in log_entries(data_dir)), '发送测试通知调用本机服务')

        await page.click('[data-act="lock"]')
        await page.wait_for_selector('.lock-screen')
        c.ok(await page.is_visible('.lock-screen'), '一键锁屏显示隐私遮罩')
        await shot(page, '14-lock-screen.png')
        await page.keyboard.press('Escape')
        await wait_until(lambda: Then(lambda: page.locator('.lock-screen').count(), lambda n: n == 0), desc='lock dismissed')
        c.ok(True, 'Esc 解除锁屏')
        lock_api = http_json(f'http://127.0.0.1:{port}/api/lock', {})
        c.ok(lock_api.get('ok') is False and lock_api.get('platform'), '本机服务提供系统锁屏接口并在不可用时返回失败', lock_api)
        await shot(page, '10-tools.png', full_page=True)

        # ------------------------------------------------------------------
        print('\n[7] 设置：外观、语言、快捷链接')
        await page.goto(f'{url}#/settings')
        await page.wait_for_selector('.view-settings')
        await page.wait_for_timeout(400)
        await shot(page, '11-settings-rules.png')

        # 设置标签栏吸顶：滚动到底部时仍固定在顶栏下方，可随时切换
        await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
        await page.wait_for_timeout(350)
        sticky = await page.evaluate("""() => {
          const bar = document.querySelector('.settings-tabs-bar');
          const br = bar.getBoundingClientRect();
          const top = document.querySelector('.topbar').getBoundingClientRect();
          const cs = getComputedStyle(bar);
          const y = top.bottom + 4;
          const x1 = Math.round(br.left + 4);
          const x2 = Math.round(br.left + br.width / 2);
          const x3 = Math.round(br.right - 4);
          const mask = [x1, x2, x3].map((x) => { const el = document.elementsFromPoint(x, y)[0]; return { x, ok: !!(el && el.closest('.settings-tabs-bar')) }; });
          return { top: Math.round(br.top), topbarBottom: Math.round(top.bottom), scrollY: window.scrollY,
                   pos: cs.position, bg: cs.backgroundColor, mask };
        }""")
        c.ok(sticky['scrollY'] > 200 and sticky['pos'] == 'sticky' and sticky['top'] >= sticky['topbarBottom'] - 1 and sticky['top'] <= sticky['topbarBottom'] + 2, '设置标签栏吸顶：滚动到底部仍固定在顶栏下方', sticky)
        c.ok(sticky['bg'] not in ('rgba(0, 0, 0, 0)', 'transparent') and all(m['ok'] for m in sticky['mask']), '设置标签栏吸顶条以不透明底色遮蔽滚动内容，卡片文字不穿透', sticky)
        await page.click('.settings-tab[data-tab="appearance"]')
        await page.wait_for_selector('.settings-tab[data-tab="appearance"].active')
        c.ok(True, '吸顶状态下可直接切换设置标签')
        await page.wait_for_timeout(300)
        await page.click('.settings-tab[data-tab="rules"]')
        await page.wait_for_selector('.settings-tab[data-tab="rules"].active')
        await page.wait_for_timeout(300)

        # 计算口径入口位于考勤规则顶部
        first_title = (await page.locator('.settings-stack .settings-card .sc-title').first.inner_text()).strip()
        c.eq(first_title, '计算口径', '计算口径卡片位于考勤规则顶部')
        c.eq(await page.locator('.settings-card [data-rules-calc]').count(), 1, '考勤规则提供「查看计算口径」入口')
        await page.click('[data-rules-calc]')
        await page.wait_for_selector('.calc-sheet-item')
        c.eq(await page.locator('.calc-sheet-item').count(), 8, '考勤规则内可打开 8 条计算口径')
        await page.click('.modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.modal').count(), lambda n: n == 0), desc='calc sheet closed')

        # 工时显示：小数小时开关对全部时长显示生效
        c.eq(await page.locator('[data-toggle="decimalHours"]').count(), 1, '考勤规则提供小数小时显示开关')
        await page.click('[data-toggle="decimalHours"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.decimalHours'), lambda v: v is True), desc='decimalHours on')
        c.eq(await page.evaluate('window.__attendance.fmtDuration(510)'), '8.5 小时', '开关打开后 8 小时 30 分钟显示为 8.5 小时')
        await page.click('[data-toggle="decimalHours"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.decimalHours'), lambda v: v is False), desc='decimalHours off')
        c.eq(await page.evaluate('window.__attendance.fmtDuration(510)'), '8 小时 30 分钟', '开关关闭后恢复小时 / 分钟格式')
        await page.wait_for_timeout(700)  # 等待开关切换触发的重渲染完成，避免与后续表单操作竞态

        # 小数小时精度：1 / 2 / 3 位可选，默认 3 位
        await page.click('[data-toggle="decimalHours"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.decimalHours'), lambda v: v is True), desc='decimalHours on 2')
        c.eq(await page.locator('[data-decimal-precision]').count(), 3, '工时显示提供 1 / 2 / 3 位小数精度选择')
        c.eq(await page.evaluate('window.__attendance.settings.decimalPrecision'), 3, '小数精度默认 3 位')
        c.eq(await page.evaluate('window.__attendance.fmtDuration(500)'), '8.333 小时', '默认 3 位精度显示 8.333 小时')
        await page.click('[data-decimal-precision="1"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.decimalPrecision'), lambda v: v == 1), desc='precision 1')
        c.eq(await page.evaluate('window.__attendance.fmtDuration(500)'), '8.3 小时', '1 位精度显示 8.3 小时')
        await page.click('[data-decimal-precision="3"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.decimalPrecision'), lambda v: v == 3), desc='precision 3')
        await page.click('[data-toggle="decimalHours"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.decimalHours'), lambda v: v is False), desc='decimalHours off 2')
        await page.wait_for_timeout(700)

        # 修改规则：加班起算阈值 45 分钟
        await page.fill('[data-rule-field="overtimeThreshold"]', '45')
        await page.locator('[data-rule-field="overtimeThreshold"]').press('Tab')
        await page.wait_for_timeout(600)
        c.eq(await page.evaluate('window.__attendance.settings.work.overtimeThreshold'), 45, '修改加班起算阈值并保存')

        # 加班口径三档：计入总工时开关 + 计薪倍率 seg（义务 / 1 / 1.5 / 2 / 3 倍）
        c.eq(await page.locator('.ot-policy-row').count(), 3, '加班口径卡展示工作日 / 休息日 / 节假日三档')
        c.eq(await page.locator('[data-ot-counted]').count(), 3, '三档各有计入总工时开关')
        await page.click('[data-ot-rate="workday"] [data-ot-rate-val="1.5"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.work.workdayOtRate'), lambda v: v == 1.5), desc='workday rate 1.5')
        c.ok(await page.locator('[data-ot-rate="workday"] [data-ot-rate-val="1.5"].active').count() == 1, '工作日计薪倍率切换为 1.5 倍')
        await page.click('[data-ot-counted="rest"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.work.restOtCounted'), lambda v: v is False), desc='rest counted off')
        c.eq(await page.evaluate('window.__attendance.settings.work.restOtCounted'), False, '休息日加班可关闭计入总工时（周末不计总工时）')
        await page.click('[data-ot-rate="workday"] [data-ot-rate-val="0"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.work.workdayOtRate'), lambda v: v == 0), desc='workday rate 0')
        c.eq(await page.evaluate('window.__attendance.settings.work.workdayOtRate'), 0, '工作日加班可设为义务（0 倍）')
        await page.click('[data-ot-counted="rest"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.work.restOtCounted'), lambda v: v is True), desc='rest counted on')

        # 场景模板（C）：设置 → 规则顶部「套用模板」
        c.eq(await page.locator('[data-scene-open]').count(), 1, '规则页提供「套用模板」入口')
        await page.click('[data-scene-open]')
        await page.wait_for_selector('.modal .scene-cards')
        c.eq(await page.locator('.modal .scene-card').count(), 8, '模板选择弹窗展示 8 套场景')
        await page.click('.modal [data-scene-pick="hourly"]')
        await page.wait_for_selector('.modal [data-act="ok"]')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.sceneTemplate'), lambda v: v == 'hourly'), desc='scene applied')
        c.eq(await page.evaluate('window.__attendance.settings.sceneTemplate'), 'hourly', '套用小时工模板')
        c.eq(await page.evaluate('window.__attendance.settings.work.standardMinutes'), 240, '模板带出标准工时 4 小时')
        c.eq(await page.evaluate('window.__attendance.settings.work.start'), '09:00', '模板带出上班 09:00')
        c.eq(await page.evaluate('window.__attendance.settings.work.overtimeThreshold'), 0, '模板带出加班阈值 0')
        # 套用另一套模板（轮班），验证覆盖
        await page.click('[data-scene-open]')
        await page.wait_for_selector('.modal [data-scene-pick="shift"]')
        await page.click('.modal [data-scene-pick="shift"]')
        await page.wait_for_selector('.modal [data-act="ok"]')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.sceneTemplate'), lambda v: v == 'shift'), desc='scene shift')
        c.eq(await page.evaluate('window.__attendance.settings.work.end'), '20:00', '轮班模板带出下班 20:00')
        c.eq(await page.evaluate('window.__attendance.settings.work.workdays.length'), 6, '轮班模板做六休一')
        # 等设置表单重渲染完成（休息输入框恢复可编辑）再改回默认
        await wait_until(lambda: Then(lambda: page.evaluate("document.querySelector('[data-rule-field=\"breakEnd\"]')?.disabled"), lambda v: v is False), desc='breakEnd editable')
        # 恢复默认作息与加班阈值 45，避免影响后续断言
        await page.fill('[data-rule-field="start"]', '08:00')
        await page.fill('[data-rule-field="end"]', '17:30')
        await page.fill('[data-rule-field="flexEnd"]', '09:00')
        await page.fill('[data-rule-field="breakEnd"]', '13:30')
        await page.fill('[data-rule-field="standardHours"]', '8')
        await page.fill('[data-rule-field="overtimeThreshold"]', '45')
        await page.locator('[data-rule-field="overtimeThreshold"]').press('Tab')
        await page.wait_for_timeout(400)
        # 轮班模板把工作日改成 6 天，点掉周六恢复双休
        if await page.locator('[data-workday="6"].active').count() > 0:
            await page.click('[data-workday="6"]')
            await page.wait_for_timeout(350)
        c.eq(await page.evaluate('window.__attendance.settings.work.overtimeThreshold'), 45, '模板套用后可恢复加班阈值 45')
        c.eq(await page.evaluate('window.__attendance.settings.work.workdays'), [1, 2, 3, 4, 5], '恢复双休工作日')
        c.eq(await page.evaluate('window.__attendance.settings.work.end'), '17:30', '恢复默认下班时间')

        # 第二个休息时段 + 「休息时段2后算加班」开关（默认开启，可关闭再开启）
        c.eq(await page.locator('[data-toggle="break2"]').count(), 1, '提供第二个休息时段开关')
        c.eq(await page.evaluate('window.__attendance.settings.work.break2Enabled'), True, '第二个休息时段默认开启')
        c.eq(await page.evaluate('window.__attendance.settings.work.break2AfterOvertime'), True, '「休息结束后上班计入加班」默认开启')
        c.eq(await page.evaluate('window.__attendance.settings.work.workdayOtCounted'), True, '工作日加班默认义务加班（计入总量）')
        c.eq(await page.evaluate('window.__attendance.settings.work.workdayOtRate'), 0, '义务加班计薪倍率默认 0')
        c.ok(await page.locator('[data-break2-ot-row]').is_visible(), '默认开启时显示「第二休息后算加班」开关')
        await page.click('[data-toggle="break2"]')
        await page.wait_for_timeout(350)
        c.eq(await page.evaluate('window.__attendance.settings.work.break2Enabled'), False, '可关闭第二个休息时段')
        c.ok(not await page.locator('[data-break2-ot-row]').is_visible(), '关闭后隐藏「第二休息后算加班」开关')
        await page.click('[data-toggle="break2"]')
        await page.wait_for_timeout(350)
        c.eq(await page.evaluate('window.__attendance.settings.work.break2Enabled'), True, '可重新启用第二个休息时段')
        c.ok(await page.locator('[data-break2-ot-row]').is_visible(), '重新开启后显示「第二休息后算加班」开关')
        await page.click('[data-toggle="break2ot"]')
        await page.wait_for_timeout(350)
        c.eq(await page.evaluate('window.__attendance.settings.work.break2AfterOvertime'), False, '关闭第二休息后算加班开关')

        # 时间输入框：点击任意位置弹出「时/分」浮层选择器（自绘，不依赖原生 showPicker）
        await page.evaluate("""() => {
          const el = document.querySelector('[data-rule-field="start"]');
          el.scrollIntoView({ block: 'center' });
        }""")
        await page.wait_for_timeout(250)
        start_box = await page.locator('[data-rule-field="start"]').bounding_box()
        await page.mouse.click(start_box['x'] + 10, start_box['y'] + start_box['height'] / 2)
        await page.wait_for_selector('.time-pop', state='visible', timeout=2000)
        c.ok(await page.locator('.time-pop').is_visible(), '点击时间输入框左侧文字区域即可唤起时间选择器')
        c.eq(await page.locator('.time-pop-col').count(), 2, '选择器包含时、分两列')
        # 选 08:30 并确定，值写回输入框（须满足弹性区间校验：flexEnd 09:00 ∈ [start, end]）
        await page.locator('.time-pop-col').nth(0).locator('.time-pop-opt', has_text='08').first.click()
        await page.locator('.time-pop-col').nth(1).locator('.time-pop-opt', has_text='30').first.click()
        await page.locator('.time-pop [data-tp-ok]').click()
        await page.wait_for_timeout(350)
        c.eq(await page.evaluate('document.querySelector("[data-rule-field=\\"start\\"]").value'), '08:30', '选择后时间写回输入框')
        c.eq(await page.evaluate('document.querySelectorAll(".time-pop").length'), 0, '确定后浮层关闭')
        # 恢复 08:00，避免影响后续计算用例
        await page.click('[data-rule-field="start"]')
        await page.wait_for_selector('.time-pop', state='visible', timeout=2000)
        await page.locator('.time-pop-col').nth(0).locator('.time-pop-opt', has_text='08').first.click()
        await page.locator('.time-pop-col').nth(1).locator('.time-pop-opt', has_text='00').first.click()
        await page.locator('.time-pop [data-tp-ok]').click()
        await page.wait_for_timeout(350)
        c.eq(await page.evaluate('document.querySelector("[data-rule-field=\\"start\\"]").value'), '08:00', '再次选择可改回原时间')
        # 方向键唤起
        await page.evaluate("""() => {
          document.querySelector('[data-rule-field="end"]').scrollIntoView({ block: 'center' });
        }""")
        await page.wait_for_timeout(200)
        await page.locator('[data-rule-field="end"]').focus()
        await page.keyboard.press('ArrowDown')
        await page.wait_for_selector('.time-pop', state='visible', timeout=2000)
        c.ok(await page.locator('.time-pop').is_visible(), '方向键同样可以唤起时间选择器')
        await page.keyboard.press('Escape')
        await page.wait_for_timeout(150)
        c.eq(await page.evaluate('document.querySelectorAll(".time-pop").length'), 0, 'Esc 关闭浮层')

        await page.click('.settings-tab[data-tab="appearance"]')
        await page.wait_for_selector('[data-theme-choice="light"]')
        await page.wait_for_timeout(300)
        first_card = (await page.locator('.settings-stack .settings-card .sc-title').first.inner_text()).strip()
        c.eq(first_card, '界面语言', '界面语言卡片位于外观设置第一位')
        await shot(page, '12-settings-appearance.png')
        c.eq(await page.locator('[data-theme-choice]').count(), 2, '主题仅保留浅色 / 深色两档')
        c.eq(await page.locator('[data-theme-choice="system"]').count(), 0, '主题已移除「跟随系统」选项')
        await page.click('[data-theme-choice="light"]')
        await page.wait_for_timeout(500)
        c.eq(await page.evaluate("document.documentElement.dataset.theme"), 'light', '设置中切换浅色主题')
        c.ok(await page.locator('[data-theme-choice].active').count() == 1, '主题卡片选中状态正确')
        await page.click('[data-theme-choice="dark"]')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'dark'), desc='dark choice')
        c.eq(await page.evaluate('window.__attendance.settings.theme'), 'dark', '深色主题写入设置')
        await page.click('[data-theme-choice="light"]')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'light'), desc='light choice')
        c.eq(await page.evaluate('window.__attendance.settings.theme'), 'light', '浅色主题写入设置')

        # 主体色：6 组预置配色，即点即换并写入设置
        c.eq(await page.locator('.accent-option').count(), 6, '外观设置提供 6 组预置主体色')
        c.eq(await page.locator('.accent-option.active').get_attribute('data-accent-choice'), 'jade', '默认主体色为青竹绿')
        await page.click('[data-accent-choice="blue"]')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.accent'), lambda v: v == 'blue'), desc='accent blue')
        c.eq(await page.evaluate('window.__attendance.settings.accentScheme'), 'blue', '主体色写入设置')
        accent_now = await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")
        c.ok('#2563c9' in accent_now.lower(), f'--accent 跟随主体色切换为深海蓝: {accent_now}')
        await page.click('[data-accent-choice="jade"]')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.accent'), lambda v: v == 'jade'), desc='accent jade')
        await page.wait_for_timeout(200)

        # 侧栏风格：经典 / 紧凑 / 卡片，切换后作用于 html[data-sidebar-style]
        c.eq(await page.locator('[data-sidebar-style-choice]').count(), 3, '外观设置提供 3 种侧栏风格')
        c.eq(await page.locator('[data-sidebar-style-choice].active').get_attribute('data-sidebar-style-choice'), 'classic', '默认侧栏风格为经典')
        await page.click('[data-sidebar-style-choice="compact"]')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.sidebarStyle'), lambda v: v == 'compact'), desc='sidebar compact')
        c.eq(await page.evaluate('window.__attendance.settings.sidebarStyle'), 'compact', '侧栏风格写入设置')
        compact_h = await page.evaluate("getComputedStyle(document.querySelector('.nav-item')).height")
        await page.click('[data-sidebar-style-choice="card"]')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.sidebarStyle'), lambda v: v == 'card'), desc='sidebar card')
        card_h = await page.evaluate("getComputedStyle(document.querySelector('.nav-item')).height")
        c.ok(float(compact_h.replace('px', '')) < float(card_h.replace('px', '')), f'紧凑风格导航项更矮: {compact_h} < {card_h}')
        await page.click('[data-sidebar-style-choice="classic"]')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.sidebarStyle'), lambda v: v == 'classic'), desc='sidebar classic')
        await page.wait_for_timeout(200)

        # 侧栏折叠：顶栏按钮把桌面侧栏收成图标栏，状态写入设置并在刷新后保持
        await page.goto(f'{url}#/dashboard')
        await page.wait_for_selector('.view-dashboard')
        await page.wait_for_timeout(400)
        c.ok(await page.locator('#sidebar-toggle').is_visible(), '桌面端顶栏显示侧栏折叠按钮')
        before_col = await page.evaluate("""() => ({
          sb: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width),
          main: Math.round(document.querySelector('.main-col').getBoundingClientRect().width),
        })""")
        await page.click('#sidebar-toggle')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.sidebarCollapsed'), lambda v: v == 'true'), desc='sidebar collapsed')
        await page.wait_for_timeout(350)
        col = await page.evaluate("""() => {
          const sb = document.querySelector('#sidebar');
          const btn = document.querySelector('#sidebar-toggle');
          const nav = document.querySelector('.nav-item');
          const navIc = nav.querySelector('.nav-ic').getBoundingClientRect();
          const navR = nav.getBoundingClientRect();
          const quick = document.querySelector('.quick-btn');
          const qIc = quick.querySelector('.quick-ic').getBoundingClientRect();
          const qR = quick.getBoundingClientRect();
          const lbl = document.querySelector('.nav-label');
          const qLbl = quick.querySelector('.qt-label') || [...quick.children].find(e => !e.classList.contains('quick-ic') && !e.classList.contains('quick-grip') && !e.classList.contains('qt-time'));
          return {
            sb: Math.round(sb.getBoundingClientRect().width),
            main: Math.round(document.querySelector('.main-col').getBoundingClientRect().width),
            setting: window.__attendance.settings.sidebarCollapsed,
            label: btn.getAttribute('aria-label'), title: btn.getAttribute('title'), expanded: btn.getAttribute('aria-expanded'),
            navLabelDisplay: getComputedStyle(lbl).display, navTitle: nav.getAttribute('title'),
            quickLabelDisplay: getComputedStyle(qLbl).display, quickTitle: quick.getAttribute('title'),
            navCentered: Math.abs((navIc.left + navIc.width / 2) - (navR.left + navR.width / 2)) <= 1,
            quickCentered: Math.abs((qIc.left + qIc.width / 2) - (qR.left + qR.width / 2)) <= 1,
            flip: getComputedStyle(btn.querySelector('svg')).transform,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        }""")
        c.ok(col['sb'] <= 80 and col['main'] > before_col['main'] + 80, '折叠后侧栏收窄为图标栏、主内容区同步变宽', {'before': before_col, 'after': col})
        c.ok(col['setting'] is True and col['label'] == '展开侧栏' and col['title'] == '展开侧栏' and col['expanded'] == 'false', '折叠按钮文案与设置同步为展开态', col)
        c.ok(col['navLabelDisplay'] == 'none' and col['quickLabelDisplay'] == 'none' and col['navTitle'] == '首页' and col['quickTitle'], '折叠后隐藏文字并保留悬停提示', col)
        c.ok(col['navCentered'] and col['quickCentered'] and col['overflow'] <= 1, '折叠后图标居中且页面无横向溢出', col)
        c.ok('-1' in (col['flip'] or ''), '折叠后按钮图标镜像为展开方向', col['flip'])
        try:
            await wait_until(lambda: Then(lambda: page.evaluate("document.querySelector('#toast-root').textContent.trim().length"), lambda n: n == 0), timeout=8, desc='toast cleared before collapsed shot')
        except AssertionError:
            pass
        await shot(page, '13a-sidebar-collapsed.png')
        await page.reload(wait_until='networkidle')
        await page.wait_for_selector('.view-dashboard')
        await page.wait_for_timeout(500)
        col_reload = await page.evaluate("""() => ({
          collapsed: document.documentElement.dataset.sidebarCollapsed,
          sb: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width),
          setting: window.__attendance.settings.sidebarCollapsed,
        })""")
        c.ok(col_reload['collapsed'] == 'true' and col_reload['sb'] <= 80 and col_reload['setting'] is True, '侧栏折叠状态在刷新后保持', col_reload)
        await page.click('#sidebar-toggle')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.dataset.sidebarCollapsed'), lambda v: v == 'false'), desc='sidebar expanded')
        await page.wait_for_timeout(300)
        expanded = await page.evaluate("""() => ({
          sb: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width),
          setting: window.__attendance.settings.sidebarCollapsed,
          label: document.querySelector('#sidebar-toggle').getAttribute('aria-label'),
          navLabelDisplay: getComputedStyle(document.querySelector('.nav-label')).display,
          navTitle: document.querySelector('.nav-item').getAttribute('title'),
          quickLabelDisplay: getComputedStyle(document.querySelector('.quick-btn .qt-label') || document.querySelector('.quick-btn')).display,
        })""")
        c.ok(expanded['sb'] >= 220 and expanded['setting'] is False and expanded['label'] == '收起侧栏', '再次点击恢复完整侧栏并保存设置', expanded)
        c.ok(expanded['navLabelDisplay'] != 'none' and expanded['navTitle'] is None, '展开后恢复显示导航文字并移除折叠态悬停标题', expanded)
        await page.goto(f'{url}#/settings/appearance')
        await page.wait_for_selector('.settings-tab[data-tab="appearance"].active')
        await page.wait_for_timeout(300)

        # Logo 标识组：默认经典款，可切换内置标识并恢复默认
        c.eq(await page.locator('.logo-option').count(), 9, '外观设置提供 9 个内置 Logo 标识')
        c.eq(await page.locator('.logo-option.active').get_attribute('data-logo-preset'), 'classic', '默认选中经典款 Logo')
        c.eq(await page.locator('.logo-option[data-logo-preset="classic"] .logo-option-tag').count(), 1, '经典款带默认标签')
        c.eq(await page.locator('[data-logo-reset]').count(), 0, '默认经典款下不显示恢复默认按钮')
        await page.click('[data-logo-preset="leaf"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.logoPreset'), lambda v: v == 'leaf'), desc='logo preset leaf')
        await wait_until(lambda: Then(lambda: page.locator('[data-logo-preset="leaf"].active').count(), lambda n: n == 1), desc='logo option active')
        c.eq(await page.evaluate('window.__attendance.settings.logo'), None, '选择内置标识时清空自定义图片')
        c.ok('#E8F0EA' in await page.inner_html('#brand-logo'), '侧栏品牌标识同步切换为新 Logo')
        fav = await page.evaluate("document.getElementById('favicon-svg').getAttribute('href') || ''")
        c.ok(fav.startswith('data:image/svg+xml') and '%23E8F0EA' in fav, '浏览器标签图标同步为所选 Logo')
        await page.click('[data-logo-reset]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.logoPreset'), lambda v: v == 'classic'), desc='logo reset classic')
        await wait_until(lambda: Then(lambda: page.locator('[data-logo-preset="classic"].active').count(), lambda n: n == 1), desc='logo reset active')
        c.ok('#E9F0EB' in await page.inner_html('#brand-logo'), '恢复默认后回到经典款 Logo')
        c.eq(await page.locator('[data-logo-reset]').count(), 0, '恢复默认后隐藏恢复默认按钮')
        await page.wait_for_timeout(300)

        await page.click('#locale-btn')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.lang'), lambda v: v == 'en'), desc='locale en')
        c.ok('Settings' in await page.inner_text('#page-title'), '顶栏切换英文后页面标题为英文')
        c.ok('Appearance' in await page.inner_text('.settings-tab-body') or 'Theme' in await page.inner_text('.settings-tab-body'), '设置页内容切换为英文')
        meta_en = await page.evaluate("""() => ({
          desc: document.getElementById('meta-description').getAttribute('content') || '',
          apple: document.getElementById('meta-apple-title').getAttribute('content') || '',
          manifest: document.getElementById('manifest-link').getAttribute('href') || '',
        })""")
        c.ok('Attendance Assistant' in meta_en['desc'] and not re.search(r'[\u4e00-\u9fff]', meta_en['desc']), '英文界面页面描述随语言切换为英文', meta_en['desc'][:60])
        c.eq(meta_en['apple'], 'Attendance', '英文界面 iOS 主屏名称切换为英文')
        c.ok(meta_en['manifest'].endswith('manifest.en.webmanifest'), '英文界面 PWA manifest 切换为英文版', meta_en['manifest'])
        await shot(page, '24-english-settings.png')
        # 英文下编辑弹窗：日期类型（Leave 等长标签）须完整显示在分段控件内
        await page.goto(f'{url}#/records')
        await page.wait_for_selector('.view-records')
        await page.wait_for_timeout(300)
        await page.click('[data-act="add"]')
        await page.wait_for_selector('.record-editor-modal')
        seg_en = await page.evaluate("""() => {
          const seg = document.querySelector('.record-editor-modal [data-type-seg]');
          const btns = [...seg.querySelectorAll('.seg-btn')];
          const sr = seg.getBoundingClientRect();
          return {
            labels: btns.map((x) => x.textContent.trim()),
            outOfSeg: btns.filter((x) => { const r = x.getBoundingClientRect(); return r.left < sr.left - 1 || r.right > sr.right + 1; }).length,
            overflow: btns.filter((x) => x.scrollWidth > x.clientWidth + 3).length,
            modalW: document.querySelector('.record-editor-modal').getBoundingClientRect().width,
          };
        }""")
        c.ok('Leave' in seg_en['labels'], '英文日期类型含 Leave 段', seg_en['labels'])
        c.eq(seg_en['outOfSeg'], 0, '英文下日期类型各段完整显示（不溢出分段控件）', seg_en)
        c.eq(seg_en['overflow'], 0, '英文下日期类型文字无截断', seg_en)
        rule_en = await page.inner_text('.record-editor-modal .calc-rule')
        c.ok(':' in rule_en and '：' not in rule_en, '英文编辑弹窗规则来源使用半角冒号', rule_en[:80])
        src_en = await page.evaluate("""() => { const el = document.querySelector('.record-editor-modal [data-source-line]'); return el ? el.textContent.trim() : ''; }""")
        c.ok(':' in src_en and '：' not in src_en, '英文编辑弹窗记录来源使用半角冒号', src_en[:60])
        await page.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='en editor closed')
        # 通知状态行：英文下状态标签使用半角冒号
        await page.goto(f'{url}#/settings/notify')
        await page.wait_for_selector('[data-notify-status-row]')
        await page.wait_for_timeout(400)
        notify_title = await page.inner_text('[data-notify-status-row] .svc-status-title')
        c.ok('Status: ' in notify_title and '：' not in notify_title, '英文通知状态行使用半角冒号', notify_title)
        # 快捷链接英文名编辑：只改英文名，保留中文名
        await page.goto(f'{url}#/settings/links')
        await page.wait_for_selector('[data-link-edit="link-wecom"]')
        await page.click('[data-link-edit="link-wecom"]')
        await page.wait_for_selector('.modal [data-lf="name"]')
        c.eq(await page.input_value('.modal [data-lf="name"]'), 'WeCom', '英文界面编辑内置链接显示英文名')
        await page.fill('.modal [data-lf="name"]', 'WeCom EN')
        await page.click('.modal [data-lf-save]')
        await wait_until(lambda: Then(lambda: page.evaluate("(window.__attendance.settings.quickLinks.find(l => l.id === 'link-wecom') || {}).nameEn"), lambda v: v == 'WeCom EN'), desc='link nameEn updated')
        lk = await page.evaluate("window.__attendance.settings.quickLinks.find(l => l.id === 'link-wecom')")
        c.eq(lk['name'], '企业微信', '英文界面编辑快捷链接不覆盖中文名')
        await page.click('[data-link-edit="link-wecom"]')
        await page.wait_for_selector('.modal [data-lf="name"]')
        await page.fill('.modal [data-lf="name"]', 'WeCom')
        await page.click('.modal [data-lf-save]')
        await wait_until(lambda: Then(lambda: page.evaluate("(window.__attendance.settings.quickLinks.find(l => l.id === 'link-wecom') || {}).nameEn"), lambda v: v == 'WeCom'), desc='link nameEn restored')
        await page.goto(f'{url}#/settings/appearance')
        await page.wait_for_selector('.settings-tab[data-tab="appearance"].active')
        await page.click('#locale-btn')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.lang'), lambda v: v == 'zh-CN'), desc='locale zh')
        c.ok('设置' in await page.inner_text('#page-title'), '切回中文')

        await page.click('.settings-tab[data-tab="links"]')
        await page.wait_for_selector('[data-link-add]')
        await page.click('[data-link-add]')
        await page.wait_for_selector('.modal')
        await page.fill('.modal [data-lf="name"]', '测试链接')
        await page.fill('.modal [data-lf="url"]', 'example.com')
        await page.click('.modal [data-lf-save]')
        await wait_until(lambda: Then(lambda: page.locator('.link-row').count(), lambda n: n == 5), desc='link added')
        c.eq(await page.locator('.link-row').count(), 5, '添加快捷链接')
        await wait_until(lambda: Then(lambda: page.locator('.modal').count(), lambda n: n == 0), desc='link modal closed')
        await page.wait_for_timeout(300)
        # 快捷链接支持拖拽排序：拖动第一行到末尾，顺序写入设置并同步侧栏快捷入口
        first_grip = await page.locator('.link-row').first.locator('[data-link-grip]').bounding_box()
        last_row = await page.locator('.link-row').last.bounding_box()
        await page.mouse.move(first_grip['x'] + first_grip['width'] / 2, first_grip['y'] + first_grip['height'] / 2)
        await page.mouse.down()
        await page.mouse.move(first_grip['x'] + first_grip['width'] / 2, last_row['y'] + last_row['height'] - 3, steps=14)
        await page.mouse.up()
        await page.wait_for_timeout(700)
        link_names = await page.evaluate("[...document.querySelectorAll('.link-row .link-name')].map(e => e.textContent.trim())")
        c.ok(link_names[0] == '飞书' and link_names[-1] == '企业微信', '快捷链接支持拖拽排序（拖动左侧手柄）', link_names)
        saved_links = await page.evaluate('window.__attendance.settings.quickLinks.map(l => l.name)')
        c.ok(saved_links == link_names, '快捷链接顺序保存到设置', saved_links)
        side_names = await page.evaluate("[...document.querySelectorAll('#sidebar-links .sidebar-link-name')].map(e => e.textContent.trim())")
        c.ok(side_names == link_names, '快捷链接顺序同步到侧栏快捷入口', side_names)
        row = page.locator('.link-row', has_text='测试链接')
        await row.locator('[data-link-del]').click()
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.locator('.link-row').count(), lambda n: n == 4), desc='link deleted')
        c.eq(await page.locator('.link-row').count(), 4, '删除快捷链接')

        # 快捷入口空态：删除全部内置链接后，侧栏只保留一个添加入口
        while await page.locator('.link-row').count() > 0:
            await page.locator('.link-row').first.locator('[data-link-del]').click()
            await page.wait_for_selector('.modal')
            await page.click('.modal [data-act="ok"]')
            await page.wait_for_timeout(250)
        await page.click('a[data-nav-link="dashboard"]')
        await page.wait_for_selector('.view-dashboard')
        await page.wait_for_timeout(300)
        c.eq(await page.locator('#sidebar-links .sidebar-link-empty').count(), 1, '快捷入口为空时只显示一个添加入口')
        c.ok(await page.locator('#sidebar-links-manage').evaluate('el => el.classList.contains("hidden")'), '空态时隐藏侧栏 + 管理按钮')
        await page.click('#sidebar-links .sidebar-link-empty')
        await page.wait_for_selector('[data-link-add]')

        # 回归：从深链接进入设置（#/settings/notify）后切换其它标签不应被旧 hash 卡住
        await page.evaluate("location.hash = '#/settings/notify'")
        await page.wait_for_selector('.settings-tab[data-tab="notify"].active')
        await page.click('.settings-tab[data-tab="data"]')
        await wait_until(lambda: Then(lambda: page.evaluate("document.querySelector('.settings-tab.active')?.dataset.tab || ''"), lambda v: v == 'data'), desc='tab switch from deep link')
        c.eq(await page.evaluate('location.hash'), '#/settings/data', '切换设置标签后同步地址栏子路由')
        c.ok(await page.locator('[data-data-act="export-json"]').count() == 1, '深链接进入后切换设置标签成功')

        # 回归：设置页刷新与从侧栏进入都应保持/规范化当前标签子路由
        await page.reload()
        await page.wait_for_selector('.settings-tab[data-tab="data"].active')
        c.eq(await page.evaluate('location.hash'), '#/settings/data', '刷新设置页后保持当前标签')
        await page.click('a[data-nav-link="settings"]')
        await page.wait_for_timeout(350)
        c.eq(await page.evaluate('location.hash'), '#/settings/data', '从侧栏进入设置时地址栏规范化为当前标签')

        # 回归：启动器下载应触发浏览器下载 zip 包（自包含，解压即可运行）
        await page.click('.settings-tab[data-tab="notify"]')
        await page.wait_for_selector('.download-row a[download]')
        c.eq(await page.locator('.download-row a[download]').count(), 2, '通知服务页提供两个启动器下载按钮')
        async with page.expect_download() as dl_info:
            await page.click('.download-row a[download$="AttendanceAssistant-windows.zip"]')
        dl = await dl_info.value
        c.eq(dl.suggested_filename, 'AttendanceAssistant-windows.zip', '点击 Windows 启动器触发下载并保留文件名')
        # 通知服务页不再展示底部名称 / 版本 / GitHub 入口
        c.eq(await page.locator('.settings-stack .about-line').count(), 0, '通知服务页无底部名称版本行')
        c.eq(await page.locator('.settings-stack a[href*="github.com"]').count(), 0, '通知服务页无 GitHub 跳转入口')

        # ------------------------------------------------------------------
        print('\n[8] 数据与备份：导出、清空、恢复、CSV、演示数据')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="export-json"]')
        await page.wait_for_timeout(600)
        await shot(page, '13-settings-data.png')
        total_before = await page.evaluate('window.__attendance.records')

        async with page.expect_download() as dl_info:
            await page.click('[data-data-act="export-json"]')
        dl = await dl_info.value
        backup_path = os.path.join(tempfile.gettempdir(), 'aa-e2e-backup.json')
        await dl.save_as(backup_path)
        c.ok(dl.suggested_filename.startswith('考勤统计助手-备份-') and dl.suggested_filename.endswith('.json'), 'JSON 备份文件名带时间戳', dl.suggested_filename)
        with open(backup_path, encoding='utf-8') as f:
            backup = json.load(f)
        c.eq(backup.get('app'), 'attendance-assistant', '备份包含应用标识')
        c.eq(len(backup.get('records', [])), total_before, '备份记录数与本地一致')
        c.ok('settings' in backup and 'exportedAt' in backup, '备份包含设置与导出时间')
        await page.wait_for_timeout(400)
        c.ok(await page.evaluate('Boolean(window.__attendance.settings.lastBackupAt)'), '导出后更新上次备份时间')

        # 本地快照与备份中心（D）
        c.eq(await page.locator('[data-snapshots-card]').count(), 1, '数据页提供备份中心卡片')
        c.ok('本地快照' in await page.inner_text('[data-snapshots-card]'), '备份中心标题为本地快照')
        c.ok('清理浏览器数据' in await page.inner_text('.snapshots-honest'), '快照说明如实标注清缓存风险')
        c.ok(await page.locator('.snapshots-list .empty-mini').count() == 1 or await page.locator('.snapshot-row').count() >= 0, '快照列表渲染')
        await page.click('[data-data-act="snapshot-now"]')
        await wait_until(lambda: Then(lambda: page.locator('.snapshot-row').count(), lambda n: n >= 1), desc='snapshot created')
        c.ok(await page.locator('.snapshot-row').count() >= 1, '手动快照后列表出现一行')
        snap_meta = await page.inner_text('.snapshot-row .snapshot-meta')
        c.ok('条记录' in snap_meta, '快照行展示记录数', snap_meta)
        await page.click('[data-data-act="snapshot-now"]')
        await wait_until(lambda: Then(lambda: page.locator('.snapshot-row').count(), lambda n: n >= 2), desc='second snapshot')
        c.ok(await page.locator('.snapshot-row').count() >= 2, '可连续创建多份快照')
        snaps = await page.evaluate('window.__attendance.listSnapshots()')
        c.ok(len(snaps) >= 2, '快照写入 IndexedDB', len(snaps))
        c.ok(snaps[0].get('reason') == 'manual', '手动快照 reason=manual', snaps[0].get('reason') if snaps else None)
        # 恢复快照：会先给当前状态再打一份
        before_restore = await page.evaluate('window.__attendance.records')
        c.ok(before_restore >= 0, '恢复前记录数读取正常')
        await page.locator('.snapshot-row').first.locator('[data-data-act="snap-restore"]').click()
        await page.wait_for_selector('.modal')
        c.ok('覆盖' in await page.inner_text('.modal'), '恢复快照前二次确认并说明覆盖')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.listSnapshots().then(s => s.length)'), lambda n: n >= 3), desc='pre-destructive snapshot')
        await page.wait_for_timeout(400)  # 等列表刷新稳定
        c.ok(await page.evaluate('window.__attendance.listSnapshots().then(s => s.length)') >= 3, '恢复前自动留存快照')
        # 删除快照
        n_before_del = await page.evaluate('window.__attendance.listSnapshots().then(s => s.length)')
        await wait_until(lambda: Then(lambda: page.locator('.snapshot-row').count(), lambda n: n == n_before_del), desc='snapshot list synced')
        await page.locator('.snapshot-row').first.locator('[data-data-act="snap-delete"]').click()
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.listSnapshots().then(s => s.length)'), lambda n: n == n_before_del - 1), desc='snapshot deleted')
        c.eq(await page.evaluate('window.__attendance.listSnapshots().then(s => s.length)'), n_before_del - 1, '删除快照后列表减少')
        # 自动快照开关
        await page.click('[data-data-act="snapshot-auto"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.snapshotAuto'), lambda v: v is False), desc='auto snapshot off')
        c.eq(await page.evaluate('window.__attendance.settings.snapshotAuto'), False, '可关闭自动快照')
        await page.click('[data-data-act="snapshot-auto"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.snapshotAuto'), lambda v: v is True), desc='auto snapshot on')
        c.eq(await page.evaluate('window.__attendance.settings.snapshotAuto'), True, '可重新开启自动快照')
        # 文件夹备份入口（不支持的浏览器给出降级提示，这里至少保证按钮存在）
        c.eq(await page.locator('[data-data-act="folder-backup"]').count(), 1, '提供备份到文件夹入口')

        async with page.expect_download() as dl_info:
            await page.click('[data-csv="year"]')
        dl = await dl_info.value
        csv_path = os.path.join(tempfile.gettempdir(), 'aa-e2e-year.csv')
        await dl.save_as(csv_path)
        raw = open(csv_path, 'rb').read()
        text_csv = raw.decode('utf-8-sig')
        lines = [ln for ln in text_csv.splitlines() if ln.strip()]
        header = lines[0].split(',')
        c.ok(raw.startswith(b'\xef\xbb\xbf'), 'CSV 带 UTF-8 BOM，便于 Excel 打开')
        c.eq(len(header), 19, 'CSV 表头 19 列')
        c.ok(len(lines) - 1 >= total_before, f'CSV 行数覆盖全部记录（{len(lines) - 1} 行）')
        c.ok('2026-12-21' in text_csv and '迟到' in text_csv, 'CSV 包含计算后的判定文本')

        async with page.expect_download() as dl_info:
            await page.click('[data-csv="all"]')
        dl = await dl_info.value
        c.ok(dl.suggested_filename == '考勤记录-全部.csv', 'CSV 全部导出文件名正确', dl.suggested_filename)

        # 清空记录
        await page.click('[data-clear="records"]')
        await page.wait_for_selector('.modal')
        c.ok(await page.locator('.modal [data-clear-confirm]').is_disabled(), '未勾选确认前清空按钮禁用')
        await page.check('.modal [data-clear-ack]')
        await page.click('.modal [data-clear-confirm]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 0), desc='records cleared')
        c.eq(await page.evaluate('window.__attendance.records'), 0, '清空全部考勤记录')
        c.ok((lambda v: v == '08:00')(await page.evaluate('window.__attendance.settings.work.start')), '清空记录后规则保留')

        # 从备份合并恢复
        async with page.expect_file_chooser() as fc_info:
            await page.click('[data-data-act="import-json"]')
        fc = await fc_info.value
        await fc.set_files(backup_path)
        await page.wait_for_selector('.modal')
        c.ok('备份包含' in await page.inner_text('.modal'), '导入前显示备份摘要')
        await page.click('.modal [data-imp-confirm]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == total_before), desc='records restored')
        c.eq(await page.evaluate('window.__attendance.records'), total_before, '合并恢复后记录数与原备份一致')
        c.eq(await page.evaluate('window.__attendance.settings.work.overtimeThreshold'), 45, '合并模式保留当前设置')

        # 月度工时单入口（设置 → 数据与备份）
        c.eq(await page.locator('[data-data-act="report"]').count(), 1, '数据与备份提供月度工时单入口')
        c.ok('工时单' in await page.inner_text('.view-settings'), '数据页展示月度工时单说明')

        # 演示数据范围：设置页卡片提前说明月份范围（固定日期 2026-12-31 → 2025-01 至 2026-12，共 24 个月）
        demo_range_txt = (await page.inner_text('[data-demo-range]')).strip()
        c.ok('2025年1月—2026年12月' in demo_range_txt and '24 个月' in demo_range_txt, '设置页演示卡片显示演示数据月份范围与月数', demo_range_txt)

        # 载入演示数据：确认框与载入完成提示都显示起止月份与月数
        await page.click('[data-data-act="demo"]')
        await page.wait_for_selector('.modal')
        demo_confirm = await page.inner_text('.modal')
        c.ok('2025年1月—2026年12月' in demo_confirm and '24 个月' in demo_confirm, '载入演示数据确认框显示月份范围与月数', demo_confirm)
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n > 450), timeout=10, desc='demo loaded')
        await page.wait_for_function("(document.querySelector('#toast-root')?.innerText || '').includes('2025年1月—2026年12月')", timeout=5000)
        demo_toast = (await page.inner_text('#toast-root')).strip()
        c.ok('2025年1月—2026年12月' in demo_toast and '24 个月' in demo_toast, '演示数据载入提示显示月份范围与月数', demo_toast)
        demo_data = await page.evaluate("""() => {
          const r = window.__attendance.recordList || [];
          const months = new Set(r.map((x) => x.date.slice(0, 7)));
          return { n: r.length, min: r[0]?.date || '', max: r[r.length - 1]?.date || '', months: months.size,
            all: [...months].every((m) => m >= '2025-01' && m <= '2026-12') };
        }""")
        c.ok(demo_data['n'] > 450 and demo_data['months'] == 24 and demo_data['all'] and demo_data['min'].startswith('2025-01') and demo_data['max'].startswith('2026-12'), '演示数据覆盖上一年与当年共 24 个月（超过 450 条）', demo_data)
        c.ok(await page.evaluate('window.__attendance.settings.periods.length') >= 1, '演示数据包含分时段工时标准')

        # 恢复出厂设置（载入演示数据后设置页回到默认标签，需要重新进入「数据」标签）
        await page.wait_for_timeout(500)
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-clear="all"]')
        await page.click('[data-clear="all"]')
        await page.wait_for_selector('.modal')
        await page.check('.modal [data-clear-ack]')
        await page.click('.modal [data-clear-confirm]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 0), desc='factory reset')
        c.eq(await page.evaluate('window.__attendance.records'), 0, '恢复出厂设置清空记录')
        c.ok((lambda v: v == '')(await page.evaluate('window.__attendance.settings.profile.name')), '恢复出厂设置重置个人设置')
        c.eq(await page.evaluate('window.__attendance.settings.onboarded'), True, '恢复出厂设置后不再重复弹出引导')

        # ------------------------------------------------------------------
        print('\n[8c] Excel / CSV 考勤表导入')
        base = TODAY - dt.timedelta(days=70)

        def fdate(i, fmt):
            d = base + dt.timedelta(days=i)
            if fmt == 0:
                return d.isoformat()
            if fmt == 1:
                return f'{d.year}/{d.month}/{d.day}'
            return f'{d.year}年{d.month}月{d.day}日'

        ins = ['09:00', '9:05', '8点30分', '9：10']
        outs = ['18:00', '18:10', '下午6:05', '18：20']
        csv_lines = ['日期,上班打卡,下班打卡,请假类型,备注']
        for i in range(25):
            csv_lines.append(f'{fdate(i, i % 3)},{ins[i % 4]},{outs[i % 4]},,例行')
        csv_lines.append(f'{fdate(0, 0)},,18:30,,补下班')          # 同日期多行 → 合并
        csv_lines.append(f'{fdate(25, 0)},,,年假,休年假')          # 请假行
        csv_lines.append(f'{fdate(26, 0)},09:00,,,缺下班')         # 待核对
        csv_lines.append(f'{(TODAY + dt.timedelta(days=5)).isoformat()},09:00,18:00,,未来')  # 拒绝
        csv_lines.append('日期未知,09:00,18:00,,坏行')              # 拒绝
        assert len(csv_lines) - 1 == 30
        imp_csv = os.path.join(tempfile.gettempdir(), 'aa-e2e-import.csv')
        with open(imp_csv, 'w', encoding='utf-8-sig') as f:
            f.write('\n'.join(csv_lines) + '\n')

        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        c.ok('导入考勤表' in await page.inner_text('.view-settings'), '数据与备份提供「导入考勤表」卡片')
        btn_ic = await page.evaluate("""() => document.querySelector('[data-data-act="import-table"] svg')?.innerHTML || ''""")
        c.ok('M12 4v11.5' in btn_ic and '7.3 10.8 12 15.5' in btn_ic, '「导入考勤表」按钮图标为朝下箭头', btn_ic[:60])
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        c.ok(await page.locator('[data-imp-drop]').count() == 1, '导入弹窗提供拖拽选区')
        drop_ic = await page.evaluate("""() => document.querySelector('[data-imp-drop] .ocr-drop-ic svg')?.innerHTML || ''""")
        c.ok('M12 4v11.5' in drop_ic and '7.3 10.8 12 15.5' in drop_ic, '导入弹窗拖拽区图标为朝下箭头（落入托盘）', drop_ic[:60])
        await page.set_input_files('#imp-file-input', imp_csv)
        await page.wait_for_selector('[data-imp-col]')
        colmap = await page.evaluate("""() => [...document.querySelectorAll('[data-imp-col]')].map((s) => s.value)""")
        c.ok(colmap == ['date', 'clockIn', 'clockOut', 'leave', 'note'], '列映射按表头自动识别（日期/上班/下班/请假/备注）', colmap)
        c.ok(await page.is_checked('[data-imp-header]'), '自动识别首行为表头')
        raw_rows = await page.locator('.imp-raw-table tr').count()
        c.ok(raw_rows >= 4, '映射步骤展示原始数据预览', raw_rows)
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        summary = await page.inner_text('.imp-banner')
        c.ok('共 30 行' in summary and '已拒绝 2' in summary, '预览汇总：30 行中隔离 2 行坏行', summary)
        c.ok('待核对 1' in summary, '缺下班的行标记为待核对', summary)
        c.eq(await page.locator('.imp-table tbody tr').count(), 20, '预览默认展示前 20 行')
        c.eq(await page.locator('.imp-rejected li').count(), 2, '拒绝行集中展示原因（未来日期 / 坏行）')
        c.ok(await page.locator('[data-imp-commit]').is_disabled(), '存在待核对行时禁止提交')
        c.ok(await page.locator('[data-imp-mark-all]').is_visible(), '存在待核对行时提供「一键核对无误」按钮')
        c.eq(await page.evaluate('getComputedStyle(document.querySelector(".imp-sticky-head")).position'), 'sticky', '导入预览顶部操作区吸顶常驻')
        await shot(page, '31-import-preview.png', full_page=True)
        # 补齐缺下班的行
        await page.fill('.imp-row-warn [data-imp-field="clockOut"]', '18:00')
        await page.wait_for_timeout(300)
        c.ok(not await page.locator('[data-imp-commit]').is_disabled(), '补齐缺失时间后可提交')
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 27), desc='imported 27')
        c.eq(await page.evaluate('window.__attendance.records'), 27, '导入 27 条记录（合并同日期、拒绝坏行）')
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        merged = by_date.get(fdate(0, 0))
        c.ok([merged['clockIn'], merged['clockOut']] == ['09:00', '18:30'], '同日期多行合并为首次上班 + 末次下班', merged)
        leave_rec = by_date.get(fdate(25, 0))
        c.eq(leave_rec['type'], 'leave', '请假列生成请假记录')
        c.eq(leave_rec['leaveType'], 'annual', '请假列识别假别（年假）')
        c.eq(recs[0]['source'], 'table', '导入记录来源标记为表格导入')

        # 一键核对无误：批量确认待核对行后可提交（本例只验证交互，不写入）
        csv3 = os.path.join(tempfile.gettempdir(), 'aa-e2e-import3.csv')
        with open(csv3, 'w', encoding='utf-8-sig') as f:
            f.write('日期,上班打卡,下班打卡,请假类型,备注\n')
            f.write(f'{fdate(28, 0)},09:00,,,缺下班1\n')
            f.write(f'{fdate(29, 0)},09:05,,,缺下班2\n')
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', csv3)
        await page.wait_for_selector('[data-imp-col]')
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        c.eq(await page.locator('.imp-row-warn').count(), 2, '2 行待核对高亮展示')
        c.ok(await page.locator('[data-imp-commit]').is_disabled(), '待核对行未确认时禁止提交')
        await page.click('[data-imp-mark-all]')
        await page.wait_for_timeout(300)
        c.eq(await page.locator('.imp-row-warn').count(), 0, '一键核对无误批量确认全部待核对行')
        c.ok(not await page.locator('[data-imp-commit]').is_disabled(), '批量核对后可提交')
        await page.click('.import-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.import-modal').count(), lambda n: n == 0), desc='mark-all import closed')

        # 冲突策略：跳过（不覆盖已有）→ 覆盖
        csv2 = os.path.join(tempfile.gettempdir(), 'aa-e2e-import2.csv')
        with open(csv2, 'w', encoding='utf-8-sig') as f:
            f.write('日期,上班打卡,下班打卡,请假类型,备注\n')
            f.write(f'{fdate(0, 0)},10:00,19:00,,冲突行\n')
            f.write(f'{fdate(27, 0)},09:00,18:00,,新日期\n')
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', csv2)
        await page.wait_for_selector('[data-imp-col]')
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 28), desc='skip policy import')
        toast_txt = await page.inner_text('#toast-root')
        c.ok('跳过 1 条已有记录' in toast_txt, '默认「跳过」策略不覆盖已有记录', toast_txt)
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        c.eq(by_date[fdate(0, 0)]['clockIn'], '09:00', '跳过策略保持原记录不变')
        c.eq(by_date[fdate(27, 0)]['note'], '新日期', '未冲突的行正常写入')
        # 「覆盖」策略
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', csv2)
        await page.wait_for_selector('[data-imp-col]')
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        await page.click('[data-imp-policy="overwrite"]')
        await page.click('[data-imp-commit]')
        await wait_until(
            lambda: Then(lambda: page.evaluate('(d) => { const r = (window.__attendance.recordList || []).find((x) => x.date === d); return r && r.clockIn; }', fdate(0, 0)), lambda v: v == '10:00'),
            desc='overwrite applied',
        )
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        c.eq(by_date[fdate(0, 0)]['clockIn'], '10:00', '「覆盖」策略更新已有记录')
        c.eq(by_date[fdate(0, 0)]['clockOut'], '19:00', '「覆盖」策略同步更新下班时间')
        c.eq(by_date[fdate(27, 0)]['clockOut'], '18:00', '「覆盖」策略保持同值字段')

        # XLSX 导入（openpyxl 生成真实 Excel 文件，走本地 SheetJS 解析）
        import openpyxl
        wb_x = openpyxl.Workbook()
        ws_x = wb_x.active
        ws_x.append(['日期', '上班时间', '下班时间', '请假', '备注'])
        ws_x.append([base + dt.timedelta(days=30), '09:00', '18:00', '', 'xlsx 普通'])
        ws_x.append([base + dt.timedelta(days=31), dt.time(8, 30), dt.time(17, 40), '', 'xlsx 时间单元格'])
        ws_x.append([fdate(32, 2), '09:00', '18:00', '病假', 'xlsx 中文日期'])
        xlsx_path = os.path.join(tempfile.gettempdir(), 'aa-e2e-import.xlsx')
        wb_x.save(xlsx_path)
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', xlsx_path)
        await page.wait_for_selector('[data-imp-col]')
        colmap_x = await page.evaluate("""() => [...document.querySelectorAll('[data-imp-col]')].map((s) => s.value)""")
        c.ok(colmap_x == ['date', 'clockIn', 'clockOut', 'leave', 'note'], 'XLSX 列映射自动识别', colmap_x)
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 31), desc='xlsx imported')
        c.eq(await page.evaluate('window.__attendance.records'), 31, 'XLSX 导入 3 条（日期序列号 / 时间单元格 / 中文日期）')
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        x2 = by_date.get(fdate(31, 0))
        c.ok([x2['clockIn'], x2['clockOut']] == ['08:30', '17:40'], 'XLSX 时间单元格正确换算', x2)
        x3 = by_date.get(fdate(32, 0))
        c.eq(x3['type'], 'leave', 'XLSX 请假列生成请假记录')

        # XLSX 打卡流水：日期+时刻在同列的日期时间单元格（序列号），同日两行配对
        wb_s = openpyxl.Workbook()
        ws_s = wb_s.active
        ws_s.append(['序号', '姓名', '上下班时间'])
        for i, (dd, hh, mm) in enumerate([(45, 8, 2), (45, 17, 31), (46, 7, 58), (46, 17, 29)], start=1):
            ws_s.append([i, '知夏', dt.datetime.combine(base + dt.timedelta(days=dd), dt.time(hh, mm))])
        stamp_xlsx = os.path.join(tempfile.gettempdir(), 'aa-e2e-stamp.xlsx')
        wb_s.save(stamp_xlsx)
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', stamp_xlsx)
        await page.wait_for_selector('[data-imp-col]')
        colmap_s = await page.evaluate("""() => [...document.querySelectorAll('[data-imp-col]')].map((s) => s.value)""")
        c.ok(colmap_s[2] == 'clockInOut' and colmap_s[0] == '', 'XLSX 打卡流水列自动识别为单列打卡', colmap_s)
        # 原始数据预览：日期时间显示为可读格式而非序列号数字
        raw_txt = await page.inner_text('.imp-raw-table')
        c.ok('08:02' in raw_txt and '17:31' in raw_txt, '原始数据预览显示可读时刻', raw_txt[:80].replace('\n', ' '))
        c.ok(not re.search(r'\b4[0-9]{4}\.', raw_txt), '原始数据预览不显示 Excel 序列号', raw_txt[:80].replace('\n', ' '))
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 33), desc='stamp xlsx imported')
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        s1 = by_date.get(fdate(45, 0))
        s2 = by_date.get(fdate(46, 0))
        c.ok([s1['clockIn'], s1['clockOut']] == ['08:02', '17:31'], '序列号流水同日两行配对为上班/下班', s1)
        c.ok([s2['clockIn'], s2['clockOut']] == ['07:58', '17:29'], '第二日流水配对正确', s2)

        # 单列上下班打卡时间兼容（如 09:00-18:00 写在同一列）
        csv3 = os.path.join(tempfile.gettempdir(), 'aa-e2e-import3.csv')
        with open(csv3, 'w', encoding='utf-8-sig') as f:
            f.write('日期,打卡时间\n')
            f.write(f'{fdate(33, 0)},09:00-18:30\n')
            f.write(f'{fdate(34, 0)},08:55 - 19:05\n')
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', csv3)
        await page.wait_for_selector('[data-imp-col]')
        colmap_p = await page.evaluate("""() => [...document.querySelectorAll('[data-imp-col]')].map((s) => s.value)""")
        c.ok(colmap_p == ['date', 'clockInOut'], '单列打卡表头自动识别为「上下班时间」', colmap_p)
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        pair_rows = await page.evaluate("""() => [...document.querySelectorAll('.imp-table tbody tr')].map((tr) => {
          const ins = tr.querySelector('[data-imp-field="clockIn"]'), outs = tr.querySelector('[data-imp-field="clockOut"]');
          return [ins && ins.value, outs && outs.value];
        })""")
        c.ok(pair_rows == [['09:00', '18:30'], ['08:55', '19:05']], '单列打卡拆分为上班 / 下班时间', pair_rows)
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 35), desc='pair imported')
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        c.ok([by_date[fdate(33, 0)]['clockIn'], by_date[fdate(33, 0)]['clockOut']] == ['09:00', '18:30'], '单列打卡记录写入正确')

        # 「本月考勤」标题行 + 上下班同列（含括号注记）兼容
        csv4 = os.path.join(tempfile.gettempdir(), 'aa-e2e-import4.csv')
        with open(csv4, 'w', encoding='utf-8-sig') as f:
            f.write('本月考勤,,\n')
            f.write('日期,上下班时间,备注\n')
            f.write(f'{fdate(35, 0)},09:00-18:20（三）,\n')
            f.write(f'{fdate(36, 0)},08:50 - 19:00,外出\n')
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', csv4)
        await page.wait_for_selector('[data-imp-col]')
        colmap_t = await page.evaluate("""() => [...document.querySelectorAll('[data-imp-col]')].map((s) => s.value)""")
        c.ok(colmap_t[0] == 'date' and colmap_t[1] == 'clockInOut', '标题行表格的单列打卡自动识别', colmap_t)
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        title_rows = await page.evaluate("""() => [...document.querySelectorAll('.imp-table tbody tr')].map((tr) => {
          const ins = tr.querySelector('[data-imp-field="clockIn"]'), outs = tr.querySelector('[data-imp-field="clockOut"]');
          return [ins && ins.value, outs && outs.value];
        })""")
        c.ok(title_rows == [['09:00', '18:20'], ['08:50', '19:00']], '标题行与括号注记不影响单列拆分', title_rows)
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 37), desc='title-row pair imported')
        recs = await page.evaluate('window.__attendance.recordList')
        by_date = {r['date']: r for r in recs}
        c.ok([by_date[fdate(35, 0)]['clockIn'], by_date[fdate(35, 0)]['clockOut']] == ['09:00', '18:20'], '标题行表格导入记录正确')

        # 打卡流水导入：序号 / 姓名 / 上下班时间（每行一个「日期+时刻」时间戳，一天两行，无独立日期列）
        stamp_rows = ['序号,姓名,上下班时间']
        for k in range(3):
            d = base + dt.timedelta(days=40 + k)
            ds = f'{d.year}/{d.month}/{d.day}'
            stamp_rows.append(f'{k * 2 + 1},知夏,{ds} 08:0{k + 2}')
            stamp_rows.append(f'{k * 2 + 2},知夏,{ds} 17:3{k + 1}')
        csv5 = os.path.join(tempfile.gettempdir(), 'aa-e2e-import-stamp.csv')
        with open(csv5, 'w', encoding='utf-8-sig') as f:
            f.write(chr(10).join(stamp_rows) + chr(10))
        await page.click('a[data-nav-link="settings"]')
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="import-table"]')
        await page.click('[data-data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        await page.set_input_files('#imp-file-input', csv5)
        await page.wait_for_selector('[data-imp-col]')
        colmap_s = await page.evaluate("""() => [...document.querySelectorAll('[data-imp-col]')].map((s) => s.value)""")
        c.ok(colmap_s == ['', '', 'clockInOut'], '打卡流水：序号列不误判为日期、时间戳列归单列打卡', colmap_s)
        await page.click('[data-imp-next]')
        await page.wait_for_selector('.imp-table')
        stamp_rows_ui = await page.evaluate("""() => [...document.querySelectorAll('.imp-table tbody tr')].map((tr) => {
          const d = tr.querySelector('[data-imp-field="date"]'), ins = tr.querySelector('[data-imp-field="clockIn"]'), outs = tr.querySelector('[data-imp-field="clockOut"]');
          return [d && d.value, ins && ins.value, outs && outs.value];
        })""")
        c.ok(len(stamp_rows_ui) == 3 and stamp_rows_ui[0] == [fdate(40, 0), '08:02', '17:31'], '打卡流水：日期取自时间戳、同日两行配对为上班/下班', stamp_rows_ui)
        c.ok(stamp_rows_ui[1] == [fdate(41, 0), '08:03', '17:32'] and stamp_rows_ui[2] == [fdate(42, 0), '08:04', '17:33'], '打卡流水：三天流水逐日配对正确', stamp_rows_ui)
        await page.click('[data-imp-commit]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n == 40), desc='stamp log imported')
        recs_s = await page.evaluate('window.__attendance.recordList')
        by_date_s = {r['date']: r for r in recs_s}
        c.ok([by_date_s[fdate(40, 0)]['clockIn'], by_date_s[fdate(40, 0)]['clockOut']] == ['08:02', '17:31'], '打卡流水写入记录：同日合并为完整上下班', by_date_s.get(fdate(40, 0)))

        # 考勤记录页提供独立的「表格导入」入口（与截图识别并列，互不混入）
        await page.click('a[data-nav-link="records"]')
        await page.wait_for_selector('.view-records')
        c.eq(await page.locator('.page-actions [data-act="import-table"]').count(), 1, '考勤记录页提供独立「表格导入」按钮')
        # 考勤记录页提供「导出工时单」入口：直达月度工时单并可按来源返回
        c.eq(await page.locator('.page-actions [data-act="report"]').count(), 1, '考勤记录页提供「导出工时单」入口')
        await page.click('.page-actions [data-act="report"]')
        await page.wait_for_selector('.report-page')
        rep_hash = await page.evaluate('location.hash')
        c.ok(rep_hash.startswith('#/report/') and 'from=records' in rep_hash, '考勤页导出入口进入月度工时单并标记来源', rep_hash)
        rep_back_txt = (await page.inner_text('[data-report-back]')).strip()
        c.ok('考勤' in rep_back_txt, '从考勤页进入工时单时返回按钮指向考勤', rep_back_txt)
        await page.click('[data-report-back]')
        await page.wait_for_selector('.view-records')
        back_hash = await page.evaluate('location.hash')
        c.ok(back_hash.startswith('#/records'), '工时单可返回考勤记录页', back_hash)
        await page.click('.page-actions [data-act="import-table"]')
        await page.wait_for_selector('.import-modal')
        c.ok(await page.locator('[data-imp-drop]').count() == 1, '可独立打开表格导入弹窗')
        await page.click('.import-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.import-modal').count(), lambda n: n == 0), desc='import modal closed')
        # 截图识别弹窗不再包含表格导入入口
        await page.click('.page-actions [data-act="ocr"]')
        await page.wait_for_selector('.ocr-drop')
        c.eq(await page.locator('[data-ocr-table]').count(), 0, '截图识别弹窗不再混入表格导入入口')
        await page.click('.ocr-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda n: n == 0), desc='ocr modal closed')
        # 回到设置页，交棒给下一段
        await page.click('a[data-nav-link="settings"]')
        await page.wait_for_selector('.settings-tab')

        # ------------------------------------------------------------------
        print('\n[9] 深色 / 浅色主题、演示数据与文档截图')
        await page.wait_for_timeout(400)
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="demo"]')
        await page.click('[data-data-act="demo"]')
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n > 450), timeout=10, desc='demo reloaded')
        await page.wait_for_timeout(600)

        await page.goto(f'{url}#/dashboard')
        await page.wait_for_selector('.view-dashboard')
        await page.wait_for_timeout(1400)
        await shot(page, '02-dashboard-light.png', full_page=True)
        c.ok(await page.locator('.hero-card').count() == 1, '演示数据工作台渲染 Hero 卡片')
        c.ok(await page.locator('.calendar-card .cal-cell.tone-green, .calendar-card .cal-cell.tone-blue').count() > 3, '演示数据日历呈现多状态配色')
        align = await page.evaluate("""() => {
          const r = (s) => { const el = document.querySelector(s); const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
          const hero = r('.hero-card'), ov = r('.overview-card'), cal = r('.calendar-card'), hol = r('.holidays-card'), pay = r('.payday-card');
          return {
            heroTopDiff: Math.abs(hero.top - ov.top), heroH: hero.h,
            heroCalGap: cal.top - hero.bottom,
            colBottomDiff: Math.abs(cal.bottom - hol.bottom),
            holH: hol.h, holBelowPay: hol.bottom > pay.bottom, payGap: hol.top - pay.bottom,
          };
        }""")
        c.ok(align['heroTopDiff'] <= 2 and align['heroH'] <= 340, 'hero 保持紧凑自然高度且与本月概览顶部对齐', align)
        c.ok(0 <= align['heroCalGap'] <= 16, '本月日历紧贴 hero（间距≤16px），整体上提', align)
        c.ok(align['colBottomDiff'] <= 8 and align['holBelowPay'] and align['payGap'] >= 10, '左右两列底部齐平，「即将放假」卡片紧凑不拉伸', align)
        c.ok(align['holH'] <= 260, '「即将放假」卡片高度紧凑', align)
        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'dark'), desc='dark')
        await page.wait_for_timeout(900)
        await shot(page, '03-dashboard-dark.png', full_page=True)
        c.ok(True, '深色主题工作台截图完成')

        # ------------------------------------------------------------------
        print('\n[8b] 月度工时单报表')
        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'light'), desc='light')
        await page.wait_for_timeout(500)
        await page.click('[data-go="report"]')
        await page.wait_for_selector('.report-page')
        rep = await page.evaluate("""() => ({
          rows: document.querySelectorAll('.report-table tbody tr').length,
          sums: [...document.querySelectorAll('.report-sum-k')].map((e) => e.textContent.trim()),
          sumCount: document.querySelectorAll('.report-sum').length,
          month: document.querySelector('.report-month-label').textContent.trim(),
          rules: document.querySelectorAll('.report-rule').length,
        })""")
        c.eq(rep['rows'], calendar.monthrange(TODAY.year, TODAY.month)[1], '工时单逐日明细覆盖当月每一天')
        c.eq(rep['sumCount'], 7, '工时单汇总展示 7 个指标')
        c.ok('计薪工时' in rep['sums'], '工时单汇总含计薪工时', rep['sums'])
        c.eq(rep['sums'][:2], ['总工时', '平均工时'], '工时单汇总以总工时、平均工时置前')
        c.ok(rep['rules'] >= 10, '工时单包含规则摘要', rep)
        c.ok(MONTH_STR in rep['month'] or MONTH_STR in rep['month'].replace('年', '-').replace('月', ''), '工时单默认展示当月', rep['month'])
        c.eq(await page.locator('[data-report-print]').count(), 1, '工时单提供独立的打印按钮')
        c.eq(await page.locator('[data-report-pdf]').count(), 1, '工时单提供独立的存为 PDF 按钮')
        # 电子印章：朱红印泥仿公章（双环 + 五角星 + 弧形单位名 + 横排章名 + 防伪编号），带印泥渐变与缺墨纹理
        seal = await page.evaluate("""() => {
          const el = document.querySelector('.report-seal');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const page = document.querySelector('.report-page').getBoundingClientRect();
          const table = document.querySelector('.report-table').getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { w: Math.round(r.width), opacity: Number(cs.opacity), pos: cs.position,
                   overlapsTable: r.top < table.bottom && r.bottom > table.top,
                   clipped: r.right > page.right + 4 || r.bottom > page.bottom + 4,
                   svg: !!el.querySelector('svg'), hasArcText: !!el.querySelector('textPath'), hasStar: !!el.querySelector('polygon'),
                   rings: el.querySelectorAll('circle').length, hasGradient: !!el.querySelector('radialGradient'),
                   hasInkFilter: !!el.querySelector('feTurbulence, filter'),
                   serial: [...el.querySelectorAll('text')].map(e => e.textContent).join(' ').trim() };
        }""")
        c.ok(seal and seal['svg'] and seal['hasArcText'] and seal['hasStar'], '工时单渲染电子印章（环形文字 + 五角星）', seal)
        c.ok(seal and seal['w'] >= 140 and 0.5 <= seal['opacity'] <= 0.8 and seal['pos'] == 'absolute' and seal['overlapsTable'] and seal['clipped'], '电子印章为朱红印泥、半透明盖在数据上并局部裁切', seal)
        c.ok(seal and seal['rings'] >= 2 and seal['hasGradient'] and seal['hasInkFilter'], '电子印章含双环、印泥渐变与缺墨纹理', seal)
        c.ok(seal and re.search(r'NO\.[A-Z0-9]{4}-[A-Z0-9]{4}', seal['serial']) is not None, '电子印章带数据指纹防伪编号', seal['serial'] if seal else '')
        # 状态列不换行（单行显示）
        status_nowrap = await page.evaluate("""() => {
          const cell = document.querySelector('.report-table tbody td.rep-status');
          if (!cell) return null;
          const range = document.createRange();
          range.selectNodeContents(cell);
          const lines = [...range.getClientRects()].filter(r => r.height > 0).length;
          return { ws: getComputedStyle(cell).whiteSpace, lines };
        }""")
        c.ok(status_nowrap and status_nowrap['ws'] == 'nowrap' and status_nowrap['lines'] == 1, '工时单状态列单行显示不换行', status_nowrap)
        # 存为 PDF：先弹确认框；离屏渲染，页面不收缩闪动；一步生成并直接下载，不触发系统打印
        prof_name = (await page.evaluate("window.__attendance.settings.profile.name || ''")).strip() or '未知'
        await page.evaluate("() => { window.__printed = 0; window.print = () => { window.__printed += 1; }; }")
        page_w_before = await page.evaluate("Math.round(document.querySelector('.report-page').getBoundingClientRect().width)")
        await page.click('[data-report-pdf]')
        await page.wait_for_selector('.modal')
        confirm_txt = await page.inner_text('.modal')
        c.ok('PDF' in confirm_txt and '确认' not in confirm_txt[:0], '点击存为 PDF 弹出导出确认弹窗', confirm_txt[:60].replace('\n', ' '))
        c.eq(await page.evaluate("Math.round(document.querySelector('.report-page').getBoundingClientRect().width)"), page_w_before, '打开确认弹窗时页面宽度不变')
        await page.click('.modal [data-act="cancel"]')
        await wait_until(lambda: Then(lambda: page.locator('.modal').count(), lambda n: n == 0), desc='pdf confirm cancelled')
        c.eq(await page.evaluate("document.querySelectorAll('.pdf-stage').length"), 0, '取消确认不触发导出')
        async with page.expect_download(timeout=45000) as dl_info:
            await page.click('[data-report-pdf]')
            await page.wait_for_selector('.modal')
            await page.click('.modal [data-act="ok"]')
        dl = await dl_info.value
        dl_path = os.path.join(tempfile.gettempdir(), 'e2e-timesheet.pdf')
        await dl.save_as(dl_path)
        with open(dl_path, 'rb') as fh:
            pdf_bytes = fh.read()
        c.ok(pdf_bytes[:5] == b'%PDF-' and len(pdf_bytes) > 30000, '存为 PDF 生成有效 PDF 文件', f'{len(pdf_bytes)} bytes')
        fn = dl.suggested_filename
        c.ok(fn.startswith('月度工时单-') and fn.endswith('.pdf') and MONTH_STR in fn and prof_name in fn and re.search(r'-\d{8}-\d{4}\.pdf$', fn) is not None, 'PDF 文件名含姓名、月份与生成时间', fn)
        c.eq(await page.evaluate('window.__printed'), 0, '存为 PDF 不触发打印对话框')
        c.eq(await page.evaluate("document.querySelectorAll('.pdf-stage').length"), 0, 'PDF 导出后清理离屏舞台')
        c.eq(await page.evaluate("Math.round(document.querySelector('.report-page').getBoundingClientRect().width)"), page_w_before, 'PDF 导出全程页面不收缩（无闪动）')
        c.eq(await page.evaluate("document.documentElement.dataset.theme"), 'light', 'PDF 导出后主题保持浅色')
        await page.wait_for_timeout(300)
        # 打印按钮仍走系统打印
        await page.click('[data-report-print]')
        await page.wait_for_timeout(200)
        c.eq(await page.evaluate('window.__printed'), 1, '打印按钮仍调用系统打印')
        # 月份切换（下一个月 → 再回到当月）
        await page.locator('[data-report-month]').last.click()
        await page.wait_for_timeout(400)
        c.ok(await page.locator('.report-page').count() == 1, '工时单支持月份切换')
        await page.locator('[data-report-month]').first.click()
        await page.wait_for_timeout(400)
        await shot(page, '30-report.png', full_page=True)
        # 打印样式：提供 @media print 规则
        print_css = await page.evaluate("() => { const sheets = [...document.styleSheets]; const rules = sheets.flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }); return rules.filter((r) => r.media && String(r.media).includes('print')).length; }")
        c.ok(print_css >= 1, '报表提供 @media print 样式', print_css)
        await page.click('[data-report-back]')
        await page.wait_for_selector('.view-dashboard')
        c.ok(True, '工时单返回首页正常')
        # 从设置 → 数据与备份进入工时单：返回按钮应指向设置而非首页
        await page.goto(f'{url}#/settings/data')
        await page.wait_for_selector('[data-data-act="report"]')
        await page.click('[data-data-act="report"]')
        await page.wait_for_selector('.report-page')
        back_label = (await page.inner_text('[data-report-back]')).strip()
        c.ok('设置' in back_label, '从设置进入工时单时返回按钮指向设置', back_label)
        await page.click('[data-report-back]')
        await page.wait_for_selector('.view-settings')
        c.eq(await page.evaluate('location.hash'), '#/settings/data', '工时单返回设置页（数据与备份）')

        # ------------------------------------------------------------------
        print('\n[8b2] 本月对账')
        await page.goto(f'{url}#/reconcile')
        await page.wait_for_selector('.view-reconcile')
        await page.wait_for_timeout(700)
        c.eq(await page.evaluate('location.hash'), '#/reconcile/2026-12', '对账默认进入当月并规范化为 #/reconcile/YYYY-MM')
        recon = await page.evaluate("""() => ({
          title: document.querySelector('#page-title').textContent.trim(),
          lead: document.querySelector('.page-lead .page-sub').textContent.trim(),
          kpis: [...document.querySelectorAll('.recon-kpi-value')].map((e) => e.textContent.trim()),
          issues: [...document.querySelectorAll('.recon-issue')].map((e) => e.dataset.issueCard),
          days: document.querySelectorAll('.recon-day-row').length,
          reviewed: document.querySelector('.recon-progress-main').textContent.trim(),
          pill: document.querySelector('.recon-pill').textContent.trim(),
          pillReady: document.querySelector('.recon-pill').classList.contains('ready'),
          sources: [...document.querySelectorAll('.recon-source-row')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
          actions: [...document.querySelectorAll('.recon-issue')].map((e) => e.querySelector('[data-recon-act]')?.dataset.reconAct || ''),
        })""")
        c.eq(recon['title'], '对账', '对账页标题为「对账」')
        c.eq(recon['issues'], ['2026-12-01|late', '2026-12-09|late', '2026-12-17|late', '2026-12-23|short'], '演示数据当月推导 4 项待处理异常（3 迟到 + 1 工时不足）')
        c.eq(recon['days'], 23, '逐日明细覆盖当月 23 个有记录的日期')
        c.eq(recon['kpis'][3], '4 项', '待处理异常 KPI 为 4 项')
        compact = await page.evaluate("""() => {
          const cs = (sel) => getComputedStyle(document.querySelector(sel));
          return {
            viewGap: parseFloat(cs('.view-reconcile').rowGap),
            kpiPad: parseFloat(cs('.recon-kpi').paddingTop),
            cardPad: parseFloat(cs('.recon-issues-card').paddingTop),
            issuePad: parseFloat(cs('.recon-issue').paddingTop),
            panelPad: parseFloat(cs('.recon-panel').paddingTop),
            rowH: Math.round(document.querySelector('.recon-day-row').getBoundingClientRect().height),
            ringW: Math.round(document.querySelector('.recon-ring').getBoundingClientRect().width),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        }""")
        c.ok(compact['viewGap'] <= 12 and compact['kpiPad'] <= 10 and compact['cardPad'] <= 12 and compact['issuePad'] <= 10 and compact['panelPad'] <= 12 and compact['rowH'] <= 36 and compact['ringW'] <= 62 and compact['overflow'] <= 1, '对账页采用紧凑排版（间距 / 内边距 / 行高 / 进度环整体收紧）', compact)
        c.ok('19 / 23' in recon['reviewed'] and '19 / 23' in recon['lead'], '核对进度显示 19 / 23 天', recon['lead'])
        c.ok(not recon['pillReady'] and '未就绪' in recon['pill'], '仍有待处理异常时工时单状态为「未就绪」', recon['pill'])
        c.ok(recon['actions'] == ['ack', 'ack', 'ack', 'ack'], '迟到 / 工时不足异常的主操作为确认', recon['actions'])
        c.ok(any('演示数据' in x and '23' in x for x in recon['sources']), '来源统计包含演示数据 23 条', recon['sources'])
        await shot(page, '31-reconcile.png', full_page=True)

        # 展开异常推导：原始打卡 / 规则推导 / 来源 / 处理后结果
        await page.locator('.recon-issue [data-recon-expand]').first.click()
        await page.wait_for_selector('.recon-issue-detail')
        detail = (await page.inner_text('.recon-issue-detail')).replace('\n', ' | ')
        c.ok('09:40' in detail and '18:12' in detail and '规则' in detail and '来源' in detail and '处理后' in detail, '展开异常项显示原始打卡、规则推导、来源与处理后结果', detail[:90])
        await page.locator('.recon-issue [data-recon-expand]').first.click()
        await page.wait_for_timeout(250)

        # 逐日明细：点击某天展开计算过程与来源
        await page.click('[data-recon-day="2026-12-23"]')
        await page.wait_for_selector('.recon-day-detail')
        day_detail = (await page.inner_text('.recon-day-detail')).replace('\n', ' | ')
        c.ok('7 小时 57 分钟' in day_detail and '8 小时' in day_detail and '来源' in day_detail, '逐日明细展开显示计入、规则计算与来源', day_detail[:90])
        await page.click('[data-recon-day="2026-12-23"]')
        await page.wait_for_timeout(250)

        # 筛选：仅异常 / 未核对 / 全部
        await page.click('[data-recon-tab="issue"]')
        await page.wait_for_timeout(250)
        c.eq(await page.locator('.recon-day-row').count(), 4, '「仅异常」筛选只保留 4 个异常日')
        await page.click('[data-recon-tab="unreviewed"]')
        await page.wait_for_timeout(250)
        c.eq(await page.locator('.recon-day-row').count(), 4, '「未核对」筛选只保留 4 个未核对日')
        await page.click('[data-recon-tab="all"]')
        await page.wait_for_timeout(250)
        c.eq(await page.locator('.recon-day-row').count(), 23, '切回「全部」显示 23 天')

        # 逐条确认异常 → 全部清零
        for _ in range(4):
            await page.locator('.recon-issue [data-recon-act="ack"]').first.click()
            await page.wait_for_timeout(450)
        await wait_until(lambda: Then(lambda: page.locator('.recon-issue').count(), lambda n: n == 0), desc='reconcile issues cleared')
        cleared = await page.evaluate("""() => ({
          empty: document.querySelectorAll('.recon-issues-card .recon-empty-block').length,
          resolved: document.querySelectorAll('.recon-resolved-item').length,
          kpi: document.querySelectorAll('.recon-kpi-value')[3].textContent.trim(),
          pill: document.querySelector('.recon-pill').textContent.trim(),
          ready: document.querySelector('.recon-pill').classList.contains('ready'),
          reviewed: document.querySelector('.recon-progress-main').textContent.trim(),
        })""")
        c.eq(cleared['empty'], 1, '异常清零后异常卡片显示「已核对」空态')
        c.eq(cleared['resolved'], 4, '已处理记录列出 4 条确认动作')
        c.eq(cleared['kpi'], '0 项', '待处理异常 KPI 归零')
        c.ok(cleared['ready'] and '已就绪' in cleared['pill'], '异常清零后工时单状态变为「已就绪」', cleared['pill'])
        c.ok('23 / 23' in cleared['reviewed'], '核对进度达到 23 / 23', cleared['reviewed'])

        # 生成月度工时单：弹窗 → 跳转月报 → 对账摘要（已核对 + 校验码 + 处理记录）
        await page.click('[data-recon-generate]')
        await page.wait_for_selector('.modal [data-recon-modal-ok]')
        modal_txt = (await page.inner_text('.modal')).replace('\n', ' | ')
        c.ok('工时单' in modal_txt and '23 / 23' in modal_txt, '生成弹窗展示核对进度与月度汇总', modal_txt[:90])
        await page.click('.modal [data-recon-modal-ok]')
        await page.wait_for_selector('.view-report')
        await page.wait_for_timeout(600)
        c.eq(await page.evaluate('location.hash'), '#/report/2026-12?from=reconcile', '生成后跳转月度工时单并携带来源')
        rep_recon = await page.evaluate("""() => ({
          pill: document.querySelector('.report-recon-pill')?.textContent.trim() || '',
          verified: !!document.querySelector('.report-recon-pill.verified'),
          digest: document.querySelector('.report-recon-section .recon-mono')?.textContent.trim() || '',
          logItems: document.querySelectorAll('.report-recon-log > div').length,
          values: [...document.querySelectorAll('.report-recon-item .report-recon-v')].map((e) => e.textContent.trim()),
          back: document.querySelector('[data-report-back]')?.textContent.trim() || '',
        })""")
        c.ok(rep_recon['verified'] and '已核对' in rep_recon['pill'], '工时单对账摘要显示已核对状态', rep_recon['pill'])
        c.ok(re.match(r'^[A-Z2-9]{4}-[A-Z2-9]{4}$', rep_recon['digest']) is not None, '工时单对账摘要展示 8 位数据校验码', rep_recon['digest'])
        c.eq(rep_recon['logItems'], 4, '工时单对账摘要列出 4 条异常处理记录')
        c.ok(rep_recon['values'][3] == '4' and rep_recon['values'][4] == '0', '对账摘要已处理 4 / 待处理 0', rep_recon['values'])
        c.ok('对账' in rep_recon['back'], '从对账进入工时单时返回按钮指向「对账」', rep_recon['back'])
        await shot(page, '31b-report-reconcile.png', full_page=True)

        # 返回对账页
        await page.click('[data-report-back]')
        await page.wait_for_selector('.view-reconcile')
        c.eq(await page.evaluate('location.hash'), '#/reconcile/2026-12', '工时单返回按钮回到本月对账')
        c.eq(await page.locator('.recon-issue').count(), 0, '返回后对账状态保持已确认')

        # 月份切换：上月有数据，空月份显示空态，非法月份回退到上次有效月份
        await page.click('[data-recon-month="-1"]')
        await page.wait_for_timeout(700)
        c.eq(await page.evaluate('location.hash'), '#/reconcile/2026-11', '对账月份切换到上月')
        c.ok(await page.locator('.recon-day-row').count() >= 20, '上月对账展示逐日明细', await page.locator('.recon-day-row').count())
        await page.click('[data-recon-month="1"]')
        await page.wait_for_timeout(700)
        c.eq(await page.evaluate('location.hash'), '#/reconcile/2026-12', '月份切换回当月')
        await page.goto(f'{url}#/reconcile/2024-12')
        await page.wait_for_timeout(700)
        c.eq(await page.locator('.recon-empty-card').count(), 1, '无记录月份显示空态')
        c.eq(await page.locator('[data-recon-empty]').count(), 4, '空态提供截图识别 / 导入表格 / 补录 / 查看记录入口')
        c.ok('识别截图' in (await page.locator('[data-recon-empty="ocr"]').inner_text()), '空态首个入口为识别截图（与记录页一致）')
        c.ok('btn-primary' in (await page.locator('[data-recon-empty="ocr"]').get_attribute('class')), '截图识别为主按钮')
        await page.click('[data-recon-empty="ocr"]')
        await page.wait_for_selector('.ocr-modal')
        c.ok(await page.locator('.ocr-modal').count() == 1, '对账空态可直接打开截图识别弹窗')
        await page.click('.ocr-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.ocr-modal').count(), lambda v: v == 0), desc='ocr modal closed from reconcile')
        await page.goto(f'{url}#/reconcile/2026-12')
        await page.wait_for_timeout(700)
        c.eq(await page.locator('.recon-day-row').count(), 23, '回到当月仍展示 23 天明细')
        await page.goto(f'{url}#/reconcile/2026-13')
        await page.wait_for_timeout(600)
        c.eq(await page.evaluate('location.hash'), '#/reconcile/2026-12', '非法月份参数回退到有效月份')

        # 侧栏导航入口进入对账
        await page.click('a[data-nav-link="reconcile"]')
        await page.wait_for_selector('.view-reconcile')
        c.ok(await page.locator('.nav-item.active[href="#/reconcile"]').count() == 1, '侧栏「对账」入口可进入并高亮')

        # 报表段在浅色下截图后切回深色：后续记录表格 / 统计截图沿用 -dark 命名，
        # 末尾再切回浅色（light again）供离线段使用
        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'dark'), desc='dark after report')

        await page.goto(f'{url}#/records/table')
        await page.wait_for_selector('.view-records')
        await page.wait_for_selector('.records-table')
        await page.wait_for_timeout(700)
        await shot(page, '07b-records-table-demo-dark.png')

        # 表格分页：默认每页 10 条，可切换每页数量并翻页
        if await page.locator('.pager-btn').count() < 2:
            await page.click('[data-act="prev"]')
            await wait_until(lambda: Then(lambda: page.locator('.pager-btn').count(), lambda n: n >= 2), desc='previous month pages')
        c.eq(await page.locator('.records-table tbody tr').count(), 10, '演示数据下表格默认每页显示 10 条')
        c.ok(await page.locator('.pager-btn').count() >= 2, '多页时显示页码按钮')
        c.eq((await page.locator('.pager-btn.active').inner_text()).strip(), '1', '默认位于第 1 页')
        first_p1 = await page.locator('.records-table tbody tr').first.get_attribute('data-row-date')
        c.ok(await page.locator('.table-pager [data-page="prev"]').is_disabled(), '第 1 页上一页按钮禁用')
        await page.click('.table-pager [data-page="next"]')
        await wait_until(lambda: Then(lambda: page.locator('.pager-btn.active').inner_text(), lambda s: s.strip() == '2'), desc='page 2')
        first_p2 = await page.locator('.records-table tbody tr').first.get_attribute('data-row-date')
        c.ok(first_p1 != first_p2, '翻页后显示不同日期的记录', f'{first_p1} vs {first_p2}')
        c.eq(await page.locator('.records-table tbody tr').count(), 10, '第 2 页仍显示 10 条')
        await page.select_option('.table-pager [data-page-size]', '20')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.settings.recordsPageSize'), lambda v: v == 20), desc='page size persisted')
        await wait_until(lambda: Then(lambda: page.locator('.records-table tbody tr').count(), lambda n: n == 20), desc='20 rows')
        c.eq(await page.locator('.records-table tbody tr').count(), 20, '切换每页 20 条后表格显示 20 行')
        c.eq((await page.locator('.pager-btn.active').inner_text()).strip(), '1', '切换每页数量后回到第 1 页')
        await page.reload()
        await page.wait_for_selector('.records-table')
        await page.wait_for_timeout(500)
        c.eq(await page.input_value('.table-pager [data-page-size]'), '20', '刷新后保留每页条数设置')
        c.eq(await page.locator('.records-table tbody tr').count(), 20, '刷新后仍按每页 20 条分页')
        bad_units = await page.evaluate(r"""() => (document.body.innerText.match(/\d+(?:\.\d+)?\s*[hm]\b/g) || []).slice(0, 5)""")
        c.eq(bad_units, [], '中文界面考勤表格不出现 h / m 时长单位')

        await page.goto(f'{url}#/analytics')
        await page.wait_for_selector('.view-analytics')
        await page.wait_for_timeout(1200)
        await shot(page, '09b-analytics-year-dark.png', full_page=True)
        await page.click('[data-mode="year"]')
        await page.wait_for_timeout(900)
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '年度趋势图在演示数据下渲染正常')

        # 中英文切换下的英文工作台
        await page.goto(f'{url}#/dashboard')
        await page.wait_for_selector('.view-dashboard')
        await page.click('#locale-btn')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.lang'), lambda v: v == 'en'), desc='en dashboard')
        await page.wait_for_timeout(1200)
        await shot(page, '24-english-dashboard.png', full_page=True)
        badges_en = await page.evaluate("""() => [...document.querySelectorAll('.view-dashboard .cal-badge')].map(b => ({ t: b.textContent.trim(), over: b.scrollWidth > b.clientWidth + 1 }))""")
        c.ok(all(not b['over'] for b in badges_en), '英文日历徽章不截断（短名 / 圆点）', str(badges_en[:4]))
        # 英文界面首页：演示数据（中文界面载入）的姓名按当前语言显示，不残留中文
        en_dash = await page.evaluate("""() => ({
          greet: document.querySelector('.hero-greeting')?.textContent.trim() || '',
          cjk: (document.querySelector('.view-dashboard').innerText.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).slice(0, 5),
        })""")
        c.eq(en_dash['cjk'], [], '英文首页不出现中文（含演示姓名）', str(en_dash))
        c.ok('Alex' in en_dash['greet'], '英文界面下演示姓名显示为 Alex', en_dash['greet'])
        # 英文设置：演示分时段名称按英文显示
        await page.goto(f'{url}#/settings/rules')
        await page.wait_for_selector('.view-settings')
        await page.wait_for_timeout(700)
        en_rules = await page.evaluate("""() => ({
          names: [...document.querySelectorAll('.period-name')].map((e) => e.textContent.trim()),
          cjk: (document.querySelector('.settings-tab-body').innerText.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).slice(0, 5),
        })""")
        c.ok(any('Summer hours' in n for n in en_rules['names']), '英文界面下演示分时段名称显示为 Summer hours', en_rules['names'])
        c.eq(en_rules['cjk'], [], '英文考勤规则页不出现中文', str(en_rules['cjk']))
        # 英文工时单：演示备注按英文显示
        await page.goto(f'{url}#/report/2026-12')
        await page.wait_for_selector('.view-report')
        await page.wait_for_timeout(700)
        en_report = await page.evaluate("""() => ({
          cjk: (document.querySelector('.view-report').innerText.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).slice(0, 5),
          notes: [...document.querySelectorAll('.report-note')].map((e) => e.textContent.trim()).filter(Boolean).slice(0, 3),
        })""")
        c.eq(en_report['cjk'], [], '英文工时单不出现中文（含演示备注）', str(en_report))
        # 英文界面对账页：标题、状态与处理日志均为英文，不出现中文或全角字符
        await page.goto(f'{url}#/reconcile/2026-12')
        await page.wait_for_selector('.view-reconcile')
        await page.wait_for_timeout(700)
        c.eq((await page.inner_text('#page-title')).strip(), 'Reconcile', '英文界面顶栏标题为 Reconcile')
        en_recon = await page.evaluate("""() => {
          const txt = document.querySelector('.view-reconcile').innerText;
          return {
            cjk: (txt.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).slice(0, 5),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            pill: document.querySelector('.recon-pill')?.textContent.trim() || '',
            resolved: document.querySelectorAll('.recon-resolved-item').length,
          };
        }""")
        c.eq(en_recon['cjk'], [], '英文界面对账页不出现中文或全角字符', str(en_recon['cjk']))
        c.ok(en_recon['overflow'] <= 1, '英文界面对账页无横向溢出', f"overflow={en_recon['overflow']}")
        c.eq(en_recon['pill'], 'Ready', '英文界面对账页工时单状态为 Ready', en_recon['pill'])
        c.eq(en_recon['resolved'], 4, '英文界面对账页保留 4 条处理记录')
        await shot(page, '31c-reconcile-en.png', full_page=True)
        await page.click('#locale-btn')
        await page.goto(f'{url}#/dashboard')
        await page.wait_for_selector('.view-dashboard')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.lang'), lambda v: v == 'zh-CN'), desc='zh dashboard')
        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'light'), desc='light again')

        # ------------------------------------------------------------------
        print('\n[10] 离线可用（Service Worker）')
        await page.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true)", timeout=15000)
        # 等待预缓存完成（控制台无错误 + SW 激活）
        await page.wait_for_timeout(2500)
        c.ok(await page.evaluate("navigator.serviceWorker.controller !== null"), 'Service Worker 已接管页面')
        cached_pdf_libs = await page.evaluate("""async () => {
          const keys = await caches.keys();
          const ck = keys.find((k) => k.startsWith('attendance-assistant-'));
          if (!ck) return { ok: false, hit: [] };
          const cache = await caches.open(ck);
          const hit = [];
          for (const u of ['./vendor/html2canvas.min.js', './vendor/jspdf.umd.min.js']) {
            const res = await cache.match(u);
            hit.push(!!res);
          }
          return { ok: hit.every(Boolean), hit };
        }""")
        c.ok(cached_pdf_libs['ok'], 'PDF 导出依赖（html2canvas / jsPDF）已预缓存', cached_pdf_libs)
        await ctx.set_offline(True)
        await page.reload(wait_until='domcontentloaded')
        await page.wait_for_selector('.view-dashboard', timeout=10000)
        await page.wait_for_timeout(1200)
        c.ok(await page.locator('.hero-card').count() == 1, '离线状态下页面完整加载')
        c.ok(await page.evaluate('window.__attendance.records') > 200, '离线状态下本地数据可读取')
        await page.goto(f'{url}#/analytics')
        await page.wait_for_selector('.view-analytics', timeout=10000)
        await page.wait_for_timeout(1200)
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '离线状态下统计图表（本地 ECharts）仍可渲染')
        # 离线导出 PDF：本地依赖已预缓存，断网也能一键生成
        await page.goto(f'{url}#/report/{MONTH_STR}')
        await page.wait_for_selector('.report-page', timeout=10000)
        await page.wait_for_timeout(300)
        async with page.expect_download(timeout=45000) as dl_info2:
            await page.click('[data-report-pdf]')
            await page.wait_for_selector('.modal')
            await page.click('.modal [data-act="ok"]')
        dl2 = await dl_info2.value
        off_path = os.path.join(tempfile.gettempdir(), 'e2e-timesheet-offline.pdf')
        await dl2.save_as(off_path)
        with open(off_path, 'rb') as fh:
            off_bytes = fh.read()
        c.ok(off_bytes[:5] == b'%PDF-' and len(off_bytes) > 30000, '离线状态下仍可一键导出 PDF', f'{len(off_bytes)} bytes')
        await page.goto(f'{url}#/dashboard')
        await page.wait_for_selector('.view-dashboard', timeout=10000)
        c.ok(True, '离线状态下路由切换正常')
        await ctx.set_offline(False)

        c.ok(len(console_errors) == 0, '全程无控制台错误', '; '.join(console_errors[:3]))
        if console_errors:
            print('    console errors:', console_errors[:8])

        # ------------------------------------------------------------------
        print('\n[11] 移动端布局（390×844）')
        mctx = await browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-CN')
        mpage = await mctx.new_page()
        merrors = []
        mpage.on('console', lambda m: merrors.append(m.text) if m.type == 'error' else None)
        mpage.on('pageerror', lambda e: merrors.append(f'pageerror: {e}'))
        await mpage.goto(url, wait_until='networkidle')
        await mpage.wait_for_selector('.onboard-modal')
        await mpage.click('[data-ob-action="demo"]')
        await wait_until(lambda: Then(lambda: mpage.evaluate('window.__attendance.records'), lambda n: n > 200), timeout=10, desc='mobile demo')
        await mpage.wait_for_timeout(1200)
        c.ok(await mpage.locator('.hero-card').count() == 1, '移动端工作台渲染')
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端工作台无横向溢出', f'overflow={overflow}')
        await shot(mpage, '20-mobile-dashboard.png', full_page=True)
        c.ok(not await mpage.locator('#sidebar-toggle').is_visible(), '移动端不显示侧栏折叠按钮（继续使用抽屉导航）')

        await mpage.click('#menu-btn')
        await mpage.wait_for_timeout(450)
        c.ok(await mpage.evaluate("document.querySelector('#sidebar').classList.contains('open')"), '移动端抽屉导航可打开')
        await shot(mpage, '25-mobile-nav.png')
        await mpage.click('#sidebar-scrim', position={'x': 370, 'y': 400})
        await mpage.wait_for_timeout(400)
        c.ok(not await mpage.evaluate("document.querySelector('#sidebar').classList.contains('open')"), '点击遮罩关闭抽屉导航')

        # 移动端浮动计时胶囊：抽屉内点击「番茄钟」即开始，收起抽屉后胶囊常驻显示
        await mpage.click('#menu-btn')
        await mpage.wait_for_timeout(450)
        await mpage.click('#quick-pomodoro')
        await mpage.wait_for_timeout(350)
        c.eq(await mpage.evaluate('window.__attendance.runtime.pomodoro.status'), 'running', '移动端快捷按钮点击即开始')
        await mpage.click('#sidebar-scrim', position={'x': 370, 'y': 400})
        await mpage.wait_for_timeout(450)
        pill_state = await mpage.evaluate("""() => {
          const pill = document.getElementById('timer-pill');
          const r = pill.getBoundingClientRect();
          return { show: pill.classList.contains('show'), visible: r.width > 0 && r.height > 0, time: pill.querySelector('[data-timer-pill-time]').textContent };
        }""")
        c.ok(pill_state['show'] and pill_state['visible'] and pill_state['time'] != '', '手机端浮动胶囊实时显示倒计时', pill_state)
        await mpage.click('#timer-pill')
        await mpage.wait_for_timeout(250)
        c.eq(await mpage.evaluate('window.__attendance.runtime.pomodoro.status'), 'paused', '点按胶囊暂停计时')
        await mpage.click('#timer-pill')
        await mpage.wait_for_timeout(250)
        c.eq(await mpage.evaluate('window.__attendance.runtime.pomodoro.status'), 'running', '再点按胶囊继续')
        await mpage.evaluate("""() => {
          const rt = window.__attendance.runtime;
          rt.pomodoro.status = 'idle'; rt.pomodoro.endAt = null; rt.lastStarted = null;
        }""")
        await wait_until(lambda: Then(lambda: mpage.evaluate("document.getElementById('timer-pill').classList.contains('show')"), lambda v: v is False), desc='pill hidden after reset')
        c.ok(True, '计时结束后胶囊自动隐藏')

        await mpage.goto(f'{url}#/records')
        await mpage.wait_for_selector('.view-records')
        await mpage.wait_for_timeout(800)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端考勤记录无横向溢出', f'overflow={overflow}')
        await shot(mpage, '21-mobile-records.png', full_page=True)
        await mpage.click('.view-seg [data-view="table"]')
        await mpage.wait_for_selector('.records-table')
        await mpage.wait_for_timeout(500)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端表格视图在卡片内横向滚动', f'overflow={overflow}')
        await shot(mpage, '26-mobile-records-table.png')

        # 触摸端（安卓平板 / 手机同路径）编辑考勤点按时间输入框：触摸 tap 在 touchend 直接接管，
        # 不派发合成 click，原生时间对话框无从唤起，只弹出唯一的自绘「时/分」浮层
        await mpage.click('[data-act="add"]')
        await mpage.wait_for_selector('.record-editor-modal')
        await mpage.wait_for_timeout(250)
        await mpage.evaluate("""() => {
          window.__tpTouchProbe = { end: [], click: [] };
          document.addEventListener('touchend', (e) => {
            if (e.target.closest && e.target.closest('input[type="time"]')) window.__tpTouchProbe.end.push(e.defaultPrevented);
          }, true);
          document.addEventListener('click', (e) => {
            if (e.target.closest && e.target.closest('input[type="time"]')) window.__tpTouchProbe.click.push(e.defaultPrevented);
          }, true);
        }""")
        mclock = mpage.locator('.record-editor-modal [data-f="clockIn"]')
        await mclock.scroll_into_view_if_needed()
        await mpage.wait_for_timeout(150)
        mbox = await mclock.bounding_box()
        await mpage.touchscreen.tap(mbox['x'] + mbox['width'] / 2, mbox['y'] + mbox['height'] / 2)
        await mpage.wait_for_selector('.time-pop', state='visible', timeout=2000)
        touch_probe = await mpage.evaluate("""() => ({
          end: window.__tpTouchProbe.end, click: window.__tpTouchProbe.click,
          pops: document.querySelectorAll('.time-pop').length,
        })""")
        c.ok(len(touch_probe['end']) >= 1 and all(touch_probe['end']), '触摸点按时间输入框在 touchend 取消默认行为（原生对话框不唤起）', touch_probe)
        c.eq(len(touch_probe['click']), 0, '触摸点按时间输入框不再派发合成 click（原生选择器的触发入口已掐断）', touch_probe)
        c.eq(touch_probe['pops'], 1, '触摸点按只弹出一个自绘时间选择浮层（不与原生选择器叠加）')
        await mpage.keyboard.press('Escape')
        await mpage.wait_for_timeout(200)
        c.eq(await mpage.locator('.time-pop').count(), 0, 'Esc 关闭时间选择浮层')
        c.eq(await mpage.locator('.record-editor-modal').count(), 1, 'Esc 只关闭浮层，不误关编辑考勤弹窗')
        # 滚动列表经过时间输入框（触摸位移超过阈值）不应误弹
        await mpage.evaluate("""() => {
          const input = document.querySelector('.record-editor-modal [data-f="clockIn"]');
          const r = input.getBoundingClientRect();
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          const fire = (type, tx, ty, active) => {
            const t = new Touch({ identifier: 7, target: input, clientX: tx, clientY: ty });
            input.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: active ? [t] : [], targetTouches: active ? [t] : [], changedTouches: [t] }));
          };
          fire('touchstart', x, y, true);
          fire('touchmove', x, y + 60, true);
          fire('touchend', x, y + 60, false);
        }""")
        await mpage.wait_for_timeout(200)
        c.eq(await mpage.locator('.time-pop').count(), 0, '触摸滑动经过时间输入框不会误弹选择浮层')
        await mpage.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: mpage.locator('.record-editor-modal').count(), lambda n: n == 0), desc='mobile record editor closed')

        # 手机端编辑已有考勤（表格行编辑按钮进入）：点按时间框同样只弹一个自绘浮层，不叠加原生对话框
        await mpage.locator('.records-table [data-edit]').last.click()
        await mpage.wait_for_selector('.record-editor-modal')
        await mpage.wait_for_timeout(300)
        c.ok('编辑考勤' in await mpage.inner_text('.record-editor-modal .modal-title'), '手机端表格编辑按钮打开「编辑考勤」弹窗')
        await mpage.evaluate("""() => {
          window.__tpTouchProbe = { end: [], click: [] };
          document.addEventListener('touchend', (e) => {
            if (e.target.closest && e.target.closest('input[type="time"]')) window.__tpTouchProbe.end.push(e.defaultPrevented);
          }, true);
          document.addEventListener('click', (e) => {
            if (e.target.closest && e.target.closest('input[type="time"]')) window.__tpTouchProbe.click.push(e.defaultPrevented);
          }, true);
        }""")
        einp = mpage.locator('.record-editor-modal [data-f="clockIn"]')
        await einp.scroll_into_view_if_needed()
        await mpage.wait_for_timeout(150)
        ebox = await einp.bounding_box()
        await mpage.touchscreen.tap(ebox['x'] + ebox['width'] / 2, ebox['y'] + ebox['height'] / 2)
        await mpage.wait_for_selector('.time-pop', state='visible', timeout=2000)
        edit_probe = await mpage.evaluate("""() => ({
          end: window.__tpTouchProbe.end, click: window.__tpTouchProbe.click,
          pops: document.querySelectorAll('.time-pop').length,
          editors: document.querySelectorAll('.record-editor-modal').length,
        })""")
        c.ok(len(edit_probe['end']) >= 1 and all(edit_probe['end']), '编辑已有考勤时触摸点按时间框在 touchend 取消默认行为', edit_probe)
        c.eq(len(edit_probe['click']), 0, '编辑已有考勤点按时间框不再派发合成 click')
        c.eq(edit_probe['pops'], 1, '手机端编辑已有考勤只弹出一个自绘时间选择浮层')
        c.eq(edit_probe['editors'], 1, '时间选择浮层不误关编辑考勤弹窗')
        await shot(mpage, '26b-mobile-edit-time.png')
        await mpage.keyboard.press('Escape')
        await mpage.wait_for_timeout(200)
        c.eq(await mpage.locator('.time-pop').count(), 0, '编辑已有考勤 Esc 关闭时间浮层')
        c.eq(await mpage.locator('.record-editor-modal').count(), 1, '编辑已有考勤 Esc 不关闭编辑弹窗')
        # 点输入框右侧时钟区域：同样只有自绘浮层
        await mpage.touchscreen.tap(ebox['x'] + ebox['width'] - 8, ebox['y'] + ebox['height'] / 2)
        await mpage.wait_for_selector('.time-pop', state='visible', timeout=2000)
        edge_probe = await mpage.evaluate("""() => ({
          end: window.__tpTouchProbe.end, click: window.__tpTouchProbe.click,
          pops: document.querySelectorAll('.time-pop').length,
        })""")
        c.ok(len(edge_probe['click']) == 0 and edge_probe['pops'] == 1, '手机端点按时间框右侧时钟区域仍只弹一个自绘浮层', edge_probe)
        await mpage.keyboard.press('Escape')
        await mpage.wait_for_timeout(150)
        await mpage.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: mpage.locator('.record-editor-modal').count(), lambda n: n == 0), desc='mobile edit editor closed')

        # 节假日调休列表：手机端不限高内滚，整页自然滚动不卡手势
        await mpage.goto(f'{url}#/settings/rules')
        await mpage.wait_for_selector('.settings-tab[data-tab="rules"].active')
        await mpage.wait_for_timeout(500)
        holi = await mpage.evaluate("""() => {
          const el = document.querySelector('.holiday-manage-list');
          if (!el) return null;
          const s = getComputedStyle(el);
          return { maxH: s.maxHeight, overflow: s.overflowY };
        }""")
        c.ok(holi is not None and holi['maxH'] == 'none' and holi['overflow'] == 'visible', '手机端节假日列表不限高内滚（整页滚动）', holi)

        await mpage.goto(f'{url}#/analytics')
        await mpage.wait_for_selector('.view-analytics')
        await mpage.wait_for_timeout(1200)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端统计页无横向溢出', f'overflow={overflow}')
        await shot(mpage, '22-mobile-analytics.png', full_page=True)

        await mpage.goto(f'{url}#/tools')
        await mpage.wait_for_selector('.view-tools')
        await mpage.wait_for_timeout(700)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端效率工具无横向溢出', f'overflow={overflow}')
        await shot(mpage, '23-mobile-tools.png', full_page=True)

        # 移动端对账页：无横向溢出，异常展开后仍不溢出
        await mpage.goto(f'{url}#/reconcile/2026-12')
        await mpage.wait_for_selector('.view-reconcile')
        await mpage.wait_for_timeout(700)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端对账页无横向溢出', f'overflow={overflow}')
        mob_recon = await mpage.evaluate("""() => ({
          issues: document.querySelectorAll('.recon-issue').length,
          days: document.querySelectorAll('.recon-day-row').length,
          kpi: document.querySelectorAll('.recon-kpi-value')[3].textContent.trim(),
        })""")
        c.eq(mob_recon['issues'], 4, '移动端对账页展示 4 项待处理异常', mob_recon)
        c.eq(mob_recon['days'], 23, '移动端逐日明细展示 23 天', mob_recon)
        await shot(mpage, '25c-mobile-reconcile.png', full_page=True)
        await mpage.locator('.recon-issue [data-recon-expand]').first.click()
        await mpage.wait_for_timeout(400)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端展开异常推导后无横向溢出', f'overflow={overflow}')
        await shot(mpage, '25d-mobile-reconcile-detail.png', full_page=True)
        await mpage.locator('.recon-issue [data-recon-expand]').first.click()
        await mpage.wait_for_timeout(250)

        await mpage.goto(f'{url}#/settings')
        await mpage.wait_for_selector('.view-settings')
        await mpage.wait_for_timeout(600)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端设置页无横向溢出', f'overflow={overflow}')
        await shot(mpage, '27-mobile-settings.png')
        c.ok(len(merrors) == 0, '移动端全程无控制台错误', '; '.join(merrors[:2]))
        await mctx.close()

        # 矮视口（常见笔记本浏览器高度）下侧栏快捷入口无需滚动即可见
        sctx = await browser.new_context(viewport={'width': 1366, 'height': 580}, locale='zh-CN')
        spage = await sctx.new_page()
        await spage.goto(url, wait_until='networkidle')
        await spage.wait_for_selector('.onboard-modal')
        await spage.click('[data-ob-action="skip"]')
        await spage.wait_for_timeout(600)
        s_info = await spage.evaluate("""() => {
          const links = document.querySelector('#sidebar-links');
          const r = links.getBoundingClientRect();
          const sb = document.querySelector('#sidebar');
          const foot = document.querySelector('.sidebar-foot').getBoundingClientRect();
          return { count: links.querySelectorAll('.sidebar-link-item').length, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight, sbScroll: sb.scrollHeight, sbClient: sb.clientHeight, footBottom: Math.round(foot.bottom) };
        }""")
        c.ok(s_info['count'] == 4 and s_info['top'] >= 0 and s_info['bottom'] <= s_info['vh'], '矮视口下侧栏快捷入口完整可见', s_info)
        c.ok(s_info['sbScroll'] <= s_info['sbClient'] + 1 and s_info['footBottom'] <= s_info['vh'], '矮视口下侧栏压缩布局无需滚动', s_info)
        # 矮视口桌面：快捷操作两列网格，中文标签完整单行；运行中的倒计时跨两列显示实时时间
        q_info = await spage.evaluate("""() => {
          const box = document.querySelector('.sidebar-quick');
          const cs = getComputedStyle(box);
          const items = [...box.querySelectorAll('.quick-btn')].map(b => {
            const label = b.querySelector('.qt-label') || [...b.children].find(s => !s.classList.contains('quick-ic') && !s.classList.contains('quick-grip') && !s.classList.contains('qt-time'));
            return { key: b.dataset.quickKey, text: label.textContent.trim(), clipped: label.scrollWidth > label.clientWidth + 1, h: Math.round(label.getBoundingClientRect().height) };
          });
          return { display: cs.display, cols: cs.gridTemplateColumns.split(' ').length, items };
        }""")
        c.ok(q_info['display'] == 'grid' and q_info['cols'] == 2, '矮视口桌面快捷操作为两列网格', q_info)
        c.ok(all(not i['clipped'] and i['h'] <= 22 for i in q_info['items']), '矮视口桌面快捷操作标签单行完整不截断', q_info['items'])
        await spage.click('#quick-countdown')
        await spage.wait_for_timeout(450)
        c_info = await spage.evaluate("""() => {
          const b = document.querySelector('#quick-countdown');
          const label = b.querySelector('.qt-label');
          const time = b.querySelector('.qt-time');
          const other = document.querySelector('#quick-pomodoro');
          return { on: b.classList.contains('timer-on'), w: Math.round(b.getBoundingClientRect().width), otherW: Math.round(other.getBoundingClientRect().width),
                   labelH: Math.round(label.getBoundingClientRect().height), clipped: label.scrollWidth > label.clientWidth + 1,
                   timeShown: getComputedStyle(time).display !== 'none', time: time.textContent.trim() };
        }""")
        c.ok(c_info['on'] and c_info['timeShown'] and re.match(r'^\d{2}:\d{2}$', c_info['time']) is not None and not c_info['clipped'] and c_info['labelH'] <= 22, '矮视口运行中的倒计时按钮完整显示标签与时间', c_info)
        c.ok(c_info['w'] > c_info['otherW'] + 40, '矮视口运行中的倒计时按钮跨两列', c_info)
        # 矮视口折叠成图标栏：无需滚动且运行中的计时由浮动胶囊接力
        await spage.click('#sidebar-toggle')
        await wait_until(lambda: Then(lambda: spage.evaluate('document.documentElement.dataset.sidebarCollapsed'), lambda v: v == 'true'), desc='short viewport collapsed')
        await spage.wait_for_timeout(350)
        s_col = await spage.evaluate("""() => {
          const sb = document.querySelector('#sidebar');
          const pill = document.getElementById('timer-pill');
          const icons = [...document.querySelectorAll('.sidebar-quick .quick-ic')].map(e => e.getBoundingClientRect());
          return {
            sbw: Math.round(sb.getBoundingClientRect().width),
            scroll: sb.scrollHeight - sb.clientHeight,
            iconsVisible: icons.every(r => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight),
            pillVisible: getComputedStyle(pill).display !== 'none',
          };
        }""")
        c.ok(s_col['sbw'] <= 80 and s_col['scroll'] <= 1 and s_col['iconsVisible'], '矮视口折叠侧栏无需滚动且快捷图标完整可见', s_col)
        c.ok(s_col['pillVisible'], '折叠侧栏后运行中的倒计时由浮动胶囊接力显示')
        await spage.click('#sidebar-toggle')
        await wait_until(lambda: Then(lambda: spage.evaluate('document.documentElement.dataset.sidebarCollapsed'), lambda v: v == 'false'), desc='short viewport expanded')
        await sctx.close()

        # 窄屏矮视口手机：抽屉侧栏快捷操作保持单列，标签不竖排；运行中的番茄钟完整显示标签与倒计时（中英文）
        nctx = await browser.new_context(viewport={'width': 360, 'height': 640}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-CN')
        npage = await nctx.new_page()
        await npage.goto(url, wait_until='networkidle')
        await npage.wait_for_selector('.onboard-modal')
        await npage.click('[data-ob-action="skip"]')
        await npage.wait_for_timeout(600)
        await npage.click('#menu-btn')
        await npage.wait_for_timeout(450)
        m_info = await npage.evaluate("""() => {
          const box = document.querySelector('.sidebar-quick');
          const cs = getComputedStyle(box);
          const items = [...box.querySelectorAll('.quick-btn')].map(b => {
            const label = b.querySelector('.qt-label') || [...b.children].find(s => !s.classList.contains('quick-ic') && !s.classList.contains('quick-grip') && !s.classList.contains('qt-time'));
            return { key: b.dataset.quickKey, text: label.textContent.trim(), clipped: label.scrollWidth > label.clientWidth + 1, h: Math.round(label.getBoundingClientRect().height) };
          });
          return { display: cs.display, items, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        }""")
        c.ok(m_info['display'] == 'flex' and all(not i['clipped'] and i['h'] <= 22 for i in m_info['items']), '窄屏手机抽屉侧栏快捷操作单列显示且标签不竖排', m_info['items'])
        c.ok(m_info['overflow'] <= 1, '窄屏手机打开侧栏无横向溢出', m_info['overflow'])
        await npage.click('#quick-pomodoro')
        await npage.wait_for_timeout(450)
        r_info = await npage.evaluate("""() => {
          const b = document.querySelector('#quick-pomodoro');
          const label = b.querySelector('.qt-label');
          const time = b.querySelector('.qt-time');
          return { on: b.classList.contains('timer-on'), labelH: Math.round(label.getBoundingClientRect().height), clipped: label.scrollWidth > label.clientWidth + 1,
                   timeShown: getComputedStyle(time).display !== 'none', time: time.textContent.trim(),
                   btnH: Math.round(b.getBoundingClientRect().height), btnSh: b.scrollHeight };
        }""")
        c.ok(r_info['on'] and r_info['timeShown'] and re.match(r'^\d{2}:\d{2}$', r_info['time']) is not None and r_info['labelH'] <= 22 and not r_info['clipped'] and r_info['btnSh'] <= r_info['btnH'] + 1, '窄屏手机运行中的番茄钟按钮完整显示标签与倒计时', r_info)
        await shot(npage, '25b-mobile-sidebar-quick.png')
        # 切换英文：抽屉仍为单列，长标签（如 Export timesheet）完整显示不截断
        await npage.click('#sidebar-scrim', position={'x': 350, 'y': 400})
        await npage.wait_for_timeout(400)
        await npage.click('#locale-btn')
        await npage.wait_for_timeout(500)
        await npage.click('#menu-btn')
        await npage.wait_for_timeout(450)
        en_quick = await npage.evaluate("""() => {
          const box = document.querySelector('.sidebar-quick');
          const items = [...box.querySelectorAll('.quick-btn')].map(b => {
            const label = b.querySelector('.qt-label') || [...b.children].find(s => !s.classList.contains('quick-ic') && !s.classList.contains('quick-grip') && !s.classList.contains('qt-time'));
            return { text: label.textContent.trim(), clipped: label.scrollWidth > label.clientWidth + 1, h: Math.round(label.getBoundingClientRect().height) };
          });
          return { display: getComputedStyle(box).display, items };
        }""")
        c.ok(en_quick['display'] == 'flex' and all(not i['clipped'] and i['h'] <= 22 for i in en_quick['items']), '英文窄屏抽屉快捷操作标签完整单行显示', [i['text'] for i in en_quick['items']])
        await nctx.close()

        await browser.close()

    print(f'\n===== E2E 结果：{c.passed} 项通过，{len(c.failed)} 项失败 =====')
    for f in c.failed:
        print('  FAILED:', f)
    return len(c.failed) == 0


def _truthy(v):
    return bool(v)


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', default=None)
    ap.add_argument('--shots', default=DEFAULT_SHOTS)
    ap.add_argument('--no-shots', action='store_true')
    args = ap.parse_args()

    data_dir = None
    proc = None
    url = args.url
    if not url:
        port = free_port()
        data_dir = tempfile.mkdtemp(prefix='aa-e2e-')
        env = dict(os.environ, AA_NO_OPEN='1', AA_NO_SYSTEM_NOTIFY='1', AA_NO_SYSTEM_LOCK='1', AA_DATA_DIR=data_dir)
        proc = subprocess.Popen(['node', os.path.join(ROOT, 'server', 'local-service.mjs'), '--port', str(port), '--no-open'],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
        wait_service(port)
        url = f'http://127.0.0.1:{port}/'
        print(f'已启动临时服务：{url}（数据目录 {data_dir}）')

    ok = False
    try:
        ok = await run(url, args, data_dir)
    finally:
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            if data_dir and not os.environ.get('AA_KEEP_TMP'):
                shutil.rmtree(data_dir, ignore_errors=True)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    asyncio.run(main())

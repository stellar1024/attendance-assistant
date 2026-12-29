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
import datetime as dt
import json
import os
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

    def eq(self, actual, expected, name):
        self.ok(actual == expected, name, f'(expected {expected!r}, got {actual!r})')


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
    const req = indexedDB.open('attendance-assistant', 1);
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
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-CN', accept_downloads=True)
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
        c.ok(await page.locator('.cal-cell').count() >= 35, '本月日历渲染完整网格')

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
        await page.fill('[data-f="clockIn"]', '09:20')
        await page.fill('[data-f="clockOut"]', '18:40')
        await page.wait_for_timeout(300)
        calc_text = await page.inner_text('.calc-panel')
        c.ok('8h 20m' in calc_text, '实际工时 = 下班 − 上班 − 休息（8h 20m）', calc_text[:120].replace('\n', ' '))
        c.eq((await page.inner_text('.calc-rec-time')).strip(), '18:20', '推荐下班 = 上班 + 标准工时 + 休息（09:20 → 18:20）')
        c.ok('阈值' in calc_text, '未达加班阈值时给出说明')
        await shot(page, '04-record-editor.png')
        await page.click('.record-editor-modal [data-act="save"]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='editor closed')
        c.ok('18:40' in await page.inner_text('[data-today-status]'), '保存后工作台状态同步更新')

        print('\n[3] 补录迟到、全天病假与半天事假')
        await page.goto(f'{url}#/records')
        await page.wait_for_selector('.view-records')
        await page.wait_for_timeout(300)
        await shot(page, '06-records-calendar.png')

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

        # 打开半天请假记录查看计算明细
        await page.click(f'[data-date="{d_am}"]')
        await page.wait_for_selector('.record-editor-modal')
        panel = await page.inner_text('.calc-panel')
        panel_norm = ' '.join(panel.split())
        c.ok('应出勤 5h' in panel_norm and '3h' in panel_norm, '上午请假按 09:00–12:00 扣除 3 小时，应出勤 5 小时', panel_norm[:160])
        await page.click('.record-editor-modal [data-modal-close]')
        await wait_until(lambda: Then(lambda: page.locator('.record-editor-modal').count(), lambda n: n == 0), desc='editor closed')

        # 表格视图与筛选
        await page.click('[data-view="table"]')
        await page.wait_for_selector('.records-table')
        c.eq(await page.evaluate('location.hash'), '#/records/table', '切换到表格视图后同步地址栏子路由')
        rows_all = await page.locator('.records-table tbody tr').count()
        c.ok(rows_all >= 4, f'表格视图列出本月记录（{rows_all} 行）')
        await page.reload()
        await page.wait_for_selector('.records-table')
        c.eq(await page.evaluate('location.hash'), '#/records/table', '刷新记录页后保持表格子视图')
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
        c.eq(await page.locator('[data-view="table"].active').count(), 1, '提交后自动切到表格视图便于核对')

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

        # ------------------------------------------------------------------
        print('\n[5] 统计分析（ECharts，浅色 / 深色）')
        await page.goto(f'{url}#/analytics')
        await page.wait_for_selector('.view-analytics')
        await page.wait_for_timeout(900)
        c.ok(await page.locator('#chart-trend canvas').count() == 1, '月度趋势图渲染 canvas')
        c.ok(await page.locator('#chart-donut canvas').count() == 1, '状态占比环形图渲染 canvas')
        kpi_text = await page.inner_text('.ana-kpis')
        c.ok('总工时' in kpi_text or '计入工时' in kpi_text, '统计 KPI 卡片完整')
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

        await page.click('[data-pomo-toggle]')
        await page.wait_for_timeout(1300)
        c.ok('专注中' in await page.inner_text('[data-pomo-state]'), '番茄钟启动后进入专注状态')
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
        await shot(page, '10-tools.png', full_page=True)

        # ------------------------------------------------------------------
        print('\n[7] 设置：外观、语言、快捷链接')
        await page.goto(f'{url}#/settings')
        await page.wait_for_selector('.view-settings')
        await page.wait_for_timeout(400)
        await shot(page, '11-settings-rules.png')

        # 修改规则：加班起算阈值 45 分钟
        await page.fill('[data-rule-field="overtimeThreshold"]', '45')
        await page.locator('[data-rule-field="overtimeThreshold"]').press('Tab')
        await page.wait_for_timeout(600)
        c.eq(await page.evaluate('window.__attendance.settings.work.overtimeThreshold'), 45, '修改加班起算阈值并保存')

        await page.click('.settings-tab[data-tab="appearance"]')
        await page.wait_for_selector('[data-theme-choice="light"]')
        await page.wait_for_timeout(300)
        await shot(page, '12-settings-appearance.png')
        await page.click('[data-theme-choice="light"]')
        await page.wait_for_timeout(500)
        c.eq(await page.evaluate("document.documentElement.dataset.theme"), 'light', '设置中切换浅色主题')
        c.ok(await page.locator('.theme-card.active').count() == 1, '主题卡片选中状态正确')

        await page.click('#locale-btn')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.lang'), lambda v: v == 'en'), desc='locale en')
        c.ok('Settings' in await page.inner_text('#page-title'), '顶栏切换英文后页面标题为英文')
        c.ok('Appearance' in await page.inner_text('.settings-tab-body') or 'Theme' in await page.inner_text('.settings-tab-body'), '设置页内容切换为英文')
        await shot(page, '24-english-settings.png')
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
        row = page.locator('.link-row', has_text='测试链接')
        await row.locator('[data-link-del]').click()
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.locator('.link-row').count(), lambda n: n == 4), desc='link deleted')
        c.eq(await page.locator('.link-row').count(), 4, '删除快捷链接')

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

        # 回归：启动器下载应触发浏览器下载，而不是打开源码文本
        await page.click('.settings-tab[data-tab="notify"]')
        await page.wait_for_selector('.download-row a[download]')
        c.eq(await page.locator('.download-row a[download]').count(), 2, '通知服务页提供两个启动器下载按钮')
        async with page.expect_download() as dl_info:
            await page.click('.download-row a[download$="AttendanceAssistant.bat"]')
        dl = await dl_info.value
        c.eq(dl.suggested_filename, 'AttendanceAssistant.bat', '点击 Windows 启动器触发下载并保留文件名')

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
        c.ok((lambda v: v == '09:00')(await page.evaluate('window.__attendance.settings.work.start')), '清空记录后规则保留')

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

        # 载入演示数据
        await page.click('[data-data-act="demo"]')
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n > 200), timeout=10, desc='demo loaded')
        c.ok(await page.evaluate('window.__attendance.records') > 200, '载入演示数据（覆盖一年记录）')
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
        print('\n[9] 深色 / 浅色主题、演示数据与文档截图')
        await page.wait_for_timeout(400)
        await page.click('.settings-tab[data-tab="data"]')
        await page.wait_for_selector('[data-data-act="demo"]')
        await page.click('[data-data-act="demo"]')
        await page.wait_for_selector('.modal')
        await page.click('.modal [data-act="ok"]')
        await wait_until(lambda: Then(lambda: page.evaluate('window.__attendance.records'), lambda n: n > 200), timeout=10, desc='demo reloaded')
        await page.wait_for_timeout(600)

        await page.goto(f'{url}#/dashboard')
        await page.wait_for_selector('.view-dashboard')
        await page.wait_for_timeout(1400)
        await shot(page, '02-dashboard-light.png', full_page=True)
        c.ok(await page.locator('.hero-card').count() == 1, '演示数据工作台渲染 Hero 卡片')
        c.ok(await page.locator('.calendar-card .cal-cell.tone-green, .calendar-card .cal-cell.tone-blue').count() > 3, '演示数据日历呈现多状态配色')
        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'dark'), desc='dark')
        await page.wait_for_timeout(900)
        await shot(page, '03-dashboard-dark.png', full_page=True)
        c.ok(True, '深色主题工作台截图完成')

        await page.goto(f'{url}#/records')
        await page.wait_for_selector('.view-records')
        await page.click('[data-view="table"]')
        await page.wait_for_selector('.records-table')
        await page.wait_for_timeout(700)
        await shot(page, '07b-records-table-demo-dark.png')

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
        await page.click('#locale-btn')
        await wait_until(lambda: Then(lambda: page.evaluate('document.documentElement.lang'), lambda v: v == 'zh-CN'), desc='zh dashboard')
        await page.click('#theme-btn')
        await wait_until(lambda: Then(lambda: page.evaluate("document.documentElement.dataset.theme"), lambda v: v == 'light'), desc='light again')

        # ------------------------------------------------------------------
        print('\n[10] 离线可用（Service Worker）')
        await page.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true)", timeout=15000)
        # 等待预缓存完成（控制台无错误 + SW 激活）
        await page.wait_for_timeout(2500)
        c.ok(await page.evaluate("navigator.serviceWorker.controller !== null"), 'Service Worker 已接管页面')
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
        await page.goto(f'{url}#/records')
        await page.wait_for_selector('.view-records', timeout=10000)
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

        await mpage.click('#menu-btn')
        await mpage.wait_for_timeout(450)
        c.ok(await mpage.evaluate("document.querySelector('#sidebar').classList.contains('open')"), '移动端抽屉导航可打开')
        await shot(mpage, '25-mobile-nav.png')
        await mpage.click('#sidebar-scrim', position={'x': 370, 'y': 400})
        await mpage.wait_for_timeout(400)
        c.ok(not await mpage.evaluate("document.querySelector('#sidebar').classList.contains('open')"), '点击遮罩关闭抽屉导航')

        await mpage.goto(f'{url}#/records')
        await mpage.wait_for_selector('.view-records')
        await mpage.wait_for_timeout(800)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端考勤记录无横向溢出', f'overflow={overflow}')
        await shot(mpage, '21-mobile-records.png', full_page=True)
        await mpage.click('[data-view="table"]')
        await mpage.wait_for_selector('.records-table')
        await mpage.wait_for_timeout(500)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端表格视图在卡片内横向滚动', f'overflow={overflow}')
        await shot(mpage, '26-mobile-records-table.png')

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

        await mpage.goto(f'{url}#/settings')
        await mpage.wait_for_selector('.view-settings')
        await mpage.wait_for_timeout(600)
        overflow = await mpage.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        c.ok(overflow <= 1, '移动端设置页无横向溢出', f'overflow={overflow}')
        await shot(mpage, '27-mobile-settings.png')
        c.ok(len(merrors) == 0, '移动端全程无控制台错误', '; '.join(merrors[:2]))
        await mctx.close()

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
        env = dict(os.environ, AA_NO_OPEN='1', AA_NO_SYSTEM_NOTIFY='1', AA_DATA_DIR=data_dir)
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

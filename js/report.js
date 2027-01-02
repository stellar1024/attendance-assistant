/**
 * 月度工时单：可打印 / 一键导出 PDF 的可审计报表。
 * 数据与工作台同源（engine.summarizePeriod / calcRecord），保证口径一致；
 * 渲染为独立视图 #/report/YYYY-MM，打印样式见 css/report.css。
 */
import { icon } from './icons.js';
import {
  t, fmtDate, fmtDateTime, fmtDuration, fmtSigned, weekdayShort, weekdayNarrow,
  statusLabel, leaveTypeLabel, leaveModeLabel, holidayName, sourceLabel, profileName, recordNote,
} from './i18n.js';
import { monthRange, todayStr } from './calc.js';
import { escapeHtml, toast, confirmDialog } from './ui.js';
import { APP_VERSION } from './defaults.js';
import { buildReconcileModel } from './reconcile.js';

/* --------------------------- PDF 导出（本地依赖懒加载） --------------------------- */
const scriptCache = new Map();

function loadScriptOnce(src) {
  if (scriptCache.has(src)) return scriptCache.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`load failed: ${src}`));
    document.head.appendChild(s);
  });
  scriptCache.set(src, p);
  return p;
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** 文件名时间戳：YYYYMMDD-HHmm（本地时间） */
function pdfStamp(d) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

/** 电子印章：仿公章朱红印泥（双环 + 五角星 + 弧形单位名 + 横排章名 + 防伪编号），
 *  带印泥浓淡渐变、缺墨颗粒与边缘毛糙；SVG 内联，随报表一起进入打印与 PDF */
function sealSvg(locale, code) {
  const en = locale === 'en';
  const top = t('report.sealTop');
  const bottom = t('report.sealBottom');
  const topSize = en ? 5.6 : 11.6;
  const topSpacing = en ? 0.15 : 0.5;
  const bottomSize = en ? 10.6 : 11.2;
  const bottomSpacing = en ? 2.4 : 1.4;
  const serial = String(code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const ink = 'url(#report-seal-ink)';
  const font = "'Songti SC','STSong','SimSun','Noto Serif CJK SC','Source Han Serif SC',Georgia,serif";
  const star = '60,43.1 62.79,51.67 71.79,51.67 64.51,56.97 67.29,65.53 60,60.24 52.71,65.53 55.49,56.97 48.21,51.67 57.21,51.67';
  return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
    <defs>
      <path id="report-seal-arc" d="M 28.2 43.1 A 36 36 0 0 1 91.8 43.1"/>
      <radialGradient id="report-seal-ink" cx="44%" cy="40%" r="64%">
        <stop offset="0" stop-color="#d33126"/>
        <stop offset="0.55" stop-color="#c5251c"/>
        <stop offset="1" stop-color="#ab1a13"/>
      </radialGradient>
      <filter id="report-seal-grain" x="-4%" y="-4%" width="108%" height="108%">
        <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="17" result="n"/>
        <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.85 0.55 0.35 0 0.3" result="a"/>
        <feComponentTransfer in="a" result="a2"><feFuncA type="table" tableValues="0.5 0.8 1 1"/></feComponentTransfer>
        <feComposite in="SourceGraphic" in2="a2" operator="in" result="tex"/>
        <feDisplacementMap in="tex" in2="n" scale="0.8" xChannelSelector="R" yChannelSelector="G"/>
      </filter>
    </defs>
    <g filter="url(#report-seal-grain)">
      <circle cx="60" cy="60" r="55.4" fill="none" stroke="${ink}" stroke-width="3.2"/>
      <circle cx="60" cy="60" r="50.7" fill="none" stroke="${ink}" stroke-width="0.9"/>
      <text font-family="${font}" font-size="${topSize}" font-weight="700" fill="${ink}" letter-spacing="${topSpacing}">
        <textPath href="#report-seal-arc" startOffset="50%" text-anchor="middle">${escapeHtml(top)}</textPath>
      </text>
      <polygon fill="${ink}" points="${star}"/>
      <text x="60" y="82" text-anchor="middle" font-family="${font}" font-size="${bottomSize}" font-weight="700" fill="${ink}" letter-spacing="${bottomSpacing}">${escapeHtml(bottom)}</text>
      <line x1="43" y1="86.6" x2="77" y2="86.6" stroke="${ink}" stroke-width="0.7" stroke-linecap="round"/>
      <text x="60" y="96.2" text-anchor="middle" font-family="ui-monospace,'SF Mono',Menlo,Consolas,monospace" font-size="5.8" font-weight="700" fill="${ink}" letter-spacing="0.6">${serial ? `NO.${escapeHtml(serial)}` : ''}</text>
    </g>
  </svg>`;
}

/**
 * 一键导出 PDF：把报表克隆到离屏舞台（固定 920px 浅色版式）→ html2canvas 截取 → jsPDF 按 A4 分页写入并直接下载。
 * 不经过系统打印对话框；离屏渲染不触碰可见页面，导出期间页面不会收缩或闪动。
 * 分页时尽量落在表格行 / 区块边界，避免把一行拆到两页。
 */
async function exportReportPdf({ pageEl, name, monthKey, now }) {
  await loadScriptOnce('./vendor/html2canvas.min.js');
  await loadScriptOnce('./vendor/jspdf.umd.min.js');
  const html2canvas = window.html2canvas;
  const JsPDF = window.jspdf && window.jspdf.jsPDF;
  if (!html2canvas || !JsPDF) throw new Error('pdf libs unavailable');

  /* 离屏舞台：克隆当前报表节点，用 .pdf-stage 固定浅色桌面版式；
     可见页面（可能深色 / 窄屏）全程不受影响，不会闪动 */
  const stage = document.createElement('div');
  stage.className = 'pdf-stage';
  stage.setAttribute('aria-hidden', 'true');
  const clone = pageEl.cloneNode(true);
  clone.removeAttribute('data-report-page');
  stage.appendChild(clone);
  document.body.appendChild(stage);

  let canvas;
  let relBreaks = [];
  let pageWidth = 0;
  try {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const pageRect = clone.getBoundingClientRect();
    pageWidth = pageRect.width;
    const seen = new Set();
    for (const el of clone.querySelectorAll('.report-head, .report-section, .report-table tbody tr, .report-foot')) {
      const r = el.getBoundingClientRect();
      for (const v of [r.top - pageRect.top, r.bottom - pageRect.top]) {
        const key = Math.round(v);
        if (key > 0 && !seen.has(key)) { seen.add(key); relBreaks.push(v); }
      }
    }
    relBreaks.sort((a, b) => a - b);
    canvas = await html2canvas(clone, {
      scale: 2,
      backgroundColor: '#ffffff',
      logging: false,
      useCORS: true,
    });
  } finally {
    stage.remove();
  }

  const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  pdf.setProperties({
    title: `${t('report.title')} · ${name} · ${monthKey}`,
    subject: t('report.sub'),
    author: name,
    creator: `${t('app.name')} v${APP_VERSION}`,
  });

  const pageW = 210;
  const pageH = 297;
  const margin = 10;
  const contentW = pageW - margin * 2;
  const contentH = pageH - margin * 2;
  const pxPerMm = canvas.width / contentW;
  const pagePx = Math.floor(contentH * pxPerMm);
  const k = pageWidth ? canvas.width / pageWidth : 1;
  const breaks = relBreaks.map((v) => v * k).filter((b) => b > 0 && b < canvas.height);

  let y = 0;
  let first = true;
  while (y < canvas.height - 1) {
    let end = Math.min(canvas.height, y + pagePx);
    if (end < canvas.height) {
      const minBreak = y + pagePx * 0.45;
      let best = 0;
      for (const b of breaks) {
        if (b <= end && b > minBreak && b > best) best = b;
      }
      if (best > y) end = best;
    }
    const h = end - y;
    if (h <= 0) break;
    const slice = document.createElement('canvas');
    slice.width = canvas.width;
    slice.height = h;
    const sctx = slice.getContext('2d');
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, slice.width, h);
    sctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
    const img = slice.toDataURL('image/jpeg', 0.92);
    if (!first) pdf.addPage();
    pdf.addImage(img, 'JPEG', margin, margin, contentW, h / pxPerMm);
    first = false;
    y = end;
  }

  const safeName = String(name || '').replace(/[\\/:*?"<>|\s]+/g, '') || t('report.fallbackName');
  const fileName = t('report.pdfFileName', { name: safeName, month: monthKey, stamp: pdfStamp(now) });
  pdf.save(fileName);
  return fileName;
}

function parseMonthParam(sub) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(sub || '').split('?')[0]);
  if (!m) return null;
  const year = Number(m[1]);
  const monthIndex = Number(m[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return null;
  return { year, monthIndex, label: `${m[1]}-${m[2]}` };
}

/** 来源标记：?from=settings → 返回设置（数据与备份）；?from=records → 返回考勤；否则返回首页 */
function parseFromParam(sub) {
  const q = String(sub || '').split('?')[1] || '';
  if (/(?:^|&)from=settings(?:&|$)/.test(q)) return 'settings';
  if (/(?:^|&)from=records(?:&|$)/.test(q)) return 'records';
  if (/(?:^|&)from=reconcile(?:&|$)/.test(q)) return 'reconcile';
  return 'dashboard';
}

function shiftMonth({ year, monthIndex }, delta) {
  const d = new Date(year, monthIndex + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 报表「备注」列：请假 / 节假日 / 原始备注合并展示 */
function noteFor(rec, c) {
  const parts = [];
  if (c.type === 'leave') {
    const seg = c.leaveMode && c.leaveMode !== 'full'
      ? ` · ${leaveModeLabel(c.leaveMode)}` : '';
    const amt = c.leaveApplied || c.leaveMinutes
      ? `${t('punct.lparen')}−${fmtDuration(c.leaveApplied || c.leaveMinutes)}${t('punct.rparen')}` : '';
    parts.push(`${leaveTypeLabel(rec?.leaveType)}${seg}${amt}`);
  }
  if (c.meta.kind === 'holiday' && c.meta.holidayName) parts.push(holidayName(c.meta.holidayName));
  if (rec?.note) parts.push(recordNote(rec));
  return parts.join(' · ');
}

export function renderReport(ctx) {
  const view = ctx.container;
  const now = ctx.now();
  const today = todayStr(now);
  const hashSub = location.hash.split('/')[2] || '';
  const month = parseMonthParam(hashSub) || {
    year: now.getFullYear(), monthIndex: now.getMonth(), label: today.slice(0, 7),
  };
  const from = parseFromParam(hashSub);
  const settings = ctx.settings;
  const engine = ctx.engine;
  const w = settings.work;
  const range = monthRange(month.year, month.monthIndex);
  const summary = engine.summarizePeriod(range.start, range.end, ctx.records, today);
  const monthTitle = fmtDate(`${month.label}-01`, 'monthYear');

  const name = profileName(settings.profile) || t('common.unknown');
  const generatedAt = fmtDateTime(now.toISOString());
  const breakText = w.breakEnabled
    ? `${w.breakStart}–${w.breakEnd}`
    : t('common.disabled');
  const break2Text = w.break2Enabled
    ? `${w.break2Start}–${w.break2End}`
    : t('common.disabled');
  const workdayText = (w.workdays || []).map((d) => weekdayNarrow(d)).join(' ');

  /* ------------------------------ 规则摘要 ------------------------------ */
  const ruleItems = [
    [t('rules.workStart'), w.start],
    [t('rules.workEnd'), w.end],
    [t('rules.flexEnd'), w.flexEnd],
    [t('rules.breakEnabled'), breakText],
    [t('rules.break2Enabled'), break2Text],
    [t('rules.standard'), `${(w.standardMinutes / 60).toFixed(w.standardMinutes % 60 ? 1 : 0)} ${t('common.hours')}`],
    [t('rules.overtimeThreshold'), `${w.overtimeThreshold} ${t('common.minutes')}`],
    ...[['workday', 'workdayOtRate', 'workdayOtCounted'], ['rest', 'restOtRate', 'restOtCounted'], ['holiday', 'holidayOtRate', 'holidayOtCounted']].map(([tier, rk, ck]) => [
      t(`rules.otTier.${tier}`),
      `${Number(w[rk]) === 0 ? t('rules.otRateUnpaid') : t('rules.otRateN', { n: w[rk] })} · ${t(w[ck] ? 'rules.otCountedShortIn' : 'rules.otCountedShortOut')}`,
    ]),
    [t('rules.workdays'), workdayText],
    [t('rules.paydayDay'), t('report.paydayValue', { n: settings.payday?.day })],
    [t('data.trackingStart'), settings.trackingStartDate || '—'],
    [t('rules.break2AfterOvertime'), t(w.break2AfterOvertime ? 'common.yes' : 'common.no')],
  ];
  const rulesHtml = ruleItems.map(([k, v]) => `
    <div class="report-rule">
      <span class="report-rule-k">${escapeHtml(k)}</span>
      <span class="report-rule-v">${escapeHtml(String(v))}</span>
    </div>`).join('');

  /* ------------------------------ 汇总指标 ------------------------------ */
  const sumItems = [
    [t('dash.kpiTotal'), fmtDuration(summary.counted)],
    [t('dash.kpiAvgDaily'), fmtDuration(summary.avgDaily)],
    [t('dash.kpiExpected'), fmtDuration(summary.expected)],
    [t('dash.kpiBalance'), fmtSigned(summary.balance)],
    [t('dash.kpiAttendance'), `${summary.attendanceDays} ${t('common.days')}`],
    [t('dash.kpiOvertime'), fmtDuration(summary.overtime)],
    [t('report.payMinutes'), fmtDuration(summary.payMinutes || 0)],
  ];
  const sumsHtml = sumItems.map(([k, v]) => `
    <div class="report-sum">
      <div class="report-sum-k">${escapeHtml(k)}</div>
      <div class="report-sum-v">${escapeHtml(v)}</div>
    </div>`).join('');

  /* ------------------------------ 对账摘要 ------------------------------ */
  const reconModel = buildReconcileModel({
    engine, settings, recordsByDate: ctx.recordsByDate, month: month.label, today,
    nowMin: now.getHours() * 60 + now.getMinutes(),
  });
  const reconMeta = settings.reconcile?.reports?.[month.label] || null;
  const reconLog = Array.isArray(settings.reconcile?.log?.[month.label]) ? settings.reconcile.log[month.label] : [];
  const reconStale = Boolean(reconMeta && reconMeta.digest && reconMeta.digest !== reconModel.digest);
  const reconStatus = reconMeta
    ? (reconMeta.status === 'reviewed'
      ? { cls: 'verified', text: t('report.reconVerified') }
      : { cls: 'draft', text: t('report.reconDraft') })
    : { cls: 'none', text: t('report.reconNotGenerated') };
  const reconSourceMap = Object.fromEntries(reconModel.sources.map((x) => [x.key, x.count]));
  const reconSourceParts = ['ocr', 'table', 'manual'].map((k) => `${sourceLabel(k)} ${reconSourceMap[k] || 0}`);
  if (reconSourceMap.demo) reconSourceParts.push(`${sourceLabel('demo')} ${reconSourceMap.demo}`);
  const reconSourceText = reconSourceParts.join(' · ');
  const reconLogLabel = (entry) => {
    if (entry.action === 'ot') return t('recon.res.restPunch');
    if (entry.action === 'ack') return t(`recon.res.${entry.type}`);
    return t(`recon.res.${entry.action}`);
  };
  const reconLogHtml = reconLog.length
    ? `<div class="report-recon-log">${reconLog.slice(-10).reverse().map((entry) => `
        <div><b>${escapeHtml(fmtDate(entry.date, 'monthDay'))}</b> · ${escapeHtml(t(`recon.type.${entry.type}`))} · ${escapeHtml(reconLogLabel(entry))}</div>`).join('')}</div>`
    : `<div class="report-recon-log-empty">${escapeHtml(t('report.reconLogEmpty'))}</div>`;
  const reconSectionHtml = `
        <section class="report-section report-recon-section">
          <h2 class="report-h2">${t('report.reconcile')}</h2>
          <div class="report-recon-grid">
            <div class="report-recon-item">
              <div class="report-recon-k">${t('report.reconStatus')}</div>
              <div class="report-recon-v"><span class="report-recon-pill ${reconStatus.cls}">${escapeHtml(reconStatus.text)}</span></div>
            </div>
            <div class="report-recon-item">
              <div class="report-recon-k">${t('report.reconGenerated')}</div>
              <div class="report-recon-v">${escapeHtml(reconMeta ? fmtDateTime(reconMeta.generatedAt) : '—')}</div>
            </div>
            <div class="report-recon-item">
              <div class="report-recon-k">${t('report.reconChecksum')}</div>
              <div class="report-recon-v recon-mono">${escapeHtml(reconModel.digest)}</div>
            </div>
            <div class="report-recon-item">
              <div class="report-recon-k">${t('report.reconResolved')}</div>
              <div class="report-recon-v">${reconLog.length}</div>
            </div>
            <div class="report-recon-item">
              <div class="report-recon-k">${t('report.reconPending')}</div>
              <div class="report-recon-v">${reconModel.pending}</div>
            </div>
            <div class="report-recon-item">
              <div class="report-recon-k">${t('report.reconSources')}</div>
              <div class="report-recon-v">${escapeHtml(reconSourceText)}</div>
            </div>
          </div>
          ${reconStale ? `<div class="report-recon-warn">${escapeHtml(t('report.reconStaleNote'))}</div>` : ''}
          ${!reconMeta ? `<p class="report-note-line">${icon('info', 13)} ${escapeHtml(t('report.reconLiveNote'))}</p>` : ''}
          <h2 class="report-h2" style="margin-top:12px">${t('report.reconLog')}</h2>
          ${reconLogHtml}
        </section>`;

  /* ------------------------------ 逐日明细 ------------------------------ */
  const rowsHtml = summary.days.map((c) => {
    const rec = ctx.recordsByDate.get(c.date) || null;
    const inMonthFuture = c.date > today;
    const showIn = c.clockIn || '';
    const showOut = c.clockOut || (c.inProgress ? t('status.working') : '');
    const leaveShown = c.type === 'leave';
    const workedText = leaveShown
      ? `−${fmtDuration(c.leaveApplied || c.leaveMinutes || 0)}`
      : (c.tracked || rec ? fmtDuration(c.worked) : '—');
    const settledText = c.settled ? fmtDuration(c.counted) : '—';
    const otText = c.overtime > 0 ? `+${fmtDuration(c.overtime)}` : '—';
    const lateText = c.late > 0 ? fmtDuration(c.late) : '—';
    const earlyText = c.early > 0 ? fmtDuration(c.early) : '—';
    const status = inMonthFuture && !rec
      ? t('status.upcoming')
      : statusLabel(c.status);
    return `<tr class="rep-row-${c.status}">
      <td class="mono">${c.date}</td>
      <td class="nowrap">${escapeHtml(weekdayShort(c.date))}</td>
      <td class="mono">${escapeHtml(showIn || '—')}</td>
      <td class="mono">${escapeHtml(showOut || '—')}</td>
      <td class="mono">${escapeHtml(workedText)}</td>
      <td class="mono">${escapeHtml(fmtDuration(c.expected))}</td>
      <td class="mono">${escapeHtml(settledText)}</td>
      <td class="mono">${escapeHtml(otText)}</td>
      <td class="mono">${escapeHtml(lateText)}</td>
      <td class="mono">${escapeHtml(earlyText)}</td>
      <td class="rep-status">${escapeHtml(status)}</td>
      <td class="report-note">${escapeHtml(noteFor(rec, c))}</td>
    </tr>`;
  }).join('');

  const headCells = [
    t('report.colDate'), t('report.colWeek'), t('report.colIn'), t('report.colOut'),
    t('report.colWorked'), t('report.colExpected'), t('report.colCounted'), t('report.colOvertime'),
    t('report.colLate'), t('report.colEarly'), t('report.colStatus'), t('report.colNote'),
  ].map((h) => `<th>${escapeHtml(h)}</th>`).join('');

  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);

  view.innerHTML = `
    <div class="view view-report">
      <div class="report-toolbar">
        <button type="button" class="btn btn-ghost btn-sm" data-report-back>${icon('chevronLeft', 15)} ${from === 'settings' ? t('report.backSettings') : from === 'records' ? t('report.backRecords') : from === 'reconcile' ? t('report.backReconcile') : t('report.back')}</button>
        <div class="report-month-nav">
          <button type="button" class="icon-btn" data-report-month="${prev}" aria-label="${t('cal.prev')}">${icon('chevronLeft', 17)}</button>
          <span class="report-month-label">${escapeHtml(monthTitle)}</span>
          <button type="button" class="icon-btn" data-report-month="${next}" aria-label="${t('cal.next')}">${icon('chevronRight', 17)}</button>
        </div>
        <span class="flex-spacer"></span>
        <button type="button" class="btn btn-soft btn-sm" data-report-print title="${escapeHtml(t('report.printHint'))}">${icon('printer', 15)} ${t('report.print')}</button>
        <button type="button" class="btn btn-primary btn-sm" data-report-pdf title="${escapeHtml(t('report.pdfHint'))}">${icon('file', 15)} ${t('report.pdf')}</button>
      </div>

      <article class="report-page" data-report-page>
        <header class="report-head">
          <div>
            <h1 class="report-title">${t('report.title')}</h1>
            <p class="report-sub">${escapeHtml(t('report.sub'))}</p>
          </div>
          <div class="report-meta">
            <div><span>${t('report.profile')}</span><b>${escapeHtml(name)}</b></div>
            <div><span>${t('report.month')}</span><b>${escapeHtml(monthTitle)}</b></div>
            <div><span>${t('report.generated')}</span><b>${escapeHtml(generatedAt)}</b></div>
          </div>
        </header>

        <section class="report-section">
          <h2 class="report-h2">${t('report.rules')}</h2>
          <div class="report-rules">${rulesHtml}</div>
        </section>

        <section class="report-section">
          <h2 class="report-h2">${t('report.summary')}</h2>
          <div class="report-sums">${sumsHtml}</div>
          <p class="report-note-line">${icon('info', 13)} ${escapeHtml(t('dash.settledNote', { n: summary.settledWorkdays }))}</p>
        </section>

        ${reconSectionHtml}

        <section class="report-section">
          <h2 class="report-h2">${t('report.detail')}</h2>
          <div class="report-table-wrap">
            <table class="report-table">
              <thead><tr>${headCells}</tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </section>

        <footer class="report-foot">
          <div class="report-foot-text">
            <p>${escapeHtml(t('report.footnote'))}</p>
            <p class="report-foot-meta">${escapeHtml(t('app.name'))} · v${APP_VERSION} · ${escapeHtml(generatedAt)}</p>
          </div>
        </footer>
        <div class="report-seal" role="img" aria-label="${escapeHtml(t('report.sealAria'))}">${sealSvg(ctx.locale, reconModel.digest)}</div>
      </article>
    </div>`;

  view.onclick = (e) => {
    const target = e.target.closest('button, [data-report-month]');
    if (!target) return;
    if (target.hasAttribute('data-report-back')) {
      if (from === 'settings') ctx.navigate('#/settings/data');
      else if (from === 'records') ctx.navigate('#/records');
      else if (from === 'reconcile') ctx.navigate(`#/reconcile/${month.label}`);
      else ctx.navigate('#/dashboard');
      return;
    }
    if (target.hasAttribute('data-report-print')) {
      toast(t('report.printHint'), 'info');
      window.print();
      return;
    }
    if (target.hasAttribute('data-report-pdf')) {
      if (target.disabled) return;
      const pageEl = view.querySelector('[data-report-page]');
      if (!pageEl) return;
      confirmDialog({
        title: t('report.pdfConfirmTitle'),
        message: escapeHtml(t('report.pdfConfirmBody')),
        confirmText: t('report.pdfConfirmOk'),
        iconName: 'file',
        onConfirm: () => {
          if (target.disabled) return;
          target.disabled = true;
          toast(t('report.pdfGenerating'), 'info');
          exportReportPdf({ pageEl, name, monthKey: month.label, now })
            .then(() => toast(t('report.pdfDone'), 'success'))
            .catch((err) => {
              console.error('[report] pdf export failed', err);
              toast(t('report.pdfFailed'), 'error');
            })
            .finally(() => { target.disabled = false; });
        },
      });
      return;
    }
    const m = target.dataset.reportMonth;
    if (m) {
      const suffix = from === 'settings' ? '?from=settings' : from === 'records' ? '?from=records' : from === 'reconcile' ? '?from=reconcile' : '';
      ctx.navigate(`#/report/${m}${suffix}`);
    }
  };

  return () => { view.onclick = null; };
}

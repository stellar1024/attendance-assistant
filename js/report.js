/**
 * 月度工时单：可打印 / 存为 PDF 的可审计报表。
 * 数据与工作台同源（engine.summarizePeriod / calcRecord），保证口径一致；
 * 渲染为独立视图 #/report/YYYY-MM，打印样式见 css/report.css。
 */
import { icon } from './icons.js';
import {
  t, fmtDate, fmtDateTime, fmtDuration, fmtSigned, weekdayShort, weekdayNarrow,
  statusLabel, leaveTypeLabel, leaveModeLabel, holidayName,
} from './i18n.js';
import { monthRange, todayStr } from './calc.js';
import { escapeHtml, toast } from './ui.js';
import { APP_VERSION } from './defaults.js';

function parseMonthParam(sub) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(sub || '').split('?')[0]);
  if (!m) return null;
  const year = Number(m[1]);
  const monthIndex = Number(m[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return null;
  return { year, monthIndex, label: `${m[1]}-${m[2]}` };
}

/** 来源标记：?from=settings → 返回设置（数据与备份），否则返回首页 */
function parseFromParam(sub) {
  const q = String(sub || '').split('?')[1] || '';
  return /(?:^|&)from=settings(?:&|$)/.test(q) ? 'settings' : 'dashboard';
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
      ? `（−${fmtDuration(c.leaveApplied || c.leaveMinutes)}）` : '';
    parts.push(`${leaveTypeLabel(rec?.leaveType)}${seg}${amt}`);
  }
  if (c.meta.kind === 'holiday' && c.meta.holidayName) parts.push(holidayName(c.meta.holidayName));
  if (rec?.note) parts.push(rec.note);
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

  const name = (settings.profile?.name || '').trim() || t('common.unknown');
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
      <td>${escapeHtml(status)}</td>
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
        <button type="button" class="btn btn-ghost btn-sm" data-report-back>${icon('chevronLeft', 15)} ${from === 'settings' ? t('report.backSettings') : t('report.back')}</button>
        <div class="report-month-nav">
          <button type="button" class="icon-btn" data-report-month="${prev}" aria-label="${t('cal.prev')}">${icon('chevronLeft', 17)}</button>
          <span class="report-month-label">${escapeHtml(monthTitle)}</span>
          <button type="button" class="icon-btn" data-report-month="${next}" aria-label="${t('cal.next')}">${icon('chevronRight', 17)}</button>
        </div>
        <span class="flex-spacer"></span>
        <button type="button" class="btn btn-soft btn-sm" data-report-print>${icon('printer', 15)} ${t('report.print')}</button>
        <button type="button" class="btn btn-primary btn-sm" data-report-pdf>${icon('file', 15)} ${t('report.pdf')}</button>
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
          <p>${escapeHtml(t('report.footnote'))}</p>
          <p class="report-foot-meta">${escapeHtml(t('app.name'))} · v${APP_VERSION} · ${escapeHtml(generatedAt)}</p>
        </footer>
      </article>
    </div>`;

  view.onclick = (e) => {
    const target = e.target.closest('button, [data-report-month]');
    if (!target) return;
    if (target.hasAttribute('data-report-back')) {
      ctx.navigate(from === 'settings' ? '#/settings/data' : '#/dashboard');
      return;
    }
    if (target.hasAttribute('data-report-print') || target.hasAttribute('data-report-pdf')) {
      const pdf = target.hasAttribute('data-report-pdf');
      if (pdf) toast(t('report.pdfHint'), 'info');
      else toast(t('report.printHint'), 'info');
      window.print();
      return;
    }
    const m = target.dataset.reportMonth;
    if (m) ctx.navigate(`#/report/${m}${from === 'settings' ? '?from=settings' : ''}`);
  };

  return () => { view.onclick = null; };
}

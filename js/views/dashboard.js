/** 首页：今日打卡、工时概览、考勤记录明细、本月日历、发薪倒计时与节假日 */
import { icon } from '../icons.js';
import {
  t, fmtDate, fmtDuration, fmtSigned, fmtMinutesToClock, statusLabel, typeLabel, leaveTypeLabel, leaveModeLabel,
  holidayName, weekdayNarrow, weekdayShort, weekdayLong, greetingKey, fmtDateRangeShort,
} from '../i18n.js';
import {
  todayStr, monthRange, addMonths, daysBetween, minutesToTime, STATUS_META,
} from '../calc.js';
import { escapeHtml, renderEmpty } from '../ui.js';
import { openRecordEditor } from '../record-editor.js';
import { openOcrModal } from '../ocr-modal.js';
import { clone, RECORD_PAGE_SIZES } from '../defaults.js';


function toneForBalance(balance) {
  return balance > 0 ? 'pos' : balance < 0 ? 'neg' : 'flat';
}

export function renderDashboard(ctx) {
  const view = ctx.container;
  const state = ctx.ui;
  const now = ctx.now();
  const today = todayStr(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const engine = ctx.engine;
  const settings = ctx.settings;
  const todayRec = ctx.recordsByDate.get(today) || null;
  const todayCalc = engine.calcRecord(todayRec || { date: today, type: 'auto' }, today, nowMin, { forceTrack: true });
  const curMonth = { year: now.getFullYear(), month: now.getMonth() };
  const monthLabelNow = `${curMonth.year}-${String(curMonth.month + 1).padStart(2, '0')}`;
  if (!state.dashMonth) state.dashMonth = monthLabelNow;
  const [calYear, calMonth] = state.dashMonth.split('-').map(Number);
  const calMonthIndex = calMonth - 1;
  const isCurrentCalMonth = state.dashMonth === monthLabelNow;
  const mRange = monthRange(curMonth.year, curMonth.month);
  const summary = engine.summarizePeriod(mRange.start, mRange.end, ctx.records, today);

  /* ---------------------------- 顶部问候与备份提醒 ---------------------------- */
  const greeting = t(greetingKey(now));
  const name = (settings.profile?.name || '').trim();
  const greetingText = name ? t('dash.hello', { greeting, name }) : t('dash.helloAnon', { greeting });
  const weekdayTxt = weekdayLong(today);
  const curHm = minutesToTime(nowMin);

  const hasRecords = ctx.records.length > 0;
  const lastBackup = settings.lastBackupAt ? new Date(settings.lastBackupAt).getTime() : 0;
  const backupOld = lastBackup ? (Date.now() - lastBackup > 14 * 86400000) : false;
  const showBackupBanner = hasRecords && !state.backupDismissed && (!lastBackup || backupOld);
  const bannerHtml = showBackupBanner ? `
    <div class="backup-banner">
      <span class="backup-banner-ic">${icon('shield', 18)}</span>
      <span class="backup-banner-text">${escapeHtml(lastBackup ? t('dash.backupOld') : t('dash.backupNever'))}</span>
      <span class="flex-spacer"></span>
      <button type="button" class="btn btn-sm btn-soft" data-act="backup-now">${icon('download', 15)} ${t('dash.backupNow')}</button>
      <button type="button" class="btn btn-sm btn-ghost" data-act="backup-later">${t('dash.backupLater')}</button>
    </div>` : '';

  /* ---------------------------- 今日打卡 Hero ---------------------------- */
  const isFullLeave = todayRec?.type === 'leave' && (todayRec.leaveMode || 'full') === 'full';
  const hasIn = Boolean(todayRec?.clockIn);
  const hasOut = Boolean(todayRec?.clockOut);
  let primaryAction = 'edit';
  if (!isFullLeave) {
    if (!hasIn && !hasOut) primaryAction = 'in';
    else if (hasIn && !hasOut) primaryAction = 'out';
  }
  let statusLine = t('dash.notClocked');
  if (isFullLeave) statusLine = `${leaveTypeLabel(todayRec.leaveType)} · ${t('leaveMode.full')}`;
  else if (hasIn && !hasOut) statusLine = t('dash.clockedInAt', { time: todayRec.clockIn });
  else if (hasIn && hasOut) statusLine = t('dash.clockedOutDone', { time: todayRec.clockOut });
  else if (hasOut && !hasIn) statusLine = t('status.missing');

  const targetMin = todayCalc.expected > 0
    ? todayCalc.expected
    : (todayCalc.inProgress ? (todayCalc.standard || settings.work.standardMinutes) : 0);
  const liveCalc = hasIn && !hasOut
    ? engine.calcRecord({ ...todayRec, clockOut: curHm }, today, nowMin, { forceTrack: true })
    : todayCalc;
  const liveWorked = hasIn && !hasOut ? liveCalc.worked : todayCalc.worked;
  const ringTarget = targetMin || (hasIn ? 1 : 0);
  const pctRaw = ringTarget > 0 ? Math.round((liveWorked / ringTarget) * 100) : 0;
  const pctClamped = Math.max(0, Math.min(1, ringTarget > 0 ? liveWorked / ringTarget : 0));
  const R = 52;
  const CIRC = 2 * Math.PI * R;
  const dashOffset = CIRC * (1 - pctClamped);

  let recBoxHtml = '';
  const recEnd = todayCalc.recommendedEnd;
  if (hasIn && !hasOut && recEnd !== null) {
    const diff = recEnd - nowMin;
    const hint = diff > 0 ? t('dash.untilOff', { d: fmtDuration(diff) }) : t('dash.overtimeBy', { d: fmtDuration(-diff) });
    recBoxHtml = `
      <div class="hero-rec-label">${t('dash.recommendedOff')}</div>
      <div class="hero-rec-time">${fmtMinutesToClock(recEnd)}</div>
      <div class="hero-rec-hint ${diff <= 0 ? 'over' : ''}" data-today-rechint>${escapeHtml(hint)}</div>`;
  } else if (hasIn && hasOut) {
    recBoxHtml = `
      <div class="hero-rec-label">${t('dash.counted')}</div>
      <div class="hero-rec-time">${fmtDuration(todayCalc.counted)}</div>
      <div class="hero-rec-hint ${todayCalc.balance < 0 ? 'over' : ''}">${escapeHtml(t('dash.actualShort', { raw: fmtDuration(todayCalc.worked), ot: fmtDuration(todayCalc.overtime) }))}</div>`;
  } else if (isFullLeave) {
    recBoxHtml = `
      <div class="hero-rec-label">${t('editor.expected')}</div>
      <div class="hero-rec-time">${fmtDuration(todayCalc.expected)}</div>
      <div class="hero-rec-hint">${escapeHtml(leaveTypeLabel(todayRec.leaveType))} · ${escapeHtml(leaveModeLabel(todayRec.leaveMode))}</div>`;
  } else if (!hasIn) {
    recBoxHtml = `
      <div class="hero-rec-label">${t('dash.recommendedOff')}</div>
      <div class="hero-rec-time">--:--</div>
      <div class="hero-rec-hint">${escapeHtml(!todayCalc.meta.scheduled ? t('dash.restDayNote') : t('dash.noRec'))}</div>`;
  }

  const primaryBtn = primaryAction === 'in'
    ? `<button type="button" class="btn btn-hero btn-lg" data-punch="in">${icon('sunrise', 19)} ${t('dash.clockIn')}</button>`
    : primaryAction === 'out'
      ? `<button type="button" class="btn btn-hero btn-lg" data-punch="out">${icon('sunset', 19)} ${t('dash.clockOut')}</button>`
      : `<button type="button" class="btn btn-hero btn-lg" data-edit-today>${icon('edit', 17)} ${t('dash.editToday')}</button>`;
  const ghostEdit = primaryAction !== 'edit'
    ? `<button type="button" class="btn btn-hero-ghost" data-edit-today>${icon('edit', 16)} ${t('dash.editToday')}</button>`
    : '';

  const scheduledToday = todayCalc.meta.scheduled;
  const progressLabel = targetMin > 0 ? t('dash.progressOf', { done: fmtDuration(liveWorked), target: fmtDuration(targetMin) }) : t('dash.restDayNote');

  /* ---------------------------- 概览 KPI ---------------------------- */
  const balanceTone = toneForBalance(summary.balance);
  const balanceWord = summary.balance > 0 ? t('dash.surplus') : summary.balance < 0 ? t('dash.deficit') : t('dash.even');
  const kpiHtml = `
    <div class="card overview-card">
      <div class="card-head">
        <div>
          <h2 class="card-title">${t('dash.monthOverview')}</h2>
          <p class="card-sub">${t('dash.monthOverviewSub')}</p>
        </div>
        <div class="card-head-actions">
          <button type="button" class="text-btn" data-go="report">${icon('file', 14)} ${t('dash.exportReport')}</button>
          <button type="button" class="text-btn" data-go="analytics">${t('common.viewAll')} ${icon('chevronRight', 14)}</button>
        </div>
      </div>
      <div class="kpi-grid">
        <div class="kpi-tile">
          <div class="kpi-top"><span class="kpi-label">${t('dash.kpiTotal')}</span><span class="kpi-ic tone-green">${icon('clock', 17)}</span></div>
          <div class="kpi-value">${fmtDuration(summary.counted)}</div>
          <div class="kpi-sub">${escapeHtml(t('dash.kpiTotalSub', { raw: fmtDuration(summary.rawWorked) }))}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-top"><span class="kpi-label">${t('dash.kpiAvgDaily')}</span><span class="kpi-ic tone-blue">${icon('chart', 17)}</span></div>
          <div class="kpi-value">${fmtDuration(summary.avgDaily)}</div>
          <div class="kpi-sub">${escapeHtml(t('dash.kpiAvgDailySub', { n: summary.attendanceDays }))}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-top"><span class="kpi-label">${t('dash.kpiExpected')}</span><span class="kpi-ic tone-violet">${icon('timer', 17)}</span></div>
          <div class="kpi-value">${fmtDuration(summary.expected)}</div>
          <div class="kpi-sub">${escapeHtml(t('dash.kpiExpectedSub', { n: summary.settledWorkdays }))}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-top"><span class="kpi-label">${t('dash.kpiBalance')}</span><span class="kpi-badge tone-${balanceTone === 'pos' ? 'green' : balanceTone === 'neg' ? 'red' : 'gray'}">${escapeHtml(balanceWord)}</span></div>
          <div class="kpi-value ${balanceTone === 'pos' ? 'pos' : balanceTone === 'neg' ? 'neg' : ''}">${fmtSigned(summary.balance)}</div>
          <div class="kpi-sub">${escapeHtml(t('dash.kpiBalanceSubCalc', { c: fmtDuration(summary.counted), e: fmtDuration(summary.expected) }))}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-top"><span class="kpi-label">${t('dash.kpiAttendance')}</span><span class="kpi-ic tone-blue">${icon('calendar', 17)}</span></div>
          <div class="kpi-value">${summary.attendanceDays}<span class="kpi-unit">${t('common.days')}</span></div>
          <div class="kpi-sub">${escapeHtml(t('dash.kpiAttendanceSub', { n: summary.abnormalDays }))}</div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-top"><span class="kpi-label">${t('dash.kpiOvertime')}</span><span class="kpi-ic tone-amber">${icon('bolt', 17)}</span></div>
          <div class="kpi-value">${fmtDuration(summary.overtime)}</div>
          <div class="kpi-sub">${escapeHtml(t('dash.kpiOvertimeSub', { n: summary.overtimeDays }))} · ${escapeHtml(t(settings.work.overtimeCountsInTotal ? 'dash.kpiOvertimeOn' : 'dash.kpiOvertimeOff'))}</div>
        </div>
      </div>
      <div class="overview-foot">
        <span>${icon('info', 14)} ${escapeHtml(t('dash.settledNote', { n: summary.settledWorkdays }))}</span>
      </div>
    </div>`;

  /* ---------------------------- 考勤记录明细 ---------------------------- */
  if (!state.records) state.records = { filter: 'all', page: 1, pageSize: settings.recordsPageSize || 10 };
  const rs = state.records;
  if (!['all', 'abnormal', 'overtime', 'leave'].includes(rs.filter)) rs.filter = 'all';
  if (!Number.isInteger(rs.page) || rs.page < 1) rs.page = 1;
  if (!RECORD_PAGE_SIZES.includes(Number(rs.pageSize))) rs.pageSize = settings.recordsPageSize || 10;
  rs.pageSize = Number(rs.pageSize);

  const recRange = monthRange(calYear, calMonthIndex);
  const recEndDay = Number(recRange.end.slice(8, 10));
  const recAllRows = [];
  for (let d = 1; d <= recEndDay; d += 1) {
    const dateStr = `${state.dashMonth}-${String(d).padStart(2, '0')}`;
    const rec = ctx.recordsByDate.get(dateStr) || null;
    const c = engine.calcRecord(rec || { date: dateStr, type: 'auto' }, today, nowMin);
    const isRelevant = Boolean(rec) || (c.tracked && dateStr <= today && c.meta.scheduled) || c.flags.abnormal;
    if (isRelevant) recAllRows.push({ dateStr, rec, c });
  }
  const recCounts = {
    all: recAllRows.length,
    abnormal: recAllRows.filter((r) => r.c.flags.abnormal).length,
    overtime: recAllRows.filter((r) => r.c.overtime > 0).length,
    leave: recAllRows.filter((r) => r.c.type === 'leave').length,
  };
  const recRendered = recAllRows.filter(({ c }) => {
    if (rs.filter === 'abnormal') return c.flags.abnormal;
    if (rs.filter === 'overtime') return c.overtime > 0;
    if (rs.filter === 'leave') return c.type === 'leave';
    return true;
  });
  const recTotalRows = recRendered.length;
  const recTotalPages = Math.max(1, Math.ceil(recTotalRows / rs.pageSize));
  if (rs.page > recTotalPages) rs.page = recTotalPages;
  const recPage = Math.min(Math.max(1, rs.page), recTotalPages);
  rs.page = recPage;
  const recPageRows = recRendered.slice((recPage - 1) * rs.pageSize, recPage * rs.pageSize);

  function recPageNumbers(current, total) {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const set = new Set([1, total, current - 1, current, current + 1]);
    if (current <= 4) { [2, 3, 4, 5].forEach((n) => set.add(n)); }
    if (current >= total - 3) { [total - 1, total - 2, total - 3, total - 4].forEach((n) => set.add(n)); }
    const sorted = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
    const out = [];
    for (const n of sorted) {
      if (out.length && n - out[out.length - 1] > 1) out.push('…');
      out.push(n);
    }
    return out;
  }

  const recFilterDefs = [
    ['all', 'records.filterAll', recCounts.all],
    ['abnormal', 'records.filterAbnormal', recCounts.abnormal],
    ['overtime', 'records.filterOvertime', recCounts.overtime],
    ['leave', 'records.filterLeave', recCounts.leave],
  ];
  const recFiltersHtml = recFilterDefs.map(([key, label, n]) => `<button type="button" class="filter-chip ${rs.filter === key ? 'active' : ''}" data-filter="${key}">${escapeHtml(t(label))}<span class="filter-count">${n}</span></button>`).join('');

  function recTableRow({ dateStr, rec, c }) {
    const tone = STATUS_META[c.status]?.tone || 'gray';
    const typeText = rec ? (c.type === 'leave' ? `${leaveTypeLabel(rec.leaveType)} · ${leaveModeLabel(rec.leaveMode || 'full')}` : typeLabel(rec.type)) : (c.meta.scheduled ? t('status.pending') : '—');
    const workedCell = c.worked > 0 ? fmtDuration(c.worked) : (c.inProgress ? `<span class="muted">${t('status.working')}</span>` : '—');
    const inOut = c.clockIn || c.clockOut ? `<span class="mono">${escapeHtml(c.clockIn || '--:--')}</span><span class="arrow">→</span><span class="mono">${escapeHtml(c.clockOut || '--:--')}</span>` : '<span class="muted">—</span>';
    const expectedCell = c.tracked ? fmtDuration(c.expected) : '—';
    const balCell = c.clockIn && c.clockOut && c.settled
      ? `<span class="${c.balance > 0 ? 'pos' : c.balance < 0 ? 'neg' : ''}">${fmtSigned(c.balance)}</span>`
      : '<span class="muted">—</span>';
    const note = rec?.note ? `<span class="row-note" title="${escapeHtml(rec.note)}">${escapeHtml(rec.note)}</span>` : '<span class="muted">—</span>';
    const extraFlag = c.overtime > 0 ? `<span class="row-ot">+${fmtDuration(c.overtime)}</span>` : '';
    return `<tr data-row-date="${dateStr}">
      <td>
        <button type="button" class="row-date-btn" data-edit="${dateStr}">
          <span class="row-date-main">${escapeHtml(fmtDate(dateStr, 'monthDay'))}</span>
          <span class="row-date-sub">${escapeHtml(weekdayShort(dateStr))}${c.meta.holidayName ? ` · ${escapeHtml(holidayName(c.meta.holidayName))}` : c.meta.kind === 'makeup' ? ` · ${t('dayKind.makeup')}` : ''}</span>
        </button>
      </td>
      <td><span class="row-type">${escapeHtml(typeText)}</span></td>
      <td><span class="inout">${inOut}</span></td>
      <td><span class="mono">${workedCell}</span>${extraFlag}</td>
      <td><span class="mono">${expectedCell}</span></td>
      <td>${balCell}</td>
      <td><span class="status-badge st-${tone}"><i></i>${escapeHtml(statusLabel(c.status))}</span></td>
      <td>${note}</td>
      <td><button type="button" class="icon-btn icon-btn-sm" data-edit="${dateStr}" title="${t('common.edit')}" aria-label="${t('common.edit')}">${icon('edit', 15)}</button></td>
    </tr>`;
  }

  const recPageSizeOptions = RECORD_PAGE_SIZES.map((n) => `<option value="${n}" ${n === rs.pageSize ? 'selected' : ''}>${n}</option>`).join('');
  const recPagerNumbers = recPageNumbers(recPage, recTotalPages);
  const recordsSectionHtml = `
    <section class="card records-card">
      <div class="card-head">
        <div>
          <h2 class="card-title">${t('nav.records')}</h2>
          <p class="card-sub">${t('records.subtitle')}</p>
        </div>
        <div class="records-actions">
          <button type="button" class="btn btn-ghost" data-act="add">${icon('plus', 16)} ${t('records.add')}</button>
          <button type="button" class="btn btn-primary" data-act="ocr">${icon('scan', 16)} ${t('records.ocr')}</button>
        </div>
      </div>
      <div class="table-tools"><div class="filter-chips">${recFiltersHtml}</div></div>
      ${recTotalRows ? `
        <div class="table-scroll">
          <table class="records-table">
            <thead><tr>
              <th>${t('records.tableDate')}</th>
              <th>${t('records.tableType')}</th>
              <th>${t('records.tableIn')} / ${t('records.tableOut')}</th>
              <th>${t('records.tableWorked')}</th>
              <th>${t('records.tableExpected')}</th>
              <th>${t('records.tableBalance')}</th>
              <th>${t('records.tableStatus')}</th>
              <th>${t('records.tableNote')}</th>
              <th aria-label="${t('records.tableActions')}"></th>
            </tr></thead>
            <tbody>${recPageRows.map(recTableRow).join('')}</tbody>
          </table>
        </div>
        <div class="table-foot">
          <span class="table-count">${escapeHtml(t('records.count', { n: recTotalRows }))}</span>
          <div class="table-pager">
            <label class="page-size">
              <span>${t('records.pageSize')}</span>
              <select class="input select select-sm" data-page-size aria-label="${escapeHtml(t('records.pageSize'))}">${recPageSizeOptions}</select>
              <span>${t('records.pageUnit')}</span>
            </label>
            <div class="pager" role="navigation" aria-label="${escapeHtml(t('records.pageInfo', { page: recPage, pages: recTotalPages }))}">
              <button type="button" class="icon-btn icon-btn-sm" data-page="prev" ${recPage <= 1 ? 'disabled' : ''} aria-label="${escapeHtml(t('records.pagePrev'))}">${icon('chevronLeft', 16)}</button>
              <div class="pager-pages">
                ${recPagerNumbers.map((n) => n === '…'
                  ? '<span class="pager-ellipsis">…</span>'
                  : `<button type="button" class="pager-btn ${n === recPage ? 'active' : ''}" data-page="${n}" ${n === recPage ? 'aria-current="page"' : ''}>${n}</button>`).join('')}
              </div>
              <button type="button" class="icon-btn icon-btn-sm" data-page="next" ${recPage >= recTotalPages ? 'disabled' : ''} aria-label="${escapeHtml(t('records.pageNext'))}">${icon('chevronRight', 16)}</button>
            </div>
            <span class="pager-info">${escapeHtml(t('records.pageInfo', { page: recPage, pages: recTotalPages }))}</span>
          </div>
        </div>`
        : renderEmpty(rs.filter === 'all' ? 'calendar' : 'search', t(rs.filter === 'all' ? 'records.empty' : 'records.emptyFiltered'), t(rs.filter === 'all' ? 'records.emptySub' : 'records.emptyFilteredSub'))}
    </section>`;

  /* ---------------------------- 本月日历 ---------------------------- */
  const gridDates = engine.monthGridDates(calYear, calMonthIndex);
  const weekdaysHtml = [1, 2, 3, 4, 5, 6, 7].map((iso) => `<div class="cal-weekday">${weekdayNarrow(iso)}</div>`).join('');
  const cellsHtml = gridDates.map((dateStr) => {
    const inMonth = dateStr.slice(0, 7) === state.dashMonth;
    const rec = ctx.recordsByDate.get(dateStr) || null;
    const c = engine.calcRecord(rec || { date: dateStr, type: 'auto' }, today, nowMin);
    const isToday = dateStr === today;
    const meta = c.meta;
    const badges = [];
    if (meta.kind === 'holiday') badges.push(`<span class="cal-badge off" title="${escapeHtml(holidayName(meta.holidayName))}">${escapeHtml(holidayName(meta.holidayName))}</span>`);
    else if (meta.kind === 'makeup') badges.push(`<span class="cal-badge work">${t('dayKind.makeup')}</span>`);
    else if (!c.tracked && meta.kind === 'weekend') badges.push(`<span class="cal-badge rest">${t('status.rest')}</span>`);

    let timeHtml = '';
    let footHtml = '';
    let tone = 'none';
    const showRecord = c.tracked || rec;
    if (showRecord) {
      if (c.status === 'leave') {
        tone = 'leave';
        const lt = leaveTypeLabel(rec?.leaveType);
        const lm = leaveModeLabel(rec?.leaveMode || c.leaveMode);
        footHtml = `<div class="cal-tags"><span class="cal-tag violet">${escapeHtml(lt)}</span><span class="cal-tag muted">${escapeHtml(lm)}</span></div>`;
        timeHtml = `<div class="cal-time cal-leave-time">−${fmtDuration(c.leaveApplied || c.leaveMinutes)}</div>`;
      } else if (['missing', 'absent'].includes(c.status)) {
        tone = c.status === 'absent' ? 'red' : 'red';
        if (c.clockIn || c.clockOut) timeHtml = `<div class="cal-time">${escapeHtml(c.clockIn || '--:--')}–${escapeHtml(c.clockOut || '--:--')}</div>`;
        footHtml = `<div class="cal-tags"><span class="cal-tag red">${escapeHtml(statusLabel(c.status))}</span></div>`;
      } else if (c.status === 'pending') {
        tone = 'gray';
        footHtml = `<div class="cal-tags"><span class="cal-tag muted">${escapeHtml(statusLabel('pending'))}</span></div>`;
      } else if (c.status === 'upcoming') {
        tone = 'none';
      } else if (c.worked > 0 || c.clockIn || c.clockOut) {
        timeHtml = `<div class="cal-time">${escapeHtml(c.clockIn || '--:--')}–${escapeHtml(c.clockOut || (c.inProgress ? t('status.working') : '--:--'))}</div>`;
        if (c.status === 'working' || (c.inProgress && c.status === 'late')) {
          tone = c.late > 0 ? 'amber' : 'green';
          footHtml = `<div class="cal-tags"><span class="cal-tag ${c.late > 0 ? 'amber' : 'green'}">${escapeHtml(c.late > 0 ? t('editor.late', { d: fmtDuration(c.late) }) : statusLabel('working'))}</span></div>`;
        } else if (c.overtime > 0) {
          tone = 'blue';
          footHtml = `<div class="cal-tags"><span class="cal-tag blue">+${fmtDuration(c.overtime)}</span></div>`;
        } else if (c.late > 0 || c.early > 0 || c.short) {
          tone = 'amber';
          const txt = c.late > 0 || c.early > 0 ? fmtSigned(c.balance) : t('status.short');
          footHtml = `<div class="cal-tags"><span class="cal-tag amber">${escapeHtml(txt)}</span></div>`;
        } else {
          tone = 'green';
          footHtml = `<div class="cal-tags"><span class="cal-tag green">${fmtDuration(c.counted)}</span></div>`;
        }
      } else if (c.meta.kind === 'holiday' || c.meta.kind === 'weekend') {
        footHtml = `<div class="cal-tags"><span class="cal-tag muted">${escapeHtml(meta.kind === 'holiday' ? (holidayName(meta.holidayName) || t('status.holiday')) : t('status.rest'))}</span></div>`;
      } else if (c.tracked && meta.scheduled && (c.type === 'rest')) {
        footHtml = `<div class="cal-tags"><span class="cal-tag muted">${t('status.rest')}</span></div>`;
      }
    } else if (meta.kind === 'holiday') {
      footHtml = `<div class="cal-tags"><span class="cal-tag muted">${escapeHtml(holidayName(meta.holidayName))}</span></div>`;
    }
    const title = `${fmtDate(dateStr, 'long')} · ${statusLabel(c.status)}`;
    return `<button type="button" class="cal-cell tone-${tone} ${inMonth ? '' : 'other'} ${isToday ? 'today' : ''}" data-cal-date="${dateStr}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">
      <div class="cal-cell-top">
        <span class="cal-day">${Number(dateStr.slice(8, 10))}</span>
        <span class="cal-badges">${badges.join('')}</span>
      </div>
      ${timeHtml}
      ${footHtml}
    </button>`;
  }).join('');

  const legendTones = ['green', 'blue', 'amber', 'violet', 'red'];
  const legendKeys = ['status.normal', 'status.overtime', 'status.late_early', 'status.leave', 'status.absent'];
  const legendHtml = legendTones.map((tn, i) => `<span class="legend-item"><i class="dot dot-${tn}"></i>${escapeHtml(t(legendKeys[i]))}</span>`).join('');

  /* ---------------------------- 发薪日 ---------------------------- */
  const nextPay = engine.getNextPayday(today);
  let prevMonth = { year: nextPay.year, month: nextPay.month - 2 };
  if (prevMonth.month < 0) { prevMonth = { year: nextPay.year - 1, month: 11 }; }
  const prevPay = engine.paydayForMonth(prevMonth.year, prevMonth.month);
  const cycleTotal = Math.max(1, daysBetween(prevPay.date, nextPay.date));
  const cyclePast = Math.max(0, Math.min(cycleTotal, daysBetween(prevPay.date, today)));
  const cyclePct = Math.round((cyclePast / cycleTotal) * 100);
  const paydayBig = nextPay.isToday
    ? `<div class="payday-today">${icon('sparkles', 20)} ${t('dash.paydayToday')}</div>`
    : `<div class="payday-days">${t('dash.paydayDays', { n: `<span class="payday-num">${nextPay.daysUntil}</span>` })}</div>`;
  const paydayHtml = `
    <div class="card payday-card">
      <div class="card-head compact">
        <div class="card-title-row"><span class="mini-ic tone-amber">${icon('wallet', 17)}</span><h2 class="card-title">${t('dash.payday')}</h2></div>
      </div>
      ${paydayBig}
      <div class="payday-date">${escapeHtml(t('dash.paydayNext', { date: `${fmtDate(nextPay.date, 'medium')} · ${weekdayShort(nextPay.date)}` }))}</div>
      ${nextPay.adjusted ? `<div class="payday-note">${icon('info', 13)} ${t('dash.paydayAdjusted')}</div>` : ''}
      <div class="slim-progress"><i style="width:${cyclePct}%"></i></div>
      <div class="payday-foot"><span>${escapeHtml(t('dash.paydayRange', { range: fmtDateRangeShort(prevPay.date, nextPay.date) }))}</span><span>${cyclePct}%</span></div>
    </div>`;

  /* ---------------------------- 节假日 ---------------------------- */
  const upcoming = engine.getUpcomingHolidays(today, 2);
  const makeups = engine.getUpcomingMakeupDays(today, 1);
  const holidayItems = upcoming.map((h) => {
    let badge = '';
    if (h.ongoing) badge = t('dash.holidayOngoing');
    else if (h.daysUntil === 1) badge = t('dash.holidayTomorrow');
    else badge = t('dash.holidayIn', { n: h.daysUntil });
    const d = h.start;
    return `<div class="holiday-item">
      <div class="holiday-date"><span class="hm">${fmtDate(d, 'monthShort')}</span><span class="hd">${Number(d.slice(8, 10))}</span></div>
      <div class="holiday-info">
        <div class="holiday-name">${escapeHtml(holidayName(h.name))}</div>
        <div class="holiday-range">${escapeHtml(t('dash.holidayRange', { range: fmtDateRangeShort(h.start, h.end), n: h.days }))}</div>
      </div>
      <span class="chip chip-green">${escapeHtml(badge)}</span>
    </div>`;
  }).join('');
  const makeupItems = makeups.map((m) => `<div class="makeup-row"><span class="cal-badge work">${t('dayKind.makeup')}</span><span class="makeup-name">${escapeHtml(holidayName(m.name))} · ${fmtDate(m.date, 'monthDay')} ${weekdayShort(m.date)}</span><span class="makeup-days">${escapeHtml(t('dash.makeupIn', { n: m.daysUntil }))}</span></div>`).join('');
  const holidaysHtml = `
    <div class="card holidays-card">
      <div class="card-head compact">
        <div class="card-title-row"><span class="mini-ic tone-green">${icon('flag', 17)}</span><h2 class="card-title">${t('dash.holidays')}</h2></div>
      </div>
      ${upcoming.length ? `<div class="holiday-list">${holidayItems}</div>` : `<div class="holiday-empty">${icon('calendar', 18)} ${t('dash.holidaysNone')}</div>`}
      ${makeupItems}
    </div>`;

  ctx.container.innerHTML = `
    <div class="view view-dashboard">
      ${bannerHtml}
      <div class="dash-top">
        <section class="hero-card">
          <div class="hero-copy">
            <div class="hero-eyebrow"><i class="pulse-dot"></i><span>${t('dash.todayCard')} · ${fmtDate(today, 'monthDay')} ${weekdayTxt}</span></div>
            <h1 class="hero-greeting">${escapeHtml(greetingText)}</h1>
            <div class="hero-clock-row">
              <div class="hero-clock" data-today-clock>${curHm}</div>
              <div class="hero-status">
                <span class="hero-status-main" data-today-status>${escapeHtml(statusLine)}</span>
                <span class="hero-status-sub">${escapeHtml(t('dash.subtitle'))}</span>
              </div>
            </div>
            <div class="hero-cta">
              ${primaryBtn}
              ${ghostEdit}
            </div>
            <div class="hero-quick">
              <button type="button" class="hero-link" data-act="ocr">${icon('scan', 15)} ${t('dash.recognize')}</button>
              <span class="hero-sep"></span>
              <button type="button" class="hero-link" data-act="add-any">${icon('plus', 15)} ${t('dash.addRecord')}</button>
            </div>
          </div>
          <div class="hero-side">
            <div class="hero-ring-wrap">
              <svg class="ring" viewBox="0 0 128 128" aria-hidden="true">
                <circle cx="64" cy="64" r="${R}" class="ring-bg"></circle>
                <circle cx="64" cy="64" r="${R}" class="ring-fg" data-ring style="stroke-dasharray:${CIRC.toFixed(2)};stroke-dashoffset:${dashOffset.toFixed(2)}"></circle>
              </svg>
              <div class="ring-center">
                <span class="ring-pct" data-ring-pct>${pctRaw}%</span>
                <span class="ring-cap">${t('dash.progress')}</span>
              </div>
            </div>
            <div class="hero-progress-text" data-progress-text>${escapeHtml(progressLabel)}</div>
            <div class="hero-rec" data-rec-box>${recBoxHtml}</div>
          </div>
        </section>
        ${kpiHtml}
      </div>

      <div class="dash-bottom">
        <section class="card calendar-card">
          <div class="card-head">
            <div>
              <h2 class="card-title">${t('dash.calendar')}</h2>
              <p class="card-sub">${t('dash.calendarSub')}</p>
            </div>
            <div class="cal-nav">
              ${!isCurrentCalMonth ? `<button type="button" class="text-btn" data-cal-today>${t('cal.backToday')}</button>` : ''}
              <button type="button" class="icon-btn" data-cal-prev aria-label="${t('cal.prev')}">${icon('chevronLeft', 18)}</button>
              <span class="cal-month-label">${fmtDate(`${state.dashMonth}-01`, 'monthYear')}</span>
              <button type="button" class="icon-btn" data-cal-next aria-label="${t('cal.next')}">${icon('chevronRight', 18)}</button>
            </div>
          </div>
          <div class="cal-weekdays">${weekdaysHtml}</div>
          <div class="cal-grid">${cellsHtml}</div>
          <div class="cal-legend">${legendHtml}</div>
        </section>

        <div class="dash-side">
          ${paydayHtml}
          ${holidaysHtml}
        </div>
      </div>

      ${recordsSectionHtml}
    </div>`;

  /* ---------------------------- 交互 ---------------------------- */

  async function punch(kind) {
    const n = ctx.now();
    const td = todayStr(n);
    const existing = ctx.recordsByDate.get(td);
    const time = minutesToTime(n.getHours() * 60 + n.getMinutes());
    const nowIso = new Date().toISOString();
    const rec = existing ? { ...existing } : {
      date: td, type: 'auto', clockIn: '', clockOut: '', breakStart: '', breakEnd: '',
      leaveType: 'personal', leaveMode: 'full', leaveSegments: [], note: '', source: 'punch', ocrConfidence: null,
      createdAt: nowIso,
    };
    if (!existing) rec.source = 'punch';
    if (kind === 'in') rec.clockIn = time; else rec.clockOut = time;
    rec.updatedAt = nowIso;
    await ctx.saveRecord(rec);
    ctx.toast(t(kind === 'in' ? 'editor.punchAdded' : 'editor.punchOutAdded', { time }), 'success');
  }

  function openToday() {
    openRecordEditor(ctx, { date: today, record: ctx.recordsByDate.get(today) || null, isNew: !ctx.recordsByDate.get(today) });
  }

  ctx.container.onclick = (e) => {
    const target = e.target.closest('button, [data-go]');
    if (!target) return;
    if (target.dataset.punch) { punch(target.dataset.punch); return; }
    if (target.hasAttribute('data-edit-today')) { openToday(); return; }
    if (target.dataset.act === 'ocr') { openOcrModal(ctx); return; }
    if (target.dataset.act === 'add-any') { openRecordEditor(ctx, { date: today, isNew: true }); return; }
    if (target.dataset.act === 'add') { openRecordEditor(ctx, { date: isCurrentCalMonth ? today : `${state.dashMonth}-01`, isNew: true }); return; }
    if (target.dataset.act === 'backup-now') { ctx.exportBackup(); ctx.ui.backupDismissed = true; ctx.refresh({ keepScroll: true }); return; }
    if (target.dataset.act === 'backup-later') { state.backupDismissed = true; target.closest('.backup-banner')?.remove(); return; }
    if (target.dataset.calPrev !== undefined) {
      const p = addMonths(calYear, calMonthIndex, -1);
      state.dashMonth = `${p.year}-${String(p.month + 1).padStart(2, '0')}`;
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (target.dataset.calNext !== undefined) {
      const p = addMonths(calYear, calMonthIndex, 1);
      state.dashMonth = `${p.year}-${String(p.month + 1).padStart(2, '0')}`;
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (target.hasAttribute('data-cal-today')) {
      state.dashMonth = monthLabelNow;
      ctx.refresh({ keepScroll: true });
      return;
    }
    const go = target.dataset.go;
    if (go === 'analytics') { ctx.navigate('#/analytics'); return; }
    if (go === 'report') { ctx.navigate(`#/report/${monthLabelNow}`); return; }
    const f = target.dataset.filter;
    if (f) { rs.filter = f; rs.page = 1; ctx.refresh({ keepScroll: true }); return; }
    const pageAct = target.dataset.page;
    if (pageAct) {
      if (pageAct === 'prev') rs.page = Math.max(1, recPage - 1);
      else if (pageAct === 'next') rs.page = Math.min(recTotalPages, recPage + 1);
      else {
        const n = Number(pageAct);
        if (Number.isInteger(n)) rs.page = Math.min(recTotalPages, Math.max(1, n));
      }
      ctx.refresh({ keepScroll: true });
      return;
    }
    const editDate = target.dataset.edit;
    if (editDate) {
      const rec = ctx.recordsByDate.get(editDate) || null;
      openRecordEditor(ctx, { date: editDate, record: rec, isNew: !rec });
      return;
    }
    const day = target.dataset.calDate;
    if (day) {
      const rec = ctx.recordsByDate.get(day) || null;
      openRecordEditor(ctx, { date: day, record: rec, isNew: !rec });
    }
  };

  ctx.container.onchange = async (e) => {
    const el = e.target;
    if (!el.matches('[data-page-size]')) return;
    const size = Number(el.value);
    if (!RECORD_PAGE_SIZES.includes(size)) return;
    rs.pageSize = size;
    rs.page = 1;
    const next = clone(ctx.settings);
    next.recordsPageSize = size;
    await ctx.saveSettings(next, { shell: false });
    ctx.refresh({ keepScroll: true });
  };

  /* ---------------------------- 实时更新（仅更新 Hero 局部） ---------------------------- */
  function updateLive() {
    const n = ctx.now();
    if (todayStr(n) !== today) { ctx.refresh({ keepScroll: true }); return; }
    const nm = n.getHours() * 60 + n.getMinutes();
    const hm = minutesToTime(nm);
    const clockEl = ctx.container.querySelector('[data-today-clock]');
    if (clockEl) clockEl.textContent = hm;
    const rec = ctx.recordsByDate.get(today) || null;
    if (!rec || !rec.clockIn || rec.clockOut) return; // 无进行中的计时
    const base = engine.calcRecord(rec, today, nm, { forceTrack: true });
    const virtual = engine.calcRecord({ ...rec, clockOut: hm }, today, nm, { forceTrack: true });
    const worked = virtual.worked;
    const target = base.expected > 0 ? base.expected : (base.standard || settings.work.standardMinutes);
    const ratio = target > 0 ? worked / target : 0;
    const pct = Math.round(ratio * 100);
    const ring = ctx.container.querySelector('[data-ring]');
    if (ring) ring.style.strokeDashoffset = (CIRC * (1 - Math.max(0, Math.min(1, ratio)))).toFixed(2);
    const pctEl = ctx.container.querySelector('[data-ring-pct]');
    if (pctEl) pctEl.textContent = `${pct}%`;
    const progEl = ctx.container.querySelector('[data-progress-text]');
    if (progEl && target > 0) progEl.textContent = t('dash.progressOf', { done: fmtDuration(worked), target: fmtDuration(target) });
    if (base.recommendedEnd !== null) {
      const diff = base.recommendedEnd - nm;
      const hint = diff > 0 ? t('dash.untilOff', { d: fmtDuration(diff) }) : t('dash.overtimeBy', { d: fmtDuration(-diff) });
      const hintEl = ctx.container.querySelector('[data-today-rechint]');
      if (hintEl) { hintEl.textContent = hint; hintEl.classList.toggle('over', diff <= 0); }
    }
  }
  const timer = setInterval(updateLive, 1000);

  return () => {
    clearInterval(timer);
    ctx.container.onclick = null;
    ctx.container.onchange = null;
  };
}


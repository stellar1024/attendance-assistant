/** 考勤记录：日历 / 表格双视图，月份切换、筛选、补录、表格导入与截图识别入口 */
import { icon } from '../icons.js';
import {
  t, fmtDate, fmtDuration, fmtSigned, statusLabel, typeLabel, leaveTypeLabel, leaveModeLabel,
  holidayName, holidayShortName, weekdayNarrow, weekdayShort, fmtDateRangeShort, recordNote,
} from '../i18n.js';
import {
  todayStr, monthRange, addMonths, daysBetween, STATUS_META, LEAVE_TYPES,
} from '../calc.js';
import { escapeHtml, renderEmpty } from '../ui.js';
import { openRecordEditor } from '../record-editor.js';
import { clone, RECORD_PAGE_SIZES } from '../defaults.js';
import { openOcrModal } from '../ocr-modal.js';
import { openImportTableModal } from '../import-table.js';

export function renderRecords(ctx) {
  const view = ctx.container;
  const ui = ctx.ui;
  const now = ctx.now();
  const today = todayStr(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (!ui.records) ui.records = { view: 'calendar', month: curMonth, filter: 'all', page: 1, pageSize: ctx.settings.recordsPageSize || 10 };
  const rs = ui.records;
  if (!['calendar', 'table'].includes(rs.view)) rs.view = 'calendar';
  if (!['all', 'abnormal', 'overtime', 'leave'].includes(rs.filter)) rs.filter = 'all';
  if (!/^\d{4}-\d{2}$/.test(rs.month)) rs.month = curMonth;
  if (!Number.isInteger(rs.page) || rs.page < 1) rs.page = 1;
  if (!RECORD_PAGE_SIZES.includes(Number(rs.pageSize))) rs.pageSize = ctx.settings.recordsPageSize || 10;
  rs.pageSize = Number(rs.pageSize);
  const [year, monthNum] = rs.month.split('-').map(Number);
  const monthIndex = monthNum - 1;
  const range = monthRange(year, monthIndex);
  const engine = ctx.engine;
  const recordsByDate = ctx.recordsByDate;
  const summary = engine.summarizePeriod(range.start, range.end, ctx.records, today);
  const isCurMonth = rs.month === curMonth;
  const balTone = summary.balance > 0 ? 'pos' : summary.balance < 0 ? 'neg' : 'flat';
  const balWord = summary.balance > 0 ? t('dash.surplus') : summary.balance < 0 ? t('dash.deficit') : t('dash.even');

  const gridDates = engine.monthGridDates(year, monthIndex);
  const weekdaysHtml = [1, 2, 3, 4, 5, 6, 7].map((iso) => `<div class="cal-weekday">${weekdayNarrow(iso)}</div>`).join('');

  function cellInfo(dateStr) {
    const rec = recordsByDate.get(dateStr) || null;
    const c = engine.calcRecord(rec || { date: dateStr, type: 'auto' }, today, nowMin);
    return { rec, c };
  }

  function calendarCell(dateStr) {
    const inMonth = dateStr.slice(0, 7) === rs.month;
    const { rec, c } = cellInfo(dateStr);
    const meta = c.meta;
    const isToday = dateStr === today;
    const showRecord = c.tracked || rec;
    let tone = 'none';
    let time = '';
    let tags = [];
    let noteDot = '';
    if (showRecord) {
      if (c.status === 'leave') {
        tone = 'leave';
        time = `<div class="cal-time cal-leave-time">−${fmtDuration(c.leaveApplied || c.leaveMinutes)}</div>`;
        tags.push(`<span class="cal-tag violet">${escapeHtml(leaveTypeLabel(rec?.leaveType))} · ${escapeHtml(leaveModeLabel(rec?.leaveMode || c.leaveMode))}</span>`);
      } else if (c.status === 'missing' || c.status === 'absent') {
        tone = 'red';
        time = (c.clockIn || c.clockOut) ? `<div class="cal-time">${escapeHtml(c.clockIn || '--:--')}–${escapeHtml(c.clockOut || '--:--')}</div>` : '';
        tags.push(`<span class="cal-tag red">${escapeHtml(statusLabel(c.status))}</span>`);
      } else if (c.status === 'pending') {
        tone = 'gray';
        tags.push(`<span class="cal-tag muted">${escapeHtml(statusLabel('pending'))}</span>`);
      } else if (c.status === 'upcoming') {
        // 未来日期只显示日历标记
      } else if (c.status === 'working' || (c.inProgress && c.late > 0)) {
        tone = c.late > 0 ? 'amber' : 'green';
        time = `<div class="cal-time">${escapeHtml(c.clockIn || '--:--')}–${escapeHtml(t('status.working'))}</div>`;
        tags.push(`<span class="cal-tag ${c.late > 0 ? 'amber' : 'green'}">${escapeHtml(c.late > 0 ? t('editor.late', { d: fmtDuration(c.late) }) : statusLabel('working'))}</span>`);
      } else if (c.worked > 0 || c.clockIn || c.clockOut) {
        time = `<div class="cal-time">${escapeHtml(c.clockIn || '--:--')}–${escapeHtml(c.clockOut || '--:--')}</div>`;
        if (c.overtime > 0) {
          tone = 'blue';
          tags.push(`<span class="cal-tag blue">+${fmtDuration(c.overtime)}</span>`);
        } else if (c.late > 0 || c.early > 0 || c.short) {
          tone = 'amber';
          const txt = c.late > 0 || c.early > 0 ? fmtSigned(c.balance) : t('status.short');
          tags.push(`<span class="cal-tag amber">${escapeHtml(txt)}</span>`);
          if (rec?.note) tags.push(`<span class="note-dot" title="${escapeHtml(recordNote(rec))}">${icon('edit', 12)}</span>`);
        } else {
          tone = 'green';
          tags.push(`<span class="cal-tag green">${fmtDuration(c.counted)}</span>`);
        }
      } else if (meta.kind === 'holiday' || meta.kind === 'weekend' || c.type === 'rest') {
        tags.push(`<span class="cal-tag muted">${escapeHtml(meta.kind === 'holiday' ? (holidayName(meta.holidayName) || t('status.holiday')) : t('status.rest'))}</span>`);
      }
    } else if (meta.kind === 'holiday') {
      tags.push(`<span class="cal-tag muted">${escapeHtml(holidayName(meta.holidayName))}</span>`);
    }
    let badge = '';
    if (meta.kind === 'holiday') badge = `<span class="cal-badge off" title="${escapeHtml(holidayName(meta.holidayName))}">${escapeHtml(holidayShortName(meta.holidayName))}</span>`;
    else if (meta.kind === 'makeup') badge = `<span class="cal-badge work" title="${escapeHtml(t('dayKind.makeup'))}">${escapeHtml(t('dayKind.makeupShort'))}</span>`;
    const title = `${fmtDate(dateStr, 'long')} · ${statusLabel(c.status)}${c.worked ? ` · ${fmtDuration(c.worked)}` : ''}`;
    return `<button type="button" class="cal-cell rec-cal-cell tone-${tone} ${inMonth ? '' : 'other'} ${isToday ? 'today' : ''}" data-date="${dateStr}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">
      <div class="cal-cell-top">
        <span class="cal-day">${Number(dateStr.slice(8, 10))}</span>
        <span class="cal-badges">${badge}</span>
      </div>
      ${time}
      <div class="cal-tags">${tags.join('')}</div>
    </button>`;
  }

  /* ------------------------------ 表格行 ------------------------------ */
  const allRows = [];
  for (let d = 1; d <= Number(range.end.slice(8, 10)); d += 1) {
    const dateStr = `${rs.month}-${String(d).padStart(2, '0')}`;
    const { rec, c } = cellInfo(dateStr);
    const isRelevant = Boolean(rec) || (c.tracked && dateStr <= today && c.meta.scheduled) || c.flags.abnormal;
    if (isRelevant) allRows.push({ dateStr, rec, c });
  }
  const counts = {
    all: allRows.length,
    abnormal: allRows.filter((r) => r.c.flags.abnormal).length,
    overtime: allRows.filter((r) => r.c.overtime > 0).length,
    leave: allRows.filter((r) => r.c.type === 'leave').length,
  };
  const renderedRows = allRows.filter(({ c }) => {
    if (rs.filter === 'abnormal') return c.flags.abnormal;
    if (rs.filter === 'overtime') return c.overtime > 0;
    if (rs.filter === 'leave') return c.type === 'leave';
    return true;
  });
  const totalRows = renderedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / rs.pageSize));
  if (rs.page > totalPages) rs.page = totalPages;
  const page = Math.min(Math.max(1, rs.page), totalPages);
  rs.page = page;
  const pageRows = renderedRows.slice((page - 1) * rs.pageSize, page * rs.pageSize);

  function pageNumbers(current, total) {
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

  const filterDefs = [
    ['all', 'records.filterAll', counts.all],
    ['abnormal', 'records.filterAbnormal', counts.abnormal],
    ['overtime', 'records.filterOvertime', counts.overtime],
    ['leave', 'records.filterLeave', counts.leave],
  ];
  const filtersHtml = filterDefs.map(([key, label, n]) => `<button type="button" class="filter-chip ${rs.filter === key ? 'active' : ''}" data-filter="${key}">${escapeHtml(t(label))}<span class="filter-count">${n}</span></button>`).join('');

  function tableRow({ dateStr, rec, c }) {
    const tone = STATUS_META[c.status]?.tone || 'gray';
    const typeText = rec ? (c.type === 'leave' ? `${leaveTypeLabel(rec.leaveType)} · ${leaveModeLabel(rec.leaveMode || 'full')}` : typeLabel(rec.type)) : (c.meta.scheduled ? t('status.pending') : '—');
    const workedCell = c.worked > 0 ? fmtDuration(c.worked) : (c.inProgress ? `<span class="muted">${t('status.working')}</span>` : '—');
    const inOut = c.clockIn || c.clockOut ? `<span class="mono">${escapeHtml(c.clockIn || '--:--')}</span><span class="arrow">→</span><span class="mono">${escapeHtml(c.clockOut || '--:--')}</span>` : '<span class="muted">—</span>';
    const expectedCell = c.tracked ? fmtDuration(c.expected) : '—';
    const balCell = c.clockIn && c.clockOut && c.settled
      ? `<span class="${c.balance > 0 ? 'pos' : c.balance < 0 ? 'neg' : ''}">${fmtSigned(c.balance)}</span>`
      : '<span class="muted">—</span>';
    const noteText = rec?.note ? recordNote(rec) : '';
    const note = noteText ? `<span class="row-note" title="${escapeHtml(noteText)}">${escapeHtml(noteText)}</span>` : '<span class="muted">—</span>';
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

  const calendarHtml = `<div class="cal-weekdays">${weekdaysHtml}</div><div class="cal-grid rec-cal-grid">${gridDates.map(calendarCell).join('')}</div>`;

  let bodyHtml;
  if (rs.view === 'calendar') {
    bodyHtml = calendarHtml;
  } else {
    const pageSizeOptions = RECORD_PAGE_SIZES.map((n) => `<option value="${n}" ${n === rs.pageSize ? 'selected' : ''}>${n}</option>`).join('');
    const pagerNumbers = pageNumbers(page, totalPages);
    bodyHtml = `
      <div class="table-tools"><div class="filter-chips">${filtersHtml}</div></div>
      ${totalRows ? `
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
            <tbody>${pageRows.map(tableRow).join('')}</tbody>
          </table>
        </div>
        <div class="table-foot">
          <span class="table-count">${escapeHtml(t('records.count', { n: totalRows }))}</span>
          <div class="table-pager">
            <label class="page-size">
              <span>${t('records.pageSize')}</span>
              <select class="input select select-sm" data-page-size aria-label="${escapeHtml(t('records.pageSize'))}">${pageSizeOptions}</select>
              <span>${t('records.pageUnit')}</span>
            </label>
            <div class="pager" role="navigation" aria-label="${escapeHtml(t('records.pageInfo', { page, pages: totalPages }))}">
              <button type="button" class="icon-btn icon-btn-sm" data-page="prev" ${page <= 1 ? 'disabled' : ''} aria-label="${escapeHtml(t('records.pagePrev'))}">${icon('chevronLeft', 16)}</button>
              <div class="pager-pages">
                ${pagerNumbers.map((n) => n === '…'
                  ? '<span class="pager-ellipsis">…</span>'
                  : `<button type="button" class="pager-btn ${n === page ? 'active' : ''}" data-page="${n}" ${n === page ? 'aria-current="page"' : ''}>${n}</button>`).join('')}
              </div>
              <button type="button" class="icon-btn icon-btn-sm" data-page="next" ${page >= totalPages ? 'disabled' : ''} aria-label="${escapeHtml(t('records.pageNext'))}">${icon('chevronRight', 16)}</button>
            </div>
            <span class="pager-info">${escapeHtml(t('records.pageInfo', { page, pages: totalPages }))}</span>
          </div>
        </div>`
        : renderEmpty(rs.filter === 'all' ? 'calendar' : 'search', t(rs.filter === 'all' ? 'records.empty' : 'records.emptyFiltered'), t(rs.filter === 'all' ? 'records.emptySub' : 'records.emptyFilteredSub'))}
    `;
  }

  ctx.container.innerHTML = `
    <div class="view view-records">
      <div class="page-lead">
        <p class="page-sub">${t('records.subtitle')}</p>
        <div class="page-actions">
          <button type="button" class="btn btn-ghost" data-act="report">${icon('file', 16)} ${t('records.report')}</button>
          <button type="button" class="btn btn-ghost" data-act="import-table">${icon('import', 16)} ${t('records.importTable')}</button>
          <button type="button" class="btn btn-ghost" data-act="add">${icon('plus', 16)} ${t('records.add')}</button>
          <button type="button" class="btn btn-primary" data-act="ocr">${icon('scan', 16)} ${t('records.ocr')}</button>
        </div>
      </div>
      <div class="records-summary">
        <div class="rs-item"><span class="rs-label">${t('analytics.total')}</span><span class="rs-val">${fmtDuration(summary.counted)}</span></div>
        <div class="rs-sep"></div>
        <div class="rs-item"><span class="rs-label">${t('editor.expected')}</span><span class="rs-val">${fmtDuration(summary.expected)}</span></div>
        <div class="rs-sep"></div>
        <div class="rs-item"><span class="rs-label">${t('editor.balance')}</span><span class="rs-val ${balTone === 'pos' ? 'pos' : balTone === 'neg' ? 'neg' : ''}">${fmtSigned(summary.balance)} <span class="rs-word">${escapeHtml(balWord)}</span></span></div>
        <div class="rs-sep"></div>
        <div class="rs-item"><span class="rs-label">${t('dash.settledNote', { n: summary.settledWorkdays })}</span></div>
      </div>
      <div class="card records-card">
        <div class="records-toolbar">
          <div class="month-nav">
            <button type="button" class="icon-btn" data-act="prev" aria-label="${t('cal.prev')}">${icon('chevronLeft', 18)}</button>
            <div class="month-label">
              <span class="month-main">${fmtDate(`${rs.month}-01`, 'monthYear')}</span>
              ${isCurMonth ? `<span class="month-tag">${t('common.today')}</span>` : ''}
            </div>
            <button type="button" class="icon-btn" data-act="next" aria-label="${t('cal.next')}">${icon('chevronRight', 18)}</button>
            ${!isCurMonth ? `<button type="button" class="btn btn-ghost btn-sm" data-act="today">${t('cal.backToday')}</button>` : ''}
          </div>
          <div class="seg view-seg" role="group">
            <button type="button" class="seg-btn ${rs.view === 'calendar' ? 'active' : ''}" data-view="calendar">${icon('calendar', 15)} ${t('records.calendar')}</button>
            <button type="button" class="seg-btn ${rs.view === 'table' ? 'active' : ''}" data-view="table">${icon('list', 15)} ${t('records.table')}</button>
          </div>
        </div>
        ${bodyHtml}
      </div>
    </div>`;

  function defaultAddDate() {
    if (isCurMonth) return today;
    return `${rs.month}-01`;
  }

  ctx.container.onclick = (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'report') { ctx.navigate(`#/report/${rs.month}?from=records`); return; }
    if (act === 'import-table') { openImportTableModal(ctx); return; }
    if (act === 'add') { openRecordEditor(ctx, { date: defaultAddDate(), isNew: true }); return; }
    if (act === 'ocr') { openOcrModal(ctx); return; }
    if (act === 'prev' || act === 'next') {
      const p = addMonths(year, monthIndex, act === 'prev' ? -1 : 1);
      rs.month = `${p.year}-${String(p.month + 1).padStart(2, '0')}`;
      rs.page = 1;
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (act === 'today') {
      rs.month = curMonth;
      rs.page = 1;
      ctx.refresh({ keepScroll: true });
      return;
    }
    const v = btn.dataset.view;
    if (v) {
      if (rs.view !== v) rs.page = 1;
      rs.view = v;
      const want = `#/records/${v}`;
      if (location.hash !== want) {
        try { history.replaceState(null, '', want); } catch { /* ignore */ }
      }
      ctx.refresh({ keepScroll: true });
      return;
    }
    const pageAct = btn.dataset.page;
    if (pageAct) {
      if (pageAct === 'prev') rs.page = Math.max(1, page - 1);
      else if (pageAct === 'next') rs.page = Math.min(totalPages, page + 1);
      else {
        const n = Number(pageAct);
        if (Number.isInteger(n)) rs.page = Math.min(totalPages, Math.max(1, n));
      }
      ctx.refresh({ keepScroll: true });
      return;
    }
    const f = btn.dataset.filter;
    if (f) {
      rs.filter = f;
      rs.page = 1;
      ctx.refresh({ keepScroll: true });
      return;
    }
    const dateAttr = btn.dataset.edit || btn.dataset.date;
    if (dateAttr) {
      const rec = recordsByDate.get(dateAttr) || null;
      openRecordEditor(ctx, { date: dateAttr, record: rec, isNew: !rec });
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

  return () => {
    ctx.container.onclick = null;
    ctx.container.onchange = null;
  };
}

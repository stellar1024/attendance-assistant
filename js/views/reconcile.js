/**
 * 本月对账（#/reconcile/YYYY-MM）
 * 把「发现异常 → 解释清楚 → 核对确认 → 输出可信工时单」串成月度主线：
 * 异常待办（可展开推导 / 一键处理）、逐日明细（来源与核对状态）、核对进度与来源统计、月度工时单生成。
 * 所有数字与首页 / 工时单同源（engine.summarizePeriod / calcRecord），确认状态存储在 settings.reconcile。
 */
import { icon } from '../icons.js';
import {
  t, fmtDate, fmtDateTime, fmtDuration, sourceLabel, statusLabel, leaveTypeLabel, leaveModeLabel,
  weekdayShort, weekdayNarrow, weekdayName, holidayName, recordNote,
} from '../i18n.js';
import { minutesToTime, todayStr } from '../calc.js';
import { escapeHtml, openModal, toast } from '../ui.js';
import { clone } from '../defaults.js';
import { openRecordEditor } from '../record-editor.js';
import { openImportTableModal } from '../import-table.js';
import { openOcrModal } from '../ocr-modal.js';
import {
  buildReconcileModel, appendResolutionLog, recordSig, currentMonthOf, shiftMonthLabel, ISSUE_ORDER,
} from '../reconcile.js';

/** 时长数字与单位之间用不换行空格绑定：窄屏换行只发生在「168 小时 / 37 分钟」两组之间 */
function keepUnit(text) {
  return String(text).replace(/(\d)\s(?=(?:小时|分钟|秒|h|m))/g, '$1\u00a0');
}

const TYPE_TONE = {
  missing: 'red',
  leaveClash: 'violet',
  late: 'amber',
  early: 'amber',
  short: 'amber',
  restPunch: 'blue',
};

const SOURCE_COLOR = {
  ocr: 'var(--blue)',
  table: 'var(--violet)',
  manual: 'var(--ink-3)',
  demo: 'var(--green)',
  punch: 'var(--green)',
  import: 'var(--blue)',
  none: 'var(--ink-3)',
};

const DOT_TONE = {
  normal: 'ok',
  overtime: 'blue',
  irregular: 'warn',
  absent: 'bad',
  leave: 'vio',
  pending: 'warn',
  rest: 'gray',
  upcoming: 'gray',
};

function sourceSummary(sources) {
  const map = Object.fromEntries((sources || []).map((s) => [s.key, s.count]));
  const parts = ['ocr', 'table', 'manual'].map((k) => `${sourceLabel(k)} ${map[k] || 0}`);
  if (map.demo) parts.push(`${sourceLabel('demo')} ${map.demo}`);
  return parts.join(' · ');
}

function sourceChip(day) {
  if (!day.rec) return `<span class="chip chip-xs recon-source recon-source-none">${escapeHtml(t('recon.sourceNone'))}</span>`;
  const key = day.rec.source || 'manual';
  const chipCls = key === 'ocr' ? 'chip-blue' : key === 'table' ? 'chip-violet' : key === 'demo' ? 'chip-green' : 'chip-gray';
  return `<span class="chip chip-xs ${chipCls} recon-source">${escapeHtml(sourceLabel(key))}</span>`;
}

function sourceColor(key) {
  return SOURCE_COLOR[key] || 'var(--ink-3)';
}

export function renderReconcile(ctx) {
  const view = ctx.container;
  const ui = ctx.ui;
  const now = ctx.now();
  const today = todayStr(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const curMonth = currentMonthOf(now);
  if (!ui.reconcile) ui.reconcile = { month: curMonth, tab: 'all', expanded: new Set(), expandedDay: null };
  const rui = ui.reconcile;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(rui.month) ? rui.month : curMonth;
  rui.month = month;
  if (!['all', 'issue', 'unreviewed'].includes(rui.tab)) rui.tab = 'all';
  if (!(rui.expanded instanceof Set)) rui.expanded = new Set();

  const settings = ctx.settings;
  const w = settings.work;
  const model = buildReconcileModel({
    engine: ctx.engine,
    settings,
    recordsByDate: ctx.recordsByDate,
    month,
    today,
    nowMin,
  });
  const monthTitle = fmtDate(`${month}-01`, 'monthYear');
  const issueById = new Map(model.issues.map((it) => [it.id, it]));
  /* 演示数据覆盖完整年度时，允许翻到后续月份查看示例对账；真实数据仍限制到当月 */
  const hasDemoMonth = (m) => {
    for (const [date, rec] of ctx.recordsByDate) {
      if (rec?.source === 'demo' && date.startsWith(`${m}-`)) return true;
    }
    return false;
  };
  const nextMonth = shiftMonthLabel(month, 1);
  const canNext = month < curMonth || hasDemoMonth(nextMonth);

  const start = w.start;
  const end = w.end;
  const stdText = fmtDuration(w.standardMinutes);
  const workdaysText = (w.workdays || []).map((d) => weekdayName(Number(d), true)).join(' ');
  const breakText = [
    w.breakEnabled ? `${w.breakStart}–${w.breakEnd}` : '',
    w.break2Enabled ? `${w.break2Start}–${w.break2End}` : '',
  ].filter(Boolean).join(' / ') || t('recon.ruleBreakNone');
  const earliestOut = minutesToTime(ctx.engine.earlyDeadline(null, Number(w.standardMinutes) || 480));
  const holidayCount = (settings.holidays || []).filter((h) => h && String(h.date || '').startsWith(month) && h.type !== 'work').length;

  const nowIso = () => new Date().toISOString();

  /* ------------------------------ 文案拼装 ------------------------------ */

  function issueTitle(issue) {
    const c = issue.c;
    const data = issue.data;
    if (issue.type === 'missing') {
      const map = { missingOut: 'missingOut', missingIn: 'missingIn', absent: 'absent', invalidTime: 'invalidTime' };
      return t(`recon.title.${map[issue.variant] || 'absent'}`);
    }
    if (issue.type === 'late') return t('recon.title.late', { d: fmtDuration(data.minutes) });
    if (issue.type === 'early') return t('recon.title.early', { d: fmtDuration(data.minutes) });
    if (issue.type === 'short') return t('recon.title.short', { d: fmtDuration(data.deficit) });
    if (issue.type === 'leaveClash') return t('recon.title.leaveClash');
    if (issue.type === 'restPunch') return t('recon.title.restPunch');
    return c.status;
  }

  function issueDesc(issue) {
    const c = issue.c;
    const day = issue.day;
    const data = issue.data;
    if (issue.type === 'missing') {
      if (issue.variant === 'missingOut') return t('recon.desc.missingOut', { in: c.clockIn || '—' });
      if (issue.variant === 'missingIn') return t('recon.desc.missingIn', { out: c.clockOut || '—' });
      if (issue.variant === 'invalidTime') return t('recon.desc.invalidTime', { time: c.clockIn || '—' });
      return t('recon.desc.absent');
    }
    if (issue.type === 'late') {
      return t('recon.desc.late', {
        in: c.clockIn || '—',
        deadline: minutesToTime(data.deadline),
        d: fmtDuration(data.minutes),
      });
    }
    if (issue.type === 'early') {
      return t('recon.desc.early', {
        out: c.clockOut || '—',
        deadline: minutesToTime(data.deadline),
        d: fmtDuration(data.minutes),
      });
    }
    if (issue.type === 'short') {
      return t('recon.desc.short', {
        counted: fmtDuration(data.counted),
        expected: fmtDuration(data.expected),
        d: fmtDuration(data.deficit),
      });
    }
    if (issue.type === 'leaveClash') {
      return t('recon.desc.leaveClash', {
        leaveType: leaveTypeLabel(data.leaveType),
        dur: fmtDuration(data.leaveMinutes),
        in: data.clockIn || '—',
        out: data.clockOut || '—',
      });
    }
    if (issue.type === 'restPunch') {
      return t('recon.desc.restPunch', {
        weekday: weekdayShort(issue.date),
        in: c.clockIn || '—',
        out: c.clockOut || '—',
        dur: fmtDuration(data.worked),
      });
    }
    return '';
  }

  function issueBasis(issue) {
    const c = issue.c;
    const data = issue.data;
    if (issue.type === 'missing') {
      if (issue.variant === 'missingOut') return t('recon.basis.missingOut', { start, end, std: stdText });
      if (issue.variant === 'missingIn') return t('recon.basis.missingIn', { start, end });
      if (issue.variant === 'invalidTime') return t('recon.basis.invalidTime');
      return t('recon.basis.absent', { workdays: workdaysText });
    }
    if (issue.type === 'late') {
      return t('recon.basis.late', {
        start, end,
        deadline: minutesToTime(data.deadline),
        in: c.clockIn || '—',
        d: fmtDuration(data.minutes),
      });
    }
    if (issue.type === 'early') {
      return t('recon.basis.early', {
        start,
        std: stdText,
        deadline: minutesToTime(data.deadline),
        out: c.clockOut || '—',
        d: fmtDuration(data.minutes),
      });
    }
    if (issue.type === 'short') {
      return t('recon.basis.short', {
        expected: fmtDuration(data.expected),
        std: stdText,
        counted: fmtDuration(data.counted),
        d: fmtDuration(data.deficit),
      });
    }
    if (issue.type === 'leaveClash') {
      return t('recon.basis.leaveClash', {
        leaveType: leaveTypeLabel(data.leaveType),
        in: data.clockIn || '—',
        out: data.clockOut || '—',
      });
    }
    if (issue.type === 'restPunch') {
      return t('recon.basis.restPunch', {
        weekday: weekdayShort(issue.date),
        in: c.clockIn || '—',
        out: c.clockOut || '—',
        worked: fmtDuration(data.worked),
      });
    }
    return '';
  }

  function issueDerive(issue) {
    const c = issue.c;
    const data = issue.data;
    if (issue.type === 'missing') {
      if (issue.variant === 'missingOut') return t('recon.derive.missingOut', { start, end, std: stdText });
      if (issue.variant === 'missingIn') return t('recon.derive.missingIn', { start, end, std: stdText });
      if (issue.variant === 'invalidTime') return t('recon.derive.invalidTime', { time: c.clockIn || '—' });
      return t('recon.derive.absent', { workdays: workdaysText });
    }
    if (issue.type === 'late') {
      return t('recon.derive.late', {
        start, end,
        deadline: minutesToTime(data.deadline),
        in: c.clockIn || '—',
        d: fmtDuration(data.minutes),
      });
    }
    if (issue.type === 'early') {
      return t('recon.derive.early', {
        start,
        std: stdText,
        deadline: minutesToTime(data.deadline),
        out: c.clockOut || '—',
        d: fmtDuration(data.minutes),
      });
    }
    if (issue.type === 'short') {
      return t('recon.derive.short', {
        expected: fmtDuration(data.expected),
        std: stdText,
        counted: fmtDuration(data.counted),
        d: fmtDuration(data.deficit),
      });
    }
    if (issue.type === 'leaveClash') {
      return t('recon.derive.leaveClash', {
        leaveType: leaveTypeLabel(data.leaveType),
        dur: fmtDuration(data.leaveMinutes),
        in: data.clockIn || '—',
        out: data.clockOut || '—',
      });
    }
    if (issue.type === 'restPunch') {
      return t('recon.derive.restPunch', {
        weekday: weekdayShort(issue.date),
        in: c.clockIn || '—',
        out: c.clockOut || '—',
        worked: fmtDuration(data.worked),
      });
    }
    return '';
  }

  function issueImpact(issue) {
    const c = issue.c;
    const data = issue.data;
    if (issue.type === 'missing') {
      return t('recon.impact.missing', { d: fmtDuration(data.deficit || c.expected) });
    }
    if (issue.type === 'late' || issue.type === 'early' || issue.type === 'short') {
      const deficit = Math.max(0, c.expected - c.counted);
      if (deficit > 0) return t('recon.impact.shortfall', { counted: fmtDuration(c.counted), d: fmtDuration(deficit) });
      return t('recon.impact.counted', { counted: fmtDuration(c.counted) });
    }
    if (issue.type === 'leaveClash') return t('recon.impact.leaveClash');
    if (issue.type === 'restPunch') return t('recon.impact.restPunch', { d: fmtDuration(data.overtime || data.worked) });
    return '';
  }

  function issueAfter(issue) {
    const data = issue.data;
    if (issue.type === 'missing') {
      if (issue.variant === 'missingOut') return t('recon.after.fixOut', { time: data.fixOutTime });
      if (issue.variant === 'missingIn') return t('recon.after.fixIn', { time: data.fixInTime });
      if (issue.variant === 'invalidTime') return t('recon.after.invalidTime');
      return t('recon.after.open');
    }
    if (issue.type === 'late' || issue.type === 'early' || issue.type === 'short') return t('recon.after.ack');
    if (issue.type === 'leaveClash') {
      return t('recon.after.leaveClash', { leave: fmtDuration(data.leaveApplied || data.leaveMinutes) });
    }
    if (issue.type === 'restPunch') return t('recon.after.restPunch', { d: fmtDuration(data.overtime || data.worked) });
    return '';
  }

  function actionLabel(issue, key) {
    const data = issue.data;
    if (key === 'fixOut') return t('recon.act.fixOut', { time: data.fixOutTime });
    if (key === 'fixIn') return t('recon.act.fixIn', { time: data.fixInTime });
    if (key === 'ack') {
      if (issue.type === 'missing') return t('recon.act.ackMissing');
      if (issue.type === 'late') return t('recon.act.ackLate', { d: fmtDuration(data.minutes) });
      if (issue.type === 'early') return t('recon.act.ackEarly', { d: fmtDuration(data.minutes) });
      return t('recon.act.ackShort');
    }
    if (key === 'ot') return t('recon.act.ot');
    if (key === 'open') return t(issue.rec ? 'recon.act.open' : 'recon.act.fill');
    if (key === 'leave') return t('recon.act.leave');
    if (key === 'work') return t('recon.act.work');
    return key;
  }

  function resolutionLabel(entry) {
    if (entry.action === 'ack' || entry.action === 'ot') {
      if (entry.action === 'ot') return t('recon.res.restPunch');
      return t(`recon.res.${entry.type}`);
    }
    return t(`recon.res.${entry.action}`);
  }

  function punchSummary(day) {
    const c = day.c;
    const parts = [
      `${t('recon.punchIn')} ${c.clockIn || t('recon.punchMissing')}`,
      `${t('recon.punchOut')} ${c.clockOut || t('recon.punchMissing')}`,
    ];
    if (day.isFullLeave) parts.push(t('recon.fullLeave'));
    else if (c.leaveMinutes > 0) parts.push(t('recon.leaveTag', { dur: fmtDuration(c.leaveApplied || c.leaveMinutes) }));
    return parts.join(' · ');
  }

  function evidenceText(day) {
    const rec = day.rec;
    if (!rec) return t('recon.sourceNone');
    return sourceLabel(rec.source || 'manual');
  }

  /* ------------------------------ 异常卡片 ------------------------------ */

  function issueCard(issue) {
    const day = issue.day;
    const expanded = rui.expanded.has(issue.id);
    const dateTxt = `${fmtDate(issue.date, 'monthDay')} ${weekdayShort(issue.date)}`;
    const actionsHtml = issue.actions.map((key, idx) => `
      <button type="button" class="btn ${idx === 0 ? 'btn-primary' : 'btn-ghost'} btn-sm" data-recon-act="${key}" data-issue="${escapeHtml(issue.id)}">${escapeHtml(actionLabel(issue, key))}</button>`).join('');
    let detail = '';
    if (expanded) {
      detail = `
        <div class="recon-issue-detail">
          <div class="recon-calc-row"><span class="recon-calc-k">${t('recon.detailPunch')}</span><span class="recon-calc-v">${escapeHtml(punchSummary(day))}</span></div>
          <div class="recon-calc-row"><span class="recon-calc-k">${t('recon.detailRule')}</span><span class="recon-calc-v">${escapeHtml(issueDerive(issue))}</span></div>
          <div class="recon-calc-row"><span class="recon-calc-k">${t('recon.detailSource')}</span><span class="recon-calc-v">${escapeHtml(evidenceText(day))}${day.rec?.note ? ` · ${escapeHtml(recordNote(day.rec))}` : ''}</span></div>
          <div class="recon-calc-row"><span class="recon-calc-k">${t('recon.detailAfter')}</span><span class="recon-calc-v">${escapeHtml(issueAfter(issue))}</span></div>
          <div class="recon-detail-link">
            <button type="button" class="text-btn" data-recon-open-day="${issue.date}">${escapeHtml(t('recon.viewInDay'))}</button>
          </div>
        </div>`;
    }
    return `
      <article class="recon-issue" data-issue-card="${escapeHtml(issue.id)}">
        <div class="recon-issue-top">
          <span class="chip chip-xs ${TYPE_TONE[issue.type] || 'gray'}">${escapeHtml(t(`recon.type.${issue.type}`))}</span>
          <span class="recon-issue-date">${escapeHtml(dateTxt)}</span>
          ${sourceChip(day)}
          <span class="recon-issue-impact">${escapeHtml(issueImpact(issue))}</span>
        </div>
        <div class="recon-issue-title">${escapeHtml(issueTitle(issue))}</div>
        <div class="recon-issue-desc">${escapeHtml(issueDesc(issue))}</div>
        <div class="recon-issue-basis">${icon('file', 12)}<span>${escapeHtml(issueBasis(issue))}</span></div>
        <div class="recon-issue-actions">
          ${actionsHtml}
          <span class="flex-spacer"></span>
          <button type="button" class="text-btn" data-recon-expand="${escapeHtml(issue.id)}" aria-expanded="${expanded}">${escapeHtml(t(expanded ? 'recon.issueCollapse' : 'recon.issueExpand'))}</button>
        </div>
        ${detail}
      </article>`;
  }

  function renderIssueSection() {
    const openIssues = model.openIssues
      .slice()
      .sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return ISSUE_ORDER.indexOf(a.type) - ISSUE_ORDER.indexOf(b.type);
      });
    const cards = openIssues.map(issueCard).join('');
    const log = Array.isArray(settings.reconcile?.log?.[month]) ? settings.reconcile.log[month] : [];
    const logHtml = log.length ? `
      <details class="recon-resolved" ${openIssues.length === 0 ? 'open' : ''}>
        <summary>${escapeHtml(t('recon.resolvedTitle', { n: log.length }))}</summary>
        <div class="recon-resolved-list">
          ${log.slice().reverse().map((entry) => `
            <div class="recon-resolved-item">
              <span class="recon-resolved-check">${icon('check', 13)}</span>
              <div>
                <b>${escapeHtml(`${fmtDate(entry.date, 'monthDay')} ${weekdayShort(entry.date)} · ${t(`recon.type.${entry.type}`)}`)}</b><br>
                <span>${escapeHtml(resolutionLabel(entry))}</span>
              </div>
            </div>`).join('')}
        </div>
      </details>` : '';
    const body = cards || `
      <div class="recon-empty-block">
        <span class="recon-empty-ic">${icon('checkCircle', 20)}</span>
        <div class="recon-empty-title">${t('recon.issuesEmptyTitle')}</div>
        <div class="recon-empty-sub">${t('recon.issuesEmptySub')}</div>
      </div>`;
    return `
      <section class="card recon-issues-card" aria-label="${escapeHtml(t('recon.issuesTitle'))}">
        <div class="recon-card-head">
          <h2 class="card-title">${t('recon.issuesTitle')}</h2>
          <span class="recon-count">${escapeHtml(t('recon.issuesCount', { n: model.pending }))}</span>
          <span class="recon-hint">${t('recon.issuesHint')}</span>
        </div>
        <div class="recon-issue-list">${body}</div>
        ${logHtml}
      </section>`;
  }

  /* ------------------------------ 逐日明细 ------------------------------ */

  function dayOf(id) {
    return model.days.find((d) => d.date === id) || null;
  }

  function dayStatus(day) {
    if (day.open > 0) return { label: t('recon.dayPending'), tone: 'warn' };
    const group = day.c.statusGroup;
    return { label: statusLabel(day.c.status), tone: DOT_TONE[group] || 'gray' };
  }

  function formulaHtml(day) {
    const c = day.c;
    const lines = [];
    if (c.clockIn && c.clockOut && c.clockIn !== c.clockOut) {
      lines.push(`${c.clockIn}–${c.clockOut} → ${t('recon.formulaLine', {
        presence: fmtDuration(c.presence),
        breakD: fmtDuration(c.breakMinutes),
        leaveD: fmtDuration(c.leaveDeducted),
        worked: fmtDuration(c.worked),
      })}`);
      lines.push(t('recon.formulaCounted', { counted: fmtDuration(c.counted), expected: fmtDuration(c.expected) }));
    } else if (c.invalidTime || c.flags.missing || c.flags.absent) {
      if (c.invalidTime || (c.clockIn && c.clockOut && c.clockIn === c.clockOut)) lines.push(t('recon.formulaInvalid'));
      else if (!c.clockIn && !c.clockOut) lines.push(t('recon.formulaAbsent'));
      else lines.push(t('recon.formulaMissing', { what: c.clockIn ? t('recon.whatOut') : t('recon.whatIn') }));
      lines.push(t('recon.formulaCounted', { counted: fmtDuration(c.counted), expected: fmtDuration(c.expected) }));
    } else if (day.isFullLeave) {
      lines.push(`${escapeHtml(`${leaveTypeLabel(day.rec?.leaveType)} · ${leaveModeLabel(day.rec?.leaveMode || 'full')}`)} → ${t('recon.formulaCounted', { counted: fmtDuration(c.counted), expected: fmtDuration(c.expected) })}`);
    } else {
      lines.push(t('recon.formulaCounted', { counted: fmtDuration(c.counted), expected: fmtDuration(c.expected) }));
    }
    return lines.join('<br>');
  }

  function dayDetailRow(day) {
    const c = day.c;
    const rec = day.rec;
    const acks = day.issues.filter((it) => it.resolved && it.ack);
    const reviewLine = day.reviewed ? t('recon.dayReviewed') : t('recon.dayUnreviewed', { n: day.open });
    const ackLine = acks.length
      ? `<p>${escapeHtml(t('recon.dayAckAt', { at: fmtDateTime(acks[0].ack.at) }))}</p>`
      : '';
    const leaveLine = rec?.type === 'leave'
      ? `<p>${escapeHtml(`${leaveTypeLabel(rec.leaveType)} · ${leaveModeLabel(rec.leaveMode || 'full')}`)}</p>`
      : '';
    const srcLine = rec
      ? `${sourceLabel(rec.source || 'manual')}${rec.createdAt ? ` · ${t('recon.dayCreated', { at: fmtDateTime(rec.createdAt) })}` : ''}`
      : t('recon.dayNoRecord');
    const issueNote = day.open > 0 ? t('recon.dayOpenIssueNote') : (day.issues.length ? t('recon.after.ack') : t('recon.dayCleanNote'));
    const created = rec?.createdAt ? t('recon.dayCreated', { at: fmtDateTime(rec.createdAt) }) : '';
    const updated = rec?.updatedAt ? t('recon.dayUpdated', { at: fmtDateTime(rec.updatedAt) }) : '';
    return `
      <tr class="recon-detail-row"><td colspan="8">
        <div class="recon-day-detail">
          <div class="recon-dd-block">
            <h4>${t('recon.daySourceTitle')}</h4>
            <p>${escapeHtml(srcLine)}</p>
            ${leaveLine}
            <p>${escapeHtml(reviewLine)}</p>
            ${ackLine}
          </div>
          <div class="recon-dd-block">
            <h4>${t('recon.dayCalcTitle')}</h4>
            <div class="recon-dd-formula">${formulaHtml(day)}</div>
          </div>
          <div class="recon-dd-block">
            <h4>${t('recon.dayNoteTitle')}</h4>
            <p>${escapeHtml(rec?.note ? recordNote(rec) : t('recon.dayNoNote'))}</p>
            <p class="recon-dd-muted">${escapeHtml(issueNote)}</p>
            <p class="recon-dd-muted">${escapeHtml([created, updated].filter(Boolean).join(' · '))}</p>
            <button type="button" class="btn btn-ghost btn-sm recon-edit-btn" data-recon-edit="${day.date}">${icon('edit', 13)} ${escapeHtml(t(rec ? 'recon.act.open' : 'recon.act.fill'))}</button>
          </div>
        </div>
      </td></tr>`;
  }

  function dayRow(day) {
    const c = day.c;
    const st = dayStatus(day);
    const expanded = rui.expandedDay === day.date;
    const acked = day.issues.some((it) => it.resolved);
    const countedTxt = c.counted > 0 ? fmtDuration(c.counted) : '—';
    const statusExtra = acked && day.open === 0 ? ` <span class="recon-faint">· ${escapeHtml(t('recon.dayAckedShort'))}</span>` : '';
    return `
      <tr class="recon-day-row ${expanded ? 'open' : ''}" data-recon-day="${day.date}" tabindex="0" role="button" aria-expanded="${expanded}">
        <td class="recon-chev"><span class="recon-chev-ic ${expanded ? 'open' : ''}">${icon('chevronRight', 13)}</span></td>
        <td><span class="recon-day-date">${escapeHtml(fmtDate(day.date, 'monthDay'))}</span><span class="recon-day-dow">${escapeHtml(weekdayShort(day.date))}</span></td>
        <td class="recon-hide-sm">${sourceChip(day)}</td>
        <td class="recon-mono">${escapeHtml(c.clockIn || '—')}</td>
        <td class="recon-mono">${escapeHtml(c.clockOut || '—')}</td>
        <td class="recon-mono">${escapeHtml(countedTxt)}</td>
        <td><span class="recon-day-status"><i class="recon-dot tone-${st.tone}"></i>${escapeHtml(st.label)}${statusExtra}</span></td>
        <td class="recon-hide-sm"><span class="recon-reviewed ${day.reviewed ? 'yes' : ''}">${escapeHtml(t(day.reviewed ? 'recon.reviewed' : 'recon.unreviewed'))}</span></td>
      </tr>
      ${expanded ? dayDetailRow(day) : ''}`;
  }

  function renderDaysSection() {
    const tab = rui.tab;
    let list = model.days.slice();
    if (tab === 'issue') list = list.filter((d) => d.open > 0);
    if (tab === 'unreviewed') list = list.filter((d) => !d.reviewed);
    list.sort((a, b) => a.date.localeCompare(b.date));
    const counts = {
      all: model.days.length,
      issue: model.days.filter((d) => d.open > 0).length,
      unreviewed: model.days.filter((d) => !d.reviewed).length,
    };
    const tabs = [
      ['all', 'recon.tabAll'],
      ['issue', 'recon.tabIssue'],
      ['unreviewed', 'recon.tabUnreviewed'],
    ];
    const rows = list.length
      ? list.map(dayRow).join('')
      : `<tr><td colspan="8"><div class="recon-days-empty">${icon('check', 15)} ${escapeHtml(t('recon.daysEmpty'))}</div></td></tr>`;
    return `
      <section class="card recon-days-card" aria-label="${escapeHtml(t('recon.daysTitle'))}">
        <div class="recon-card-head">
          <h2 class="card-title">${t('recon.daysTitle')}</h2>
          <div class="seg seg-sm recon-tabs" role="tablist">
            ${tabs.map(([key, label]) => `<button type="button" role="tab" aria-selected="${tab === key}" class="seg-btn ${tab === key ? 'active' : ''}" data-recon-tab="${key}">${escapeHtml(t(label))} ${counts[key]}</button>`).join('')}
          </div>
          <span class="recon-hint">${t('recon.daysHint')}</span>
        </div>
        <div class="recon-table-wrap">
          <table class="recon-days">
            <thead>
              <tr>
                <th class="recon-chev" aria-hidden="true"></th>
                <th>${t('recon.colDate')}</th>
                <th class="recon-hide-sm">${t('recon.colSource')}</th>
                <th>${t('recon.colIn')}</th>
                <th>${t('recon.colOut')}</th>
                <th>${t('recon.colCounted')}</th>
                <th>${t('recon.colStatus')}</th>
                <th class="recon-hide-sm">${t('recon.colReview')}</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
  }

  /* ------------------------------ 右栏 ------------------------------ */

  function renderRail() {
    const pct = model.progressPct;
    const R = 30;
    const C = 2 * Math.PI * R;
    const dash = C * (pct / 100);
    const ready = model.pending === 0;
    const maxSrc = Math.max(1, ...model.sources.map((s) => s.count));
    const srcRows = model.sources.map((s) => `
      <div class="recon-source-row">
        <span class="recon-source-label">${escapeHtml(s.key === 'none' ? t('recon.sourceNone') : sourceLabel(s.key))}</span>
        <span class="recon-source-bar"><i style="width:${Math.max(8, Math.round((s.count / maxSrc) * 100))}%;background:${sourceColor(s.key)}"></i></span>
        <b class="recon-mono">${s.count}</b>
      </div>`).join('');
    return `
      <aside class="recon-rail" aria-label="${escapeHtml(t('recon.railProgress'))}">
        <div class="card recon-panel">
          <div class="recon-panel-head">
            <h3>${t('recon.railProgress')}</h3>
            <span class="recon-faint">${escapeHtml(monthTitle)}</span>
          </div>
          <div class="recon-progress">
            <div class="recon-ring" role="img" aria-label="${escapeHtml(t('recon.railReviewedOf', { done: model.reviewedDays, total: model.totalDays }))}">
              <svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
                <circle cx="38" cy="38" r="${R}" fill="none" stroke="var(--card-3)" stroke-width="6"></circle>
                <circle cx="38" cy="38" r="${R}" fill="none" stroke="var(--green)" stroke-width="6" stroke-linecap="round" stroke-dasharray="${dash} ${C - dash}" transform="rotate(-90 38 38)"></circle>
              </svg>
              <div class="recon-ring-pct recon-mono">${pct}%</div>
            </div>
            <div class="recon-progress-meta">
              <div class="recon-progress-main">${escapeHtml(t('recon.railReviewedOf', { done: model.reviewedDays, total: model.totalDays }))}</div>
              <div class="recon-progress-sub">${escapeHtml(model.pending ? t('recon.railPending', { n: model.pendingDays }) : t('recon.railClear'))}</div>
            </div>
          </div>
          <div class="recon-source-stats">${srcRows}</div>
        </div>

        <div class="card recon-panel recon-export-panel">
          <div class="recon-panel-head">
            <h3>${t('recon.railExportTitle')}</h3>
            <span class="recon-pill ${ready ? 'ready' : 'wait'}">${escapeHtml(t(ready ? 'recon.ready' : 'recon.notReady'))}</span>
          </div>
          <p class="recon-export-desc">${escapeHtml(ready ? t('recon.exportReadyDesc', { total: model.totalDays }) : t('recon.exportPendingDesc', { n: model.pending }))}</p>
          <ul class="recon-checklist">
            <li class="${ready ? '' : 'pending'}">${icon(ready ? 'check' : 'alert', 13)}<span><b>${t('recon.checkClear')}</b> · ${escapeHtml(ready ? t('recon.checkClearDone') : t('recon.checkClearPending', { n: model.pending }))}</span></li>
            <li>${icon('check', 13)}<span><b>${t('recon.checkDays')}</b> · ${escapeHtml(t('recon.checkDaysValue', { n: model.totalDays }))}</span></li>
            <li>${icon('check', 13)}<span><b>${t('recon.checkRules')}</b> · ${escapeHtml(t('recon.checkRulesValue', { std: stdText, start, end }))}</span></li>
            <li>${icon('check', 13)}<span><b>${t('recon.checkDigest')}</b> · ${escapeHtml(t('recon.checkDigestValue'))}</span></li>
          </ul>
          <button type="button" class="btn btn-primary recon-generate" data-recon-generate>${icon('download', 15)} ${escapeHtml(t('recon.generateBtn'))}</button>
          <div class="recon-export-note">${escapeHtml(t('recon.generateNote'))}</div>
        </div>

        <div class="card recon-panel">
          <div class="recon-panel-head">
            <h3>${t('recon.railRulesTitle')}</h3>
            <span class="recon-faint">${escapeHtml(t('recon.railRulesHint'))}</span>
          </div>
          <div class="recon-rules">
            <div class="recon-rule"><span>${t('recon.ruleStandard')}</span><b>${escapeHtml(stdText)} · ${escapeHtml(`${start}–${end}`)}</b></div>
            <div class="recon-rule"><span>${t('recon.ruleShift')}</span><b>${escapeHtml(`${start}–${end}`)}</b></div>
            <div class="recon-rule"><span>${t('recon.ruleBreak')}</span><b>${escapeHtml(breakText)}</b></div>
            <div class="recon-rule"><span>${t('recon.ruleEarliestOut')}</span><b>${escapeHtml(t('recon.ruleEarliestOutValue', { time: earliestOut }))}</b></div>
            <div class="recon-rule"><span>${t('recon.ruleWorkdays')}</span><b>${escapeHtml(workdaysText)}</b></div>
            <div class="recon-rule"><span>${t('recon.ruleHolidays')}</span><b>${escapeHtml(t('recon.ruleHolidaysValue', { n: holidayCount }))}</b></div>
          </div>
          <div class="recon-panel-foot">${escapeHtml(t('recon.ruleFoot'))}</div>
        </div>
      </aside>`;
  }

  /* ------------------------------ 头部与 KPI ------------------------------ */

  function renderLead() {
    const sub = model.hasData && model.totalDays
      ? `${t(model.pending ? 'recon.kpiPendingSubActive' : 'recon.kpiPendingSubClear')} · ${t('recon.railReviewedOf', { done: model.reviewedDays, total: model.totalDays })}`
      : t('recon.subtitle');
    return `
      <div class="page-lead">
        <p class="page-sub">${escapeHtml(sub)}</p>
        <div class="page-actions recon-actions">
          <div class="month-nav recon-month-nav">
            <button type="button" class="icon-btn icon-btn-sm" data-recon-month="-1" aria-label="${escapeHtml(t('recon.monthPrev'))}" title="${escapeHtml(t('recon.monthPrev'))}">${icon('chevronLeft', 16)}</button>
            <span class="recon-month-label">${escapeHtml(monthTitle)}</span>
            <button type="button" class="icon-btn icon-btn-sm" data-recon-month="1" aria-label="${escapeHtml(t('recon.monthNext'))}" title="${escapeHtml(t('recon.monthNext'))}" ${canNext ? '' : 'disabled'}>${icon('chevronRight', 16)}</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-recon-report>${icon('file', 15)} ${escapeHtml(t('recon.openReport'))}</button>
        </div>
      </div>`;
  }

  function renderKpis() {
    const t0 = model.totals;
    const pending = model.pending;
    return `
      <section class="recon-kpis" aria-label="${escapeHtml(monthTitle)}">
        <div class="recon-kpi">
          <div class="recon-kpi-label">${icon('clock', 13)} ${t('recon.kpiExpected')}</div>
          <div class="recon-kpi-value recon-mono">${keepUnit(fmtDuration(t0.expected))}</div>
          <div class="recon-kpi-sub">${escapeHtml(t('recon.kpiExpectedSub', { n: model.summary.settledWorkdays || 0 }))}</div>
        </div>
        <div class="recon-kpi">
          <div class="recon-kpi-label">${icon('check', 13)} ${t('recon.kpiCounted')}</div>
          <div class="recon-kpi-value recon-mono">${keepUnit(fmtDuration(t0.counted))}</div>
          <div class="recon-kpi-sub">${escapeHtml(t('recon.kpiCountedSub', { leave: fmtDuration(t0.leave) }))}</div>
        </div>
        <div class="recon-kpi">
          <div class="recon-kpi-label">${icon('plus', 13)} ${t('recon.kpiOvertime')}</div>
          <div class="recon-kpi-value recon-mono">${keepUnit(fmtDuration(t0.overtime))}</div>
          <div class="recon-kpi-sub">${escapeHtml(model.summary.overtimeDays ? t('recon.kpiOvertimeSub', { n: model.summary.overtimeDays }) : t('recon.kpiOvertimeSubZero'))}</div>
        </div>
        <div class="recon-kpi ${pending ? 'alert' : 'clear'}">
          <div class="recon-kpi-label">${icon('alert', 13)} ${t('recon.kpiPending')}</div>
          <div class="recon-kpi-value recon-mono">${escapeHtml(t('recon.kpiPendingValue', { n: pending }))}</div>
          <div class="recon-kpi-sub">${escapeHtml(t(pending ? 'recon.kpiPendingSubActive' : 'recon.kpiPendingSubClear'))}</div>
        </div>
      </section>`;
  }

  function renderEmpty() {
    return `
      <section class="card recon-empty-card">
        <div class="recon-empty-block">
          <span class="recon-empty-ic">${icon('calendar', 22)}</span>
          <div class="recon-empty-title">${t('recon.emptyTitle')}</div>
          <div class="recon-empty-sub">${t('recon.emptySub')}</div>
          <div class="recon-empty-actions">
            <button type="button" class="btn btn-primary btn-sm" data-recon-empty="ocr">${icon('scan', 14)} ${t('recon.emptyOcr')}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-recon-empty="import">${icon('import', 14)} ${t('recon.emptyImport')}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-recon-empty="add">${icon('plus', 14)} ${t('recon.emptyAdd')}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-recon-empty="records">${icon('calendar', 14)} ${t('recon.emptyRecords')}</button>
          </div>
        </div>
      </section>`;
  }

  const bodyHtml = !model.hasData || !model.totalDays
    ? renderEmpty()
    : `${renderKpis()}
       <div class="recon-layout">
         <div class="recon-col">
           ${renderIssueSection()}
           ${renderDaysSection()}
         </div>
         ${renderRail()}
       </div>`;

  view.innerHTML = `<div class="view view-reconcile">${renderLead()}${bodyHtml}</div>`;

  /* ------------------------------ 数据写入 ------------------------------ */

  async function updateReconcile(mutator) {
    const next = clone(ctx.settings);
    const base = next.reconcile || { acks: {}, reports: {}, log: {} };
    base.acks = { ...(base.acks || {}) };
    base.reports = { ...(base.reports || {}) };
    base.log = { ...(base.log || {}) };
    next.reconcile = base;
    mutator(base);
    await ctx.saveSettings(next);
  }

  function nextRecord(issue, patch) {
    const at = nowIso();
    const base = issue.rec
      ? clone(issue.rec)
      : {
        date: issue.date, type: 'auto', clockIn: '', clockOut: '', breakStart: '', breakEnd: '',
        break2Start: '', break2End: '', leaveType: 'personal', leaveMode: 'full', leaveSegments: [],
        note: '', source: 'manual', ocrConfidence: null, createdAt: at, updatedAt: at,
      };
    return { ...base, ...patch, createdAt: base.createdAt || at, updatedAt: at };
  }

  async function logAndSaveRecord(issue, patch, action, detail, toastMsg) {
    await updateReconcile((rec) => {
      rec.log = appendResolutionLog(rec, month, { date: issue.date, type: issue.type, action, detail });
    });
    await ctx.saveRecord(nextRecord(issue, patch));
    toast(toastMsg, 'success');
  }

  async function handleAction(key, issueId, btn) {
    const issue = issueById.get(issueId);
    if (!issue) return;
    if (key === 'open') {
      openRecordEditor(ctx, { date: issue.date, record: issue.rec || null, isNew: !issue.rec });
      return;
    }
    if (btn) btn.disabled = true;
    try {
      if (key === 'ack' || key === 'ot') {
        await updateReconcile((rec) => {
          rec.acks[issue.id] = { action: key, at: nowIso(), sig: recordSig(issue.rec) };
          rec.log = appendResolutionLog(rec, month, { date: issue.date, type: issue.type, action: key });
        });
        toast(key === 'ot' ? t('recon.toast.confirmedOt') : t('recon.toast.acked'), 'success');
        ctx.refresh({ keepScroll: true });
        return;
      }
      if (key === 'fixOut') {
        await logAndSaveRecord(issue, { clockOut: issue.data.fixOutTime }, 'fixOut', issue.data.fixOutTime,
          t('recon.toast.fixedOut', { time: issue.data.fixOutTime }));
        return;
      }
      if (key === 'fixIn') {
        await logAndSaveRecord(issue, { clockIn: issue.data.fixInTime }, 'fixIn', issue.data.fixInTime,
          t('recon.toast.fixedIn', { time: issue.data.fixInTime }));
        return;
      }
      if (key === 'leave') {
        await logAndSaveRecord(issue, { clockIn: '', clockOut: '' }, 'leave', '', t('recon.toast.keptLeave'));
        return;
      }
      if (key === 'work') {
        await logAndSaveRecord(issue, { type: 'auto', leaveType: 'personal', leaveMode: 'full', leaveSegments: [] }, 'work', '',
          t('recon.toast.keptPunches'));
        return;
      }
    } catch (err) {
      console.error('[reconcile] action failed', err);
      if (btn) btn.disabled = false;
      toast(t('recon.toast.failed'), 'error');
    }
  }

  async function generateReport() {
    const at = nowIso();
    await updateReconcile((rec) => {
      rec.reports[month] = {
        generatedAt: at,
        digest: model.digest,
        status: model.pending ? 'draft' : 'reviewed',
        pending: model.pending,
      };
    });
    toast(t(model.pending ? 'recon.generatedDraft' : 'recon.generated'), 'success');
    ctx.navigate(`#/report/${month}?from=reconcile`);
  }

  function openGenerateDialog() {
    const draft = model.pending > 0;
    const t0 = model.totals;
    const rows = [
      [t('recon.modalExpected'), fmtDuration(t0.expected)],
      [t('recon.modalCounted'), fmtDuration(t0.counted)],
      [t('recon.modalLeave'), fmtDuration(t0.leave)],
      [t('recon.modalOt'), fmtDuration(t0.overtime)],
      [t('recon.modalReviewed'), `${model.reviewedDays} / ${model.totalDays}`],
      [t('recon.modalSources'), sourceSummary(model.sources)],
    ];
    const body = `
      <div class="recon-modal-body">
        <p>${escapeHtml(draft ? t('recon.draftBody') : t('recon.readyBody', { month: monthTitle }))}</p>
        <div class="recon-modal-list">
          ${rows.map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b class="recon-mono">${escapeHtml(v)}</b></div>`).join('')}
        </div>
      </div>`;
    const ctrl = openModal({
      title: draft ? t('recon.draftTitle', { n: model.pending }) : t('recon.readyTitle'),
      icon: draft ? 'alert' : 'shieldCheck',
      size: 'sm',
      body,
      footer: `
        <button type="button" class="btn btn-ghost" data-recon-modal-cancel>${escapeHtml(draft ? t('recon.draftCancel') : t('recon.modalCancel'))}</button>
        <button type="button" class="btn btn-primary" data-recon-modal-ok>${escapeHtml(draft ? t('recon.draftConfirm') : t('recon.modalGenerate'))}</button>`,
    });
    ctrl.footer.querySelector('[data-recon-modal-cancel]').addEventListener('click', () => ctrl.close());
    const okBtn = ctrl.footer.querySelector('[data-recon-modal-ok]');
    okBtn.addEventListener('click', async () => {
      if (okBtn.disabled) return;
      okBtn.disabled = true;
      try {
        await generateReport();
        ctrl.close();
      } catch (err) {
        console.error('[reconcile] generate failed', err);
        okBtn.disabled = false;
        toast(t('recon.toast.failed'), 'error');
      }
    });
  }

  /* ------------------------------ 事件 ------------------------------ */

  view.onclick = async (e) => {
    const monthBtn = e.target.closest('[data-recon-month]');
    if (monthBtn) {
      if (monthBtn.disabled) return;
      const target = shiftMonthLabel(month, Number(monthBtn.dataset.reconMonth));
      if (target > curMonth && !hasDemoMonth(target)) return;
      ctx.navigate(`#/reconcile/${target}`);
      return;
    }
    if (e.target.closest('[data-recon-report]')) {
      ctx.navigate(`#/report/${month}?from=reconcile`);
      return;
    }
    const actBtn = e.target.closest('[data-recon-act]');
    if (actBtn) {
      e.stopPropagation();
      await handleAction(actBtn.dataset.reconAct, actBtn.dataset.issue, actBtn);
      return;
    }
    const expandBtn = e.target.closest('[data-recon-expand]');
    if (expandBtn) {
      const id = expandBtn.dataset.reconExpand;
      if (rui.expanded.has(id)) rui.expanded.delete(id);
      else rui.expanded.add(id);
      ctx.refresh({ keepScroll: true });
      return;
    }
    const openDayBtn = e.target.closest('[data-recon-open-day]');
    if (openDayBtn) {
      rui.tab = 'all';
      rui.expandedDay = openDayBtn.dataset.reconOpenDay;
      ctx.refresh({ keepScroll: true });
      requestAnimationFrame(() => {
        const row = view.querySelector(`[data-recon-day="${rui.expandedDay}"]`);
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return;
    }
    const tabBtn = e.target.closest('[data-recon-tab]');
    if (tabBtn) {
      rui.tab = tabBtn.dataset.reconTab;
      ctx.refresh({ keepScroll: true });
      return;
    }
    const editBtn = e.target.closest('[data-recon-edit]');
    if (editBtn) {
      const date = editBtn.dataset.reconEdit;
      openRecordEditor(ctx, { date, record: ctx.recordsByDate.get(date) || null, isNew: !ctx.recordsByDate.has(date) });
      return;
    }
    const emptyBtn = e.target.closest('[data-recon-empty]');
    if (emptyBtn) {
      const kind = emptyBtn.dataset.reconEmpty;
      if (kind === 'ocr') {
        openOcrModal(ctx);
      } else if (kind === 'import') {
        openImportTableModal(ctx);
      } else if (kind === 'add') {
        const date = month === curMonth ? today : `${month}-01`;
        openRecordEditor(ctx, { date, record: null, isNew: true });
      } else if (kind === 'records') {
        ctx.navigate('#/records/table');
      }
      return;
    }
    if (e.target.closest('[data-recon-generate]')) {
      openGenerateDialog();
      return;
    }
    const row = e.target.closest('[data-recon-day]');
    if (row && !e.target.closest('button')) {
      const date = row.dataset.reconDay;
      rui.expandedDay = rui.expandedDay === date ? null : date;
      ctx.refresh({ keepScroll: true });
    }
  };

  view.onkeydown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest?.('[data-recon-day]');
    if (!row || e.target.closest('button')) return;
    e.preventDefault();
    const date = row.dataset.reconDay;
    rui.expandedDay = rui.expandedDay === date ? null : date;
    ctx.refresh({ keepScroll: true });
  };

  return () => {
    view.onclick = null;
    view.onkeydown = null;
  };
}

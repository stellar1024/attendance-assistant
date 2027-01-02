/** 考勤记录编辑弹窗：手动补录 / 修改，右侧实时展示逐步计算明细 */
import { openModal, confirmDialog, toast, escapeHtml, uidSafe } from './ui.js';
import { icon } from './icons.js';
import {
  t, fmtDate, fmtDuration, fmtSigned, fmtMinutesToClock, statusLabel, typeLabel, dayKindLabel,
  leaveTypeLabel, leaveModeLabel, holidayName, sourceLabel, weekdayLong, recordNote,
} from './i18n.js';
import {
  LEAVE_TYPES, STATUS_META, timeToMinutes, minutesToTime, isValidDateStr, todayStr, formatHM,
} from './calc.js';
import { clone } from './defaults.js';

function blankRecord(date) {
  return {
    date,
    type: 'auto',
    clockIn: '',
    clockOut: '',
    breakStart: '',
    breakEnd: '',
    break2Start: '',
    break2End: '',
    leaveType: 'personal',
    leaveMode: 'full',
    leaveSegments: [],
    note: '',
    source: 'manual',
    ocrConfidence: null,
    createdAt: null,
    updatedAt: null,
  };
}

export function openRecordEditor(ctx, opts = {}) {
  const today = todayStr(ctx.now());
  const { record: existing = null, isNew = false, onSaved, onDeleted } = opts;
  const dateBase = opts.date || existing?.date || today;
  // 不能给未来的日期新增考勤记录（编辑既有记录不受限，便于删除误录）
  if (!existing && dateBase > today) {
    toast(t('editor.noFutureDate'), 'info');
    return null;
  }
  const original = existing ? clone(existing) : blankRecord(dateBase);
  if (!original.leaveSegments) original.leaveSegments = [];
  let selectedType = original.type || 'auto';
  let selectedLeaveMode = original.leaveMode || 'full';
  let segments = (original.leaveSegments || []).map((s) => ({ ...s }));
  const hasCustomBreak = Boolean((original.breakStart && original.breakEnd) || (original.break2Start && original.break2End));
  const settings = ctx.settings;
  const w = settings.work;
  const breakNotes = [];
  if (w.breakEnabled) breakNotes.push(t('editor.breakDefault', { start: w.breakStart, end: w.breakEnd }));
  if (w.break2Enabled) breakNotes.push(t('editor.break2Default', { start: w.break2Start, end: w.break2End }));
  const breakSummaryNote = breakNotes.length ? breakNotes.join(' · ') : t('editor.breakDisabled');
  const todayNow = ctx.now();
  const isToday = original.date === today && !existing;

  const title = `${isNew || !existing ? (dateBase === today ? t('editor.titleToday') : t('editor.titleAdd')) : t('editor.titleEdit')} · ${fmtDate(dateBase, 'short')}`;

  const bodyHtml = `
    <div class="record-editor">
      <div class="record-form">
        <div class="form-grid two day-type-grid">
          <label class="field">
            <span class="field-label">${t('editor.date')}</span>
            <input type="date" class="input" data-f="date" value="${escapeHtml(original.date || dateBase)}" max="2099-12-31" required>
          </label>
          <div class="field">
            <span class="field-label">${t('editor.dayType')}</span>
            <div class="seg seg-4" data-type-seg role="group">
              ${['auto', 'work', 'rest', 'leave'].map((ty) => `<button type="button" class="seg-btn ${selectedType === ty ? 'active' : ''}" data-type="${ty}">${escapeHtml(t(`typeShort.${ty}`))}</button>`).join('')}
            </div>
          </div>
        </div>
        <p class="field-hint type-hint" data-type-hint></p>

        <div class="form-grid two">
          <label class="field">
            <span class="field-label">${icon('sunrise', 15)} ${t('editor.clockIn')}</span>
            <input type="time" class="input input-time" data-f="clockIn" value="${escapeHtml(original.clockIn || '')}">
          </label>
          <label class="field">
            <span class="field-label">${icon('sunset', 15)} ${t('editor.clockOut')}</span>
            <input type="time" class="input input-time" data-f="clockOut" value="${escapeHtml(original.clockOut || '')}">
          </label>
        </div>
        <p class="field-hint">${t('editor.clockHint')}</p>

        <details class="disclosure" ${hasCustomBreak ? 'open' : ''}>
          <summary>
            <span>${icon('coffee', 16)} ${t('editor.break')}</span>
            <span class="disclosure-note">${escapeHtml(breakSummaryNote)}</span>
          </summary>
          <div class="disclosure-body">
            <div class="break-group">
              <span class="field-label">${t('editor.breakPeriod1')}</span>
              <div class="form-grid two">
                <label class="field">
                  <span class="field-label">${t('rules.breakStart')}</span>
                  <input type="time" class="input" data-f="breakStart" value="${escapeHtml(original.breakStart || '')}" placeholder="${escapeHtml(w.breakEnabled ? w.breakStart : '')}">
                </label>
                <label class="field">
                  <span class="field-label">${t('rules.breakEnd')}</span>
                  <input type="time" class="input" data-f="breakEnd" value="${escapeHtml(original.breakEnd || '')}" placeholder="${escapeHtml(w.breakEnabled ? w.breakEnd : '')}">
                </label>
              </div>
            </div>
            <div class="break-group">
              <span class="field-label">${t('editor.breakPeriod2')}${w.break2Enabled ? '' : ` <span class="muted">(${t('editor.break2Disabled')})</span>`}</span>
              <div class="form-grid two">
                <label class="field">
                  <span class="field-label">${t('rules.break2Start')}</span>
                  <input type="time" class="input" data-f="break2Start" value="${escapeHtml(original.break2Start || '')}" placeholder="${escapeHtml(w.break2Enabled ? w.break2Start : '')}">
                </label>
                <label class="field">
                  <span class="field-label">${t('rules.break2End')}</span>
                  <input type="time" class="input" data-f="break2End" value="${escapeHtml(original.break2End || '')}" placeholder="${escapeHtml(w.break2Enabled ? w.break2End : '')}">
                </label>
              </div>
            </div>
            <p class="field-hint">${t('editor.breakOverrideHint')}</p>
          </div>
        </details>

        <div class="leave-panel ${selectedType === 'leave' ? '' : 'hidden'}" data-leave-panel>
          <div class="panel-title">${icon('leaf', 16)} ${t('editor.leaveTitle')}</div>
          <div class="form-grid two">
            <label class="field">
              <span class="field-label">${t('editor.leaveType')}</span>
              <select class="input select" data-f="leaveType">
                ${LEAVE_TYPES.map((lt) => `<option value="${lt}" ${original.leaveType === lt ? 'selected' : ''}>${escapeHtml(leaveTypeLabel(lt))}</option>`).join('')}
              </select>
            </label>
            <div class="field">
              <span class="field-label">${t('editor.leaveMode')}</span>
              <div class="seg seg-4" data-leave-mode-seg role="group">
                ${['full', 'am', 'pm', 'custom'].map((m) => `<button type="button" class="seg-btn ${selectedLeaveMode === m ? 'active' : ''}" data-leave-mode="${m}">${escapeHtml(t(`leaveModeShort.${m}`))}</button>`).join('')}
              </div>
            </div>
          </div>
          <div class="segments ${selectedLeaveMode === 'custom' ? '' : 'hidden'}" data-segments-wrap>
            <div class="segments-head">
              <span class="field-label">${t('editor.leaveSegments')}</span>
              <button type="button" class="text-btn" data-add-segment>${icon('plus', 14)} ${t('editor.addSegment')}</button>
            </div>
            <div class="segments-list" data-segments></div>
          </div>
          <p class="field-hint" data-leave-hint></p>
        </div>

        <label class="field">
          <span class="field-label">${t('editor.note')} <span class="muted">(${t('common.optional')})</span></span>
          <textarea class="input textarea" rows="2" data-f="note" placeholder="${escapeHtml(t('editor.notePh'))}">${escapeHtml(recordNote(original))}</textarea>
        </label>
        <div class="source-line" data-source-line></div>
      </div>

      <aside class="calc-panel" data-calc aria-live="polite"></aside>
    </div>`;

  const footer = `
    ${existing ? `<button type="button" class="btn btn-danger-ghost" data-act="delete">${icon('trash', 16)} ${t('editor.delete')}</button>` : ''}
    <span class="flex-spacer"></span>
    <button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>
    <button type="button" class="btn btn-primary" data-act="save">${icon('check', 16)} ${existing ? t('editor.saveEdit') : t('editor.saveAdd')}</button>`;

  const ctrl = openModal({
    title, subtitle: t('editor.subtitle'), size: 'xl', body: bodyHtml, footer, className: 'record-editor-modal',
  });

  const modal = ctrl.modal;
  const calcEl = modal.querySelector('[data-calc]');
  const segmentsEl = modal.querySelector('[data-segments]');
  const segmentsWrap = modal.querySelector('[data-segments-wrap]');
  const leavePanel = modal.querySelector('[data-leave-panel]');
  const typeHint = modal.querySelector('[data-type-hint]');
  const leaveHint = modal.querySelector('[data-leave-hint]');
  const sourceLine = modal.querySelector('[data-source-line]');

  const typeHints = {
    auto: t('editor.typeAutoHint'), work: t('editor.typeWorkHint'), rest: t('editor.typeRestHint'), leave: t('editor.typeLeaveHint'),
  };

  function readForm() {
    const val = (f) => modal.querySelector(`[data-f="${f}"]`)?.value || '';
    return {
      ...original,
      date: val('date'),
      type: selectedType,
      clockIn: val('clockIn'),
      clockOut: val('clockOut'),
      breakStart: val('breakStart'),
      breakEnd: val('breakEnd'),
      break2Start: val('break2Start'),
      break2End: val('break2End'),
      leaveType: val('leaveType') || 'personal',
      leaveMode: selectedLeaveMode,
      leaveSegments: segments.map((s) => ({ start: s.start, end: s.end })),
      note: val('note'),
    };
  }

  function renderSegments() {
    if (!segments.length) {
      segmentsEl.innerHTML = `<div class="segments-empty">${t('editor.addSegment')}</div>`;
      return;
    }
    segmentsEl.innerHTML = segments.map((s, i) => `
      <div class="seg-row" data-idx="${i}">
        <input type="time" class="input" data-seg="start" value="${escapeHtml(s.start || '')}" aria-label="${t('editor.leaveSegments')} ${i + 1}">
        <span class="seg-dash">–</span>
        <input type="time" class="input" data-seg="end" value="${escapeHtml(s.end || '')}" aria-label="${t('editor.leaveSegments')} ${i + 1}">
        <button type="button" class="icon-btn icon-btn-sm" data-remove-seg="${i}" aria-label="${t('editor.removeSegment')}">${icon('x', 16)}</button>
      </div>`).join('');
  }

  function syncVisibility() {
    leavePanel.classList.toggle('hidden', selectedType !== 'leave');
    segmentsWrap.classList.toggle('hidden', selectedLeaveMode !== 'custom');
    typeHint.textContent = typeHints[selectedType] || '';
  }

  function renderCalc() {
    const cand = readForm();
    const now = ctx.now();
    const td = todayStr(now);
    if (!isValidDateStr(cand.date)) {
      calcEl.innerHTML = `<div class="calc-empty">${icon('calendar', 22)}<p>${t('editor.dateRequired')}</p></div>`;
      return;
    }
    const c = ctx.engine.calcRecord(cand, td, now.getHours() * 60 + now.getMinutes(), { forceTrack: true });
    if (!c) return;
    const p = c.meta.periodName;
    const ruleText = p ? t('editor.rulePeriod', { name: p })
      : c.meta.holidayName ? t(c.meta.kind === 'makeup' ? 'editor.ruleMakeup' : 'editor.ruleHoliday', { name: holidayName(c.meta.holidayName) })
        : c.meta.kind === 'weekend' ? t('editor.ruleRest') : t('editor.ruleDefault');
    const kindText = c.type === 'rest' ? t('type.rest') : c.type === 'work' && !c.meta.scheduled ? t('dayKind.workday') : dayKindLabel(c.meta.kind);
    const tone = STATUS_META[c.status]?.tone || 'gray';
    const balanceCls = c.balance > 0 ? 'pos' : c.balance < 0 ? 'neg' : '';
    /* 当日加班档位：工作日 / 休息日 / 法定节假日 → 计入总工时 + 计薪倍率 */
    const wSet = settings.work;
    const otPol = c.scheduled
      ? { counted: Boolean(wSet.workdayOtCounted ?? wSet.overtimeCountsInTotal), rate: Number(wSet.workdayOtRate ?? 0) }
      : c.meta.kind === 'holiday'
        ? { counted: Boolean(wSet.holidayOtCounted ?? wSet.overtimeCountsInTotal), rate: Number(wSet.holidayOtRate ?? 3) }
        : { counted: Boolean(wSet.restOtCounted ?? wSet.overtimeCountsInTotal), rate: Number(wSet.restOtRate ?? 2) };
    const rateText = otPol.rate === 0 ? t('rules.otRateUnpaid') : t('rules.otRateN', { n: otPol.rate });
    const otSub = c.scheduled && c.rawOvertime > 0 && c.overtime === 0
      ? t('editor.otBelowThreshold', { n: settings.work.overtimeThreshold ?? 30 })
      : `${t(otPol.counted ? 'editor.overtimeCounted' : 'editor.overtimeNotCounted')} · ${rateText}`;

    const flags = [];
    if (c.late > 0) flags.push(`<span class="chip chip-amber">${t('editor.late', { d: fmtDuration(c.late) })}</span>`);
    if (c.early > 0) flags.push(`<span class="chip chip-amber">${t('editor.early', { d: fmtDuration(c.early) })}</span>`);

    calcEl.innerHTML = `
      <div class="calc-head">
        <div class="panel-title">${icon('sparkles', 16)} ${t('editor.calcTitle')}</div>
        <p class="calc-sub">${t('editor.calcSub')}</p>
      </div>
      <div class="calc-rule">
        <span class="calc-rule-ic">${icon('flag', 14)}</span>
        <span>${escapeHtml(t('editor.ruleSource'))}${escapeHtml(t('punct.colon'))}${escapeHtml(t('editor.ruleLine', { kind: kindText, std: fmtDuration(c.standard), rule: ruleText }))}</span>
      </div>
      ${c.invalidTime ? `<div class="calc-warning">${icon('alert', 15)} ${t('editor.invalidTime')}</div>` : ''}
      <div class="calc-rows">
        <div class="calc-row">
          <span class="calc-k">${t('editor.standard')}</span>
          <span class="calc-v">${fmtDuration(c.standard)}</span>
        </div>
        <div class="calc-row calc-row-stack">
          <div class="calc-row-main"><span class="calc-k">${t('editor.worked')}</span><span class="calc-v">${fmtDuration(c.worked)}</span></div>
          <div class="calc-formula">${escapeHtml(t('editor.workedFormula', { presence: fmtDuration(c.presence), break: fmtDuration(c.breakMinutes), leave: fmtDuration(c.leaveDeducted || Math.max(0, c.presence - c.breakMinutes - c.worked)) }))}</div>
        </div>
        <div class="calc-row calc-row-stack">
          <div class="calc-row-main"><span class="calc-k">${t('editor.expected')}</span><span class="calc-v">${fmtDuration(c.expected)}</span></div>
          <div class="calc-formula">${escapeHtml(t('editor.expectedFormula', { std: fmtDuration(c.standard), leave: fmtDuration(c.leaveApplied) }))}</div>
        </div>
        <div class="calc-row calc-row-stack">
          <div class="calc-row-main"><span class="calc-k">${t('editor.counted')}</span><span class="calc-v">${fmtDuration(c.counted)}</span></div>
          <div class="calc-formula">${t(otPol.counted ? 'editor.countedOn' : 'editor.countedOff')}</div>
        </div>
        <div class="calc-row calc-row-stack">
          <div class="calc-row-main"><span class="calc-k">${t('editor.overtime')}</span><span class="calc-v">${fmtDuration(c.overtime)}</span></div>
          <div class="calc-formula">${escapeHtml(otSub)}</div>
        </div>
        <div class="calc-row calc-row-stack">
          <div class="calc-row-main"><span class="calc-k">${t('report.payMinutes')}</span><span class="calc-v">${fmtDuration(c.payMinutes || 0)}</span></div>
          <div class="calc-formula">${escapeHtml(t(c.scheduled ? 'editor.payFormulaWorkday' : 'editor.payFormulaRest', { rate: rateText }))}</div>
        </div>
        <div class="calc-row calc-row-balance ${balanceCls}">
          <span class="calc-k">${t('editor.balance')}</span>
          <span class="calc-v">${fmtSigned(c.balance)}</span>
        </div>
      </div>
      <div class="calc-result">
        <div class="calc-result-row">
          <span class="calc-k">${t('editor.status')}</span>
          <span class="status-badge st-${tone}"><i></i>${escapeHtml(statusLabel(c.status))}</span>
        </div>
        ${flags.length ? `<div class="calc-flags">${flags.join('')}</div>` : ''}
        ${!c.settled && c.date === td && c.scheduled && !c.inProgress && !fullPunch(c) ? `<div class="calc-formula calc-note">${t('editor.actualZero')}</div>` : ''}
        ${c.inProgress ? `<div class="calc-formula calc-note">${t('editor.actualZero')}</div>` : ''}
        ${c.type === 'leave' && !c.scheduled ? `<div class="calc-formula calc-note">${t('editor.leaveOnRest')}</div>` : ''}
      </div>
      <div class="calc-rec">
        <div>
          <div class="calc-rec-label">${t('editor.recommended')}</div>
          <div class="calc-rec-hint">${t('editor.recommendedHint')}</div>
        </div>
        <div class="calc-rec-time">${c.recommendedEnd !== null ? fmtMinutesToClock(c.recommendedEnd) : '—'}</div>
      </div>`;
  }

  function fullPunch(c) {
    return Boolean(c.clockIn && c.clockOut);
  }

  function refreshHints() {
    const cand = readForm();
    if (selectedType !== 'leave') { leaveHint.textContent = ''; return; }
    const c = ctx.engine.calcRecord(cand, today, 0, { forceTrack: true });
    if (!c) { leaveHint.textContent = ''; return; }
    if (!c.meta.scheduled && cand.type === 'leave') { leaveHint.textContent = t('editor.leaveOnRest'); return; }
    leaveHint.textContent = `${t('editor.expected')}${t('punct.colon')}${fmtDuration(c.expected)} · ${t('editor.leaveType')}${t('punct.colon')}${leaveTypeLabel(cand.leaveType)}${t('punct.lparen')}${leaveModeLabel(selectedLeaveMode)}${t('punct.comma')}-${fmtDuration(c.leaveApplied)}${t('punct.rparen')}`;
  }

  function updateAll() {
    syncVisibility();
    renderCalc();
    refreshHints();
    const src = modal.querySelector('[data-source-line]');
    const srcKey = original.source || 'manual';
    src.innerHTML = `${icon(srcKey === 'ocr' ? 'scan' : 'edit', 14)} <span>${escapeHtml(t('editor.source'))}${escapeHtml(t('punct.colon'))}${escapeHtml(sourceLabel(srcKey))}</span>${srcKey === 'ocr' && original.ocrConfidence ? `<span class="chip chip-gray">${escapeHtml(t('editor.ocrSource', { n: original.ocrConfidence }))}</span>` : ''}`;
  }

  function addDefaultSegment() {
    const last = segments[segments.length - 1];
    let start = '14:00';
    let end = '16:00';
    if (last) {
      const e = timeToMinutes(last.end);
      if (e !== null) { start = minutesToTime(Math.min(e + 60, 22 * 60)); end = minutesToTime(Math.min(e + 180, 23 * 60)); }
    }
    segments.push({ start, end });
  }

  modal.addEventListener('click', (e) => {
    const typeBtn = e.target.closest('[data-type]');
    if (typeBtn) {
      selectedType = typeBtn.getAttribute('data-type');
      modal.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('active', b === typeBtn));
      updateAll();
      return;
    }
    const modeBtn = e.target.closest('[data-leave-mode]');
    if (modeBtn) {
      selectedLeaveMode = modeBtn.getAttribute('data-leave-mode');
      modal.querySelectorAll('[data-leave-mode]').forEach((b) => b.classList.toggle('active', b === modeBtn));
      if (selectedLeaveMode === 'custom' && !segments.length) addDefaultSegment();
      renderSegments();
      updateAll();
      return;
    }
    if (e.target.closest('[data-add-segment]')) {
      addDefaultSegment();
      renderSegments();
      updateAll();
      return;
    }
    const rm = e.target.closest('[data-remove-seg]');
    if (rm) {
      const idx = Number(rm.getAttribute('data-remove-seg'));
      segments.splice(idx, 1);
      renderSegments();
      updateAll();
      return;
    }
    if (e.target.closest('[data-act="save"]')) { save(); return; }
    if (e.target.closest('[data-act="delete"]')) { remove(); }
  });

  modal.addEventListener('input', (e) => {
    if (e.target.matches('[data-seg]')) {
      const row = e.target.closest('.seg-row');
      const idx = Number(row.getAttribute('data-idx'));
      const key = e.target.getAttribute('data-seg');
      if (segments[idx]) segments[idx][key] = e.target.value;
    }
    updateAll();
  });
  modal.addEventListener('change', (e) => {
    if (e.target.matches('[data-seg]')) {
      const row = e.target.closest('.seg-row');
      const idx = Number(row.getAttribute('data-idx'));
      const key = e.target.getAttribute('data-seg');
      if (segments[idx]) segments[idx][key] = e.target.value;
    }
    updateAll();
  });

  function validate(cand) {
    if (!isValidDateStr(cand.date)) return t('editor.dateRequired');
    const nowToday = todayStr(ctx.now());
    /* 演示数据覆盖完整年度：允许编辑既有演示记录的日期内内容，但不允许把记录改到另一个未来日期 */
    const demoFutureEdit = Boolean(existing && existing.source === 'demo' && cand.date === existing.date && cand.date > nowToday);
    if (cand.date > nowToday && !demoFutureEdit) return t('editor.noFutureDate');
    const i = timeToMinutes(cand.clockIn);
    const o = timeToMinutes(cand.clockOut);
    if (i !== null && o !== null && o === i) return t('editor.invalidTime');
    const bs = timeToMinutes(cand.breakStart);
    const be = timeToMinutes(cand.breakEnd);
    if ((cand.breakStart || cand.breakEnd) && (bs === null || be === null || be <= bs)) return t('editor.invalidTime');
    const bs2 = timeToMinutes(cand.break2Start);
    const be2 = timeToMinutes(cand.break2End);
    if ((cand.break2Start || cand.break2End) && (bs2 === null || be2 === null || be2 <= bs2)) return t('editor.invalidTime');
    if (cand.type === 'leave' && cand.leaveMode === 'custom') {
      if (!cand.leaveSegments.length) return t('editor.invalidLeave');
      for (const s of cand.leaveSegments) {
        const a = timeToMinutes(s.start);
        const b = timeToMinutes(s.end);
        if (a === null || b === null || b <= a) return t('editor.invalidLeave');
      }
    }
    return '';
  }

  async function save() {
    const cand = readForm();
    const err = validate(cand);
    if (err) { toast(err, 'error'); return; }
    const nowIso = new Date().toISOString();
    const toSave = {
      date: cand.date,
      type: cand.type,
      clockIn: cand.clockIn || '',
      clockOut: cand.clockOut || '',
      breakStart: cand.type === 'leave' || true ? (cand.breakStart || '') : '',
      breakEnd: cand.breakEnd || '',
      break2Start: cand.break2Start || '',
      break2End: cand.break2End || '',
      leaveType: cand.leaveType || 'personal',
      leaveMode: cand.leaveMode || 'full',
      leaveSegments: cand.leaveMode === 'custom' ? cand.leaveSegments.map((s) => ({ start: s.start, end: s.end })) : (cand.type === 'leave' ? cand.leaveSegments.map((s) => ({ start: s.start, end: s.end })) : []),
      note: (cand.note || '').trim(),
      source: original.source || 'manual',
      ocrConfidence: original.ocrConfidence ?? null,
      createdAt: original.createdAt || nowIso,
      updatedAt: nowIso,
    };
    const collision = cand.date !== original.date && ctx.recordsByDate.has(cand.date);
    const doSave = async () => {
      ctrl.close('saved');
      await ctx.saveRecord(toSave);
      toast(t('editor.saved'), 'success');
      onSaved?.(toSave);
    };
    if (collision) {
      confirmDialog({
        title: t('editor.titleEdit'),
        message: `${fmtDate(cand.date, 'long')} ${t('ocr.conflict')}${t('punct.comma')}${t('editor.subtitle')}`,
        confirmText: t('editor.saveEdit'),
        danger: false,
        onConfirm: doSave,
      });
      return;
    }
    await doSave();
  }

  function remove() {
    const d = original.date;
    confirmDialog({
      title: t('editor.delete'),
      message: escapeHtml(t('editor.deleteConfirm', { date: fmtDate(d, 'long') })),
      confirmText: t('editor.delete'),
      danger: true,
      iconName: 'trash',
      onConfirm: async () => {
        ctrl.close('deleted');
        await ctx.deleteRecord(d);
        toast(t('editor.deleted'), 'success');
        onDeleted?.(d);
      },
    });
  }

  renderSegments();
  updateAll();
  if (isToday) {
    const first = modal.querySelector('[data-f="clockIn"]');
    if (!first.value) first?.focus({ preventScroll: true });
  }
  return ctrl;
}

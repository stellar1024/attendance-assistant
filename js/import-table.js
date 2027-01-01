/**
 * Excel / CSV 考勤表导入弹窗：选文件 → 列映射 → 预览 → 冲突策略 → 批量写入
 * 解析逻辑全部在 import-parse.js（纯函数、可单测）；XLSX 依赖本地 vendor/xlsx.full.min.js 懒加载。
 */
import { openModal, toast, escapeHtml, readFileAsText } from './ui.js';
import { icon } from './icons.js';
import { t, leaveModeLabel, leaveTypeLabel } from './i18n.js';
import { isValidDateStr, todayStr } from './calc.js';
import {
  parseDelimited, parseTimeCell, formatCellDisplay,
  guessColumnMap, detectHeader, buildImportRows, resolveConflicts, IMP_FIELDS,
} from './import-parse.js';

const MAX_SIZE = 5 * 1024 * 1024;
const ACCEPT = '.csv,.tsv,.txt,.xlsx,.xls';
const PREVIEW_ROWS = 20;

function loadXlsxLib() {
  if (globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = './vendor/xlsx.full.min.js';
    s.onload = () => (globalThis.XLSX ? resolve(globalThis.XLSX) : reject(new Error('XLSX unavailable')));
    s.onerror = () => reject(new Error('xlsx load failed'));
    document.head.appendChild(s);
  });
}

async function parseWorkbookRows(file) {
  const XLSX = await loadXlsxLib();
  const buf = await file.arrayBuffer();
  /* cellDates:false：日期/时间以序列号返回，由 parseDateCell/parseTimeCell 做时区无关换算 */
  const wb = XLSX.read(buf, { type: 'array', cellDates: false });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const ws = wb.Sheets[sheetName];
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
}

export function openImportTableModal(ctx) {
  const today = todayStr(ctx.now());
  let step = 'pick'; // pick → map → preview
  let fileName = '';
  let rows = [];
  let hasHeader = true;
  let mapping = { date: null, clockIn: null, clockOut: null, clockInOut: null, leave: null, note: null };
  let items = [];
  let rejected = [];
  let scanned = 0;
  let policy = 'skip';
  let merge = 'combine';

  const bodyHtml = `<div class="imp-wrap" data-imp-wrap></div>`;
  const ctrl = openModal({
    title: t('imp.title'), subtitle: t('imp.sub'), size: 'xl', body: bodyHtml,
    /* footer 需非空占位才会创建容器，按钮由 renderFooter 填充 */
    footer: '<span class="flex-spacer"></span>',
    className: 'import-modal', icon: 'file', onClose: () => {},
  });
  const wrap = ctrl.body.querySelector('[data-imp-wrap]');

  /* ------------------------------ 行状态维护 ------------------------------ */

  function conflictOf(item) {
    return isValidDateStr(item.date) && ctx.recordsByDate.has(item.date);
  }

  function reevalItem(item) {
    item.reasons = [];
    if (!isValidDateStr(item.date)) {
      item.status = 'pending';
      item.reasons.push('badDate');
      return;
    }
    if (item.date > today) {
      item.status = 'pending';
      item.reasons.push('futureDate');
      return;
    }
    const a = parseTimeCell(item.clockIn);
    const b = parseTimeCell(item.clockOut);
    item.clockIn = a || '';
    item.clockOut = b || '';
    if (!item.leave) {
      if (item.clockIn && item.clockOut) {
        if (item.clockOut === item.clockIn) {
          item.status = 'pending';
          item.reasons.push('timeOrder');
        } else item.status = 'ok';
      } else if (item.clockIn && !item.clockOut) {
        item.status = 'pending';
        item.reasons.push('missingOut');
      } else {
        item.status = 'pending';
        item.reasons.push('missingIn');
      }
    } else item.status = 'ok';
    if (item.badTime) item.reasons.push('badTime');
  }

  function readyItems() {
    return items.filter((it) => it.status === 'ok' || it.reviewed);
  }

  function pendingItems() {
    return items.filter((it) => it.status === 'pending' && !it.reviewed);
  }

  /* ------------------------------ 步骤渲染 ------------------------------ */

  function pickHtml() {
    return `<div class="ocr-drop imp-drop" data-imp-drop tabindex="0" role="button" aria-label="${escapeHtml(t('imp.choose'))}">
      <div class="ocr-drop-ic">${icon('upload', 28)}</div>
      <div class="ocr-drop-title">${t('imp.dropTitle')}</div>
      <p class="ocr-drop-sub">${t('imp.dropSub')}</p>
      <div class="ocr-drop-actions">
        <button type="button" class="btn btn-primary" data-imp-pick>${icon('file', 16)} ${t('imp.choose')}</button>
      </div>
      <span class="privacy-chip">${icon('shieldCheck', 14)} ${t('ocr.privacy')}</span>
    </div>
    <input type="file" id="imp-file-input" class="visually-hidden" accept="${ACCEPT}">`;
  }

  function mapHtml() {
    const fieldLabel = (f) => (f ? t(`imp.col${f[0].toUpperCase()}${f.slice(1)}`) : t('imp.colSkip'));
    const optsFor = (idx) => ['', ...IMP_FIELDS].map((f) => {
      const sel = mapping.date === idx ? 'date' : mapping.clockIn === idx ? 'clockIn'
        : mapping.clockOut === idx ? 'clockOut' : mapping.clockInOut === idx ? 'clockInOut'
        : mapping.leave === idx ? 'leave' : mapping.note === idx ? 'note' : '';
      return `<option value="${f}" ${sel === f ? 'selected' : ''}>${escapeHtml(fieldLabel(f))}</option>`;
    }).join('');
    const head = rows[0] || [];
    const preview = rows.slice(hasHeader ? 1 : 0, (hasHeader ? 1 : 0) + 6);
    return `
      <div class="imp-file-row">
        <span class="chip chip-blue">${icon('file', 13)} ${escapeHtml(fileName)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-imp-repick>${t('imp.rechoose')}</button>
      </div>
      <div class="imp-map">
        <div class="imp-map-head">
          <h3 class="imp-h3">${t('imp.stepMap')}</h3>
          <label class="check-row imp-header-check">
            <input type="checkbox" data-imp-header ${hasHeader ? 'checked' : ''}>
            <span>${t('imp.headerRow')}</span>
          </label>
        </div>
        <p class="imp-hint">${t('imp.mappingHint')}</p>
        <div class="imp-map-cols">
          ${head.map((h, idx) => `
            <div class="imp-map-col">
              <div class="imp-map-col-head" title="${escapeHtml(String(h ?? ''))}">${escapeHtml(String(h ?? `#${idx + 1}`))}</div>
              <select class="input imp-map-select" data-imp-col="${idx}">${optsFor(idx)}</select>
            </div>`).join('')}
        </div>
        <h3 class="imp-h3">${t('imp.rawPreview')}</h3>
        <div class="imp-raw-scroll">
          <table class="imp-raw-table">
            <tbody>
              ${preview.map((r) => `<tr>${head.map((_, idx) => {
                const f = mapping.date === idx ? 'date' : mapping.clockIn === idx ? 'clockIn'
                  : mapping.clockOut === idx ? 'clockOut' : mapping.clockInOut === idx ? 'clockInOut'
                  : mapping.leave === idx ? 'leave' : mapping.note === idx ? 'note' : '';
                return `<td class="${f ? `imp-col-${f}` : ''}">${escapeHtml(formatCellDisplay(r[idx]))}</td>`;
              }).join('')}</tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function itemRowHtml(it) {
    const conflict = conflictOf(it);
    const existing = conflict ? ctx.recordsByDate.get(it.date) : null;
    const reasons = (it.reasons || []).map((r) => t(`imp.reason.${r}`)).join(' · ');
    let statusChip = `<span class="chip chip-green chip-xs">${t('imp.statusOk')}</span>`;
    if (it.status === 'pending' && !it.reviewed) {
      statusChip = `<span class="chip chip-amber chip-xs">${t('imp.statusPending')}</span>`;
    } else if (it.status === 'pending' && it.reviewed) {
      statusChip = `<span class="chip chip-green chip-xs">${t('ocr.reviewed')}</span>`;
    }
    return `<tr class="imp-row ${it.status === 'pending' && !it.reviewed ? 'imp-row-warn' : ''}" data-imp-row="${it.line}">
      <td class="mono imp-line">${it.line}</td>
      <td><input type="date" class="input input-sm" data-imp-field="date" data-line="${it.line}" value="${escapeHtml(it.date)}"></td>
      <td><input type="time" class="input input-sm" data-imp-field="clockIn" data-line="${it.line}" value="${escapeHtml(it.clockIn)}"></td>
      <td><input type="time" class="input input-sm" data-imp-field="clockOut" data-line="${it.line}" value="${escapeHtml(it.clockOut)}"></td>
      <td>${it.leave ? `<span class="chip chip-violet chip-xs">${escapeHtml(`${leaveTypeLabel(it.leave.leaveType)}·${leaveModeLabel(it.leave.leaveMode)}`)}</span>` : '—'}</td>
      <td class="imp-note" title="${escapeHtml(it.note)}">${escapeHtml(it.note || '—')}</td>
      <td>${statusChip}${conflict ? `<span class="chip chip-amber chip-xs">${t('ocr.conflict')}${existing ? ` · ${escapeHtml(existing.clockIn || '--:--')}–${escapeHtml(existing.clockOut || '--:--')}` : ''}</span>` : ''}
        ${reasons ? `<div class="imp-reason">${escapeHtml(reasons)}</div>` : ''}</td>
      <td class="imp-row-actions">
        ${it.status === 'pending' && !it.reviewed ? `<button type="button" class="btn btn-sm btn-soft" data-imp-review="${it.line}">${icon('check', 13)} ${t('imp.markReviewed')}</button>` : ''}
        <button type="button" class="icon-btn icon-btn-sm" data-imp-remove="${it.line}" aria-label="${t('imp.remove')}">${icon('x', 15)}</button>
      </td>
    </tr>`;
  }

  function previewHtml() {
    const ready = readyItems().length;
    const pending = pendingItems().length;
    /* 待核对行置顶展示，确保超出前 20 行的可疑数据也能被修正 */
    const visible = [
      ...items.filter((x) => x.status === 'pending' && !x.reviewed),
      ...items.filter((x) => !(x.status === 'pending' && !x.reviewed)),
    ].slice(0, PREVIEW_ROWS);
    return `
      <div class="imp-sticky-head">
        <div class="imp-file-row">
          <span class="chip chip-blue">${icon('file', 13)} ${escapeHtml(fileName)}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-imp-repick>${t('imp.rechoose')}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-imp-back-map>${icon('chevronLeft', 14)} ${t('imp.stepMap')}</button>
        </div>
        <div class="imp-banner ${pending ? 'warn' : 'ok'}">
          ${icon(pending ? 'alert' : 'checkCircle', 16)}
          <span>${escapeHtml(t('imp.summary', { total: scanned, ok: ready, pending, bad: rejected.length }))}</span>
        </div>
        <div class="imp-options">
          <div class="ocr-policy">
            <span class="ocr-policy-label">${t('ocr.existingPolicy')}</span>
            <div class="seg seg-sm">
              <button type="button" class="seg-btn ${policy === 'skip' ? 'active' : ''}" data-imp-policy="skip">${t('ocr.policySkip')}</button>
              <button type="button" class="seg-btn ${policy === 'overwrite' ? 'active' : ''}" data-imp-policy="overwrite">${t('ocr.policyOverwrite')}</button>
              <button type="button" class="seg-btn ${policy === 'fill' ? 'active' : ''}" data-imp-policy="fill">${t('imp.policyFill')}</button>
            </div>
          </div>
          <div class="ocr-policy">
            <span class="ocr-policy-label">${t('imp.mergeTitle')}</span>
            <div class="seg seg-sm">
              <button type="button" class="seg-btn ${merge === 'combine' ? 'active' : ''}" data-imp-merge="combine">${t('imp.mergeCombine')}</button>
              <button type="button" class="seg-btn ${merge === 'first' ? 'active' : ''}" data-imp-merge="first">${t('imp.mergeFirst')}</button>
              <button type="button" class="seg-btn ${merge === 'last' ? 'active' : ''}" data-imp-merge="last">${t('imp.mergeLast')}</button>
            </div>
          </div>
          ${pending ? `<button type="button" class="btn btn-soft btn-sm" data-imp-mark-all>${icon('check', 15)} ${t('imp.markAllReviewed')}</button>` : ''}
        </div>
      </div>
      ${pending ? `<div class="imp-block-warn">${icon('alert', 15)} ${escapeHtml(t('imp.pendingBlock', { n: pending }))}</div>` : ''}
      ${rejected.length ? `<details class="imp-rejected">
        <summary>${escapeHtml(t('imp.rejectedList', { n: rejected.length }))}</summary>
        <ul>${rejected.map((r) => `<li><span class="mono">#${r.line}</span> ${escapeHtml(t(`imp.reason.${r.reason}`))}</li>`).join('')}</ul>
      </details>` : ''}
      <h3 class="imp-h3">${t('imp.previewTitle', { n: PREVIEW_ROWS })}</h3>
      <div class="imp-table-scroll">
        <table class="imp-table">
          <thead>
            <tr>
              <th>#</th><th>${t('imp.colDate')}</th><th>${t('imp.colClockIn')}</th><th>${t('imp.colClockOut')}</th>
              <th>${t('imp.colLeave')}</th><th>${t('imp.colNote')}</th><th>${t('imp.colStatus')}</th><th></th>
            </tr>
          </thead>
          <tbody>${visible.map(itemRowHtml).join('')}</tbody>
        </table>
      </div>
      ${items.length > PREVIEW_ROWS ? `<p class="imp-more">${escapeHtml(t('imp.moreRows', { n: items.length - PREVIEW_ROWS }))}</p>` : ''}`;
  }

  /* ------------------------------ 渲染与底部栏 ------------------------------ */

  function renderFooter() {
    const ready = readyItems().length;
    const pending = pendingItems().length;
    if (step === 'pick') {
      ctrl.setFooter(`<span class="flex-spacer"></span><button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>`);
      return;
    }
    if (step === 'map') {
      /* 日期列或「日期+时刻」打卡流水列任一存在即可预览（流水列自带日期） */
      const canNext = rows.length > 0 && (mapping.date != null || mapping.clockInOut != null);
      ctrl.setFooter(`
        <div class="ocr-foot-info">${escapeHtml(t('imp.mapFoot', { n: rows.length - (hasHeader ? 1 : 0) }))}</div>
        <span class="flex-spacer"></span>
        <button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>
        <button type="button" class="btn btn-primary" data-imp-next ${canNext ? '' : 'disabled'}>${t('imp.toPreview')} ${icon('chevronRight', 15)}</button>`);
      return;
    }
    ctrl.setFooter(`
      <div class="ocr-foot-info">${pending
        ? `<span class="foot-warn">${icon('alert', 14)} ${escapeHtml(t('imp.pendingFoot', { n: pending }))}</span>`
        : ready ? `<span class="foot-ok">${icon('checkCircle', 14)} ${escapeHtml(t('imp.readyFoot', { n: ready }))}</span>` : ''}</div>
      <span class="flex-spacer"></span>
      <button type="button" class="btn btn-ghost" data-imp-back-map>${icon('chevronLeft', 15)} ${t('imp.stepMap')}</button>
      <button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>
      <button type="button" class="btn btn-primary" data-imp-commit ${ready && !pending ? '' : 'disabled'}>${icon('check', 16)} ${t('imp.commit', { n: ready })}</button>`);
  }

  function render() {
    wrap.innerHTML = step === 'pick' ? pickHtml() : step === 'map' ? mapHtml() : previewHtml();
    renderFooter();
  }

  /* ------------------------------ 文件载入 ------------------------------ */

  async function loadFile(file) {
    if (!file) return;
    const name = file.name || 'table';
    const lower = name.toLowerCase();
    const isXlsx = /\.(xlsx|xls)$/i.test(lower);
    const isCsv = /\.(csv|tsv|txt)$/i.test(lower);
    if (!isXlsx && !isCsv) { toast(t('imp.notSupported'), 'error'); return; }
    if (file.size > MAX_SIZE) { toast(t('imp.fileTooLarge', { name }), 'error'); return; }
    try {
      rows = isXlsx ? await parseWorkbookRows(file) : parseDelimited(await readFileAsText(file));
    } catch (err) {
      console.error('[import] parse failed', err);
      toast(t('imp.readError'), 'error');
      return;
    }
    rows = (rows || []).map((r) => r.map((c) => (c == null ? '' : c)));
    if (!rows.length) { toast(t('imp.emptyFile'), 'error'); return; }
    fileName = name;
    hasHeader = detectHeader(rows);
    const saved = ctx.settings?.importMap || null;
    mapping = guessColumnMap(rows, saved, hasHeader);
    step = 'map';
    render();
  }

  /* ------------------------------ 预览与提交 ------------------------------ */

  function rebuildItems() {
    const res = buildImportRows(rows, mapping, { today, merge, hasHeader });
    items = res.items;
    rejected = res.rejected;
    scanned = res.scanned;
  }

  async function commit() {
    const ready = readyItems();
    if (!ready.length) { toast(t('imp.noneReady'), 'error'); return; }
    if (pendingItems().length) { toast(t('imp.needReview'), 'error'); return; }
    for (const it of ready) {
      if (!isValidDateStr(it.date)) { toast(t('ocr.needDate'), 'error'); return; }
    }
    const nowIso = new Date().toISOString();
    const { writes, skipped } = resolveConflicts(ready, ctx.recordsByDate, policy, nowIso);
    if (!writes.length) { toast(t('imp.allSkipped'), 'error'); return; }
    /* 保存列映射（按表头文本），下次同格式直接复用 */
    if (hasHeader && rows[0]) {
      const labelOf = (idx) => (idx != null ? String(rows[0][idx] ?? '').trim() : '');
      const importMap = {
        date: labelOf(mapping.date), clockIn: labelOf(mapping.clockIn),
        clockOut: labelOf(mapping.clockOut), clockInOut: labelOf(mapping.clockInOut),
        leave: labelOf(mapping.leave), note: labelOf(mapping.note),
      };
      await ctx.saveSettings({ ...ctx.settings, importMap }, { shell: false });
    }
    const firstDate = writes[0].date;
    ctrl.close('committed');
    await ctx.putRecords(writes);
    toast(t('imp.commitDoneDetail', { n: writes.length, m: skipped, k: rejected.length }), 'success');
    ctx.openRecordsForDate(firstDate);
  }

  /* ------------------------------ 事件 ------------------------------ */

  function onBodyClick(e) {
    /* 底部栏按钮由 setFooter 动态生成，openModal 只绑定了初始 DOM，这里手动补绑 */
    if (e.target.closest('[data-modal-close]')) {
      ctrl.close();
      return;
    }
    if (e.target.closest('[data-imp-commit]')) {
      commit();
      return;
    }
    const pick = e.target.closest('[data-imp-pick]');
    if (pick || (e.target.closest('[data-imp-drop]') && !e.target.closest('button'))) {
      wrap.querySelector('#imp-file-input')?.click();
      return;
    }
    if (e.target.closest('[data-imp-repick]')) {
      step = 'pick';
      rows = [];
      items = [];
      rejected = [];
      render();
      return;
    }
    if (e.target.closest('[data-imp-back-map]')) {
      step = 'map';
      render();
      return;
    }
    if (e.target.closest('[data-imp-next]')) {
      rebuildItems();
      step = 'preview';
      render();
      return;
    }
    const pol = e.target.closest('[data-imp-policy]');
    if (pol) { policy = pol.getAttribute('data-imp-policy'); render(); return; }
    const mg = e.target.closest('[data-imp-merge]');
    if (mg) {
      merge = mg.getAttribute('data-imp-merge');
      rebuildItems();
      render();
      return;
    }
    const rev = e.target.closest('[data-imp-review]');
    if (rev) {
      const it = items.find((x) => x.line === Number(rev.getAttribute('data-imp-review')));
      if (it) { it.reviewed = true; render(); }
      return;
    }
    if (e.target.closest('[data-imp-mark-all]')) {
      const n = pendingItems().length;
      for (const it of items) {
        if (it.status === 'pending' && !it.reviewed) it.reviewed = true;
      }
      render();
      toast(t('imp.markAllDone', { n }), 'success');
      return;
    }
    const rm = e.target.closest('[data-imp-remove]');
    if (rm) {
      const line = Number(rm.getAttribute('data-imp-remove'));
      items = items.filter((x) => x.line !== line);
      render();
      return;
    }
  }

  /* 正文与底部栏共用同一套事件委托（按钮分布在两处） */
  wrap.addEventListener('click', onBodyClick);
  ctrl.footer.addEventListener('click', onBodyClick);

  wrap.addEventListener('change', (e) => {
    if (e.target.id === 'imp-file-input') {
      loadFile(e.target.files?.[0]);
      e.target.value = '';
      return;
    }
    if (e.target.matches('[data-imp-header]')) {
      hasHeader = e.target.checked;
      mapping = guessColumnMap(rows, ctx.settings?.importMap || null, hasHeader);
      render();
      return;
    }
    const col = e.target.getAttribute('data-imp-col');
    if (col != null) {
      const idx = Number(col);
      const field = e.target.value || null;
      for (const f of IMP_FIELDS) {
        if (mapping[f] === idx) mapping[f] = null;
      }
      if (field) mapping[field] = idx;
      render();
      return;
    }
    const field = e.target.getAttribute('data-imp-field');
    if (field) {
      const it = items.find((x) => x.line === Number(e.target.getAttribute('data-line')));
      if (it) {
        it[field] = e.target.value;
        it.reviewed = false;
        reevalItem(it);
        render();
      }
    }
  });

  wrap.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-imp-drop]')) {
      e.preventDefault();
      wrap.querySelector('#imp-file-input')?.click();
    }
  });

  let dragDepth = 0;
  ctrl.modal.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth += 1; wrap.classList.add('dragging'); });
  ctrl.modal.addEventListener('dragover', (e) => { e.preventDefault(); });
  ctrl.modal.addEventListener('dragleave', (e) => { e.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) wrap.classList.remove('dragging'); });
  ctrl.modal.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    wrap.classList.remove('dragging');
    if (e.dataTransfer?.files?.length) loadFile(e.dataTransfer.files[0]);
  });

  render();
  return ctrl;
}

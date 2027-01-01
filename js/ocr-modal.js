/** 截图识别弹窗：拖拽 / 多选 / 粘贴 → 本地 OCR → 逐条校正 → 批量写入 */
import { openModal, toast, escapeHtml, pickFile } from './ui.js';
import { icon } from './icons.js';
import { t, fmtDate } from './i18n.js';
import { isValidDateStr, timeToMinutes, todayStr } from './calc.js';
import { parseOcrText, parseOcrRecords, assessOcrResult } from './ocr-parser.js';
import { recognizeImage } from './ocr.js';

const MAX_SIZE = 12 * 1024 * 1024;

export function openOcrModal(ctx) {
  const today = todayStr(ctx.now());
  let items = [];
  let policy = 'skip';
  let running = false;
  let aborted = false;
  let summary = null;
  let seq = 0;

  const bodyHtml = `<div class="ocr-wrap" data-ocr-wrap></div>`;
  const footerHtml = `
    <div class="ocr-foot-info" data-foot-info></div>
    <span class="flex-spacer"></span>
    <button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>
    <button type="button" class="btn btn-primary" data-act="commit" disabled>${icon('check', 16)} <span data-commit-label>${t('ocr.commit', { n: 0 })}</span></button>`;

  let ctrl = null;
  function cleanup() {
    aborted = true;
    document.removeEventListener('paste', onPaste);
    for (const it of items) { try { URL.revokeObjectURL(it.url); } catch { /* ignore */ } }
  }

  ctrl = openModal({
    title: t('ocr.title'), subtitle: t('ocr.sub'), size: 'xl', body: bodyHtml, footer: footerHtml,
    className: 'ocr-modal', icon: 'scan', onClose: cleanup,
  });
  const wrap = ctrl.body.querySelector('[data-ocr-wrap]');
  const footInfo = ctrl.footer.querySelector('[data-foot-info]');
  const commitBtn = ctrl.footer.querySelector('[data-act="commit"]');
  const commitLabel = ctrl.footer.querySelector('[data-commit-label]');

  function lowUnreviewed(item) {
    return item.status === 'done' && item.level === 'low' && !item.reviewed;
  }

  function conflictOf(item) {
    return item.status === 'done' && isValidDateStr(item.date) && ctx.recordsByDate.has(item.date);
  }

  function commitItems() {
    return items.filter((it) => {
      if (it.status !== 'done' || !isValidDateStr(it.date)) return false;
      if (conflictOf(it) && policy === 'skip') return false;
      return true;
    });
  }

  function statusChip(item) {
    if (item.status === 'queued') return `<span class="chip chip-gray">${t('ocr.queued')}</span>`;
    if (item.status === 'processing') return `<span class="chip chip-blue">${t('ocr.processing')}</span>`;
    if (item.status === 'done') return `<span class="chip chip-green">${t('ocr.done')}</span>`;
    return `<span class="chip chip-red">${t('ocr.failed')}</span>`;
  }

  function levelBanner(item) {
    if (item.status !== 'done') return '';
    const reasons = (item.reasons || []).map((r) => t(`ocr.reason.${r}`)).join(' · ');
    const conf = `<span class="ocr-conf">${escapeHtml(t('ocr.confidence', { n: item.confidence }))}</span>`;
    if (item.level === 'low') {
      if (item.reviewed) {
        return `<div class="ocr-level lvl-low reviewed">
          <span class="ocr-level-main">${icon('checkCircle', 17)} ${t('ocr.low')}</span>
          <span class="chip chip-green chip-xs">${t('ocr.reviewed')}</span>
          <span class="ocr-reasons">${escapeHtml(reasons)}</span>${conf}
        </div>`;
      }
      return `<div class="ocr-level lvl-low">
        <span class="ocr-level-main">${icon('alert', 17)} ${t('ocr.low')}</span>
        <span class="ocr-reasons">${escapeHtml(reasons)}</span>${conf}
        <button type="button" class="btn btn-sm btn-soft" data-mark-reviewed="${item.id}">${icon('check', 14)} ${t('ocr.markReviewed')}</button>
      </div>`;
    }
    if (item.level === 'medium') {
      return `<div class="ocr-level lvl-medium">
        <span class="ocr-level-main">${icon('info', 17)} ${t('ocr.medium')}</span>
        <span class="ocr-reasons">${escapeHtml(reasons)}</span>${conf}
        ${item.reviewed ? `<span class="chip chip-green chip-xs">${t('ocr.reviewed')}</span>` : ''}
      </div>`;
    }
    return `<div class="ocr-level lvl-high">
      <span class="ocr-level-main">${icon('checkCircle', 17)} ${t('ocr.high')}</span>${conf}
      ${item.reviewed ? `<span class="chip chip-green chip-xs">${t('ocr.reviewed')}</span>` : ''}
    </div>`;
  }

  function itemCard(item, idx) {
    const disabled = running || item.status === 'processing' ? 'disabled' : '';
    const conflict = conflictOf(item);
    const existing = conflict ? ctx.recordsByDate.get(item.date) : null;
    const rawBlock = item.status === 'done'
      ? `<details class="ocr-raw" ${item.expanded ? 'open' : ''}>
          <summary>${t('ocr.rawShow')}</summary>
          <pre>${escapeHtml(item.text || '—')}</pre>
        </details>` : '';
    const conflictChip = conflict
      ? `<span class="chip chip-amber">${icon('info', 13)} ${t('ocr.conflict')}${existing ? ` · ${escapeHtml(existing.clockIn || '--:--')}–${escapeHtml(existing.clockOut || '--:--')}` : ''}</span>`
      : '';
    const processingBlock = item.status === 'processing' ? `
      <div class="ocr-progress">
        <div class="ocr-progress-bar"><i class="js-bar" style="width:${Math.round((item.progress || 0) * 100)}%"></i></div>
        <span class="js-prog-text">${t('ocr.processing')} ${Math.round((item.progress || 0) * 100)}%</span>
      </div>` : '';
    const failedBlock = item.status === 'failed' ? `
      <div class="ocr-failed">${icon('alert', 16)} <span>${t('ocr.failed')}${item.error ? ` · ${escapeHtml(item.error)}` : ''}</span></div>` : '';

    return `<article class="ocr-card lvl-${item.level || 'pending'} ${lowUnreviewed(item) ? 'unreviewed' : ''}" data-card="${item.id}">
      <div class="ocr-card-top">
        <a class="ocr-thumb" href="${item.url}" target="_blank" rel="noopener" title="${escapeHtml(item.name)}">
          <img src="${item.url}" alt="${escapeHtml(item.name)}" loading="lazy">
          <span class="ocr-thumb-idx">${idx + 1}</span>
        </a>
        <div class="ocr-card-main">
          <div class="ocr-card-head">
            <div class="ocr-file">
              <span class="ocr-file-name">${escapeHtml(item.name)}</span>
              ${statusChip(item)}
            </div>
            <button type="button" class="icon-btn icon-btn-sm" data-remove="${item.id}" ${disabled} aria-label="${t('ocr.remove')}">${icon('x', 16)}</button>
          </div>
          ${levelBanner(item)}
          ${processingBlock}
          ${failedBlock}
          ${item.status === 'done' ? `
            <div class="ocr-fields">
              <label class="field">
                <span class="field-label">${t('ocr.fieldDate')}</span>
                <input type="date" class="input ${!isValidDateStr(item.date) ? 'input-warn' : ''}" data-ocr-field="date" data-id="${item.id}" value="${escapeHtml(item.date || '')}" ${disabled}>
              </label>
              <label class="field">
                <span class="field-label">${t('ocr.fieldIn')}</span>
                <input type="time" class="input" data-ocr-field="clockIn" data-id="${item.id}" value="${escapeHtml(item.clockIn || '')}" ${disabled}>
              </label>
              <label class="field">
                <span class="field-label">${t('ocr.fieldOut')}</span>
                <input type="time" class="input" data-ocr-field="clockOut" data-id="${item.id}" value="${escapeHtml(item.clockOut || '')}" ${disabled}>
              </label>
            </div>
            <div class="ocr-meta-row">${conflictChip}</div>
            ${rawBlock}` : ''}
        </div>
      </div>
    </article>`;
  }

  function dropzoneHtml() {
    return `<div class="ocr-drop" data-ocr-drop tabindex="0" role="button" aria-label="${escapeHtml(t('ocr.choose'))}">
      <div class="ocr-drop-ic">${icon('upload', 28)}</div>
      <div class="ocr-drop-title">${t('ocr.dropTitle')}</div>
      <p class="ocr-drop-sub">${t('ocr.dropSub')}</p>
      <div class="ocr-drop-actions">
        <button type="button" class="btn btn-primary" data-ocr-pick>${icon('image', 16)} ${t('ocr.choose')}</button>
        <button type="button" class="btn btn-soft" data-ocr-clipboard>${icon('copy', 16)} ${t('ocr.clipboard')}</button>
      </div>
      <p class="ocr-paste">${icon('copy', 13)} ${t('ocr.pasteHint')}</p>
      <span class="privacy-chip">${icon('shieldCheck', 14)} ${t('ocr.privacy')}</span>
    </div>`;
  }

  function renderAll() {
    const scrollTop = wrap.scrollTop || 0;
    if (!items.length) {
      wrap.innerHTML = dropzoneHtml();
    } else {
      const doneCount = items.filter((i) => i.status === 'done').length;
      const queued = items.filter((i) => i.status === 'queued').length;
      const lowCount = items.filter(lowUnreviewed).length;
      const engineLoading = running && items.some((i) => i.status === 'processing' && (i.stage === 'engine' || i.stage === 'preprocess' || !i.stage));
      wrap.innerHTML = `
        <div class="ocr-toolbar">
          <div class="ocr-toolbar-info">
            <span class="ocr-count">${escapeHtml(t('ocr.recognizedSummaryShort', { done: doneCount, total: items.length }))}</span>
            <span class="privacy-chip">${icon('shieldCheck', 14)} ${t('ocr.privacy')}</span>
          </div>
          <div class="ocr-toolbar-actions">
            <div class="ocr-policy" role="group" aria-label="${escapeHtml(t('ocr.existingPolicy'))}">
              <span class="ocr-policy-label">${t('ocr.existingPolicy')}</span>
              <div class="seg seg-sm">
                <button type="button" class="seg-btn ${policy === 'skip' ? 'active' : ''}" data-policy="skip" ${running ? 'disabled' : ''}>${t('ocr.policySkip')}</button>
                <button type="button" class="seg-btn ${policy === 'overwrite' ? 'active' : ''}" data-policy="overwrite" ${running ? 'disabled' : ''}>${t('ocr.policyOverwrite')}</button>
              </div>
            </div>
            ${lowCount ? `<button type="button" class="btn btn-soft btn-sm" data-mark-all ${running ? 'disabled' : ''}>${icon('check', 15)} ${t('ocr.markAllReviewed')}</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" data-ocr-clipboard ${running ? 'disabled' : ''}>${icon('copy', 15)} ${t('ocr.clipboard')}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ocr-add ${running ? 'disabled' : ''}>${icon('plus', 15)} ${t('ocr.addMore')}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ocr-clear ${running ? 'disabled' : ''}>${t('ocr.clear')}</button>
          </div>
        </div>
        ${engineLoading ? `<div class="ocr-banner info">${icon('sparkles', 16)} <span>${t('ocr.engineLoading')}</span></div>` : ''}
        ${!running && summary ? `<div class="ocr-banner ${summary.low ? 'warn' : 'ok'}">${icon(summary.low ? 'alert' : 'checkCircle', 16)} <span>${escapeHtml(t('ocr.recognizedSummary', { n: summary.total, low: summary.low }))}</span></div>` : ''}
        ${!running && queued ? `<div class="ocr-banner info">${icon('info', 16)} <span>${t('ocr.start', { n: queued })}</span></div>` : ''}
        <div class="ocr-list">
          ${items.map((it, i) => itemCard(it, i)).join('')}
        </div>`;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/bmp,image/gif';
    input.multiple = true;
    input.id = 'ocr-file-input';
    input.className = 'visually-hidden';
    wrap.appendChild(input);
    wrap.scrollTop = scrollTop;
    updateFooter();
  }

  function updateFooter() {
    const ready = commitItems().length;
    const lowCount = items.filter(lowUnreviewed).length;
    const doneCount = items.filter((i) => i.status === 'done').length;
    commitBtn.disabled = running || ready === 0;
    commitLabel.textContent = t('ocr.commit', { n: ready });
    if (running) {
      footInfo.textContent = t('ocr.processing');
    } else if (lowCount > 0) {
      footInfo.innerHTML = `<span class="foot-warn">${icon('alert', 14)} ${escapeHtml(t('ocr.lowBlock', { n: lowCount }))}</span>`;
    } else if (doneCount > 0 && ready === 0) {
      footInfo.innerHTML = `<span class="foot-warn">${escapeHtml(t('ocr.noneReady'))}</span>`;
    } else if (ready > 0) {
      footInfo.innerHTML = `<span class="foot-ok">${icon('checkCircle', 14)} ${escapeHtml(t('ocr.readyCount', { n: ready }))}</span>`;
    } else {
      footInfo.textContent = '';
    }
  }

  function updateProgressUI(item) {
    const card = wrap.querySelector(`[data-card="${item.id}"]`);
    if (!card) return;
    const pct = Math.max(0, Math.min(100, Math.round((item.progress || 0) * 100)));
    const bar = card.querySelector('.js-bar');
    const txt = card.querySelector('.js-prog-text');
    if (bar) bar.style.width = `${pct}%`;
    if (txt) txt.textContent = `${t('ocr.processing')} ${pct}%`;
  }

  async function runBatch() {
    if (running) return;
    const queue = items.filter((i) => i.status === 'queued');
    if (!queue.length) return;
    running = true;
    aborted = false;
    summary = null;
    renderAll();
    let processed = 0;
    for (const item of queue) {
      if (aborted || !items.includes(item)) break;
      item.status = 'processing';
      item.progress = 0;
      item.stage = 'engine';
      renderAll();
      try {
        const res = await recognizeImage(item.file, (stage, p) => {
          item.stage = stage;
          item.progress = p;
          updateProgressUI(item);
        });
        if (aborted) break;
        // 一张截图可能包含多个日期的打卡记录，这里全部展开为独立条目
        const records = parseOcrRecords(res.text, { today });
        const applyParsed = (target, parsed) => {
          const assess = assessOcrResult(parsed, res.confidence, today);
          Object.assign(target, {
            status: 'done', text: parsed.rawText || res.text, confidence: assess.ocrConfidence, level: assess.level,
            reasons: assess.reasons, date: parsed.date, clockIn: parsed.clockIn, clockOut: parsed.clockOut,
            reviewed: assess.level !== 'low', progress: 1, stage: null,
          });
        };
        applyParsed(item, records[0] || parseOcrText(res.text, { today }));
        processed += 1;
        for (let k = 1; k < records.length; k += 1) {
          const extra = {
            id: `ocr-${++seq}`, key: `${item.key}#${k}`, file: item.file, url: URL.createObjectURL(item.file),
            name: item.name, size: item.size, status: 'queued', progress: 0, stage: null, text: '', confidence: 0,
            parsed: null, level: null, reasons: [], reviewed: false, date: '', clockIn: '', clockOut: '', expanded: false, error: '',
          };
          applyParsed(extra, records[k]);
          items.push(extra);
          processed += 1;
        }
      } catch (err) {
        console.error('[ocr] recognition failed', err);
        item.status = 'failed';
        item.error = String(err?.message || 'error');
        item.level = 'low';
        item.reasons = [];
        item.reviewed = false;
        item.stage = null;
      }
      if (!aborted) renderAll(); else break;
    }
    running = false;
    if (!aborted) {
      summary = { total: processed, low: items.filter((i) => i.status === 'done' && i.level === 'low').length };
      renderAll();
    }
  }

  function addFiles(fileList) {
    if (running) return;
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let ignored = false;
    let duplicate = false;
    for (const file of files) {
      if (!file.type.startsWith('image/')) { ignored = true; continue; }
      if (file.size > MAX_SIZE) { toast(t('ocr.fileTooLarge', { name: file.name }), 'error'); continue; }
      const key = `${file.name}|${file.size}|${file.lastModified}`;
      if (items.some((i) => i.key === key)) { duplicate = true; continue; }
      items.push({
        id: `ocr-${++seq}`, key, file, url: URL.createObjectURL(file), name: file.name, size: file.size,
        status: 'queued', progress: 0, stage: null, text: '', confidence: 0, parsed: null, level: null, reasons: [],
        reviewed: false, date: '', clockIn: '', clockOut: '', expanded: false, error: '',
      });
    }
    if (ignored) toast(t('ocr.notImage'), 'info');
    if (duplicate) toast(t('ocr.duplicate'), 'info');
    if (!items.length) return;
    summary = null;
    renderAll();
    runBatch();
  }

  async function commit() {
    const done = items.filter((i) => i.status === 'done');
    if (!done.length) { toast(t('ocr.noneReady'), 'error'); return; }
    if (done.some((i) => !isValidDateStr(i.date))) { toast(t('ocr.needDate'), 'error'); return; }
    const lowUn = done.filter(lowUnreviewed);
    if (lowUn.length) {
      toast(t('ocr.needReview'), 'error');
      const card = wrap.querySelector(`[data-card="${lowUn[0].id}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    for (const it of done) {
      const a = timeToMinutes(it.clockIn);
      const b = timeToMinutes(it.clockOut);
      if (a !== null && b !== null && b <= a) {
        toast(`${fmtDate(it.date, 'monthDay')}${t('punct.colon')}${t('editor.invalidTime')}`, 'error');
        const card = wrap.querySelector(`[data-card="${it.id}"]`);
        card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    const nowIso = new Date().toISOString();
    let skipped = 0;
    const toImport = [];
    for (const it of done) {
      if (conflictOf(it) && policy === 'skip') { skipped += 1; continue; }
      toImport.push({
        date: it.date, type: 'auto', clockIn: it.clockIn || '', clockOut: it.clockOut || '',
        breakStart: '', breakEnd: '', leaveType: 'personal', leaveMode: 'full', leaveSegments: [],
        note: '', source: 'ocr', ocrConfidence: it.confidence || null, createdAt: nowIso, updatedAt: nowIso,
      });
    }
    if (!toImport.length) { toast(t('ocr.noneReady'), 'error'); return; }
    ctrl.close('committed');
    await ctx.putRecords(toImport);
    toast(skipped ? t('ocr.commitDoneSkipped', { n: toImport.length, m: skipped }) : t('ocr.commitDone', { n: toImport.length }), 'success');
    ctx.openRecordsForDate(toImport[0].date);
  }

  /* --------------------------- 事件委托 --------------------------- */

  async function pasteFromClipboard() {
    if (running) return;
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      try {
        const clipItems = await navigator.clipboard.read();
        const files = [];
        for (const item of clipItems) {
          const type = (item.types || []).find((tp) => tp.startsWith('image/'));
          if (!type) continue;
          const blob = await item.getType(type);
          const ext = (type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
          files.push(new File([blob], `clipboard-${Date.now()}-${files.length + 1}.${ext}`, { type, lastModified: Date.now() }));
        }
        if (files.length) { addFiles(files); return; }
        toast(t('ocr.clipboardEmpty'), 'info');
        return;
      } catch (err) {
        console.warn('[ocr] clipboard read failed', err);
        toast(t('ocr.clipboardDenied'), 'info');
        return;
      }
    }
    toast(t('ocr.clipboardDenied'), 'info');
  }

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-ocr-clipboard]')) {
      pasteFromClipboard();
      return;
    }
    if (e.target.closest('[data-ocr-pick]') || (e.target.closest('[data-ocr-drop]') && !e.target.closest('button'))) {
      wrap.querySelector('#ocr-file-input')?.click();
      return;
    }
    if (e.target.closest('[data-ocr-add]')) {
      if (!running) wrap.querySelector('#ocr-file-input')?.click();
      return;
    }
    if (e.target.closest('[data-ocr-clear]')) {
      if (running) return;
      for (const it of items) URL.revokeObjectURL(it.url);
      items = [];
      summary = null;
      renderAll();
      return;
    }
    const pol = e.target.closest('[data-policy]');
    if (pol) {
      policy = pol.getAttribute('data-policy');
      renderAll();
      return;
    }
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      const id = rm.getAttribute('data-remove');
      const idx = items.findIndex((i) => i.id === id);
      if (idx >= 0 && items[idx].status !== 'processing') {
        URL.revokeObjectURL(items[idx].url);
        items.splice(idx, 1);
        renderAll();
      }
      return;
    }
    const mark = e.target.closest('[data-mark-reviewed]');
    if (mark) {
      const it = items.find((i) => i.id === mark.getAttribute('data-mark-reviewed'));
      if (it) { it.reviewed = true; renderAll(); }
      return;
    }
    if (e.target.closest('[data-mark-all]')) {
      const n = items.filter(lowUnreviewed).length;
      for (const it of items) {
        if (lowUnreviewed(it)) it.reviewed = true;
      }
      renderAll();
      toast(t('ocr.markAllDone', { n }), 'success');
    }
  });

  wrap.addEventListener('change', (e) => {
    if (e.target.id === 'ocr-file-input') {
      addFiles(e.target.files);
      e.target.value = '';
      return;
    }
    const field = e.target.getAttribute('data-ocr-field');
    if (field) {
      const it = items.find((i) => i.id === e.target.getAttribute('data-id'));
      if (it) {
        it[field] = e.target.value;
        it.reviewed = true;
        if (it.level === 'low' && field === 'date' && !isValidDateStr(e.target.value)) it.reviewed = false;
        renderAll();
      }
    }
  });

  wrap.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-ocr-drop]')) {
      e.preventDefault();
      wrap.querySelector('#ocr-file-input')?.click();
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
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  function onPaste(e) {
    const files = [];
    for (const it of e.clipboardData?.items || []) {
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) {
          const named = new File([f], `pasted-${Date.now()}-${files.length + 1}.png`, { type: f.type || 'image/png', lastModified: Date.now() });
          files.push(named);
        }
      }
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  }
  document.addEventListener('paste', onPaste);

  ctrl.footer.querySelector('[data-act="commit"]').addEventListener('click', commit);
  renderAll();
  return ctrl;
}

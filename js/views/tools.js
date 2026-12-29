/** 效率工具：番茄钟、倒计时、一键锁屏与上下班提醒 */
import { icon } from '../icons.js';
import { t, weekdayName, reminderLabel, fmtDuration } from '../i18n.js';
import { escapeHtml, openModal, confirmDialog, toast, uidSafe } from '../ui.js';
import {
  POMODORO_PRESETS, pomodoroModeMs, startOrResumePomodoro, pausePomodoro, resetPomodoro, switchPomodoroMode,
  setCountdownConfig, startOrResumeCountdown, pauseCountdown, resetCountdown, fmtClock, primeAudio,
} from '../runtime.js';
import { clone, normalizeToolOrder } from '../defaults.js';
import { browserPermission, requestBrowserPermission, onServiceChange } from '../notify.js';

const POMO_MODES = ['focus', 'short', 'long'];
const POMO_R = 82;
const POMO_C = 2 * Math.PI * POMO_R;

function modeLabel(m) {
  return t(m === 'focus' ? 'tools.focus' : m === 'short' ? 'tools.shortBreak' : 'tools.longBreak');
}
function nextPomoMode(p) {
  return p.mode === 'focus' ? (p.cycles % 4 === 3 ? 'long' : 'short') : 'focus';
}
function pomoStateText(p) {
  if (p.status === 'running') {
    return t(p.mode === 'focus' ? 'tools.stateFocus' : p.mode === 'short' ? 'tools.stateShort' : 'tools.stateLong');
  }
  return p.status === 'paused' ? t('tools.statePaused') : t('tools.stateReady');
}
function pomoToggleText(p) {
  return p.status === 'running' ? t('tools.pause') : p.status === 'paused' ? t('tools.resume') : t('tools.start');
}
function focusDoneCount(rt) {
  return rt.focusDone?.date === localDateStr(new Date()) ? rt.focusDone.count : 0;
}
function cdStateText(c) {
  return c.status === 'running' ? t('tools.stateCountdown') : c.status === 'paused' ? t('tools.statePaused') : t('tools.stateReady');
}
function cdToggleText(c) {
  return c.status === 'running' ? t('tools.pause') : c.status === 'paused' ? t('tools.resume') : t('tools.start');
}

export function renderTools(ctx) {
  const rt = ctx.runtime;
  const p = rt.pomodoro;
  const c = rt.countdown;
  const svc = ctx.getServiceState();
  const perm = browserPermission();
  const nextMode = nextPomoMode(p);

  const pomoRemain = p.status === 'idle' ? pomodoroModeMs(p.mode) : p.remainingMs || 0;
  const pomoTotal = p.totalMs || pomodoroModeMs(p.mode);
  const pomoRatio = pomoTotal > 0 ? Math.max(0, Math.min(1, pomoRemain / pomoTotal)) : 1;
  const pomoOffset = POMO_C * (1 - pomoRatio);
  const pomoState = pomoStateText(p);
  const pomoToggleLabel = pomoToggleText(p);
  const pomoToggleIcon = p.status === 'running' ? 'pause' : 'play';
  const focusDone = focusDoneCount(rt);

  const cdDisplay = c.status === 'idle' ? fmtClock(c.durationMs) : fmtClock(c.remainingMs);
  const cdElapsedPct = c.status === 'idle' ? 0 : (c.totalMs > 0 ? Math.round((1 - c.remainingMs / c.totalMs) * 100) : 0);
  const cdToggleLabel = cdToggleText(c);
  const cdToggleIcon = c.status === 'running' ? 'pause' : 'play';
  const cdCanEdit = c.status === 'idle';
  const cdMin = Math.floor(c.durationMs / 60000);
  const cdSec = Math.floor((c.durationMs % 60000) / 1000);
  const cdState = cdStateText(c);

  function reminderListHtml() {
    const list = ctx.settings.reminders || [];
    if (!list.length) return `<div class="mini-empty">${icon('bell', 20)}<span>${t('tools.remindersEmpty')}</span></div>`;
    const rows = list.map((r) => `
      <div class="reminder-row ${r.enabled ? 'on' : ''}" data-rem="${escapeHtml(r.id)}">
        <button type="button" class="switch ${r.enabled ? 'on' : ''}" role="switch" aria-checked="${r.enabled ? 'true' : 'false'}" data-rem-toggle="${escapeHtml(r.id)}" aria-label="${escapeHtml(reminderLabel(r))}"><i></i></button>
        <div class="rem-time">${escapeHtml(r.time || '--:--')}</div>
        <div class="rem-info">
          <div class="rem-label">${escapeHtml(reminderLabel(r))}</div>
          <div class="rem-days">${escapeHtml(reminderDaysText(r.days, ctx.locale))}</div>
        </div>
        <button type="button" class="icon-btn icon-btn-sm" data-rem-edit="${escapeHtml(r.id)}" aria-label="${t('common.edit')}">${icon('edit', 15)}</button>
        <button type="button" class="icon-btn icon-btn-sm" data-rem-del="${escapeHtml(r.id)}" aria-label="${t('common.delete')}">${icon('trash', 15)}</button>
      </div>`).join('');
    return `<div class="reminder-list">${rows}</div>`;
  }

  function browserRowMainHtml(permNow) {
    if (permNow === 'unsupported') return `<span class="muted">${t('notify.unsupported')}</span>`;
    if (permNow === 'granted') return `<span class="chip chip-green">${icon('check', 13)} ${t('tools.browserNotify')} · ${t('notify.granted')}</span><span class="browser-row-sub">${t('tools.notifyGranted')}</span>`;
    if (permNow === 'denied') return `<span class="chip chip-red">${t('tools.browserNotify')}</span><span class="browser-row-sub">${t('tools.notifyDenied')}</span>`;
    return `<span class="browser-row-sub">${t('tools.notifyDefault')}</span><button type="button" class="btn btn-sm btn-soft" data-act="ask-notify">${icon('bell', 15)} ${t('tools.enableNotify')}</button>`;
  }

  function serviceBannerHtml(svcNow) {
    return `<div class="service-banner card ${svcNow.connected ? 'online' : 'offline'}">
      <span class="svc-ic">${icon(svcNow.connected ? 'shieldCheck' : 'cloudOff', 20)}</span>
      <div class="svc-text">
        <div class="svc-title">${t(svcNow.connected ? 'tools.serviceOnline' : 'tools.serviceOffline')}</div>
        <div class="svc-sub">${t(svcNow.connected ? 'tools.serviceOnlineSub' : 'tools.serviceOfflineSub')}</div>
      </div>
      <div class="svc-actions">
        ${svcNow.connected
          ? `<button type="button" class="btn btn-sm btn-soft" data-act="svc-test">${icon('send', 15)} ${t('tools.test')}</button>`
          : `<button type="button" class="btn btn-sm btn-ghost" data-act="svc-guide">${t('tools.serviceGuide')}</button>
             <button type="button" class="btn btn-sm btn-soft" data-act="svc-recheck">${icon('refresh', 15)} ${t('tools.retry')}</button>`}
      </div>
    </div>`;
  }

  function dragHandle(extra = '') {
    return `<button type="button" class="tool-drag ${extra}" data-drag-handle aria-label="${escapeHtml(t('tools.dragHandle'))}" title="${escapeHtml(t('tools.dragHandle'))}">${icon('grip', 16)}</button>`;
  }

  const pomoCardHtml = `
          <section class="card pomo-card tool-card mode-${p.mode}" data-tool="pomodoro">
            <div class="card-head">
              <div>
                <div class="card-title-row"><span class="mini-ic tone-green">${icon('timer', 17)}</span><h2 class="card-title">${t('tools.pomodoro')}</h2></div>
                <p class="card-sub">${t('tools.pomodoroSub')}</p>
              </div>
              <div class="tool-head-actions">
                <div class="seg seg-sm pomo-modes" role="group">
                  ${POMO_MODES.map((m) => `<button type="button" class="seg-btn ${p.mode === m ? 'active' : ''}" data-pomo-mode="${m}" ${p.status === 'running' ? 'disabled' : ''}>${escapeHtml(modeLabel(m))}</button>`).join('')}
                </div>
                ${dragHandle()}
              </div>
            </div>
            <div class="pomo-body">
              <div class="pomo-ring-wrap">
                <svg class="ring pomo-ring" viewBox="0 0 200 200" aria-hidden="true">
                  <circle cx="100" cy="100" r="${POMO_R}" class="ring-bg"></circle>
                  <circle cx="100" cy="100" r="${POMO_R}" class="ring-fg pomo-ring-fg" data-pomo-ring style="stroke-dasharray:${POMO_C.toFixed(2)};stroke-dashoffset:${pomoOffset.toFixed(2)}"></circle>
                </svg>
                <div class="ring-center pomo-center">
                  <span class="pomo-time" data-pomo-time>${fmtClock(pomoRemain)}</span>
                  <span class="pomo-state" data-pomo-state>${escapeHtml(pomoState)}</span>
                </div>
              </div>
              <div class="pomo-controls">
                <label class="field">
                  <span class="field-label">${t('tools.task')}</span>
                  <input type="text" class="input" data-pomo-task maxlength="60" placeholder="${escapeHtml(t('tools.taskPh'))}" value="${escapeHtml(p.task || '')}">
                </label>
                <div class="timer-buttons">
                  <button type="button" class="btn btn-primary btn-lg pomo-toggle" data-pomo-toggle>${icon(pomoToggleIcon, 18)} <span>${escapeHtml(pomoToggleLabel)}</span></button>
                  <button type="button" class="btn btn-ghost btn-lg" data-pomo-reset>${icon('rotate', 17)} ${t('tools.reset')}</button>
                </div>
                <div class="pomo-meta">
                  <span class="pomo-next" data-pomo-next>${icon('arrowDown', 14)} ${escapeHtml(t('tools.nextUp', { mode: modeLabel(nextMode) }))}</span>
                  <span class="pomo-done" data-pomo-done>${icon('checkCircle', 15)} ${escapeHtml(t('tools.pomodoroDone', { n: focusDone }))}</span>
                </div>
              </div>
            </div>
          </section>`;

  const remindersCardHtml = `
          <section class="card reminders-card tool-card" data-tool="reminders">
            <div class="card-head">
              <div>
                <div class="card-title-row"><span class="mini-ic tone-amber">${icon('bell', 17)}</span><h2 class="card-title">${t('tools.reminders')}</h2></div>
                <p class="card-sub">${t('tools.remindersSub')}</p>
              </div>
              <div class="tool-head-actions">
                <button type="button" class="btn btn-ghost btn-sm" data-act="rem-add">${icon('plus', 15)} ${t('tools.addReminder')}</button>
                ${dragHandle()}
              </div>
            </div>
            <div data-reminder-area>${reminderListHtml()}</div>
            <div class="browser-row">
              ${icon('monitor', 15)}
              <span class="browser-row-label">${t('tools.browserNotify')}</span>
              <div class="browser-row-main" data-browser-main data-perm="${perm}">${browserRowMainHtml(perm)}</div>
            </div>
          </section>`;

  const countdownCardHtml = `
          <section class="card countdown-card tool-card" data-tool="countdown">
            <div class="card-head">
              <div>
                <div class="card-title-row"><span class="mini-ic tone-blue">${icon('clock', 17)}</span><h2 class="card-title">${t('tools.countdown')}</h2></div>
                <p class="card-sub">${t('tools.countdownSub')}</p>
              </div>
              ${dragHandle()}
            </div>
            <div class="cd-display-wrap">
              <div class="cd-display" data-cd-time>${cdDisplay}</div>
              <div class="cd-state" data-cd-state>${escapeHtml(cdState)}</div>
              <div class="cd-bar"><i data-cd-bar style="width:${Math.max(0, Math.min(100, cdElapsedPct))}%"></i></div>
            </div>
            <div class="cd-presets">
              <span class="field-label">${t('tools.presets')}</span>
              <div class="preset-chips">
                ${[5, 10, 15, 30].map((m) => `<button type="button" class="preset-chip ${cdCanEdit && cdMin === m && cdSec === 0 ? 'active' : ''}" data-cd-preset="${m}" ${cdCanEdit ? '' : 'disabled'}>${m} ${t('tools.minutes')}</button>`).join('')}
              </div>
            </div>
            <div class="cd-inputs">
              <label class="field cd-num">
                <span class="field-label">${t('tools.minutes')}</span>
                <input type="number" class="input" data-cd-min min="0" max="1440" step="1" value="${cdMin}" ${cdCanEdit ? '' : 'disabled'}>
              </label>
              <span class="cd-colon">:</span>
              <label class="field cd-num">
                <span class="field-label">${t('tools.seconds')}</span>
                <input type="number" class="input" data-cd-sec min="0" max="59" step="1" value="${String(cdSec).padStart(2, '0')}" ${cdCanEdit ? '' : 'disabled'}>
              </label>
            </div>
            <label class="field">
              <span class="field-label">${t('tools.countdownLabel')}</span>
              <input type="text" class="input" data-cd-label maxlength="40" placeholder="${escapeHtml(t('tools.countdownLabelPh'))}" value="${escapeHtml(c.label || '')}" ${c.status === 'running' ? 'disabled' : ''}>
            </label>
            <div class="timer-buttons cd-buttons">
              <button type="button" class="btn btn-primary btn-lg" data-cd-toggle>${icon(cdToggleIcon, 18)} <span>${escapeHtml(cdToggleLabel)}</span></button>
              <button type="button" class="btn btn-ghost btn-lg" data-cd-reset>${icon('rotate', 17)} ${t('tools.reset')}</button>
            </div>
          </section>`;

  const lockCardHtml = `
          <section class="card lock-card tool-card" data-tool="lock">
            <div class="lock-card-bg">${icon('lock', 120, 1.1)}</div>
            <div class="lock-card-top">
              <div class="lock-card-ic">${icon('lock', 24)}</div>
              ${dragHandle('tool-drag-light')}
            </div>
            <h2 class="lock-title">${t('tools.lock')}</h2>
            <p class="lock-sub">${t('tools.lockSub')}</p>
            <button type="button" class="btn btn-lock btn-lg" data-act="lock">${icon('lock', 17)} ${t('tools.lockBtn')}</button>
          </section>`;

  const toolOrder = normalizeToolOrder(ctx.settings.toolOrder);
  const cardHtmlById = { lock: lockCardHtml, pomodoro: pomoCardHtml, countdown: countdownCardHtml, reminders: remindersCardHtml };

  ctx.container.innerHTML = `
    <div class="view view-tools">
      <div class="page-lead">
        <div>
          <p class="page-sub">${t('tools.subtitle')}</p>
          <p class="tools-drag-hint">${icon('grip', 13)} ${escapeHtml(t('tools.dragHint'))}</p>
        </div>
      </div>

      ${serviceBannerHtml(svc)}

      <div class="tools-masonry" data-tools-masonry>
        ${toolOrder.map((id) => cardHtmlById[id]).join('')}
      </div>
    </div>`;

  /* ------------------------------ 卡片拖拽排序与自适应铺满 ------------------------------ */
  const masonry = ctx.container.querySelector('[data-tools-masonry]');
  const cardById = {};
  [...masonry.querySelectorAll('.tool-card')].forEach((el) => { cardById[el.dataset.tool] = el; });
  let order = toolOrder.slice();
  let cards = order.map((id) => cardById[id]).filter(Boolean);
  let layoutRaf = null;
  let lastWidth = 0;
  let drag = null;

  function bestColumns(heights, gap) {
    const n = heights.length;
    if (n <= 1) return heights.map(() => 0);
    let best = null;
    const combos = 1 << (n - 1);
    for (let mask = 0; mask < combos; mask += 1) {
      const cols = [0];
      for (let i = 1; i < n; i += 1) cols.push((mask >> (i - 1)) & 1);
      const colH = [0, 0];
      for (let i = 0; i < n; i += 1) {
        const col = cols[i];
        colH[col] += heights[i] + (colH[col] > 0 ? gap : 0);
      }
      const max = Math.max(colH[0], colH[1]);
      const diff = Math.abs(colH[0] - colH[1]);
      if (!best || max < best.max - 0.5 || (Math.abs(max - best.max) <= 0.5 && diff < best.diff)) {
        best = { cols, max, diff };
      }
    }
    return best ? best.cols : heights.map(() => 0);
  }

  function layoutTools() {
    if (!masonry || !cards.length) return;
    const width = masonry.clientWidth;
    if (!width) return;
    lastWidth = width;
    const cols = width >= 860 ? 2 : 1;
    const gap = 18;
    const colW = cols === 2 ? (width - gap) / 2 : width;
    const heights = cards.map((card) => {
      card.style.width = `${colW}px`;
      return card.offsetHeight;
    });
    const assign = cols === 2 ? bestColumns(heights, gap) : heights.map(() => 0);
    const colH = [0, 0];
    const pos = [];
    cards.forEach((card, i) => {
      const col = assign[i];
      const top = colH[col];
      const left = col === 0 ? 0 : colW + gap;
      pos.push({ left, top });
      colH[col] += heights[i] + gap;
    });
    const totalH = Math.max(colH[0], colH[1]) - (cards.length ? gap : 0);
    masonry.style.height = `${Math.max(0, totalH)}px`;
    cards.forEach((card, i) => {
      card.style.left = `${pos[i].left}px`;
      card.style.top = `${pos[i].top}px`;
    });
  }

  function scheduleLayout() {
    if (layoutRaf) cancelAnimationFrame(layoutRaf);
    layoutRaf = requestAnimationFrame(() => { layoutRaf = null; layoutTools(); });
  }

  function persistOrder(nextOrder) {
    const next = clone(ctx.settings);
    next.toolOrder = nextOrder;
    ctx.saveSettings(next, { shell: false }).catch(() => {});
  }

  function cardUnderPointer(x, y, exclude) {
    let best = null;
    for (const card of cards) {
      if (card === exclude) continue;
      const rect = card.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dist = Math.hypot(x - cx, y - cy);
      if (!best || dist < best.dist) best = { card, rect, cx, cy, dist };
    }
    return best;
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    drag.card.style.transform = `translate(${dx}px, ${dy}px) scale(1.01)`;
    const hit = cardUnderPointer(e.clientX, e.clientY, drag.card);
    cards.forEach((c) => c.classList.remove('drop-target'));
    if (!hit) { drag.targetId = null; return; }
    hit.card.classList.add('drop-target');
    drag.targetId = hit.card.dataset.tool;
    drag.after = e.clientY > hit.cy || (Math.abs(e.clientY - hit.cy) <= hit.rect.height * 0.18 && e.clientX > hit.cx);
  }

  function endDrag(e) {
    if (!drag) return;
    if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
    const d = drag;
    drag = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    document.body.classList.remove('tool-dragging');
    d.card.classList.remove('dragging');
    d.card.style.transform = '';
    d.card.style.zIndex = '';
    d.card.style.transition = '';
    cards.forEach((c) => c.classList.remove('drop-target'));
    if (d.moved && d.targetId && d.targetId !== d.card.dataset.tool) {
      const next = order.filter((id) => id !== d.card.dataset.tool);
      const idx = next.indexOf(d.targetId);
      if (idx >= 0) {
        next.splice(idx + (d.after ? 1 : 0), 0, d.card.dataset.tool);
        if (next.join(',') !== order.join(',')) {
          order = next;
          cards = order.map((id) => cardById[id]).filter(Boolean);
          persistOrder(order);
        }
      }
    }
    layoutTools();
  }

  function onPointerDown(e) {
    const handle = e.target.closest('[data-drag-handle]');
    if (!handle || (e.button !== undefined && e.button !== 0) || drag) return;
    const card = handle.closest('.tool-card');
    if (!card) return;
    e.preventDefault();
    drag = {
      card, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      moved: false, targetId: null, after: false,
    };
    document.body.classList.add('tool-dragging');
    card.classList.add('dragging');
    card.style.transition = 'none';
    card.style.zIndex = '8';
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  function onHandleKeyDown(e) {
    const handle = e.target.closest?.('[data-drag-handle]');
    if (!handle) return;
    const dir = (e.key === 'ArrowUp' || e.key === 'ArrowLeft') ? -1
      : (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    const card = handle.closest('.tool-card');
    const id = card?.dataset.tool;
    const from = order.indexOf(id);
    const to = Math.max(0, Math.min(order.length - 1, from + dir));
    if (from < 0 || from === to) return;
    const next = order.slice();
    next.splice(from, 1);
    next.splice(to, 0, id);
    order = next;
    cards = order.map((cid) => cardById[cid]).filter(Boolean);
    persistOrder(order);
    layoutTools();
    handle.focus({ preventScroll: true });
  }

  ctx.container.addEventListener('pointerdown', onPointerDown);
  ctx.container.addEventListener('keydown', onHandleKeyDown);
  const onResize = () => { if (masonry && masonry.clientWidth !== lastWidth) scheduleLayout(); };
  window.addEventListener('resize', onResize);
  let masonryObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    masonryObserver = new ResizeObserver(() => {
      if (masonry && masonry.clientWidth !== lastWidth) scheduleLayout();
    });
    masonryObserver.observe(masonry);
  }
  if (document.fonts?.ready) document.fonts.ready.then(() => scheduleLayout()).catch(() => {});
  layoutTools();
  requestAnimationFrame(() => { masonry?.classList.add('ready'); });

  /* 倒计时可编辑状态下，仅就地同步输入框、预览时间与快捷预设，不整体重绘（避免输入过程中焦点与节点被重建） */
  function syncCountdownEditor(ms) {
    const minEl = ctx.container.querySelector('[data-cd-min]');
    const secEl = ctx.container.querySelector('[data-cd-sec]');
    const mins = Math.floor(ms / 60000);
    const secs = Math.floor((ms % 60000) / 1000);
    if (minEl) minEl.value = String(mins);
    if (secEl) secEl.value = String(secs).padStart(2, '0');
    const timeEl = ctx.container.querySelector('[data-cd-time]');
    if (timeEl) timeEl.textContent = fmtClock(ms);
    ctx.container.querySelectorAll('[data-cd-preset]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.cdPreset) * 60000 === ms);
    });
  }

  /* ------------------------------ 局部实时刷新 ------------------------------ */
  function updateDisplay() {
    const r = ctx.runtime;
    const pp = r.pomodoro;
    const cc = r.countdown;
    const rem = pp.status === 'idle' ? pomodoroModeMs(pp.mode) : (pp.remainingMs || 0);
    const tot = pp.totalMs || pomodoroModeMs(pp.mode);
    const ratio = tot > 0 ? Math.max(0, Math.min(1, rem / tot)) : 1;
    const ring = ctx.container.querySelector('[data-pomo-ring]');
    if (ring) ring.style.strokeDashoffset = (POMO_C * (1 - ratio)).toFixed(2);
    const pt = ctx.container.querySelector('[data-pomo-time]');
    if (pt) pt.textContent = fmtClock(rem);

    const cRem = cc.status === 'idle' ? cc.durationMs : cc.remainingMs;
    const ct = ctx.container.querySelector('[data-cd-time]');
    if (ct) ct.textContent = fmtClock(cRem);
    const bar = ctx.container.querySelector('[data-cd-bar]');
    if (bar) {
      const elapsed = cc.status === 'idle' ? 0 : (cc.totalMs > 0 ? Math.round((1 - cc.remainingMs / cc.totalMs) * 100) : 0);
      bar.style.width = `${Math.max(0, Math.min(100, elapsed))}%`;
    }
  }
  const onTick = () => updateDisplay();
  window.addEventListener('aa:tick', onTick);

  /* ------------------------------ 局部同步（不整页重绘） ------------------------------ */
  function syncPomodoroUi() {
    const pNow = ctx.runtime.pomodoro;
    const card = ctx.container.querySelector('.pomo-card');
    if (card) {
      card.classList.remove('mode-focus', 'mode-short', 'mode-long');
      card.classList.add(`mode-${pNow.mode}`);
    }
    ctx.container.querySelectorAll('[data-pomo-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.pomoMode === pNow.mode);
      b.disabled = pNow.status === 'running';
    });
    const stateEl = ctx.container.querySelector('[data-pomo-state]');
    if (stateEl) stateEl.textContent = pomoStateText(pNow);
    const toggle = ctx.container.querySelector('[data-pomo-toggle]');
    if (toggle) toggle.innerHTML = `${icon(pNow.status === 'running' ? 'pause' : 'play', 18)} <span>${escapeHtml(pomoToggleText(pNow))}</span>`;
    const nextEl = ctx.container.querySelector('[data-pomo-next]');
    if (nextEl) nextEl.innerHTML = `${icon('arrowDown', 14)} ${escapeHtml(t('tools.nextUp', { mode: modeLabel(nextPomoMode(pNow)) }))}`;
    const doneEl = ctx.container.querySelector('[data-pomo-done]');
    if (doneEl) doneEl.innerHTML = `${icon('checkCircle', 15)} ${escapeHtml(t('tools.pomodoroDone', { n: focusDoneCount(ctx.runtime) }))}`;
    scheduleLayout();
  }

  function syncCountdownUi() {
    const cNow = ctx.runtime.countdown;
    const stateEl = ctx.container.querySelector('[data-cd-state]');
    if (stateEl) stateEl.textContent = cdStateText(cNow);
    const toggle = ctx.container.querySelector('[data-cd-toggle]');
    if (toggle) toggle.innerHTML = `${icon(cNow.status === 'running' ? 'pause' : 'play', 18)} <span>${escapeHtml(cdToggleText(cNow))}</span>`;
    const canEdit = cNow.status === 'idle';
    const minEl = ctx.container.querySelector('[data-cd-min]');
    const secEl = ctx.container.querySelector('[data-cd-sec]');
    if (minEl) {
      minEl.disabled = !canEdit;
      if (document.activeElement !== minEl) minEl.value = String(Math.floor(cNow.durationMs / 60000));
    }
    if (secEl) {
      secEl.disabled = !canEdit;
      if (document.activeElement !== secEl) secEl.value = String(Math.floor((cNow.durationMs % 60000) / 1000)).padStart(2, '0');
    }
    const labelEl = ctx.container.querySelector('[data-cd-label]');
    if (labelEl) labelEl.disabled = cNow.status === 'running';
    ctx.container.querySelectorAll('[data-cd-preset]').forEach((b) => {
      b.disabled = !canEdit;
      b.classList.toggle('active', canEdit && Number(b.dataset.cdPreset) * 60000 === cNow.durationMs);
    });
    scheduleLayout();
  }

  function syncBrowserRowUi() {
    const permNow = browserPermission();
    const main = ctx.container.querySelector('[data-browser-main]');
    if (main && main.dataset.perm !== permNow) {
      main.dataset.perm = permNow;
      main.innerHTML = browserRowMainHtml(permNow);
      scheduleLayout();
    }
  }

  function syncServiceUi() {
    const banner = ctx.container.querySelector('.service-banner');
    if (banner) {
      const tpl = document.createElement('template');
      tpl.innerHTML = serviceBannerHtml(ctx.getServiceState()).trim();
      const next = tpl.content.firstElementChild;
      if (next) banner.replaceWith(next);
    }
    syncBrowserRowUi();
  }

  function syncRemindersUi() {
    const area = ctx.container.querySelector('[data-reminder-area]');
    if (area) area.innerHTML = reminderListHtml();
    syncBrowserRowUi();
    scheduleLayout();
  }

  function syncRuntimeUi() {
    syncPomodoroUi();
    syncCountdownUi();
    updateDisplay();
  }

  const offSvc = onServiceChange(() => { syncServiceUi(); });
  const onRuntimeSync = () => { syncRuntimeUi(); };
  window.addEventListener('aa:runtime-sync', onRuntimeSync);

  /* ------------------------------ 提醒编辑弹窗 ------------------------------ */
  function openReminderEditor(reminder) {
    const isEdit = Boolean(reminder);
    const isBuiltin = Boolean(reminder?.builtin);
    let days = reminder ? [...(reminder.days || [])] : [1, 2, 3, 4, 5];
    const body = `
      <div class="reminder-form">
        ${isBuiltin
          ? `<div class="field"><span class="field-label">${t('tools.reminderLabel')}</span><div class="input input-static">${escapeHtml(reminderLabel(reminder))}</div></div>`
          : `<label class="field"><span class="field-label">${t('tools.reminderLabel')}</span><input type="text" class="input" data-rem-f="label" maxlength="30" placeholder="${escapeHtml(t('tools.reminderLabelPh'))}" value="${escapeHtml(reminder?.label || '')}" autofocus></label>`}
        <label class="field"><span class="field-label">${t('tools.reminderTime')}</span><input type="time" class="input input-time" data-rem-f="time" value="${escapeHtml(reminder?.time || '09:00')}"></label>
        <div class="field">
          <span class="field-label">${t('tools.reminderDays')}</span>
          <div class="day-toggles" data-rem-days>
            ${[1, 2, 3, 4, 5, 6, 7].map((iso) => `<button type="button" class="day-toggle ${days.includes(iso) ? 'active' : ''}" data-day="${iso}" aria-pressed="${days.includes(iso)}">${escapeHtml(weekdayName(iso, true))}</button>`).join('')}
          </div>
        </div>
      </div>`;
    const ctrl = openModal({
      title: isEdit ? t('tools.editReminder') : t('tools.addReminder'),
      size: 'sm', icon: 'bell', body,
      footer: `${isEdit ? `<button type="button" class="btn btn-danger-ghost" data-rem-action="delete">${icon('trash', 15)} ${t('common.delete')}</button><span class="flex-spacer"></span>` : ''}
        <button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>
        <button type="button" class="btn btn-primary" data-rem-action="save">${t('common.save')}</button>`,
    });
    const modal = ctrl.modal;
    modal.addEventListener('click', (e) => {
      const dayBtn = e.target.closest('[data-day]');
      if (dayBtn) {
        const iso = Number(dayBtn.dataset.day);
        if (days.includes(iso)) days = days.filter((d) => d !== iso); else days = [...days, iso].sort((a, b) => a - b);
        dayBtn.classList.toggle('active', days.includes(iso));
        dayBtn.setAttribute('aria-pressed', days.includes(iso) ? 'true' : 'false');
        return;
      }
      const act = e.target.closest('[data-rem-action]')?.dataset.remAction;
      if (act === 'save') {
        const time = modal.querySelector('[data-rem-f="time"]')?.value || '';
        const labelInput = modal.querySelector('[data-rem-f="label"]');
        const label = isBuiltin ? reminder.label : (labelInput?.value || '').trim();
        if (!isBuiltin && !label) { toast(t('tools.reminderTimeRequired'), 'error'); return; }
        if (!/^\d{2}:\d{2}$/.test(time) || !days.length) { toast(t('tools.reminderTimeRequired'), 'error'); return; }
        const s = clone(ctx.settings);
        if (!Array.isArray(s.reminders)) s.reminders = [];
        if (isEdit) {
          const idx = s.reminders.findIndex((r) => r.id === reminder.id);
          if (idx >= 0) {
            s.reminders[idx] = { ...s.reminders[idx], label, time, days: [...days].sort((a, b) => a - b) };
          }
        } else {
          s.reminders.push({ id: `rem-${uidSafe()}`, label, time, days: [...days].sort((a, b) => a - b), enabled: true });
        }
        ctrl.close();
        saveReminders(s, true);
        return;
      }
      if (act === 'delete') {
        const nm = reminderLabel(reminder);
        ctrl.close();
        confirmDialog({
          title: t('common.delete'), message: t('links.deleteConfirm', { name: nm }), confirmText: t('common.delete'), danger: true, iconName: 'trash',
          onConfirm: async () => {
            const s = clone(ctx.settings);
            s.reminders = (s.reminders || []).filter((r) => r.id !== reminder.id);
            await saveReminders(s, false);
            toast(t('tools.reminderDeleted'), 'success');
          },
        });
      }
    });
  }

  async function saveReminders(nextSettings, showToast) {
    await ctx.saveSettings(nextSettings, { shell: false });
    ctx.syncJobsSoon();
    if (showToast) toast(t('tools.reminderSaved'), 'success');
    syncRemindersUi();
  }

  /* ------------------------------ 交互 ------------------------------ */
  ctx.container.onclick = async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const n = ctx.now();
    if (btn.dataset.pomoMode) {
      switchPomodoroMode(ctx.runtime, btn.dataset.pomoMode);
      ctx.persistRuntime();
      syncRuntimeUi();
      return;
    }
    if (btn.hasAttribute('data-pomo-toggle')) {
      if (ctx.runtime.pomodoro.status === 'running') pausePomodoro(ctx.runtime, n);
      else { primeAudio(); startOrResumePomodoro(ctx.runtime, n); }
      ctx.persistRuntime();
      syncRuntimeUi();
      return;
    }
    if (btn.hasAttribute('data-pomo-reset')) {
      resetPomodoro(ctx.runtime);
      ctx.persistRuntime();
      syncRuntimeUi();
      return;
    }
    if (btn.hasAttribute('data-cd-toggle')) {
      const c = ctx.runtime.countdown;
      if (c.status === 'running') {
        pauseCountdown(ctx.runtime, n);
      } else if (c.status === 'paused') {
        primeAudio();
        startOrResumeCountdown(ctx.runtime, n);
      } else {
        const mins = Math.max(0, Math.floor(Number(ctx.container.querySelector('[data-cd-min]')?.value) || 0));
        const secs = Math.max(0, Math.min(59, Math.floor(Number(ctx.container.querySelector('[data-cd-sec]')?.value) || 0)));
        const label = (ctx.container.querySelector('[data-cd-label]')?.value || '').trim();
        const durationMs = (mins * 60 + secs) * 1000;
        if (durationMs <= 0) { toast(t('tools.countdownInvalid'), 'error'); return; }
        setCountdownConfig(ctx.runtime, { durationMs, label });
        primeAudio();
        startOrResumeCountdown(ctx.runtime, n);
      }
      ctx.persistRuntime();
      syncRuntimeUi();
      return;
    }
    if (btn.hasAttribute('data-cd-reset')) {
      resetCountdown(ctx.runtime);
      ctx.persistRuntime();
      syncRuntimeUi();
      return;
    }
    if (btn.dataset.cdPreset) {
      const c = ctx.runtime.countdown;
      if (c.status !== 'idle') return;
      const ms = Number(btn.dataset.cdPreset) * 60000;
      setCountdownConfig(ctx.runtime, { durationMs: ms });
      ctx.persistRuntime();
      syncRuntimeUi();
      return;
    }
    if (btn.dataset.remToggle) {
      const id = btn.dataset.remToggle;
      const rem = ctx.settings.reminders.find((r) => r.id === id);
      if (!rem) return;
      const willEnable = !rem.enabled;
      if (willEnable && browserPermission() === 'default' && !ctx.getServiceState().connected) {
        const res = await requestBrowserPermission();
        if (res === 'granted') toast(t('tools.notifyNowOn'), 'success');
      }
      const s = clone(ctx.settings);
      const target = s.reminders.find((r) => r.id === id);
      target.enabled = willEnable;
      await saveReminders(s, false);
      return;
    }
    if (btn.dataset.remEdit) {
      const rem = ctx.settings.reminders.find((r) => r.id === btn.dataset.remEdit);
      if (rem) openReminderEditor(rem);
      return;
    }
    if (btn.dataset.remDel) {
      const rem = ctx.settings.reminders.find((r) => r.id === btn.dataset.remDel);
      if (!rem) return;
      confirmDialog({
        title: t('common.delete'), message: t('links.deleteConfirm', { name: reminderLabel(rem) }), confirmText: t('common.delete'), danger: true, iconName: 'trash',
        onConfirm: async () => {
          const s = clone(ctx.settings);
          s.reminders = s.reminders.filter((r) => r.id !== rem.id);
          await saveReminders(s, false);
          toast(t('tools.reminderDeleted'), 'success');
        },
      });
      return;
    }
    const act = btn.dataset.act;
    if (act === 'rem-add') { openReminderEditor(null); return; }
    if (act === 'lock') { ctx.lockScreen(); return; }
    if (act === 'svc-guide') { ctx.navigate('#/settings/notify'); return; }
    if (act === 'svc-recheck') {
      const ok = await ctx.recheckService();
      toast(t(ok ? 'tools.serviceReconnected' : 'tools.serviceStillOffline'), ok ? 'success' : 'error');
      syncServiceUi();
      return;
    }
    if (act === 'svc-test') {
      const ok = await ctx.testNotification();
      toast(t(ok ? 'notify.testSent' : 'notify.testFail'), ok ? 'success' : 'error');
      return;
    }
    if (act === 'ask-notify') {
      const res = await requestBrowserPermission();
      if (res === 'granted') toast(t('tools.notifyNowOn'), 'success');
      syncBrowserRowUi();
    }
  };

  ctx.container.oninput = (e) => {
    const el = e.target;
    if (el.matches('[data-pomo-task]')) {
      ctx.runtime.pomodoro.task = el.value.trim();
      ctx.persistRuntime();
      return;
    }
    if (el.matches('[data-cd-label]')) {
      setCountdownConfig(ctx.runtime, { label: el.value.trim() });
      ctx.persistRuntime();
    }
  };

  ctx.container.onchange = (e) => {
    const el = e.target;
    if (el.matches('[data-pomo-task]')) {
      ctx.runtime.pomodoro.task = el.value.trim();
      ctx.persistRuntime();
      return;
    }
    if (el.matches('[data-cd-label]')) {
      setCountdownConfig(ctx.runtime, { label: el.value.trim() });
      ctx.persistRuntime();
      return;
    }
    if (el.matches('[data-cd-min], [data-cd-sec]')) {
      const c = ctx.runtime.countdown;
      if (c.status !== 'idle') return;
      const mins = Math.max(0, Math.floor(Number(ctx.container.querySelector('[data-cd-min]')?.value) || 0));
      const secs = Math.max(0, Math.min(59, Math.floor(Number(ctx.container.querySelector('[data-cd-sec]')?.value) || 0)));
      const ms = (mins * 60 + secs) * 1000;
      if (ms <= 0) { toast(t('tools.countdownInvalid'), 'error'); return; }
      setCountdownConfig(ctx.runtime, { durationMs: ms });
      ctx.persistRuntime();
      syncCountdownEditor(ms);
      syncCountdownUi();
    }
  };

  return () => {
    window.removeEventListener('aa:tick', onTick);
    window.removeEventListener('aa:runtime-sync', onRuntimeSync);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    document.body.classList.remove('tool-dragging');
    masonryObserver?.disconnect();
    if (layoutRaf) cancelAnimationFrame(layoutRaf);
    ctx.container.removeEventListener('pointerdown', onPointerDown);
    ctx.container.removeEventListener('keydown', onHandleKeyDown);
    offSvc();
    ctx.container.onclick = null;
    ctx.container.oninput = null;
    ctx.container.onchange = null;
  };
}

function localDateStr(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function reminderDaysText(days, locale) {
  const arr = [...new Set(days || [])].sort((a, b) => a - b);
  if (arr.length === 7) return t('tools.remindersEveryday');
  if (arr.length === 5 && arr.every((d) => d >= 1 && d <= 5)) return t('tools.remindersWeekdays');
  const sep = locale === 'zh' ? '、' : ', ';
  return arr.map((d) => weekdayName(d, true)).join(sep);
}

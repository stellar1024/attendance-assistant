/** 效率工具：番茄钟、倒计时、一键锁屏与上下班提醒 */
import { icon } from '../icons.js';
import { t, weekdayName, reminderLabel, fmtDuration } from '../i18n.js';
import { escapeHtml, openModal, confirmDialog, toast, uidSafe } from '../ui.js';
import {
  POMODORO_PRESETS, pomodoroModeMs, startOrResumePomodoro, pausePomodoro, resetPomodoro, switchPomodoroMode,
  setCountdownConfig, startOrResumeCountdown, pauseCountdown, resetCountdown, fmtClock, primeAudio,
} from '../runtime.js';
import { clone } from '../defaults.js';
import { browserPermission, requestBrowserPermission } from '../notify.js';

const POMO_MODES = ['focus', 'short', 'long'];
const POMO_R = 82;
const POMO_C = 2 * Math.PI * POMO_R;

export function renderTools(ctx) {
  const now = ctx.now();
  const rt = ctx.runtime;
  const p = rt.pomodoro;
  const c = rt.countdown;
  const svc = ctx.getServiceState();
  const perm = browserPermission();
  const modeLabel = (m) => t(m === 'focus' ? 'tools.focus' : m === 'short' ? 'tools.shortBreak' : 'tools.longBreak');
  const nextMode = p.mode === 'focus' ? (p.cycles % 4 === 3 ? 'long' : 'short') : 'focus';

  const pomoRemain = p.status === 'idle' ? pomodoroModeMs(p.mode) : p.remainingMs || 0;
  const pomoTotal = p.totalMs || pomodoroModeMs(p.mode);
  const pomoRatio = pomoTotal > 0 ? Math.max(0, Math.min(1, pomoRemain / pomoTotal)) : 1;
  const pomoOffset = POMO_C * (1 - pomoRatio);
  const pomoState = p.status === 'running'
    ? t(p.mode === 'focus' ? 'tools.stateFocus' : p.mode === 'short' ? 'tools.stateShort' : 'tools.stateLong')
    : p.status === 'paused' ? t('tools.statePaused') : t('tools.stateReady');
  const pomoToggleLabel = p.status === 'running' ? t('tools.pause') : p.status === 'paused' ? t('tools.resume') : t('tools.start');
  const pomoToggleIcon = p.status === 'running' ? 'pause' : 'play';
  const focusDone = rt.focusDone.date === new Date(now).toISOString().slice(0, 10) || rt.focusDone.date === localDateStr(now) ? rt.focusDone.count : 0;

  const cdDisplay = c.status === 'idle' ? fmtClock(c.durationMs) : fmtClock(c.remainingMs);
  const cdElapsedPct = c.status === 'idle' ? 0 : (c.totalMs > 0 ? Math.round((1 - c.remainingMs / c.totalMs) * 100) : 0);
  const cdToggleLabel = c.status === 'running' ? t('tools.pause') : c.status === 'paused' ? t('tools.resume') : t('tools.start');
  const cdToggleIcon = c.status === 'running' ? 'pause' : 'play';
  const cdCanEdit = c.status === 'idle';
  const cdMin = Math.floor(c.durationMs / 60000);
  const cdSec = Math.floor((c.durationMs % 60000) / 1000);
  const cdState = c.status === 'running' ? t('tools.stateCountdown') : c.status === 'paused' ? t('tools.statePaused') : t('tools.stateReady');

  const reminders = ctx.settings.reminders || [];
  const reminderRows = reminders.map((r) => `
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

  const browserRow = perm === 'unsupported'
    ? `<span class="muted">${t('notify.unsupported')}</span>`
    : perm === 'granted'
      ? `<span class="chip chip-green">${icon('check', 13)} ${t('tools.browserNotify')} · ${t('notify.granted')}</span><span class="browser-row-sub">${t('tools.notifyGranted')}</span>`
      : perm === 'denied'
        ? `<span class="chip chip-red">${t('tools.browserNotify')}</span><span class="browser-row-sub">${t('tools.notifyDenied')}</span>`
        : `<span class="browser-row-sub">${t('tools.notifyDefault')}</span><button type="button" class="btn btn-sm btn-soft" data-act="ask-notify">${icon('bell', 15)} ${t('tools.enableNotify')}</button>`;

  ctx.container.innerHTML = `
    <div class="view view-tools">
      <div class="page-lead">
        <p class="page-sub">${t('tools.subtitle')}</p>
      </div>

      <div class="service-banner card ${svc.connected ? 'online' : 'offline'}">
        <span class="svc-ic">${icon(svc.connected ? 'shieldCheck' : 'cloudOff', 20)}</span>
        <div class="svc-text">
          <div class="svc-title">${t(svc.connected ? 'tools.serviceOnline' : 'tools.serviceOffline')}</div>
          <div class="svc-sub">${t(svc.connected ? 'tools.serviceOnlineSub' : 'tools.serviceOfflineSub')}</div>
        </div>
        <div class="svc-actions">
          ${svc.connected
            ? `<button type="button" class="btn btn-sm btn-soft" data-act="svc-test">${icon('send', 15)} ${t('tools.test')}</button>`
            : `<button type="button" class="btn btn-sm btn-ghost" data-act="svc-guide">${t('tools.serviceGuide')}</button>
               <button type="button" class="btn btn-sm btn-soft" data-act="svc-recheck">${icon('refresh', 15)} ${t('tools.retry')}</button>`}
        </div>
      </div>

      <div class="tools-grid">
        <div class="tools-col">
          <section class="card pomo-card mode-${p.mode}">
            <div class="card-head">
              <div>
                <div class="card-title-row"><span class="mini-ic tone-green">${icon('timer', 17)}</span><h2 class="card-title">${t('tools.pomodoro')}</h2></div>
                <p class="card-sub">${t('tools.pomodoroSub')}</p>
              </div>
              <div class="seg seg-sm pomo-modes" role="group">
                ${POMO_MODES.map((m) => `<button type="button" class="seg-btn ${p.mode === m ? 'active' : ''}" data-pomo-mode="${m}" ${p.status === 'running' ? 'disabled' : ''}>${escapeHtml(modeLabel(m))}</button>`).join('')}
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
                  <span class="pomo-next">${icon('arrowDown', 14)} ${escapeHtml(t('tools.nextUp', { mode: modeLabel(nextMode) }))}</span>
                  <span class="pomo-done">${icon('checkCircle', 15)} ${escapeHtml(t('tools.pomodoroDone', { n: focusDone }))}</span>
                </div>
              </div>
            </div>
          </section>

          <section class="card reminders-card">
            <div class="card-head">
              <div>
                <div class="card-title-row"><span class="mini-ic tone-amber">${icon('bell', 17)}</span><h2 class="card-title">${t('tools.reminders')}</h2></div>
                <p class="card-sub">${t('tools.remindersSub')}</p>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-act="rem-add">${icon('plus', 15)} ${t('tools.addReminder')}</button>
            </div>
            ${reminders.length ? `<div class="reminder-list">${reminderRows}</div>` : `<div class="mini-empty">${icon('bell', 20)}<span>${t('tools.remindersEmpty')}</span></div>`}
            <div class="browser-row">
              ${icon('monitor', 15)}
              <span class="browser-row-label">${t('tools.browserNotify')}</span>
              <div class="browser-row-main">${browserRow}</div>
            </div>
          </section>
        </div>

        <div class="tools-col">
          <section class="card countdown-card">
            <div class="card-head">
              <div>
                <div class="card-title-row"><span class="mini-ic tone-blue">${icon('clock', 17)}</span><h2 class="card-title">${t('tools.countdown')}</h2></div>
                <p class="card-sub">${t('tools.countdownSub')}</p>
              </div>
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
          </section>

          <section class="card lock-card">
            <div class="lock-card-bg">${icon('lock', 120, 1.1)}</div>
            <div class="lock-card-ic">${icon('lock', 24)}</div>
            <h2 class="lock-title">${t('tools.lock')}</h2>
            <p class="lock-sub">${t('tools.lockSub')}</p>
            <button type="button" class="btn btn-lock btn-lg" data-act="lock">${icon('lock', 17)} ${t('tools.lockBtn')}</button>
          </section>
        </div>
      </div>
    </div>`;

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
    ctx.refresh({ keepScroll: true });
  }

  /* ------------------------------ 交互 ------------------------------ */
  ctx.container.onclick = async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const n = ctx.now();
    if (btn.dataset.pomoMode) {
      switchPomodoroMode(ctx.runtime, btn.dataset.pomoMode);
      ctx.persistRuntime();
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-pomo-toggle')) {
      if (ctx.runtime.pomodoro.status === 'running') pausePomodoro(ctx.runtime, n);
      else { primeAudio(); startOrResumePomodoro(ctx.runtime, n); }
      ctx.persistRuntime();
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-pomo-reset')) {
      resetPomodoro(ctx.runtime);
      ctx.persistRuntime();
      ctx.refresh({ keepScroll: true });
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
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-cd-reset')) {
      resetCountdown(ctx.runtime);
      ctx.persistRuntime();
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.cdPreset) {
      const c = ctx.runtime.countdown;
      if (c.status !== 'idle') return;
      const ms = Number(btn.dataset.cdPreset) * 60000;
      setCountdownConfig(ctx.runtime, { durationMs: ms });
      ctx.persistRuntime();
      syncCountdownEditor(ms);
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
      if (ok) ctx.refresh({ keepScroll: true });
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
      ctx.refresh({ keepScroll: true });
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
    }
  };

  return () => {
    window.removeEventListener('aa:tick', onTick);
    ctx.container.onclick = null;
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

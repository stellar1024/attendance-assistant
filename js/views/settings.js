/** 设置：考勤规则、外观与品牌、快捷链接、数据与备份、通知服务 */
import { icon, brandMark, LOGO_PRESETS } from '../icons.js';
import {
  t, fmtDate, fmtDateTime, fmtDuration, fmtHours, holidayName, weekdayName, weekdayShort, fmtBytes,
  leaveTypeLabel, typeLabel,
} from '../i18n.js';
import {
  todayStr, isValidDateStr, timeToMinutes, daysInMonth,
} from '../calc.js';
import {
  escapeHtml, openModal, confirmDialog, toast, uidSafe, pickFile, readFileAsText, processLogoFile, enableDragSort,
} from '../ui.js';
import {
  clone, quickLinkDisplayName, quickLinkColor,
  SCENE_TEMPLATES, applySceneTemplate, ACCENT_SCHEMES, SIDEBAR_STYLES,
} from '../defaults.js';
import { BUILTIN_HOLIDAYS, HOLIDAY_SOURCES } from '../holidays-data.js';
import {
  validateBackup, storageEstimate,
  listSnapshots, deleteSnapshot,
} from '../db.js';
import { browserPermission, requestBrowserPermission, resolveServiceUrl, onServiceChange, inDesktopShell } from '../notify.js';
import { openImportTableModal } from '../import-table.js';
import { demoRange, demoRangeVars } from '../demo.js';

/** 内置演示期间的名称按当前界面语言显示（旧数据按 id 兜底），其余期间原样显示用户填写的名称 */
function periodDisplayName(p) {
  if (!p) return '';
  if (p.nameKey) return t(p.nameKey);
  if (p.id === 'demo-summer') return t('demo.summerHours');
  return p.name || '';
}

const TABS = [
  { key: 'rules', label: 'settings.tabRules', icon: 'clock' },
  { key: 'appearance', label: 'settings.tabAppearance', icon: 'sun' },
  { key: 'links', label: 'settings.tabLinks', icon: 'link' },
  { key: 'data', label: 'settings.tabData', icon: 'database' },
  { key: 'notify', label: 'settings.tabNotify', icon: 'bell' },
];


function notifyStatusRowHtml(svc, url) {
  if (inDesktopShell()) {
    return `<div class="svc-status-row online" data-notify-status-row>
      <span class="svc-status-dot"></span>
      <div class="svc-status-text">
        <div class="svc-status-title">${t('notify.status')}${t('punct.colon')}${t('notify.desktopOn')}</div>
        <div class="svc-status-sub">${escapeHtml(t('notify.desktopOnDesc'))}</div>
      </div>
      <div class="svc-actions">
        <button type="button" class="btn btn-primary btn-sm" data-notify-act="test">${icon('send', 15)} ${t('notify.test')}</button>
      </div>
    </div>`;
  }
  return `<div class="svc-status-row ${svc.connected ? 'online' : 'offline'}" data-notify-status-row>
    <span class="svc-status-dot"></span>
    <div class="svc-status-text">
      <div class="svc-status-title">${t('notify.status')}${t('punct.colon')}${t(svc.connected ? 'notify.online' : 'notify.offline')}</div>
      <div class="svc-status-sub">${svc.connected ? `${escapeHtml((svc.platform || 'node').toString().toUpperCase())} · v${escapeHtml(svc.version || '1.0.0')} · ${escapeHtml(url)}` : escapeHtml(t('notify.security'))}</div>
    </div>
    <div class="svc-actions">
      <button type="button" class="btn btn-soft btn-sm" data-notify-act="recheck">${icon('refresh', 15)} ${t('notify.recheck')}</button>
      <button type="button" class="btn btn-primary btn-sm" data-notify-act="test" ${svc.connected ? '' : 'disabled'}>${icon('send', 15)} ${t('notify.test')}</button>
    </div>
  </div>`;
}

function notifyPermHtml(perm) {
  if (perm === 'unsupported') return `<span class="chip chip-gray">${t('notify.unsupported')}</span>`;
  if (perm === 'granted') return `<span class="chip chip-green">${icon('check', 13)} ${t('notify.granted')}</span>`;
  if (perm === 'denied') return `<span class="chip chip-red">${t('notify.denied')}</span>`;
  return `<button type="button" class="btn btn-soft btn-sm" data-notify-act="grant">${icon('bell', 15)} ${t('notify.grant')}</button>`;
}

export function renderSettings(ctx) {
  const ui = ctx.ui;
  if (!ui.settings) ui.settings = { tab: 'rules', holidayYear: ctx.now().getFullYear() };
  const tabKeys = TABS.map((x) => x.key);
  if (!tabKeys.includes(ui.settings.tab)) ui.settings.tab = 'rules';
  const tab = ui.settings.tab;
  const s = ctx.settings;
  const now = ctx.now();
  const today = todayStr(now);
  let flashTimer = null;

  function flashSaved(msg) {
    const el = ctx.container.querySelector('[data-save-state]');
    if (!el) return;
    el.innerHTML = `${icon('check', 14)} <span>${escapeHtml(msg)}</span>`;
    el.classList.add('show');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  const tabsHtml = `<div class="settings-tabs-bar">
    <div class="settings-tabs" role="tablist">
      ${TABS.map((tb) => `<button type="button" class="settings-tab ${tab === tb.key ? 'active' : ''}" data-tab="${tb.key}" role="tab" aria-selected="${tab === tb.key}">${icon(tb.icon, 17)} <span>${t(tb.label)}</span></button>`).join('')}
    </div>
  </div>`;

  let bodyHtml = '';
  if (tab === 'rules') bodyHtml = rulesTabHtml(ctx, s, now, today, ui);
  else if (tab === 'appearance') bodyHtml = appearanceTabHtml(ctx, s);
  else if (tab === 'links') bodyHtml = linksTabHtml(ctx, s);
  else if (tab === 'data') bodyHtml = dataTabHtml(ctx, s, now, today);
  else bodyHtml = notifyTabHtml(ctx, s);

  ctx.container.innerHTML = `
    <div class="view view-settings">
      <div class="page-lead">
        <p class="page-sub">${t('settings.subtitle')}</p>
        <div class="save-state" data-save-state></div>
      </div>
      ${tabsHtml}
      <div class="settings-tab-body">${bodyHtml}</div>
    </div>`;

  /* ------------------------------ 共用关闭旧事件 ------------------------------ */
  ctx.container.onclick = async (e) => {
    const btn = e.target.closest('button, [data-tab]');
    if (!btn) return;
    if (btn.dataset.tab) {
      const next = btn.dataset.tab;
      const wantHash = `#/settings/${next}`;
      if (next === ui.settings.tab) {
        if (location.hash !== wantHash) {
          try { history.replaceState(null, '', wantHash); } catch { /* ignore */ }
        }
        return;
      }
      ui.settings.tab = next;
      /* 同步地址栏子路由：否则从 #/settings/notify 等入口进入后，刷新时 renderView 会按旧 hash 把标签改回去 */
      if (location.hash !== wantHash) {
        try { history.replaceState(null, '', wantHash); } catch { /* ignore */ }
      }
      ctx.refresh();
      return;
    }
    if (tab === 'rules') { await handleRulesClick(btn, e); return; }
    if (tab === 'appearance') { await handleAppearanceClick(btn); return; }
    if (tab === 'links') { await handleLinksClick(btn); return; }
    if (tab === 'data') { await handleDataClick(btn); return; }
    if (tab === 'notify') { await handleNotifyClick(btn); }
  };
  ctx.container.onchange = async (e) => {
    const el = e.target;
    if (tab === 'rules') { await handleRulesChange(el); return; }
    if (tab === 'data') { await handleDataChange(el); return; }
    if (tab === 'notify') { await handleNotifyChange(el); }
  };

  /* ======================================================================== */
  /*                                规则 TAB                                  */
  /* ======================================================================== */
  function rulesTabHtml(c, sc, n, td, state) {
    const w = sc.work;
    const defaultH = (w.standardMinutes / 60).toFixed(w.standardMinutes % 60 === 0 ? 0 : 1);
    const yearsSet = new Set([...HOLIDAY_SOURCES ? Object.keys(HOLIDAY_SOURCES).map(Number) : [], n.getFullYear(), n.getFullYear() + 1]);
    for (const h of sc.holidays || []) yearsSet.add(Number(h.date.slice(0, 4)));
    const years = [...yearsSet].filter((y) => y >= 2020 && y <= 2100).sort((a, b) => a - b);
    const curYear = n.getFullYear();
    const hy = years.includes(Number(state.settings.holidayYear)) ? Number(state.settings.holidayYear) : (years.includes(curYear) ? curYear : years[0]);
    state.settings.holidayYear = hy;
    const yearEntries = (sc.holidays || []).filter((h) => Number(h.date.slice(0, 4)) === hy).sort((a, b) => a.date.localeCompare(b.date));
    const periodRows = [...(sc.periods || [])].sort((a, b) => a.start.localeCompare(b.start));
    const periodStatus = (p) => td < p.start ? 'upcoming' : td > p.end ? 'ended' : 'active';
    const sources = (HOLIDAY_SOURCES && HOLIDAY_SOURCES[String(hy)]) || [];

    return `
      <div class="settings-stack">
        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('rules.calcTitle')}</h2><p class="sc-sub">${t('rules.calcSub')}</p></div>
            <button type="button" class="btn btn-soft" data-rules-calc>${icon('help', 15)} ${t('rules.calcBtn')}</button>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('rules.displayTitle')}</h2><p class="sc-sub">${t('rules.displaySub')}</p></div>
          </div>
          <div class="sc-body">
            <div class="setting-row">
              <div class="setting-row-text"><div class="setting-label">${t('rules.decimalHours')}</div><div class="setting-desc">${t('rules.decimalHoursHint')}</div></div>
              <button type="button" class="switch ${sc.decimalHours ? 'on' : ''}" role="switch" aria-checked="${Boolean(sc.decimalHours)}" data-toggle="decimalHours" aria-label="${t('rules.decimalHours')}"><i></i></button>
            </div>
            <div class="setting-row ${sc.decimalHours ? '' : 'dimmed'}" data-precision-row>
              <div class="setting-row-text"><div class="setting-label">${t('rules.decimalPrecision')}</div><div class="setting-desc">${t('rules.decimalPrecisionHint')}</div></div>
              <div class="seg seg-sm" role="group" aria-label="${escapeHtml(t('rules.decimalPrecision'))}">
                ${[1, 2, 3].map((p) => `<button type="button" class="seg-btn ${(sc.decimalPrecision ?? 3) === p ? 'active' : ''}" data-decimal-precision="${p}">${escapeHtml(t('rules.decimalPrecisionN', { n: p }))}</button>`).join('')}
              </div>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('rules.workTitle')}</h2><p class="sc-sub">${t('rules.workSub')}</p></div>
            <button type="button" class="btn btn-soft btn-sm" data-scene-open>${icon('sparkles', 15)} ${t('rules.applyTemplate')}</button>
          </div>
          <div class="sc-body">
            <div class="form-grid three">
              <label class="field"><span class="field-label">${t('rules.workStart')}</span><input type="time" class="input" data-rule-field="start" value="${escapeHtml(w.start)}"></label>
              <label class="field"><span class="field-label">${t('rules.workEnd')}</span><input type="time" class="input" data-rule-field="end" value="${escapeHtml(w.end)}"></label>
              <label class="field"><span class="field-label">${t('rules.flexEnd')}</span><input type="time" class="input" data-rule-field="flexEnd" value="${escapeHtml(w.flexEnd)}"></label>
            </div>
            <p class="field-hint">${t('rules.flexHint')}</p>

            <div class="setting-row">
              <div class="setting-row-text"><div class="setting-label">${t('rules.breakEnabled')}</div><div class="setting-desc">${t('rules.breakHint')}</div></div>
              <button type="button" class="switch ${w.breakEnabled ? 'on' : ''}" role="switch" aria-checked="${w.breakEnabled}" data-toggle="break" aria-label="${t('rules.breakEnabled')}"><i></i></button>
            </div>
            <div class="form-grid two break-grid ${w.breakEnabled ? '' : 'dimmed'}">
              <label class="field"><span class="field-label">${t('rules.breakStart')}</span><input type="time" class="input" data-rule-field="breakStart" value="${escapeHtml(w.breakStart)}" ${w.breakEnabled ? '' : 'disabled'}></label>
              <label class="field"><span class="field-label">${t('rules.breakEnd')}</span><input type="time" class="input" data-rule-field="breakEnd" value="${escapeHtml(w.breakEnd)}" ${w.breakEnabled ? '' : 'disabled'}></label>
            </div>

            <div class="setting-row">
              <div class="setting-row-text"><div class="setting-label">${t('rules.break2Enabled')}</div><div class="setting-desc">${t('rules.break2Hint')}</div></div>
              <button type="button" class="switch ${w.break2Enabled ? 'on' : ''}" role="switch" aria-checked="${w.break2Enabled}" data-toggle="break2" aria-label="${t('rules.break2Enabled')}"><i></i></button>
            </div>
            <div class="form-grid two break2-grid ${w.break2Enabled ? '' : 'dimmed'}">
              <label class="field"><span class="field-label">${t('rules.break2Start')}</span><input type="time" class="input" data-rule-field="break2Start" value="${escapeHtml(w.break2Start)}" ${w.break2Enabled ? '' : 'disabled'}></label>
              <label class="field"><span class="field-label">${t('rules.break2End')}</span><input type="time" class="input" data-rule-field="break2End" value="${escapeHtml(w.break2End)}" ${w.break2Enabled ? '' : 'disabled'}></label>
            </div>
            <div class="setting-row ${w.break2Enabled ? '' : 'hidden'}" data-break2-ot-row>
              <div class="setting-row-text"><div class="setting-label">${t('rules.break2AfterOvertime')}</div><div class="setting-desc">${t('rules.break2AfterOvertimeHint')}</div></div>
              <button type="button" class="switch ${w.break2AfterOvertime ? 'on' : ''}" role="switch" aria-checked="${w.break2AfterOvertime}" data-toggle="break2ot" aria-label="${t('rules.break2AfterOvertime')}"><i></i></button>
            </div>

            <div class="form-grid two">
              <label class="field"><span class="field-label">${t('rules.standard')}</span><input type="number" class="input" data-rule-field="standardHours" min="0.5" max="24" step="0.5" value="${defaultH}"></label>
              <label class="field"><span class="field-label">${t('rules.overtimeThreshold')}</span>
                <div class="input-affix"><input type="number" class="input" data-rule-field="overtimeThreshold" min="0" max="240" step="5" value="${Number(w.overtimeThreshold ?? 30)}"><span>${t('common.minutes')}</span></div>
              </label>
            </div>
            <p class="field-hint">${t('rules.standardHint')} ${escapeHtml(t('rules.overtimeThresholdHint', { n: Number(w.overtimeThreshold ?? 30) }))}</p>

            <div class="setting-row column" data-ot-policy>
              <div class="setting-row-text"><div class="setting-label">${t('rules.otPolicy')}</div><div class="setting-desc">${t('rules.otPolicyHint')}</div></div>
              <div class="ot-policy">
                ${[['workday', 'workdayOtCounted', 'workdayOtRate'], ['rest', 'restOtCounted', 'restOtRate'], ['holiday', 'holidayOtCounted', 'holidayOtRate']].map(([tier, ck, rk]) => `
                  <div class="ot-policy-row">
                    <span class="ot-policy-label">${t(`rules.otTier.${tier}`)}</span>
                    <button type="button" class="switch ${w[ck] ? 'on' : ''}" role="switch" aria-checked="${Boolean(w[ck])}" data-ot-counted="${tier}" aria-label="${t('rules.otCounted')}"><i></i></button>
                    <div class="seg ot-rate-seg" data-ot-rate="${tier}">
                      ${[0, 1, 1.5, 2, 3].map((r) => `<button type="button" class="seg-btn ${Number(w[rk]) === r ? 'active' : ''}" data-ot-rate-val="${r}">${r === 0 ? t('rules.otRateUnpaid') : t('rules.otRateN', { n: r })}</button>`).join('')}
                    </div>
                  </div>`).join('')}
              </div>
            </div>

            <div class="setting-row column">
              <div class="setting-row-text"><div class="setting-label">${t('rules.workdays')}</div><div class="setting-desc">${t('rules.workdaysHint')}</div></div>
              <div class="day-toggles" data-workdays>
                ${[1, 2, 3, 4, 5, 6, 7].map((iso) => `<button type="button" class="day-toggle ${(w.workdays || []).includes(iso) ? 'active' : ''}" data-workday="${iso}" aria-pressed="${(w.workdays || []).includes(iso)}">${escapeHtml(weekdayName(iso, true))}</button>`).join('')}
              </div>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('rules.paydayTitle')}</h2><p class="sc-sub">${t('rules.paydayHint')}</p></div>
          </div>
          <div class="sc-body">
            <div class="form-grid two">
              <label class="field"><span class="field-label">${t('rules.paydayDay')}</span><input type="number" class="input" data-payday-field="day" min="1" max="31" step="1" value="${Number(sc.payday?.day) || 15}"></label>
              <label class="field"><span class="field-label">${t('rules.paydayAdjust')}</span>
                <select class="input select" data-payday-field="adjust">
                  <option value="previous" ${sc.payday?.adjust !== 'none' ? 'selected' : ''}>${t('rules.paydayPrevious')}</option>
                  <option value="none" ${sc.payday?.adjust === 'none' ? 'selected' : ''}>${t('rules.paydayNone')}</option>
                </select>
              </label>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('rules.periodsTitle')}</h2><p class="sc-sub">${t('rules.periodsSub')}</p></div>
            <button type="button" class="btn btn-soft btn-sm" data-period-add>${icon('plus', 15)} ${t('rules.periodAdd')}</button>
          </div>
          <div class="sc-body">
            ${periodRows.length ? `<div class="period-list">${periodRows.map((p) => {
              const st = periodStatus(p);
              return `<div class="period-row">
                <span class="period-ic">${icon('calendar', 18)}</span>
                <div class="period-info">
                  <div class="period-name">${escapeHtml(periodDisplayName(p))} <span class="chip chip-xs ${st === 'active' ? 'chip-green' : st === 'upcoming' ? 'chip-blue' : 'chip-gray'}">${t(`rules.period${st === 'active' ? 'Active' : st === 'upcoming' ? 'Upcoming' : 'Ended'}`)}</span></div>
                  <div class="period-range">${escapeHtml(t('rules.periodRange', { start: fmtDate(p.start, 'medium'), end: fmtDate(p.end, 'medium') }))} · ${escapeHtml(t('rules.periodDailyValue', { d: fmtDuration(p.dailyMinutes) }))}</div>
                </div>
                <button type="button" class="icon-btn icon-btn-sm" data-period-edit="${escapeHtml(p.id)}" aria-label="${t('common.edit')}">${icon('edit', 15)}</button>
                <button type="button" class="icon-btn icon-btn-sm" data-period-del="${escapeHtml(p.id)}" aria-label="${t('common.delete')}">${icon('trash', 15)}</button>
              </div>`;
            }).join('')}</div>` : `<div class="mini-empty">${icon('calendar', 20)}<span>${escapeHtml(t('rules.periodsEmpty', { d: fmtDuration(w.standardMinutes) }))}</span></div>`}
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('rules.holidayTitle')}</h2><p class="sc-sub">${t('rules.holidaySub')}</p></div>
            <div class="sc-head-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-holiday-restore>${icon('refresh', 15)} ${t('rules.holidayRestore')}</button>
              <button type="button" class="btn btn-soft btn-sm" data-holiday-add>${icon('plus', 15)} ${t('rules.holidayAdd')}</button>
            </div>
          </div>
          <div class="sc-body">
            <div class="year-chips">
              ${years.map((y) => `<button type="button" class="year-chip ${y === hy ? 'active' : ''}" data-holiday-year="${y}">${y}</button>`).join('')}
            </div>
            ${yearEntries.length ? `<div class="holiday-manage-list">
              ${yearEntries.map((h) => `
                <div class="holiday-manage-row ${h.type === 'off' ? 'off' : 'work'}">
                  <div class="hm-date"><span class="hm-m">${fmtDate(h.date, 'monthShort')}</span><span class="hm-d">${Number(h.date.slice(8, 10))}</span></div>
                  <div class="hm-info">
                    <div class="hm-name">${escapeHtml(holidayName(h.name))}</div>
                    <div class="hm-sub">${escapeHtml(weekdayShort(h.date))} · ${h.type === 'off' ? t('rules.holidayOff') : t('rules.holidayWork')}${h.builtin ? '' : ` · ${t('rules.holidayCustom')}`}</div>
                  </div>
                  <span class="chip chip-xs ${h.type === 'off' ? 'chip-red' : 'chip-blue'}">${h.type === 'off' ? t('rules.holidayOff') : t('rules.holidayWork')}</span>
                  <span class="chip chip-xs chip-gray">${h.builtin ? t('rules.holidayBuiltin') : t('rules.holidayCustom')}</span>
                  <button type="button" class="icon-btn icon-btn-sm" data-holiday-del="${escapeHtml(h.date)}" aria-label="${t('common.delete')}">${icon('trash', 15)}</button>
                </div>`).join('')}
            </div>` : `<div class="mini-empty">${icon('flag', 20)}<span>${t('rules.holidayEmpty')}</span></div>`}
            <p class="field-hint source-note">${icon('info', 14)} ${t('rules.holidaySource')}${sources.length ? ` <a href="${escapeHtml(sources[0])}" target="_blank" rel="noopener noreferrer">${t('common.learnMore')} ${icon('arrowUpRight', 12)}</a>` : ''}</p>
          </div>
        </section>

        <div class="settings-foot-row">
          <button type="button" class="btn btn-ghost btn-sm" data-act="reset-rules">${icon('rotate', 15)} ${t('rules.reset')}</button>
        </div>
      </div>`;
  }

  async function applyWorkSettings() {
    const c = ctx.container;
    const val = (f) => c.querySelector(`[data-rule-field="${f}"]`)?.value || '';
    const start = val('start');
    const end = val('end');
    const flex = val('flexEnd');
    const sm = timeToMinutes(start);
    const em = timeToMinutes(end);
    const fm = timeToMinutes(flex);
    const fail = (msg) => { toast(msg, 'error'); ctx.refresh({ keepScroll: true }); };
    if (sm === null || em === null || fm === null || sm >= em || fm < sm || fm > em) { fail(t('rules.invalidHours')); return; }
    const stdH = Number(val('standardHours'));
    if (!Number.isFinite(stdH) || stdH < 0.5 || stdH > 24) { fail(t('rules.invalidStandard')); return; }
    const threshold = Number(val('overtimeThreshold'));
    if (!Number.isFinite(threshold) || !Number.isInteger(threshold) || threshold < 0 || threshold > 240) { fail(t('rules.invalidThreshold')); return; }
    const breakOn = c.querySelector('[data-toggle="break"]')?.classList.contains('on');
    const bs = val('breakStart');
    const be = val('breakEnd');
    const bsm = timeToMinutes(bs);
    const bem = timeToMinutes(be);
    if (breakOn && (bsm === null || bem === null || bem <= bsm)) { fail(t('rules.invalidBreak')); return; }
    const break2On = c.querySelector('[data-toggle="break2"]')?.classList.contains('on');
    const b2s = val('break2Start');
    const b2e = val('break2End');
    const b2sm = timeToMinutes(b2s);
    const b2em = timeToMinutes(b2e);
    if (break2On && (b2sm === null || b2em === null || b2em <= b2sm)) { fail(t('rules.invalidBreak2')); return; }
    const break2Ot = c.querySelector('[data-toggle="break2ot"]')?.classList.contains('on');
    const days = Array.from(c.querySelectorAll('[data-workday].active')).map((b) => Number(b.dataset.workday)).sort((a, b) => a - b);
    if (!days.length) { fail(t('rules.invalidWorkdays')); return; }
    const otTier = (tier) => ({
      counted: Boolean(c.querySelector(`[data-ot-counted="${tier}"]`)?.classList.contains('on')),
      rate: Number(c.querySelector(`[data-ot-rate="${tier}"] .seg-btn.active`)?.dataset.otRateVal ?? 0),
    });
    const otW = otTier('workday');
    const otR = otTier('rest');
    const otH = otTier('holiday');
    const next = clone(ctx.settings);
    next.work = {
      ...next.work, start, end, flexEnd: flex, breakEnabled: Boolean(breakOn), breakStart: bs || next.work.breakStart, breakEnd: be || next.work.breakEnd,
      break2Enabled: Boolean(break2On), break2Start: b2s || next.work.break2Start, break2End: b2e || next.work.break2End, break2AfterOvertime: Boolean(break2Ot),
      standardMinutes: Math.round(stdH * 60), overtimeThreshold: Math.round(threshold), workdays: days,
      workdayOtCounted: otW.counted, workdayOtRate: otW.rate,
      restOtCounted: otR.counted, restOtRate: otR.rate,
      holidayOtCounted: otH.counted, holidayOtRate: otH.rate,
    };
    await ctx.saveSettings(next, { shell: false });
    flashSaved(t('rules.saved'));
  }

  async function applyPayday() {
    const c = ctx.container;
    const day = Number(c.querySelector('[data-payday-field="day"]')?.value);
    const adjust = c.querySelector('[data-payday-field="adjust"]')?.value === 'none' ? 'none' : 'previous';
    if (!Number.isFinite(day) || !Number.isInteger(day) || day < 1 || day > 31) {
      toast(t('rules.invalidPayday'), 'error'); ctx.refresh({ keepScroll: true }); return;
    }
    const next = clone(ctx.settings);
    next.payday = { day, adjust };
    await ctx.saveSettings(next, { shell: false });
    flashSaved(t('rules.saved'));
  }

  function openPeriodEditor(period) {
    const isEdit = Boolean(period);
    const body = `
      <div class="form-stack">
        <label class="field"><span class="field-label">${t('rules.periodName')}</span><input type="text" class="input" data-pf="name" maxlength="30" placeholder="${escapeHtml(t('rules.periodNamePh'))}" value="${escapeHtml(periodDisplayName(period))}" autofocus></label>
        <div class="form-grid two">
          <label class="field"><span class="field-label">${t('rules.periodStart')}</span><input type="date" class="input" data-pf="start" value="${escapeHtml(period?.start || today)}"></label>
          <label class="field"><span class="field-label">${t('rules.periodEnd')}</span><input type="date" class="input" data-pf="end" value="${escapeHtml(period?.end || today)}"></label>
        </div>
        <label class="field"><span class="field-label">${t('rules.periodDaily')}</span><input type="number" class="input" data-pf="daily" min="0.5" max="24" step="0.5" value="${period ? fmtHours(period.dailyMinutes) : '7.5'}"></label>
      </div>`;
    const ctrl = openModal({
      title: isEdit ? t('rules.periodEdit') : t('rules.periodAdd'), size: 'sm', icon: 'calendar', body,
      footer: `<button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button><button type="button" class="btn btn-primary" data-pf-save>${t('common.save')}</button>`,
    });
    ctrl.footer.querySelector('[data-pf-save]').addEventListener('click', async () => {
      const m = ctrl.modal;
      const name = (m.querySelector('[data-pf="name"]').value || '').trim();
      const start = m.querySelector('[data-pf="start"]').value;
      const end = m.querySelector('[data-pf="end"]').value;
      const hours = Number(m.querySelector('[data-pf="daily"]').value);
      if (!name || !isValidDateStr(start) || !isValidDateStr(end) || end < start || !Number.isFinite(hours) || hours <= 0 || hours > 24) {
        toast(t('rules.periodInvalid'), 'error'); return;
      }
      const overlap = (ctx.settings.periods || []).some((p) => p.id !== period?.id && !(end < p.start || start > p.end));
      if (overlap) { toast(t('rules.periodOverlap'), 'error'); return; }
      const next = clone(ctx.settings);
      next.periods = next.periods || [];
      const item = { id: period?.id || `period-${uidSafe()}`, name, start, end, dailyMinutes: Math.round(hours * 60) };
      if (isEdit) next.periods = next.periods.map((p) => p.id === period.id ? item : p); else next.periods.push(item);
      await ctx.saveSettings(next, { shell: false });
      ctrl.close();
      ctx.refresh({ keepScroll: true });
      toast(t('common.saved'), 'success');
    });
  }

  function openHolidayEditor() {
    let type = 'off';
    const curYear = Number(ui.settings.holidayYear) || now.getFullYear();
    const body = `
      <div class="form-stack">
        <label class="field"><span class="field-label">${t('rules.holidayDate')}</span><input type="date" class="input" data-hf="date" value="${curYear}-01-01" autofocus></label>
        <label class="field"><span class="field-label">${t('rules.holidayName')}</span><input type="text" class="input" data-hf="name" maxlength="30" placeholder="${escapeHtml(t('rules.holidayNamePh'))}"></label>
        <div class="field"><span class="field-label">${t('editor.dayType')}</span>
          <div class="seg seg-2" role="group">
            <button type="button" class="seg-btn active" data-h-type="off">${t('rules.holidayOff')}</button>
            <button type="button" class="seg-btn" data-h-type="work">${t('rules.holidayWork')}</button>
          </div>
        </div>
        <p class="field-hint" data-hf-hint></p>
      </div>`;
    const ctrl = openModal({
      title: t('rules.holidayAdd'), size: 'sm', icon: 'flag', body,
      footer: `<button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button><button type="button" class="btn btn-primary" data-hf-save>${t('common.save')}</button>`,
    });
    const m = ctrl.modal;
    const hint = m.querySelector('[data-hf-hint]');
    const dateInput = m.querySelector('[data-hf="date"]');
    function updateHint() {
      const d = dateInput.value;
      const exists = (ctx.settings.holidays || []).find((h) => h.date === d);
      hint.textContent = exists ? t('rules.holidayDuplicate') : '';
    }
    dateInput.addEventListener('change', updateHint);
    m.addEventListener('click', (e) => {
      const tb = e.target.closest('[data-h-type]');
      if (!tb) return;
      type = tb.dataset.hType;
      m.querySelectorAll('[data-h-type]').forEach((b) => b.classList.toggle('active', b === tb));
    });
    ctrl.footer.querySelector('[data-hf-save]').addEventListener('click', async () => {
      const date = dateInput.value;
      const name = (m.querySelector('[data-hf="name"]').value || '').trim();
      if (!isValidDateStr(date) || !name) { toast(t('rules.holidayInvalid'), 'error'); return; }
      const next = clone(ctx.settings);
      const entry = { date, name, type, builtin: false };
      next.holidays = [...(next.holidays || []).filter((h) => h.date !== date), entry].sort((a, b) => a.date.localeCompare(b.date));
      ui.settings.holidayYear = Number(date.slice(0, 4));
      await ctx.saveSettings(next, { shell: false });
      ctrl.close();
      ctx.refresh({ keepScroll: true });
      toast(t('common.saved'), 'success');
    });
  }

  async function handleRulesClick(btn, e) {
    const c = ctx.container;
    if (btn.hasAttribute('data-rules-calc')) { ctx.openCalcSheet(); return; }
    if (btn.dataset.toggle === 'decimalHours') {
      const on = !btn.classList.contains('on');
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
      const next = clone(ctx.settings);
      next.decimalHours = on;
      await ctx.saveSettings(next, { shell: false });
      toast(t('rules.saved'), 'success');
      await ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.decimalPrecision) {
      const p = Number(btn.dataset.decimalPrecision);
      if (![1, 2, 3].includes(p)) return;
      const next = clone(ctx.settings);
      next.decimalPrecision = p;
      await ctx.saveSettings(next, { shell: false });
      toast(t('rules.saved'), 'success');
      await ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-scene-open')) { openSceneTemplatePicker(); return; }
    if (btn.dataset.workday) {
      const on = !btn.classList.contains('active');
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
      await applyWorkSettings();
      return;
    }
    if (btn.dataset.toggle === 'break') {
      const on = !btn.classList.contains('on');
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
      c.querySelectorAll('[data-rule-field="breakStart"], [data-rule-field="breakEnd"]').forEach((inp) => { inp.disabled = !on; });
      c.querySelector('.break-grid')?.classList.toggle('dimmed', !on);
      await applyWorkSettings();
      return;
    }
    if (btn.dataset.toggle === 'break2') {
      const on = !btn.classList.contains('on');
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
      c.querySelectorAll('[data-rule-field="break2Start"], [data-rule-field="break2End"]').forEach((inp) => { inp.disabled = !on; });
      c.querySelector('.break2-grid')?.classList.toggle('dimmed', !on);
      c.querySelector('[data-break2-ot-row]')?.classList.toggle('hidden', !on);
      await applyWorkSettings();
      return;
    }
    if (btn.dataset.toggle === 'break2ot') {
      btn.classList.toggle('on');
      btn.setAttribute('aria-checked', String(btn.classList.contains('on')));
      await applyWorkSettings();
      return;
    }
    if (btn.dataset.otCounted) {
      btn.classList.toggle('on');
      btn.setAttribute('aria-checked', String(btn.classList.contains('on')));
      await applyWorkSettings();
      return;
    }
    if (btn.hasAttribute('data-ot-rate-val')) {
      const seg = btn.closest('[data-ot-rate]');
      if (!seg) return;
      seg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      await applyWorkSettings();
      return;
    }
    if (btn.hasAttribute('data-period-add')) { openPeriodEditor(null); return; }
    if (btn.dataset.periodEdit) {
      const p = (s.periods || []).find((x) => x.id === btn.dataset.periodEdit);
      if (p) openPeriodEditor(p);
      return;
    }
    if (btn.dataset.periodDel) {
      const p = (s.periods || []).find((x) => x.id === btn.dataset.periodDel);
      if (!p) return;
      confirmDialog({
        title: t('common.delete'), message: escapeHtml(t('rules.periodDeleteConfirm', { name: p.name })), confirmText: t('common.delete'), danger: true, iconName: 'trash',
        onConfirm: async () => {
          const next = clone(ctx.settings);
          next.periods = (next.periods || []).filter((x) => x.id !== p.id);
          await ctx.saveSettings(next, { shell: false });
          ctx.refresh({ keepScroll: true });
          toast(t('common.saved'), 'success');
        },
      });
      return;
    }
    if (btn.dataset.holidayYear) {
      ui.settings.holidayYear = Number(btn.dataset.holidayYear);
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-holiday-add')) { openHolidayEditor(); return; }
    if (btn.hasAttribute('data-holiday-restore')) {
      const hy = Number(ui.settings.holidayYear);
      confirmDialog({
        title: t('rules.holidayRestore'), message: escapeHtml(t('rules.holidayRestoreConfirm', { year: hy })), confirmText: t('rules.holidayRestore'), danger: false, iconName: 'refresh',
        onConfirm: async () => {
          const next = clone(ctx.settings);
          const others = (next.holidays || []).filter((h) => Number(h.date.slice(0, 4)) !== hy);
          const builtin = BUILTIN_HOLIDAYS.filter((h) => h.year === hy).map((h) => ({ ...h }));
          next.holidays = [...others, ...builtin].sort((a, b) => a.date.localeCompare(b.date));
          await ctx.saveSettings(next, { shell: false });
          ctx.refresh({ keepScroll: true });
          toast(t('common.saved'), 'success');
        },
      });
      return;
    }
    if (btn.dataset.holidayDel) {
      const date = btn.dataset.holidayDel;
      const entry = (s.holidays || []).find((h) => h.date === date);
      if (!entry) return;
      confirmDialog({
        title: t('common.delete'), message: escapeHtml(t('rules.holidayDeleteConfirm', { date: fmtDate(date, 'long'), name: holidayName(entry.name) })), confirmText: t('common.delete'), danger: true, iconName: 'trash',
        onConfirm: async () => {
          const next = clone(ctx.settings);
          next.holidays = (next.holidays || []).filter((h) => h.date !== date);
          await ctx.saveSettings(next, { shell: false });
          ctx.refresh({ keepScroll: true });
          toast(t('common.saved'), 'success');
        },
      });
      return;
    }
    if (btn.dataset.act === 'reset-rules') {
      confirmDialog({
        title: t('rules.reset'), message: t('rules.resetConfirm'), confirmText: t('rules.reset'), danger: false, iconName: 'rotate',
        onConfirm: async () => {
          const defaults = clone(ctx.defaultWorkSettings);
          const next = clone(ctx.settings);
          next.work = defaults.work;
          next.payday = defaults.payday;
          next.periods = [];
          await ctx.saveSettings(next, { shell: false });
          ctx.refresh({ keepScroll: true });
          toast(t('rules.resetDone'), 'success');
        },
      });
    }
  }

  async function handleRulesChange(el) {
    if (el.matches('[data-rule-field]')) { await applyWorkSettings(); return; }
    if (el.matches('[data-payday-field]')) await applyPayday();
  }

  /* ======================================================================== */
  /*                              外观与品牌 TAB                               */
  /* ======================================================================== */
  function appearanceTabHtml(c, sc) {
    const themes = [
      { key: 'light', label: 'theme.light' },
      { key: 'dark', label: 'theme.dark' },
    ];
    return `
      <div class="settings-stack">
        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('appearance.language')}</h2><p class="sc-sub">${t('appearance.languageSub')}</p></div></div>
          <div class="sc-body">
            <div class="lang-row">
              <div class="seg seg-2 lang-seg">
                <button type="button" class="seg-btn ${sc.locale === 'zh' ? 'active' : ''}" data-lang-choice="zh">${t('lang.zh')}</button>
                <button type="button" class="seg-btn ${sc.locale !== 'zh' ? 'active' : ''}" data-lang-choice="en">${t('lang.en')}</button>
              </div>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('appearance.theme')}</h2><p class="sc-sub">${t('appearance.themeSub')}</p></div></div>
          <div class="sc-body">
            <div class="theme-cards theme-cards-2">
              ${themes.map((th) => `<button type="button" class="theme-card ${sc.theme === th.key ? 'active' : ''}" data-theme-choice="${th.key}">
                <span class="theme-preview tp-${th.key}">
                  <span class="tp-side"></span><span class="tp-main"><i class="tp-line w60"></i><i class="tp-block"></i><i class="tp-line w40"></i><i class="tp-line w80"></i></span>
                </span>
                <span class="theme-name">${icon(sc.theme === th.key ? 'checkCircle' : th.key === 'dark' ? 'moon' : 'sun', 16)} ${t(th.label)}</span>
              </button>`).join('')}
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('appearance.accent')}</h2><p class="sc-sub">${t('appearance.accentSub')}</p></div></div>
          <div class="sc-body">
            <div class="accent-grid" role="radiogroup" aria-label="${escapeHtml(t('appearance.accent'))}">
              ${ACCENT_SCHEMES.map((a) => {
                const active = (sc.accentScheme || 'jade') === a.id;
                return `<button type="button" class="accent-option ${active ? 'active' : ''}" data-accent-choice="${a.id}" role="radio" aria-checked="${active ? 'true' : 'false'}">
                  <span class="accent-dot ad-${a.id}">${active ? icon('check', 14) : ''}</span>
                  <span class="accent-option-name">${escapeHtml(t(`accent.${a.id}.name`))}</span>
                  <span class="accent-option-desc">${escapeHtml(t(`accent.${a.id}.desc`))}</span>
                </button>`;
              }).join('')}
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('appearance.sidebarStyle')}</h2><p class="sc-sub">${t('appearance.sidebarStyleSub')}</p></div></div>
          <div class="sc-body">
            <div class="theme-cards" role="radiogroup" aria-label="${escapeHtml(t('appearance.sidebarStyle'))}">
              ${SIDEBAR_STYLES.map((st) => {
                const active = (sc.sidebarStyle || 'classic') === st.id;
                return `<button type="button" class="theme-card ${active ? 'active' : ''}" data-sidebar-style-choice="${st.id}" role="radio" aria-checked="${active ? 'true' : 'false'}">
                  <span class="sidebar-preview sp-${st.id}">
                    <span class="sp-side">
                      <i class="sp-logo"></i>
                      <i class="sp-line w70"></i>
                      <i class="sp-line w55"></i>
                      <i class="sp-line w60"></i>
                      <i class="sp-line w45"></i>
                    </span>
                    <span class="sp-main"><i class="sp-line w60"></i><i class="sp-block"></i><i class="sp-line w80"></i></span>
                  </span>
                  <span class="theme-name">${icon(active ? 'checkCircle' : 'list', 16)} ${escapeHtml(t(`sidebarStyle.${st.id}.name`))}</span>
                  <span class="theme-desc">${escapeHtml(t(`sidebarStyle.${st.id}.desc`))}</span>
                </button>`;
              }).join('')}
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('appearance.logo')}</h2><p class="sc-sub">${t('appearance.logoSub')}</p></div></div>
          <div class="sc-body">
            <p class="brand-preview-hint">${icon('info', 13)} ${escapeHtml(t('appearance.previewHint'))}</p>
            <div class="brand-preview">
              <div class="brand-preview-left">
                ${brandMark(76, { logo: sc.logo, logoPreset: sc.logoPreset, rounded: 21 })}
                <div class="brand-preview-text">
                  <div class="brand-preview-name">${t('app.name')}</div>
                  <div class="brand-preview-tag">${t('appearance.previewText')}</div>
                </div>
              </div>
              <div class="brand-preview-actions">
                ${sc.logo ? `<span class="chip chip-blue">${icon('check', 13)} ${t('appearance.logoCustom')}</span>` : ''}
                <button type="button" class="btn btn-soft btn-sm" data-logo-upload>${icon('upload', 15)} ${t('appearance.logoUpload')}</button>
                ${sc.logo || sc.logoPreset !== 'classic' ? `<button type="button" class="btn btn-ghost btn-sm" data-logo-reset>${icon('rotate', 15)} ${t('appearance.logoReset')}</button>` : ''}
              </div>
            </div>
            <div class="logo-picker">
              <div class="logo-picker-head">
                <div class="logo-picker-title">${t('appearance.logoPresets')}</div>
                <div class="logo-picker-sub">${t('appearance.logoPresetsSub')}</div>
              </div>
              <div class="logo-gallery" role="radiogroup" aria-label="${escapeHtml(t('appearance.logoPresets'))}">
                ${LOGO_PRESETS.map((p) => {
                  const active = !sc.logo && (sc.logoPreset || 'classic') === p.id;
                  return `<button type="button" class="logo-option ${active ? 'active' : ''}" data-logo-preset="${p.id}" role="radio" aria-checked="${active ? 'true' : 'false'}">
                    ${brandMark(52, { logoPreset: p.id, rounded: 15 })}
                    <span class="logo-option-name">${escapeHtml(t(p.nameKey))}</span>
                    ${p.id === 'classic' ? `<span class="logo-option-tag">${escapeHtml(t('appearance.logoDefault'))}</span>` : ''}
                  </button>`;
                }).join('')}
              </div>
            </div>
            <div class="brand-swatches">
              <span class="swatch swatch-brand"></span><span class="swatch swatch-bg"></span><span class="swatch swatch-card"></span><span class="swatch swatch-accent"></span><span class="swatch swatch-amber"></span><span class="swatch swatch-blue"></span>
              <span class="swatch-label">${t('appearance.swatches')}</span>
            </div>
          </div>
        </section>
      </div>`;
  }

  async function handleAppearanceClick(btn) {
    if (btn.dataset.accentChoice) {
      const next = clone(ctx.settings);
      next.accentScheme = btn.dataset.accentChoice;
      await ctx.saveSettings(next, { shell: true });
      toast(t('appearance.accentUpdated'), 'success');
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.sidebarStyleChoice) {
      const next = clone(ctx.settings);
      next.sidebarStyle = btn.dataset.sidebarStyleChoice;
      await ctx.saveSettings(next, { shell: true });
      toast(t('appearance.sidebarUpdated'), 'success');
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.logoPreset) {
      const next = clone(ctx.settings);
      next.logo = null;
      next.logoPreset = btn.dataset.logoPreset;
      await ctx.saveSettings(next, { shell: true });
      toast(t('appearance.logoUpdated'), 'success');
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.themeChoice) {
      const next = clone(ctx.settings);
      next.theme = btn.dataset.themeChoice;
      await ctx.saveSettings(next, { shell: true });
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.langChoice) {
      const next = clone(ctx.settings);
      next.locale = btn.dataset.langChoice;
      await ctx.saveSettings(next, { shell: true });
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-logo-upload')) {
      const files = await pickFile({ accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif', multiple: false });
      if (!files.length) return;
      try {
        const dataUrl = await processLogoFile(files[0]);
        const next = clone(ctx.settings);
        next.logo = dataUrl;
        await ctx.saveSettings(next, { shell: true });
        toast(t('appearance.logoUpdated'), 'success');
        ctx.refresh({ keepScroll: true });
      } catch {
        toast(t('appearance.logoInvalid'), 'error');
      }
      return;
    }
    if (btn.hasAttribute('data-logo-reset')) {
      const next = clone(ctx.settings);
      next.logo = null;
      next.logoPreset = 'classic';
      await ctx.saveSettings(next, { shell: true });
      toast(t('appearance.logoResetDone'), 'success');
      ctx.refresh({ keepScroll: true });
    }
  }

  /* ======================================================================== */
  /*                               快捷链接 TAB                                */
  /* ======================================================================== */
  function linksTabHtml(c, sc) {
    const links = sc.quickLinks || [];
    return `
      <div class="settings-stack">
        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('links.title')}</h2><p class="sc-sub">${t('links.sub')}</p></div>
            <button type="button" class="btn btn-soft btn-sm" data-link-add>${icon('plus', 15)} ${t('links.add')}</button>
          </div>
          <div class="sc-body">
            ${links.length ? `<p class="link-drag-hint">${icon('grip', 13)} ${escapeHtml(t('links.dragHint'))}</p>
            <div class="link-list">${links.map((l, i) => {
              const display = quickLinkDisplayName(l, ctx.locale);
              const color = quickLinkColor(l, i, ctx.locale);
              return `<div class="link-row" data-link-id="${escapeHtml(l.id)}">
                <span class="link-grip" data-link-grip role="button" aria-label="${escapeHtml(t('links.dragHandle'))}" title="${escapeHtml(t('links.dragHandle'))}">${icon('grip', 15)}</span>
                <span class="link-mono" style="background:${color}">${escapeHtml((display || '?').trim().charAt(0).toUpperCase())}</span>
                <div class="link-info">
                  <div class="link-name">${escapeHtml(display)}</div>
                  <div class="link-url">${escapeHtml(l.url)}</div>
                </div>
                <a class="icon-btn icon-btn-sm" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" aria-label="${t('common.viewAll')}">${icon('external', 15)}</a>
                <button type="button" class="icon-btn icon-btn-sm" data-link-edit="${escapeHtml(l.id)}" aria-label="${t('common.edit')}">${icon('edit', 15)}</button>
                <button type="button" class="icon-btn icon-btn-sm" data-link-del="${escapeHtml(l.id)}" aria-label="${t('common.delete')}">${icon('trash', 15)}</button>
              </div>`;
            }).join('')}</div>` : `<div class="mini-empty">${icon('link', 20)}<span>${t('links.empty')}</span></div>`}
          </div>
        </section>
      </div>`;
  }

  function openLinkEditor(link) {
    const isEdit = Boolean(link);
    const body = `
      <div class="form-stack">
        <label class="field"><span class="field-label">${t('links.name')}</span><input type="text" class="input" data-lf="name" maxlength="24" placeholder="${escapeHtml(t('links.namePh'))}" value="${escapeHtml(link ? quickLinkDisplayName(link, ctx.locale) : '')}" autofocus></label>
        <label class="field"><span class="field-label">${t('links.url')}</span><input type="url" class="input" data-lf="url" placeholder="${escapeHtml(t('links.urlPh'))}" value="${escapeHtml(link?.url || '')}" inputmode="url"></label>
      </div>`;
    const ctrl = openModal({
      title: isEdit ? t('links.edit') : t('links.add'), size: 'sm', icon: 'link', body,
      footer: `<button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button><button type="button" class="btn btn-primary" data-lf-save>${t('common.save')}</button>`,
    });
    ctrl.footer.querySelector('[data-lf-save]').addEventListener('click', async () => {
      const m = ctrl.modal;
      const name = (m.querySelector('[data-lf="name"]').value || '').trim();
      let url = (m.querySelector('[data-lf="url"]').value || '').trim();
      if (!name || !url) { toast(t('links.invalid'), 'error'); return; }
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      let ok = false;
      try { const u = new URL(url); ok = ['http:', 'https:'].includes(u.protocol) && Boolean(u.hostname); } catch { ok = false; }
      if (!ok) { toast(t('links.invalid'), 'error'); return; }
      const next = clone(ctx.settings);
      next.quickLinks = next.quickLinks || [];
      if (isEdit) {
        /* 双语链接（内置项）只改当前语言的那一栏，避免中文界面覆盖英文名 / 英文界面覆盖中文名 */
        next.quickLinks = next.quickLinks.map((l) => {
          if (l.id !== link.id) return l;
          const patch = ctx.locale === 'en' && l.nameEn ? { nameEn: name } : { name };
          return { ...l, ...patch, url };
        });
      } else {
        next.quickLinks.push({ id: `link-${uidSafe()}`, name, url });
      }
      await ctx.saveSettings(next, { shell: false });
      ctrl.close();
      ctx.refresh({ keepScroll: true });
      toast(t('links.saved'), 'success');
    });
  }

  async function handleLinksClick(btn) {
    if (btn.hasAttribute('data-link-add')) { openLinkEditor(null); return; }
    if (btn.dataset.linkEdit) {
      const l = (s.quickLinks || []).find((x) => x.id === btn.dataset.linkEdit);
      if (l) openLinkEditor(l);
      return;
    }
    if (btn.dataset.linkDel) {
      const l = (s.quickLinks || []).find((x) => x.id === btn.dataset.linkDel);
      if (!l) return;
      confirmDialog({
        title: t('common.delete'), message: escapeHtml(t('links.deleteConfirm', { name: quickLinkDisplayName(l, ctx.locale) })), confirmText: t('common.delete'), danger: true, iconName: 'trash',
        onConfirm: async () => {
          const next = clone(ctx.settings);
          next.quickLinks = (next.quickLinks || []).filter((x) => x.id !== l.id);
          await ctx.saveSettings(next, { shell: false });
          ctx.refresh({ keepScroll: true });
          toast(t('links.saved'), 'success');
        },
      });
    }
  }

  /* ======================================================================== */
  /*                              数据与备份 TAB                               */
  /* ======================================================================== */
  function dataTabHtml(c, sc, n, td) {
    const year = n.getFullYear();
    const demoVars = demoRangeVars(demoRange(n));
    const recCount = ctx.records.length;
    const yearCount = ctx.records.filter((r) => r.date.startsWith(`${year}-`)).length;
    return `
      <div class="settings-stack">
        <section class="card settings-card">
          <div class="sc-head">
            <div><h2 class="sc-title">${t('data.backupTitle')}</h2><p class="sc-sub">${t('data.backupSub')}</p></div>
          </div>
          <div class="sc-body">
            <div class="data-line">
              <span class="data-note">${icon('shield', 15)} ${escapeHtml(sc.lastBackupAt ? t('data.lastBackup', { time: fmtDateTime(sc.lastBackupAt) }) : t('data.neverBackup'))}</span>
            </div>
            <div class="data-actions">
              <button type="button" class="btn btn-primary" data-data-act="export-json">${icon('download', 16)} ${t('data.exportJson')}</button>
              <button type="button" class="btn btn-soft" data-data-act="import-json">${icon('import', 16)} ${t('data.importJson')}</button>
            </div>
          </div>
        </section>

        <section class="card settings-card" data-snapshots-card>
          <div class="sc-head">
            <div><h2 class="sc-title">${t('data.snapshotsTitle')}</h2><p class="sc-sub">${t('data.snapshotsSub')}</p></div>
            <button type="button" class="btn btn-soft btn-sm" data-data-act="snapshot-now">${icon('camera', 15)} ${t('data.snapshotNow')}</button>
          </div>
          <div class="sc-body">
            <div class="snapshots-honest">${icon('info', 14)} ${escapeHtml(t('data.snapshotsHonest'))}</div>
            <div class="snapshots-list" data-snapshots-list>
              <div class="data-note">${t('common.loading')}</div>
            </div>
            <div class="setting-row">
              <div class="setting-row-text">
                <div class="setting-label">${t('data.snapshotAuto')}</div>
                <div class="setting-desc">${t('data.snapshotAutoHint')}</div>
              </div>
              <button type="button" class="switch ${sc.snapshotAuto !== false ? 'on' : ''}" role="switch" aria-checked="${sc.snapshotAuto !== false}" data-data-act="snapshot-auto" aria-label="${t('data.snapshotAuto')}"><i></i></button>
            </div>
            <div class="data-actions">
              <button type="button" class="btn btn-soft" data-data-act="folder-backup">${icon('hardDrive', 16)} ${t('data.folderBtn')}</button>
              ${sc.folderBackupDir ? `<button type="button" class="btn btn-ghost" data-data-act="folder-clear">${t('data.folderClear')}</button>` : ''}
            </div>
            <p class="field-hint">${escapeHtml(sc.folderBackupDir ? t('data.folderActive', { name: sc.folderBackupDir }) : t('data.folderHint'))}</p>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('data.importTableTitle')}</h2><p class="sc-sub">${t('data.importTableSub')}</p></div></div>
          <div class="sc-body">
            <div class="data-actions">
              <button type="button" class="btn btn-soft" data-data-act="import-table">${icon('import', 16)} ${t('data.importTableBtn')}</button>
            </div>
          </div>
        </section>

        <div class="settings-two-col">
          <section class="card settings-card">
            <div class="sc-head"><div><h2 class="sc-title">${t('data.csvTitle')}</h2><p class="sc-sub">${t('data.csvSub')}</p></div></div>
            <div class="sc-body">
              <div class="data-actions">
                <button type="button" class="btn btn-soft" data-csv="year" ${yearCount ? '' : 'disabled'}>${icon('file', 16)} ${escapeHtml(t('data.csvYear', { year }))} <span class="btn-count">${yearCount}</span></button>
                <button type="button" class="btn btn-soft" data-csv="all" ${recCount ? '' : 'disabled'}>${icon('file', 16)} ${t('data.csvAll')} <span class="btn-count">${recCount}</span></button>
              </div>
            </div>
          </section>

          <section class="card settings-card">
            <div class="sc-head"><div><h2 class="sc-title">${t('data.storage')}</h2><p class="sc-sub">${t('data.storagePersistHint')}</p></div></div>
            <div class="sc-body">
              <div class="data-note" data-storage-usage>${escapeHtml(t('data.storageSummary', { records: recCount, size: '…' }))}</div>
              <div class="data-line" data-persist-status><span class="chip chip-gray">${t('common.loading')}</span></div>
              <div class="data-actions">
                <button type="button" class="btn btn-soft btn-sm" data-data-act="persist">${icon('hardDrive', 15)} ${t('data.storagePersist')}</button>
              </div>
            </div>
          </section>
        </div>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('data.reportTitle')}</h2><p class="sc-sub">${t('data.reportSub')}</p></div></div>
          <div class="sc-body">
            <div class="data-actions">
              <button type="button" class="btn btn-soft" data-data-act="report">${icon('file', 16)} ${t('data.reportBtn')}</button>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('data.trackingStart')}</h2><p class="sc-sub">${t('data.trackingStartHint')}</p></div></div>
          <div class="sc-body">
            <div class="form-grid two">
              <label class="field"><span class="field-label">${t('data.trackingStart')}</span><input type="date" class="input" data-tracking-start value="${escapeHtml(sc.trackingStartDate || td)}" max="${td}"></label>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('data.demoTitle')}</h2><p class="sc-sub">${t('data.demoSub')}</p></div></div>
          <div class="sc-body">
            <div class="data-line"><span class="data-note" data-demo-range>${icon('calendar', 15)} ${escapeHtml(t('data.demoRangeLine', demoVars))}</span></div>
            <div class="data-actions">
              <button type="button" class="btn btn-soft" data-data-act="demo">${icon('sparkles', 16)} ${t('data.demoBtn')}</button>
            </div>
          </div>
        </section>

        <section class="card settings-card danger-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('data.clearTitle')}</h2><p class="sc-sub">${t('data.clearSub')}</p></div></div>
          <div class="sc-body">
            <div class="data-actions">
              <button type="button" class="btn btn-danger-ghost" data-clear="records">${icon('trash', 16)} ${t('data.clearRecords')}</button>
              <button type="button" class="btn btn-danger-ghost" data-clear="all">${icon('alert', 16)} ${t('data.clearAll')}</button>
            </div>
          </div>
        </section>
      </div>`;
  }

  async function refreshStorageUi() {
    const usageEl = ctx.container.querySelector('[data-storage-usage]');
    if (usageEl) {
      const est = await storageEstimate();
      usageEl.textContent = t('data.storageSummary', { records: ctx.records.length, size: fmtBytes(est.usage) });
    }
    const persistEl = ctx.container.querySelector('[data-persist-status]');
    if (persistEl && navigator.storage?.persisted) {
      try {
        const persisted = await navigator.storage.persisted();
        persistEl.innerHTML = persisted
          ? `<span class="chip chip-green">${icon('check', 13)} ${t('data.storagePersisted')}</span>`
          : `<span class="chip chip-gray">${t('data.storageUnpersisted')}</span>`;
      } catch { /* ignore */ }
    }
    await refreshSnapshotsUi();
  }

  /** D：备份中心 —— 列出本地快照 */
  async function refreshSnapshotsUi() {
    const listEl = ctx.container.querySelector('[data-snapshots-list]');
    if (!listEl) return;
    let snaps = [];
    try { snaps = await listSnapshots(); } catch { /* ignore */ }
    if (!snaps.length) {
      listEl.innerHTML = `<div class="empty-mini">${icon('database', 18)}<span>${escapeHtml(t('data.snapshotsEmpty'))}</span></div>`;
      return;
    }
    listEl.innerHTML = snaps.map((s) => `
      <div class="snapshot-row" data-snap-id="${escapeHtml(s.id)}">
        <div class="snapshot-main">
          <div class="snapshot-time">${escapeHtml(fmtDateTime(s.createdAt))}</div>
          <div class="snapshot-meta">
            <span class="chip chip-gray">${escapeHtml(t(`data.snapReason.${s.reason || 'manual'}`))}</span>
            <span>${escapeHtml(t('data.snapRecords', { n: s.recordCount ?? (s.records?.length || 0) }))}</span>
            <span>${escapeHtml(fmtBytes(s.size || 0))}</span>
          </div>
        </div>
        <div class="snapshot-actions">
          <button type="button" class="btn btn-soft btn-sm" data-data-act="snap-restore" data-snap="${escapeHtml(s.id)}">${t('data.snapRestore')}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-data-act="snap-export" data-snap="${escapeHtml(s.id)}">${t('data.snapExport')}</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-data-act="snap-delete" data-snap="${escapeHtml(s.id)}">${t('common.delete')}</button>
        </div>
      </div>`).join('');
  }

  function openImportModal(result) {
    const exported = result.exportedAt ? fmtDateTime(result.exportedAt) : '—';
    const body = `
      <div class="import-box">
        <div class="import-summary">${icon('file', 18)} <span>${escapeHtml(t('data.importSummary', { records: result.records.length, time: exported }))}</span></div>
        <div class="field">
          <span class="field-label">${t('data.importMode')}</span>
          <div class="radio-cards">
            <label class="radio-card"><input type="radio" name="imp-mode" value="merge" checked><span><b>${t('data.importMerge')}</b></span></label>
            <label class="radio-card"><input type="radio" name="imp-mode" value="replace"><span><b>${t('data.importReplace')}</b></span></label>
          </div>
        </div>
      </div>`;
    const ctrl = openModal({
      title: t('data.importTitle'), size: 'sm', icon: 'import', body,
      footer: `<button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button><button type="button" class="btn btn-primary" data-imp-confirm>${t('data.importConfirm')}</button>`,
    });
    ctrl.footer.querySelector('[data-imp-confirm]').addEventListener('click', async () => {
      const mode = ctrl.modal.querySelector('input[name="imp-mode"]:checked')?.value || 'merge';
      ctrl.close();
      await ctx.restoreFromBackup({ settings: result.settings, records: result.records, mode });
      toast(t('data.importDone', { n: result.records.length }), 'success');
    });
  }

  /** C：设置页套用场景模板（覆盖前二次确认） */
  function openSceneTemplatePicker() {
    const body = `
      <div class="scene-pick">
        <p class="field-hint">${escapeHtml(t('scene.applyHint'))}</p>
        <div class="scene-cards" data-scene-cards>
          ${SCENE_TEMPLATES.map((tpl) => `
            <button type="button" class="scene-card ${ctx.settings.sceneTemplate === tpl.id ? 'active' : ''}" data-scene-pick="${tpl.id}" aria-pressed="${ctx.settings.sceneTemplate === tpl.id}">
              <span class="scene-card-ic">${icon(tpl.icon, 18)}</span>
              <span class="scene-card-name">${escapeHtml(t(`scene.${tpl.id}.name`))}</span>
              <span class="scene-card-desc">${escapeHtml(t(`scene.${tpl.id}.desc`))}</span>
            </button>`).join('')}
        </div>
      </div>`;
    const ctrl = openModal({
      title: t('scene.title'), size: 'md', icon: 'sparkles', body,
      footer: `<button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button>`,
    });
    ctrl.modal.addEventListener('click', async (e) => {
      const card = e.target.closest('[data-scene-pick]');
      if (!card) return;
      const id = card.dataset.scenePick;
      const name = t(`scene.${id}.name`);
      ctrl.close();
      confirmDialog({
        title: t('scene.title'),
        message: t('scene.applyConfirm', { name }),
        confirmText: t('common.confirm'),
        danger: false,
        iconName: 'sparkles',
        onConfirm: async () => {
          const next = applySceneTemplate(ctx.settings, id);
          if (!next) return;
          await ctx.saveSettings(next, { shell: true });
          toast(t('scene.applied', { name }), 'success');
          ctx.refresh({ keepScroll: true });
        },
      });
    });
  }

  function openClearModal(kind) {
    const isAll = kind === 'all';
    const n = ctx.records.length;
    const body = `
      <div class="clear-box">
        <div class="clear-warn">${icon('alert', 20)} <span>${escapeHtml(isAll ? t('data.clearAllConfirm') : t('data.clearRecordsConfirm', { n }))}</span></div>
        <label class="check-row"><input type="checkbox" data-clear-ack><span>${t('data.clearAck')}</span></label>
      </div>`;
    const ctrl = openModal({
      title: isAll ? t('data.clearAll') : t('data.clearRecords'), size: 'sm', icon: 'alert', body,
      footer: `<button type="button" class="btn btn-ghost" data-modal-close>${t('common.cancel')}</button><button type="button" class="btn btn-danger" data-clear-confirm disabled>${t('data.clearBtn')}</button>`,
    });
    const okBtn = ctrl.footer.querySelector('[data-clear-confirm]');
    ctrl.modal.querySelector('[data-clear-ack]').addEventListener('change', (e) => { okBtn.disabled = !e.target.checked; });
    okBtn.addEventListener('click', async () => {
      ctrl.close();
      if (isAll) await ctx.factoryReset(); else await ctx.clearAllRecords();
      toast(t('data.cleared'), 'success');
    });
  }

  async function handleDataClick(btn) {
    const act = btn.dataset.dataAct;
    if (act === 'export-json') {
      await ctx.exportBackup();
      toast(t('dash.backupDone'), 'success');
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (act === 'import-json') {
      const files = await pickFile({ accept: '.json,application/json', multiple: false });
      if (!files.length) return;
      let text;
      try { text = await readFileAsText(files[0]); } catch { toast(t('data.importReadError'), 'error'); return; }
      let raw;
      try { raw = JSON.parse(text); } catch { toast(t('data.importInvalid'), 'error'); return; }
      const result = validateBackup(raw);
      if (!result.ok) {
        const map = { invalidJson: 'data.importInvalid', invalidFormat: 'data.importInvalid', wrongApp: 'data.importWrong', missingRecords: 'data.importMissingRecords' };
        toast(t(map[result.error] || 'data.importInvalid'), 'error');
        return;
      }
      result.exportedAt = raw.exportedAt || null;
      openImportModal(result);
      return;
    }
    if (act === 'report') {
      ctx.navigate(`#/report/${todayStr().slice(0, 7)}?from=settings`);
      return;
    }
    if (act === 'import-table') {
      openImportTableModal(ctx);
      return;
    }
    if (btn.dataset.csv) {
      const scope = btn.dataset.csv === 'all' ? 'all' : 'year';
      const count = await ctx.exportCsv(scope);
      toast(t(count ? 'data.csvDone' : 'data.csvEmpty', { n: count }), count ? 'success' : 'info');
      return;
    }
    if (act === 'persist') {
      try {
        if (navigator.storage?.persist) {
          const ok = await navigator.storage.persist();
          if (ok) toast(t('data.storagePersisted'), 'success');
        }
        refreshStorageUi();
      } catch { /* ignore */ }
      return;
    }
    if (act === 'demo') {
      const range = demoRange(ctx.now());
      const vars = demoRangeVars(range);
      confirmDialog({
        title: t('data.demoTitle'), message: escapeHtml(t('data.demoConfirmRange', vars)), confirmText: t('data.demoBtn'), danger: false, iconName: 'sparkles',
        onConfirm: async () => {
          const loaded = await ctx.loadDemo();
          toast(t('data.demoDoneRange', demoRangeVars(loaded || range)), 'success');
        },
      });
      return;
    }
    if (act === 'snapshot-now') {
      const snap = await ctx.createSnapshot('manual');
      toast(t('data.snapCreated', { n: snap?.recordCount ?? 0 }), 'success');
      await refreshSnapshotsUi();
      return;
    }
    if (act === 'snapshot-auto') {
      const next = clone(ctx.settings);
      next.snapshotAuto = !next.snapshotAuto;
      await ctx.saveSettings(next, { shell: false });
      btn.classList.toggle('on', next.snapshotAuto);
      btn.setAttribute('aria-checked', String(next.snapshotAuto));
      toast(next.snapshotAuto ? t('data.snapAutoOn') : t('data.snapAutoOff'), 'success');
      return;
    }
    if (act === 'folder-backup') {
      if (!ctx.folderBackupSupported()) {
        toast(t('data.folderUnsupported'), 'info');
        return;
      }
      const res = await ctx.pickFolderBackup();
      if (res.ok) {
        toast(t('data.folderLinked', { name: res.name }), 'success');
        ctx.refresh({ keepScroll: true });
      } else if (res.reason === 'cancelled') {
        /* 用户取消，静默 */
      } else {
        toast(t('data.folderError'), 'error');
      }
      return;
    }
    if (act === 'folder-clear') {
      await ctx.clearFolderBackup();
      toast(t('data.folderCleared'), 'success');
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (act === 'snap-restore') {
      const id = btn.dataset.snap;
      const snap = await ctx.getSnapshot(id);
      if (!snap) { toast(t('data.snapMissing'), 'error'); return; }
      confirmDialog({
        title: t('data.snapRestore'),
        message: t('data.snapRestoreConfirm', { n: snap.recordCount ?? (snap.records?.length || 0), time: fmtDateTime(snap.createdAt) }),
        confirmText: t('data.snapRestore'),
        danger: true,
        iconName: 'rotate',
        onConfirm: async () => {
          await ctx.restoreFromSnapshot(id, 'replace');
          toast(t('data.snapRestored'), 'success');
          ctx.refresh({ keepScroll: true });
        },
      });
      return;
    }
    if (act === 'snap-export') {
      const ok = await ctx.exportSnapshotFile(btn.dataset.snap);
      toast(ok ? t('dash.backupDone') : t('data.snapMissing'), ok ? 'success' : 'error');
      return;
    }
    if (act === 'snap-delete') {
      const id = btn.dataset.snap;
      confirmDialog({
        title: t('common.delete'),
        message: t('data.snapDeleteConfirm'),
        confirmText: t('common.delete'),
        danger: true,
        iconName: 'trash',
        onConfirm: async () => {
          await deleteSnapshot(id);
          toast(t('data.snapDeleted'), 'success');
          await refreshSnapshotsUi();
        },
      });
      return;
    }
    if (btn.dataset.clear) { openClearModal(btn.dataset.clear); }
  }

  async function handleDataChange(el) {
    if (el.matches('[data-tracking-start]')) {
      const v = el.value;
      if (!isValidDateStr(v) || v > today) { toast(t('data.importInvalid'), 'error'); ctx.refresh({ keepScroll: true }); return; }
      const next = clone(ctx.settings);
      next.trackingStartDate = v;
      await ctx.saveSettings(next, { shell: false });
      toast(t('data.trackingChanged'), 'success');
      ctx.refresh({ keepScroll: true });
    }
  }

  /* ======================================================================== */
  /*                              通知服务 TAB                                 */
  /* ======================================================================== */
  function notifyTabHtml(c, sc) {
    const svc = ctx.getServiceState();
    const perm = browserPermission();
    const url = resolveServiceUrl(sc);
    return `
      <div class="settings-stack">
        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('notify.title')}</h2><p class="sc-sub">${t('notify.sub')}</p></div></div>
          <div class="sc-body">
            ${notifyStatusRowHtml(svc, url)}
            <label class="field">
              <span class="field-label">${t('notify.url')}</span>
              <input type="url" class="input" data-svc-url value="${escapeHtml(sc.localServiceUrl || 'http://127.0.0.1:47821')}" placeholder="http://127.0.0.1:47821" inputmode="url">
            </label>
            <p class="field-hint">${t('notify.winHint')}</p>

            <div class="setting-row">
              <div class="setting-row-text"><div class="setting-label">${t('notify.browser')}</div><div class="setting-desc">${t('notify.browserDesc')}</div></div>
              <div data-notify-perm-main>${notifyPermHtml(perm)}</div>
            </div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="sc-head"><div><h2 class="sc-title">${t('notify.howTitle')}</h2></div></div>
          <div class="sc-body">
            ${inDesktopShell() ? `<p class="field-hint">${icon('info', 13)} ${t('notify.desktopBuiltin')}</p>` : ''}
            <ol class="how-list">
              <li><span class="how-num">1</span><div>${t('notify.step1')}</div></li>
              <li><span class="how-num">2</span><div>${t('notify.step2')}</div></li>
              <li><span class="how-num">3</span><div>${t('notify.step3')}</div></li>
            </ol>
            <div class="download-row">
              <a class="btn btn-soft" href="./launchers/windows/AttendanceAssistant-windows.zip" download="AttendanceAssistant-windows.zip">${icon('monitor', 16)} ${t('notify.downloadWin')}</a>
              <a class="btn btn-soft" href="./launchers/macos/AttendanceAssistant-macos.zip" download="AttendanceAssistant-macos.zip">${icon('download', 16)} ${t('notify.downloadMac')}</a>
            </div>
            <p class="field-hint">${icon('info', 13)} ${t('notify.downloadNote')} ${t('notify.security')}</p>
          </div>
        </section>
      </div>`;
  }

  function syncNotifyPerm() {
    const box = ctx.container.querySelector('[data-notify-perm-main]');
    if (box) box.innerHTML = notifyPermHtml(browserPermission());
  }

  function syncNotifyTab() {
    if (tab !== 'notify') return;
    const svc = ctx.getServiceState();
    const url = resolveServiceUrl(ctx.settings);
    const row = ctx.container.querySelector('[data-notify-status-row]');
    if (!row) return;
    if (inDesktopShell()) return; /* 桌面壳状态行固定为「已集成」，无需随服务状态刷新 */
    row.classList.toggle('online', svc.connected);
    row.classList.toggle('offline', !svc.connected);
    const title = row.querySelector('.svc-status-title');
    if (title) title.textContent = `${t('notify.status')}${t('punct.colon')}${t(svc.connected ? 'notify.online' : 'notify.offline')}`;
    const sub = row.querySelector('.svc-status-sub');
    if (sub) {
      sub.textContent = svc.connected
        ? `${(svc.platform || 'node').toString().toUpperCase()} · v${svc.version || '1.0.0'} · ${url}`
        : t('notify.security');
    }
    const testBtn = row.querySelector('[data-notify-act="test"]');
    if (testBtn) testBtn.disabled = !svc.connected;
  }

  async function handleNotifyClick(btn) {
    const act = btn.dataset.notifyAct;
    if (act === 'recheck') {
      const ok = await ctx.recheckService();
      toast(t(ok ? 'tools.serviceReconnected' : 'tools.serviceStillOffline'), ok ? 'success' : 'error');
      syncNotifyTab();
      return;
    }
    if (act === 'test') {
      const ok = await ctx.testNotification();
      toast(t(ok ? 'notify.testSent' : 'notify.testFail'), ok ? 'success' : 'error');
      return;
    }
    if (act === 'grant') {
      const res = await requestBrowserPermission();
      if (res === 'granted') toast(t('tools.notifyNowOn'), 'success');
      syncNotifyPerm();
    }
  }

  async function handleNotifyChange(el) {
    if (el.matches('[data-svc-url]')) {
      let url = (el.value || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(url)) { toast(t('links.invalid'), 'error'); ctx.refresh({ keepScroll: true }); return; }
      try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad'); } catch { toast(t('links.invalid'), 'error'); ctx.refresh({ keepScroll: true }); return; }
      const next = clone(ctx.settings);
      next.localServiceUrl = url;
      await ctx.saveSettings(next, { shell: false });
      await ctx.recheckService();
      toast(t('notify.savedUrl'), 'success');
      syncNotifyTab();
    }
  }

  /* 服务状态轮询变化时只局部更新状态行，不整页重绘打断输入 */
  const offSvc = tab === 'notify' ? onServiceChange(() => { syncNotifyTab(); }) : null;

  /* 异步刷新存储信息 */
  if (tab === 'data') refreshStorageUi();

  /* 快捷链接拖拽排序：顺序写回 settings.quickLinks，侧栏「快捷入口」同步 */
  let offLinkDrag = null;
  if (tab === 'links') {
    const listEl = ctx.container.querySelector('.link-list');
    if (listEl) {
      offLinkDrag = enableDragSort(listEl, {
        itemSelector: '.link-row',
        handleSelector: '[data-link-grip]',
        onEnd: async () => {
          const ids = [...listEl.querySelectorAll('.link-row')].map((r) => r.dataset.linkId);
          const byId = new Map((ctx.settings.quickLinks || []).map((l) => [l.id, l]));
          const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
          if (!ordered.length || ordered.length !== (ctx.settings.quickLinks || []).length) return;
          const next = clone(ctx.settings);
          next.quickLinks = ordered;
          await ctx.saveSettings(next, { shell: false });
          toast(t('links.orderSaved'), 'success');
          ctx.refresh({ keepScroll: true });
        },
      });
    }
  }

  return () => {
    clearTimeout(flashTimer);
    if (offSvc) offSvc();
    if (offLinkDrag) offLinkDrag();
    ctx.container.onclick = null;
    ctx.container.onchange = null;
  };
}

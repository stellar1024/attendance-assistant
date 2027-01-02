/**
 * 考勤统计助手 · 应用主控
 * 负责：本地数据装载、路由、外壳（侧栏/顶栏）、主题与语言、视图切换、
 * 本机提醒服务同步、计时器 tick、锁屏、首次引导、备份导出与 CSV。
 * 所有数据只保存在当前浏览器的 IndexedDB 中，不上传任何服务器。
 */
import { icon, brandMark, brandFavicon } from './icons.js';
import {
  APP_VERSION, createDefaultSettings, normalizeSettings, clone,
  quickLinkDisplayName, quickLinkColor, REPO_URL,
  SCENE_TEMPLATES, applySceneTemplate,
} from './defaults.js';
import {
  loadAll, saveSettings as dbSaveSettings, putRecord, putRecords as dbPutRecords, deleteRecord as dbDeleteRecord,
  clearRecords, replaceAll, buildBackupPayload,
  buildSnapshot, putSnapshot, listSnapshots, getSnapshot, deleteSnapshot, pruneSnapshots,
  saveFolderBackup, writeFolderBackupFile, folderBackupSupported,
} from './db.js';
import { snapshotFileName, shouldAutoSnapshot } from './snapshots.js';
import {
  t, setLocale, setDurationDecimal, applyI18n, fmtDate, fmtDuration, fileStamp, weekdayShort, statusLabel, leaveTypeLabel, leaveModeLabel,
  typeLabel, dayKindLabel, sourceLabel, recordNote,
} from './i18n.js';
import { createEngine, todayStr, isoWeekday, addDays, timeToMinutes, minutesToTime } from './calc.js';
import { escapeHtml, openModal, toast, downloadText, qsa, enableDragSort } from './ui.js';
import { createDemoData, demoRange, demoRangeVars } from './demo.js';
import * as notify from './notify.js';
import {
  loadRuntime, saveRuntime, defaultRuntime, tickRuntime, playChime, RUNTIME_KEY,
  startOrResumePomodoro, pausePomodoro, startOrResumeCountdown, pauseCountdown,
  activeTimerOf, fmtClock, primeAudio,
} from './runtime.js';
import { openRecordEditor } from './record-editor.js';
import { initTimePicker } from './time-picker.js';
import { openOcrModal } from './ocr-modal.js';
import { openImportTableModal } from './import-table.js';
import { renderDashboard } from './views/dashboard.js';
import { renderRecords } from './views/records.js';
import { renderAnalytics } from './views/analytics.js';
import { renderTools } from './views/tools.js';
import { renderSettings } from './views/settings.js';
import { renderAbout } from './views/about.js';
import { renderReconcile } from './views/reconcile.js';
import { renderReport } from './report.js';
import { initParticles } from './particles.js';
import { captureInstallPrompt } from './install.js';

const ROUTES = ['dashboard', 'reconcile', 'records', 'analytics', 'tools', 'settings', 'about', 'report'];
const SETTINGS_TABS = ['rules', 'appearance', 'links', 'data', 'notify'];
const DEFAULT_WORK = (() => {
  const d = createDefaultSettings();
  return { work: d.work, payday: d.payday };
})();

const state = {
  settings: null,
  records: [],
  recordsByDate: new Map(),
  engine: null,
  locale: 'zh',
  ui: {},
  route: { name: 'dashboard', sub: '' },
  runtime: null,
  booted: false,
  cleanup: null,
};

const els = {};

/* ========================================================================== */
/*                                  工具函数                                   */
/* ========================================================================== */

function parseHash() {
  const raw = (location.hash || '#/dashboard').replace(/^#\/?/, '');
  const [nameRaw, subRaw] = raw.split('/');
  let name = nameRaw || 'dashboard';
  if (name === 'calendar') name = 'records';
  if (!ROUTES.includes(name)) name = 'dashboard';
  return { name, sub: subRaw || '' };
}

function sortRecords(list) {
  return [...list].sort((a, b) => a.date.localeCompare(b.date));
}

function rebuildDerived() {
  state.records = sortRecords(state.records);
  state.recordsByDate = new Map(state.records.map((r) => [r.date, r]));
  state.engine = createEngine(state.settings);
}

function resolvedTheme() {
  /* 主题固定为浅色 / 深色两档：桌面 WebView 对系统深浅色的实时同步不稳定，
     已移除「跟随系统」，避免手机与桌面表现不一致 */
  return state.settings?.theme === 'dark' ? 'dark' : 'light';
}

function applyTheme() {
  const resolved = resolvedTheme();
  document.documentElement.dataset.theme = resolved;
  /* 主体色 / 侧栏风格：由设置驱动的两组外观变量 */
  document.documentElement.dataset.accent = state.settings?.accentScheme || 'jade';
  document.documentElement.dataset.sidebarStyle = state.settings?.sidebarStyle || 'classic';
  document.documentElement.dataset.sidebarCollapsed = state.settings?.sidebarCollapsed ? 'true' : 'false';
  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0d0e10' : '#f4f5f7');
  const ti = document.getElementById('theme-ic');
  if (ti) ti.innerHTML = icon(resolved === 'dark' ? 'moon' : 'sun', 18);
  syncSidebarToggle();
}

/** 侧栏折叠按钮状态与折叠态导航项悬停提示（随设置与界面语言同步） */
function syncSidebarToggle() {
  const collapsed = Boolean(state.settings?.sidebarCollapsed);
  const btn = els.sidebarToggle;
  if (btn) {
    const label = t(collapsed ? 'top.expandSidebar' : 'top.collapseSidebar');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
  qsa('[data-nav-link]').forEach((a) => {
    if (collapsed) {
      const label = a.querySelector('.nav-label')?.textContent?.trim() || '';
      if (label) a.setAttribute('title', label);
    } else {
      a.removeAttribute('title');
    }
  });
}

function applyFavicon() {
  const logo = state.settings?.logo;
  const preset = state.settings?.logoPreset || 'classic';
  const custom = Boolean(logo) || preset !== 'classic';
  const href = brandFavicon(logo, preset);
  let link = document.getElementById('favicon-svg');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.id = 'favicon-svg';
    document.head.appendChild(link);
  }
  link.removeAttribute('type');
  link.href = href;
  const png = document.getElementById('favicon-png');
  if (custom) {
    if (png) png.remove();
  } else if (!png) {
    const restored = document.createElement('link');
    restored.rel = 'icon';
    restored.type = 'image/png';
    restored.sizes = '32x32';
    restored.id = 'favicon-png';
    restored.href = './icons/favicon-32.png';
    link.insertAdjacentElement('afterend', restored);
  }
  const apple = document.querySelector('link[rel="apple-touch-icon"]');
  if (apple) apple.href = custom ? href : './icons/apple-touch-icon.png';
}

/** 侧栏快捷入口：位于「快捷操作」下方，随设置与语言同步 */
function renderSidebarLinks() {
  if (!els.sidebarLinks) return;
  const links = state.settings?.quickLinks || [];
  // 空态时只保留一个「添加快捷链接」入口，隐藏右上角的 + 管理按钮，避免出现两个入口
  if (els.sidebarLinksManage) els.sidebarLinksManage.classList.toggle('hidden', !links.length);
  if (!links.length) {
    els.sidebarLinks.innerHTML = `<a class="sidebar-link-empty" href="#/settings/links">${icon('plus', 14)}<span>${escapeHtml(t('links.add'))}</span></a>`;
    return;
  }
  els.sidebarLinks.innerHTML = links.map((l, i) => {
    const display = quickLinkDisplayName(l, state.locale);
    const color = quickLinkColor(l, i, state.locale);
    const mono = (display || '?').trim().charAt(0).toUpperCase();
    return `<a class="sidebar-link-item" href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(l.url)}">
      <span class="sidebar-link-mono" style="background:${color}">${escapeHtml(mono)}</span>
      <span class="sidebar-link-name">${escapeHtml(display)}</span>
      <span class="sidebar-link-arrow">${icon('arrowUpRight', 13)}</span>
    </a>`;
  }).join('');
}

/** 侧栏快捷操作：按设置里的顺序重排按钮（拖拽排序后同步） */
function applyQuickActionOrder() {
  const box = document.querySelector('.sidebar-quick');
  if (!box) return;
  const order = state.settings?.quickActionOrder || [];
  const btns = new Map([...box.querySelectorAll('.quick-btn')].map((b) => [b.dataset.quickKey, b]));
  const frag = document.createDocumentFragment();
  for (const key of order) {
    const b = btns.get(key);
    if (b) { frag.appendChild(b); btns.delete(key); }
  }
  for (const b of btns.values()) frag.appendChild(b);
  box.appendChild(frag);
  const dragLabel = t('nav.quickDrag');
  box.querySelectorAll('[data-quick-grip]').forEach((g) => {
    g.setAttribute('aria-label', dragLabel);
    g.setAttribute('title', dragLabel);
  });
}

/** 快捷操作拖拽排序：按住按钮右侧手柄拖动，顺序保存到设置并同步侧栏 */
function initQuickActionSort() {
  const box = document.querySelector('.sidebar-quick');
  if (!box) return;
  box.querySelectorAll('.quick-btn').forEach((btn) => {
    if (btn.querySelector('.quick-grip')) return;
    const grip = document.createElement('span');
    grip.className = 'quick-grip';
    grip.setAttribute('data-quick-grip', '');
    grip.setAttribute('role', 'button');
    grip.innerHTML = icon('grip', 14);
    grip.addEventListener('click', (e) => e.stopPropagation());
    btn.appendChild(grip);
  });
  enableDragSort(box, {
    itemSelector: '.quick-btn',
    handleSelector: '[data-quick-grip]',
    onEnd: async () => {
      const order = [...box.querySelectorAll('.quick-btn')].map((b) => b.dataset.quickKey).filter(Boolean);
      const next = clone(state.settings);
      next.quickActionOrder = order;
      await ctx.saveSettings(next, { shell: false });
      applyQuickActionOrder();
      toast(t('nav.quickOrderSaved'), 'success');
    },
  });
}

function applyShell() {
  if (!state.settings) return;
  applyQuickActionOrder();
  const logoHtml = brandMark(40, {
    logo: state.settings.logo,
    logoPreset: state.settings.logoPreset,
    rounded: 12,
  });
  if (els.brandLogo) els.brandLogo.innerHTML = logoHtml;
  if (els.brandVersion) els.brandVersion.textContent = `v${APP_VERSION}`;
  renderSidebarLinks();
  applyFavicon();

  const navName = state.route.name;
  qsa('[data-nav-link]').forEach((a) => {
    const active = a.dataset.navLink === navName;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const title = t(`nav.${navName}`);
  if (els.pageTitle) els.pageTitle.textContent = title;
  syncSidebarToggle();
  notify.syncDesktopTitle(navName === 'dashboard' ? `${t('app.name')} · ${t('app.tagline')}` : `${title} · ${t('app.name')}`);
}

function applyServiceUi() {
  const svc = notify.getServiceState();
  if (!els.svcChip) return;
  const st = !svc.checkedAt ? 'checking' : svc.connected ? 'online' : 'offline';
  els.svcChip.dataset.svcState = st;
  const text = t(st === 'online' ? 'top.connected' : st === 'offline' ? 'top.disconnected' : 'top.checking');
  if (els.svcChipText) els.svcChipText.textContent = text;
  els.svcChip.setAttribute('title', text);
}

function translateStatic() {
  applyI18n(document);
  applyMetaLocale();
  if (els.localeBadge) els.localeBadge.textContent = state.locale === 'en' ? 'EN' : '中';
  applyServiceUi();
  applyShell();
}

/** 文档级元信息随语言同步：摘要、iOS 主屏名称与 PWA manifest */
function applyMetaLocale() {
  const desc = document.getElementById('meta-description');
  if (desc) desc.setAttribute('content', t('meta.description'));
  const apple = document.getElementById('meta-apple-title');
  if (apple) apple.setAttribute('content', t('meta.appShort'));
  const mf = document.getElementById('manifest-link');
  if (mf) mf.setAttribute('href', state.locale === 'en' ? './manifest.en.webmanifest' : './manifest.webmanifest');
}

/* ========================================================================== */
/*                                    ctx                                     */
/* ========================================================================== */

let syncTimer = null;

function syncJobsNow() {
  if (!state.settings) return Promise.resolve({ ok: false });
  return notify.syncJobs(state.settings, state.runtime);
}

function syncJobsSoon(delay = 450) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncJobsNow(); }, delay);
}

function setHash(hash) {
  const target = hash.startsWith('#') ? hash : `#/${hash}`;
  if (location.hash === target) renderView();
  else location.hash = target;
}

const ctx = {
  get container() { return els.main; },
  get settings() { return state.settings; },
  get records() { return state.records; },
  get recordsByDate() { return state.recordsByDate; },
  get engine() { return state.engine; },
  get locale() { return state.locale; },
  get route() { return state.route; },
  get ui() { return state.ui; },
  get runtime() { return state.runtime; },
  get defaultWorkSettings() { return DEFAULT_WORK; },
  now: () => new Date(),
  toast,

  refresh(opts = {}) { return renderView(opts); },
  navigate(hash) { closeSidebar(); setHash(hash); },

  async saveSettings(next, opts = {}) {
    const normalized = normalizeSettings(next);
    state.settings = normalized;
    state.engine = createEngine(normalized);
    setDurationDecimal(normalized.decimalHours, normalized.decimalPrecision);
    await dbSaveSettings(normalized);
    if (opts.shell) {
      state.locale = normalized.locale;
      setLocale(state.locale);
      applyTheme();
      translateStatic();
    }
    syncJobsSoon();
    return normalized;
  },

  async saveRecord(rec) {
    await putRecord(rec);
    const map = new Map(state.recordsByDate);
    map.set(rec.date, rec);
    state.records = sortRecords([...map.values()]);
    state.recordsByDate = map;
    renderView({ keepScroll: true });
    ctx.maybeAutoSnapshot('record-delta');
  },

  async deleteRecord(date) {
    await dbDeleteRecord(date);
    state.records = state.records.filter((r) => r.date !== date);
    rebuildDerived();
    renderView({ keepScroll: true });
  },

  async putRecords(list) {
    if (!Array.isArray(list) || !list.length) return;
    await dbPutRecords(list);
    const map = new Map(state.recordsByDate);
    for (const r of list) map.set(r.date, r);
    state.records = sortRecords([...map.values()]);
    state.recordsByDate = map;
    renderView({ keepScroll: true });
    ctx.maybeAutoSnapshot('record-delta');
  },

  openRecordsForDate(date) {
    const month = String(date || todayStr()).slice(0, 7);
    if (!state.ui.records) state.ui.records = { view: 'table', month, filter: 'all', page: 1, pageSize: state.settings.recordsPageSize || 10 };
    state.ui.records.month = month;
    state.ui.records.view = 'table';
    state.ui.records.filter = 'all';
    state.ui.records.page = 1;
    const target = '#/records/table';
    if (parseHash().name === 'records') {
      if (location.hash !== target) {
        try { history.replaceState(null, '', target); } catch { /* ignore */ }
      }
      renderView();
    } else setHash(target);
  },

  async exportBackup() {
    const payload = buildBackupPayload(state.settings, state.records);
    downloadText(JSON.stringify(payload, null, 2), t('export.backupName', { stamp: fileStamp() }), 'application/json');
    const next = clone(state.settings);
    next.lastBackupAt = new Date().toISOString();
    state.settings = normalizeSettings(next);
    await dbSaveSettings(state.settings);
    /* 手动导出同步写一份到已授权的备份文件夹（若支持） */
    try {
      const written = await writeFolderBackupFile(JSON.stringify(payload, null, 2), snapshotFileName());
      if (written) toast(t('data.folderWritten', { name: written }), 'success');
    } catch { /* ignore */ }
    return payload;
  },

  async exportCsv(scope = 'all') {
    return exportCsvFile(scope);
  },

  async restoreFromBackup({ settings: backupSettings, records, mode = 'merge' }) {
    /* 恢复前先给当前状态留一份快照（合并/覆盖都留） */
    await ctx.maybeAutoSnapshot('pre-destructive');
    const incoming = sortRecords((records || []).filter((r) => r && r.date));
    if (mode === 'replace') {
      const next = normalizeSettings({ ...(backupSettings || state.settings), onboarded: true });
      await replaceAll({ settings: next, records: incoming });
      state.settings = next;
      state.records = incoming;
    } else {
      await dbPutRecords(incoming);
      const map = new Map(state.recordsByDate);
      for (const r of incoming) map.set(r.date, r);
      state.records = sortRecords([...map.values()]);
    }
    rebuildDerived();
    state.locale = state.settings.locale;
    setLocale(state.locale);
    setDurationDecimal(state.settings.decimalHours, state.settings.decimalPrecision);
    resetUiForData();
    applyTheme();
    translateStatic();
    syncJobsSoon();
    renderView();
  },

  async clearAllRecords() {
    await ctx.maybeAutoSnapshot('pre-destructive');
    await clearRecords();
    state.records = [];
    state.recordsByDate = new Map();
    resetUiForData();
    renderView({ keepScroll: true });
  },

  async factoryReset() {
    await ctx.maybeAutoSnapshot('pre-destructive');
    const fresh = normalizeSettings({ ...createDefaultSettings(), onboarded: true });
    await replaceAll({ settings: fresh, records: [] });
    state.settings = fresh;
    state.records = [];
    rebuildDerived();
    state.runtime = defaultRuntime();
    saveRuntime(state.runtime);
    try { localStorage.removeItem(RUNTIME_KEY); saveRuntime(state.runtime); } catch { /* ignore */ }
    state.ui = {};
    state.locale = fresh.locale;
    setLocale(state.locale);
    setDurationDecimal(state.settings.decimalHours, state.settings.decimalPrecision);
    applyTheme();
    translateStatic();
    syncJobsSoon(100);
    renderView();
  },

  async loadDemo() {
    await ctx.maybeAutoSnapshot('pre-destructive');
    const demo = createDemoData(state.settings, ctx.now());
    const next = normalizeSettings(demo.settings);
    const records = sortRecords(demo.records);
    await replaceAll({ settings: next, records });
    state.settings = next;
    state.records = records;
    rebuildDerived();
    state.ui = {};
    resetUiForData();
    state.locale = next.locale;
    setLocale(state.locale);
    setDurationDecimal(state.settings.decimalHours, state.settings.decimalPrecision);
    applyTheme();
    translateStatic();
    syncJobsSoon();
    renderView();
    return demo.range;
  },

  /* ---------------------------- 本地快照（D） ---------------------------- */
  async createSnapshot(reason = 'manual') {
    const snap = buildSnapshot(state.settings, state.records, reason);
    await putSnapshot(snap);
    const next = clone(state.settings);
    next.lastSnapshotAt = snap.createdAt;
    state.settings = normalizeSettings(next);
    await dbSaveSettings(state.settings);
    try {
      const payload = buildBackupPayload(snap.settings, snap.records);
      await writeFolderBackupFile(JSON.stringify(payload, null, 2), snapshotFileName(new Date(snap.createdAt)));
    } catch { /* ignore */ }
    return snap;
  },

  async maybeAutoSnapshot(reason = 'record-delta') {
    try {
      const lastList = await listSnapshots();
      const last = lastList[0] || null;
      const doIt = shouldAutoSnapshot({
        autoOn: state.settings.snapshotAuto !== false,
        lastSnapshotAt: state.settings.lastSnapshotAt || last?.createdAt || null,
        recordCount: state.records.length,
        lastSnapshotRecords: last?.recordCount || 0,
        now: Date.now(),
        reason,
      });
      if (!doIt) return null;
      return await ctx.createSnapshot(reason === 'pre-destructive' ? 'pre-destructive' : reason);
    } catch {
      return null;
    }
  },

  async listSnapshots() {
    return listSnapshots();
  },

  async getSnapshot(id) {
    return getSnapshot(id);
  },

  async deleteSnapshot(id) {
    await deleteSnapshot(id);
  },

  async restoreFromSnapshot(id, mode = 'replace') {
    const snap = await getSnapshot(id);
    if (!snap) return false;
    /* restoreFromBackup 内部会在恢复前自动打快照，这里不重复打 */
    await ctx.restoreFromBackup({ settings: snap.settings, records: snap.records, mode: mode === 'merge' ? 'merge' : 'replace' });
    return true;
  },

  async exportSnapshotFile(id) {
    const snap = await getSnapshot(id);
    if (!snap) return false;
    const payload = buildBackupPayload(snap.settings, snap.records);
    downloadText(JSON.stringify(payload, null, 2), t('export.backupName', { stamp: fileStamp(new Date(snap.createdAt)) }), 'application/json');
    return true;
  },

  folderBackupSupported,

  async pickFolderBackup() {
    if (!folderBackupSupported()) return { ok: false, reason: 'unsupported' };
    try {
      const dir = await globalThis.showDirectoryPicker({ mode: 'readwrite' });
      if (!dir) return { ok: false, reason: 'cancelled' };
      await saveFolderBackup(dir);
      const next = clone(state.settings);
      next.folderBackupDir = dir.name || '';
      state.settings = normalizeSettings(next);
      await dbSaveSettings(state.settings);
      /* 立刻写一份当前备份 */
      const payload = buildBackupPayload(state.settings, state.records);
      const written = await writeFolderBackupFile(JSON.stringify(payload, null, 2), snapshotFileName());
      return { ok: true, name: dir.name, written };
    } catch (err) {
      return { ok: false, reason: err?.name === 'AbortError' ? 'cancelled' : 'error' };
    }
  },

  async clearFolderBackup() {
    await saveFolderBackup(null);
    const next = clone(state.settings);
    next.folderBackupDir = null;
    state.settings = normalizeSettings(next);
    await dbSaveSettings(state.settings);
  },

  openCalcSheet,
  lockScreen,
  persistRuntime() {
    saveRuntime(state.runtime);
    syncJobsSoon();
  },
  syncJobsSoon,
  getServiceState: () => notify.getServiceState(),

  async recheckService() {
    const ok = await notify.checkService(state.settings);
    applyServiceUi();
    if (ok) await syncJobsNow();
    return ok;
  },

  async testNotification() {
    return notify.sendTestNotification(state.settings);
  },
};

function resetUiForData() {
  const keepSettingsTab = state.ui.settings;
  const today = todayStr();
  const month = today.slice(0, 7);
  state.ui = {
    records: { view: 'calendar', month, filter: 'all', page: 1, pageSize: state.settings?.recordsPageSize || 10 },
    analytics: { mode: 'month', month, year: Number(today.slice(0, 4)) },
    reconcile: { month, tab: 'all', expanded: new Set(), expandedDay: null },
    dashMonth: month,
  };
  if (keepSettingsTab) state.ui.settings = keepSettingsTab;
  else state.ui.settings = { tab: 'rules', holidayYear: new Date().getFullYear() };
}

/* ========================================================================== */
/*                                  渲染视图                                   */
/* ========================================================================== */

const VIEW_RENDERERS = {
  dashboard: renderDashboard,
  reconcile: renderReconcile,
  records: renderRecords,
  analytics: renderAnalytics,
  tools: renderTools,
  settings: renderSettings,
  about: renderAbout,
  report: renderReport,
};

function renderView({ keepScroll = false } = {}) {
  if (!state.settings) return;
  const main = els.main;
  const scrollY = window.scrollY || document.documentElement.scrollTop || 0;

  if (typeof state.cleanup === 'function') {
    try { state.cleanup(); } catch { /* ignore */ }
  }
  state.cleanup = null;
  main.onclick = null;
  main.onchange = null;
  main.oninput = null;

  const route = parseHash();
  state.route = route;
  if (route.name === 'settings') {
    /* 设置页始终使用具体子路由：深链接/刷新保持当前标签，地址栏与界面一致 */
    if (!state.ui.settings) state.ui.settings = { tab: 'rules', holidayYear: new Date().getFullYear() };
    const requested = route.sub.split('?')[0];
    let tab = SETTINGS_TABS.includes(requested) ? requested : state.ui.settings.tab;
    if (!SETTINGS_TABS.includes(tab)) tab = 'rules';
    state.ui.settings.tab = tab;
    route.sub = tab;
    const canonical = `#/settings/${tab}`;
    if (location.hash !== canonical) {
      try { history.replaceState(null, '', canonical); } catch { /* ignore */ }
    }
  } else if (route.name === 'reconcile') {
    /* 对账月份走子路由：深链接 / 刷新保持当前月份，地址栏与界面一致 */
    const now = new Date();
    const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (!state.ui.reconcile) state.ui.reconcile = { month: curMonth, tab: 'all', expanded: new Set(), expandedDay: null };
    const requested = route.sub.split('?')[0];
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : (state.ui.reconcile.month || curMonth);
    state.ui.reconcile.month = month;
    route.sub = month;
    const canonical = `#/reconcile/${month}`;
    if (location.hash !== canonical) {
      try { history.replaceState(null, '', canonical); } catch { /* ignore */ }
    }
  } else if (route.name === 'records') {
    /* 日历 / 表格双视图走子路由，深链接 / 刷新保持当前视图 */
    if (!state.ui.records) {
      const now = new Date();
      const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      state.ui.records = { view: 'calendar', month, filter: 'all', page: 1, pageSize: state.settings.recordsPageSize || 10 };
    }
    const requested = route.sub.split('?')[0];
    let view = ['calendar', 'table'].includes(requested) ? requested : state.ui.records.view;
    if (!['calendar', 'table'].includes(view)) view = 'calendar';
    state.ui.records.view = view;
    route.sub = view;
    const canonical = `#/records/${view}`;
    if (location.hash !== canonical) {
      try { history.replaceState(null, '', canonical); } catch { /* ignore */ }
    }
  } else if (route.name === 'analytics') {
    /* 月 / 年子视图同样走子路由 */
    if (!state.ui.analytics) {
      const now = new Date();
      const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      state.ui.analytics = { mode: 'month', month, year: now.getFullYear() };
    }
    const requested = route.sub.split('?')[0];
    let mode = ['month', 'year'].includes(requested) ? requested : state.ui.analytics.mode;
    if (!['month', 'year'].includes(mode)) mode = 'month';
    state.ui.analytics.mode = mode;
    route.sub = mode;
    const canonical = `#/analytics/${mode}`;
    if (location.hash !== canonical) {
      try { history.replaceState(null, '', canonical); } catch { /* ignore */ }
    }
  }

  if (keepScroll) document.documentElement.classList.add('no-view-anim');
  applyTheme();
  applyShell();
  applyServiceUi();

  let cleanup = null;
  try {
    cleanup = VIEW_RENDERERS[route.name](ctx);
  } catch (err) {
    console.error('[attendance] view render failed', err);
    main.innerHTML = `<div class="view"><div class="card"><div class="empty"><div class="empty-title">${escapeHtml(t('common.renderError'))}</div><p class="empty-sub">${escapeHtml(String(err?.message || err))}</p></div></div></div>`;
  }
  if (typeof cleanup === 'function') state.cleanup = cleanup;
  window.scrollTo(0, keepScroll ? scrollY : 0);
  if (keepScroll) {
    requestAnimationFrame(() => document.documentElement.classList.remove('no-view-anim'));
  }
}

/* ========================================================================== */
/*                                   侧栏 / 顶栏                                */
/* ========================================================================== */

function openSidebar() {
  els.sidebar.classList.add('open');
  els.sidebarScrim.hidden = false;
  requestAnimationFrame(() => els.sidebarScrim.classList.add('show'));
  document.body.classList.add('nav-open');
  els.menuBtn?.setAttribute('aria-expanded', 'true');
}

function closeSidebar() {
  if (!els.sidebar.classList.contains('open')) return;
  els.sidebar.classList.remove('open');
  els.sidebarScrim.classList.remove('show');
  document.body.classList.remove('nav-open');
  els.menuBtn?.setAttribute('aria-expanded', 'false');
  setTimeout(() => { if (!els.sidebar.classList.contains('open')) els.sidebarScrim.hidden = true; }, 260);
}

function bindShell() {
  qsa('[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon || 'info', Number(el.dataset.iconSize) || 18);
  });

  els.menuBtn.addEventListener('click', openSidebar);
  els.sidebarClose.addEventListener('click', closeSidebar);
  /* 桌面侧栏折叠：图标栏 / 完整侧栏切换，状态写入设置，刷新后保持 */
  els.sidebarToggle?.addEventListener('click', async () => {
    const btn = els.sidebarToggle;
    if (!btn || btn.disabled) return;
    const next = clone(ctx.settings);
    next.sidebarCollapsed = !next.sidebarCollapsed;
    btn.disabled = true;
    try {
      await ctx.saveSettings(next);
      applyTheme();
      /* 主内容区宽度变化后，让统计图表等响应式组件重新测量 */
      window.dispatchEvent(new Event('resize'));
    } finally {
      btn.disabled = false;
    }
  });
  els.sidebarScrim.addEventListener('click', closeSidebar);
  els.nav.addEventListener('click', (e) => {
    if (e.target.closest('a')) closeSidebar();
  });

  els.quickOcr.addEventListener('click', () => { closeSidebar(); openOcrModal(ctx); });
  /* 快捷操作：倒计时 / 番茄钟 → 点击即开始，按钮原位变身实时倒计时（再点暂停 / 继续） */
  document.querySelectorAll('[data-timer-quick]').forEach((btn) => {
    btn.addEventListener('click', () => toggleTimerQuick(btn.getAttribute('data-timer-quick')));
  });
  document.getElementById('timer-pill')?.addEventListener('click', () => {
    const key = document.getElementById('timer-pill').dataset.timerKey;
    if (key) toggleTimerQuick(key);
  });
  els.quickAdd.addEventListener('click', () => {
    closeSidebar();
    const today = todayStr(ctx.now());
    openRecordEditor(ctx, { date: today, record: ctx.recordsByDate.get(today) || null, isNew: !ctx.recordsByDate.get(today) });
  });
  els.quickImport.addEventListener('click', () => { closeSidebar(); openImportTableModal(ctx); });
  els.quickReport?.addEventListener('click', () => {
    closeSidebar();
    ctx.navigate(`#/report/${todayStr(ctx.now()).slice(0, 7)}`);
  });
  initQuickActionSort();
  els.quickLock?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    closeSidebar();
    btn.disabled = true;
    try {
      const res = await notify.requestSystemLock(ctx.settings);
      if (res && res.ok) { toast(t('tools.systemLocked'), 'success'); return; }
      lockScreen();
    } finally {
      btn.disabled = false;
    }
  });
  els.sidebarLinksManage?.addEventListener('click', () => { closeSidebar(); ctx.navigate('#/settings/links'); });
  els.sidebarLinks?.addEventListener('click', (e) => { if (e.target.closest('a')) closeSidebar(); });

  els.svcChip.addEventListener('click', () => ctx.navigate('#/settings/notify'));

  els.themeBtn.addEventListener('click', async () => {
    const next = resolvedTheme() === 'dark' ? 'light' : 'dark';
    const s = clone(ctx.settings);
    s.theme = next;
    await ctx.saveSettings(s, { shell: true });
    renderView({ keepScroll: true });
  });

  els.localeBtn.addEventListener('click', async () => {
    const s = clone(ctx.settings);
    s.locale = ctx.locale === 'zh' ? 'en' : 'zh';
    await ctx.saveSettings(s, { shell: true });
    renderView({ keepScroll: true });
  });
}

/* ========================================================================== */
/*                                路由与滚动                                   */
/* ========================================================================== */

function onHashChange() {
  closeSidebar();
  renderView();
}

function bindWindow() {
  window.addEventListener('hashchange', onHashChange);

  const onScroll = () => {
    els.topbar?.classList.toggle('scrolled', window.scrollY > 4);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.sidebar.classList.contains('open')) closeSidebar();
  });

  /* 时间输入框：统一自绘「时/分」浮层选择器（桌面打包 WebView 无原生选择器也能直接选） */
  initTimePicker();

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshServiceSoon();
      tickAll();
    }
  });
  window.addEventListener('focus', refreshServiceSoon);

  notify.onServiceChange(() => {
    /* 服务状态变化只更新顶栏；工具页/设置通知页各自局部同步，不整页重绘打断输入 */
    applyServiceUi();
  });
}

/* ========================================================================== */
/*                                本地服务轮询                                 */
/* ========================================================================== */

let serviceTimer = null;
let serviceRefreshTimer = null;

function refreshServiceSoon() {
  clearTimeout(serviceRefreshTimer);
  serviceRefreshTimer = setTimeout(() => { syncJobsNow(); }, 60);
}

function startServiceLoop() {
  syncJobsSoon(80);
  clearInterval(serviceTimer);
  serviceTimer = setInterval(() => {
    if (document.hidden) return;
    syncJobsNow();
  }, 15000);
}

/* ========================================================================== */
/*                         侧栏迷你计时 / 浮动胶囊                               */
/* ========================================================================== */

/** 快捷按钮点击：开始 / 暂停 / 继续（侧栏原位变身，无需进入工具页） */
function toggleTimerQuick(key) {
  if (!state.runtime || (key !== 'pomodoro' && key !== 'countdown')) return;
  const rt = state.runtime;
  try { primeAudio(); } catch { /* ignore */ }
  const timer = key === 'pomodoro' ? rt.pomodoro : rt.countdown;
  const active = activeTimerOf(rt);
  if (active === key) {
    /* 点击当前激活的计时器：运行中 → 暂停，暂停中 → 继续 */
    if (timer.status === 'running') {
      if (key === 'pomodoro') pausePomodoro(rt); else pauseCountdown(rt);
    } else if (key === 'pomodoro') {
      startOrResumePomodoro(rt);
    } else {
      startOrResumeCountdown(rt);
    }
  } else if (timer.status === 'running') {
    /* 另一个计时器正在运行：一次点击即切换侧栏展示，无需先暂停再恢复 */
    rt.lastStarted = key;
  } else if (key === 'pomodoro') {
    startOrResumePomodoro(rt);
  } else {
    startOrResumeCountdown(rt);
  }
  saveRuntime(rt);
  renderTimerQuickUI();
  /* 让已打开的工具页即时同步状态 */
  window.dispatchEvent(new CustomEvent('aa:tick', { detail: { now: Date.now() } }));
}

/** 侧栏快捷按钮与浮动胶囊的实时渲染（由 aa:tick 每 500ms 驱动） */
function renderTimerQuickUI() {
  const rt = state.runtime;
  const active = activeTimerOf(rt);
  qsa('[data-timer-quick]').forEach((btn) => {
    const key = btn.getAttribute('data-timer-quick');
    const timer = key === 'pomodoro' ? rt?.pomodoro : rt?.countdown;
    const isActive = active === key && timer;
    const icEl = btn.querySelector('.quick-ic');
    const timeEl = btn.querySelector('.qt-time');
    const label = btn.querySelector('.qt-label')?.textContent?.trim() || '';
    const withLabel = (act) => (label ? `${label} · ${act}` : act);
    btn.classList.toggle('timer-on', Boolean(isActive));
    btn.classList.toggle('timer-paused', Boolean(isActive && timer.status === 'paused'));
    if (isActive) {
      if (icEl) icEl.innerHTML = icon(timer.status === 'running' ? 'pause' : 'play', 17);
      if (timeEl) timeEl.textContent = fmtClock(timer.remainingMs || 0);
      btn.title = withLabel(t(timer.status === 'running' ? 'tools.pause' : 'tools.resume'));
    } else {
      if (icEl) icEl.innerHTML = icon(key === 'pomodoro' ? 'timer' : 'clock', 17);
      if (timeEl) timeEl.textContent = '';
      btn.title = withLabel(t('tools.start'));
    }
  });
  const pill = document.getElementById('timer-pill');
  if (pill) {
    if (active) {
      const timer = active === 'pomodoro' ? rt.pomodoro : rt.countdown;
      pill.classList.add('show');
      pill.dataset.timerKey = active;
      pill.classList.toggle('timer-paused', timer.status === 'paused');
      const pIc = pill.querySelector('.pill-ic');
      const pTime = pill.querySelector('[data-timer-pill-time]');
      if (pIc) pIc.innerHTML = icon(timer.status === 'running' ? 'pause' : 'play', 15);
      if (pTime) pTime.textContent = fmtClock(timer.remainingMs || 0);
      const pillName = t(active === 'pomodoro' ? 'tools.pomodoro' : 'tools.countdown');
      pill.title = `${pillName} · ${t(timer.status === 'running' ? 'tools.pause' : 'tools.resume')}`;
    } else {
      pill.classList.remove('show');
      delete pill.dataset.timerKey;
    }
  }
}

/* ========================================================================== */
/*                              计时器 / 提醒调度                               */
/* ========================================================================== */

let runtimeTimer = null;
let lastReminderKey = '';

function asyncNotify(title, body, tag) {
  try {
    const p = notify.showBrowserNotification(title, body, tag);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* ignore */ }
}

function handleEnded(ended, { silentChime = false } = {}) {
  if (!ended || !ended.length) return;
  if (!silentChime) { try { playChime(); } catch { /* ignore */ } }
  for (const ev of ended) {
    if (ev.type === 'pomodoro') {
      const isFocus = ev.endedMode === 'focus';
      const title = t(isFocus ? 'tools.pomodoroDoneTitle' : 'tools.breakDoneTitle');
      const task = String(state.runtime?.pomodoro?.task || '').trim();
      const base = t(isFocus ? 'tools.pomodoroDoneBody' : 'tools.breakDoneBody');
      const body = isFocus && task ? `${base} · ${task}` : base;
      toast(`${title} · ${body}`, 'success', 6500);
      if (!notify.getServiceState().connected) asyncNotify(title, body, `timer-pomodoro-${Date.now()}`);
    } else if (ev.type === 'countdown') {
      const title = t('tools.countdownDoneTitle');
      const label = String(state.runtime?.countdown?.label || '').trim() || t('tools.countdownDefault');
      const body = t('tools.countdownDoneBody', { label });
      toast(`${title} · ${body}`, 'success', 6500);
      if (!notify.getServiceState().connected) asyncNotify(title, body, `timer-countdown-${Date.now()}`);
    }
  }
  syncJobsSoon(120);
  /* 计时结束由工具页监听后局部同步控件，避免整页重绘打断正在输入的内容 */
  if (state.booted) window.dispatchEvent(new CustomEvent('aa:runtime-sync', { detail: { ended } }));
}

function tickAll() {
  if (!state.runtime) return;
  const now = new Date();
  const ended = tickRuntime(state.runtime, now);
  saveRuntime(state.runtime);
  if (ended.length) handleEnded(ended);

  /* 浏览器兜底提醒：本机服务在线时由 startServiceLoop / 服务触发，不重复弹 */
  if (state.settings && !notify.getServiceState().connected) {
    const today = todayStr(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const key = `${today}:${nowMin}`;
    if (key !== lastReminderKey) {
      lastReminderKey = key;
      notify.tickBrowserReminders(state.settings, today, nowMin, isoWeekday(today)).then((fired) => {
        for (const f of fired) toast(`${f.title} · ${f.body}`, 'info', 5200);
      }).catch(() => {});
    }
  }

  window.dispatchEvent(new CustomEvent('aa:tick', { detail: { now: now.getTime() } }));
  renderTimerQuickUI();
}

function startRuntimeLoop() {
  const boot = loadRuntime(new Date());
  state.runtime = boot.runtime;
  clearInterval(runtimeTimer);
  runtimeTimer = setInterval(tickAll, 500);
  if (boot.ended && boot.ended.length) {
    setTimeout(() => handleEnded(boot.ended, { silentChime: true }), 600);
  }
}

/* ========================================================================== */
/*                                   锁屏                                      */
/* ========================================================================== */

let lockTicker = null;
let lockKeyHandler = null;

function lockScreen() {
  if (els.lockRoot.childElementCount) return;
  const now = new Date();
  const today = todayStr(now);
  const logo = state.settings?.logo;
  const logoPreset = state.settings?.logoPreset;
  els.lockRoot.innerHTML = `
    <div class="lock-screen" data-lock-screen role="dialog" aria-modal="true" aria-label="${escapeHtml(t('tools.locked'))}">
      <span class="lock-logo">${brandMark(76, { logo, logoPreset, rounded: 21 })}</span>
      <div class="lock-app">${escapeHtml(t('app.name'))}</div>
      <div class="lock-clock" data-lock-clock>${minutesToTime(now.getHours() * 60 + now.getMinutes())}</div>
      <div class="lock-date">${escapeHtml(fmtDate(today, 'long'))}</div>
      <span class="lock-state">${icon('lock', 13)} ${escapeHtml(t('tools.locked'))}</span>
      <button type="button" class="lock-btn" data-lock-unlock>${icon('lock', 16)} ${escapeHtml(t('tools.unlock'))}</button>
      <div class="lock-hint">${escapeHtml(t('tools.unlockHint'))}</div>
    </div>`;
  document.body.classList.add('is-locked');
  els.lockRoot.hidden = false;
  try { els.lockRoot.querySelector('[data-lock-unlock]')?.focus({ preventScroll: true }); } catch { /* ignore */ }

  const screen = els.lockRoot.querySelector('[data-lock-screen]');
  const clock = els.lockRoot.querySelector('[data-lock-clock]');
  lockTicker = setInterval(() => {
    const n = new Date();
    if (clock) clock.textContent = minutesToTime(n.getHours() * 60 + n.getMinutes());
  }, 1000);
  lockKeyHandler = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      unlockScreen();
    } else if (e.key === 'Tab') {
      e.preventDefault();
    }
  };
  document.addEventListener('keydown', lockKeyHandler, true);
  screen.addEventListener('click', unlockScreen);
}

function unlockScreen() {
  clearInterval(lockTicker);
  if (lockKeyHandler) document.removeEventListener('keydown', lockKeyHandler, true);
  els.lockRoot.innerHTML = '';
  els.lockRoot.hidden = true;
  document.body.classList.remove('is-locked');
}

/* ========================================================================== */
/*                                计算口径弹窗                                  */
/* ========================================================================== */

function openCalcSheet() {
  const items = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `
    <div class="calc-sheet-item">
      <h3>${escapeHtml(t(`calc.r${i}t`))}</h3>
      <p>${escapeHtml(t(`calc.r${i}`))}</p>
    </div>`).join('');
  openModal({
    title: t('calc.title'),
    icon: 'help',
    size: 'lg',
    body: `
      <p class="calc-sheet-intro">${escapeHtml(t('calc.intro'))}</p>
      <div class="calc-sheet-list">${items}</div>
      <p class="calc-sheet-foot">${escapeHtml(t('calc.ruleFootnote'))}</p>`,
    footer: `<button type="button" class="btn btn-primary" data-modal-close>${escapeHtml(t('common.close'))}</button>`,
  });
}

/* ========================================================================== */
/*                                   首次引导                                  */
/* ========================================================================== */

function openOnboarding() {
  const s = state.settings;
  const now = ctx.now();
  const today = todayStr(now);
  const hours = (s.work.standardMinutes / 60).toFixed(s.work.standardMinutes % 60 === 0 ? 0 : 1);
  const body = `
    <div class="onboard-hero">
      <span class="onboard-hero-mark">${brandMark(54, { logo: s.logo, logoPreset: s.logoPreset, rounded: 16 })}</span>
      <div>
        <div class="onboard-step">${escapeHtml(t('onboarding.step'))}</div>
        <div class="onboard-hero-title">${escapeHtml(t('onboarding.sub'))}</div>
      </div>
    </div>
    <div class="scene-pick">
      <div class="scene-pick-label">${escapeHtml(t('scene.pickLabel'))}</div>
      <div class="scene-cards" data-ob-scenes>
        ${SCENE_TEMPLATES.map((tpl) => `
          <button type="button" class="scene-card" data-ob-scene="${tpl.id}" aria-pressed="false">
            <span class="scene-card-ic">${icon(tpl.icon, 18)}</span>
            <span class="scene-card-name">${escapeHtml(t(`scene.${tpl.id}.name`))}</span>
            <span class="scene-card-desc">${escapeHtml(t(`scene.${tpl.id}.desc`))}</span>
          </button>`).join('')}
        <button type="button" class="scene-card scene-card-custom active" data-ob-scene="" aria-pressed="true">
          <span class="scene-card-ic">${icon('settings', 18)}</span>
          <span class="scene-card-name">${escapeHtml(t('scene.custom.name'))}</span>
          <span class="scene-card-desc">${escapeHtml(t('scene.custom.desc'))}</span>
        </button>
      </div>
    </div>
    <div class="form-stack">
      <label class="field">
        <span class="field-label">${escapeHtml(t('onboarding.name'))}</span>
        <input type="text" class="input" data-ob="name" maxlength="24" placeholder="${escapeHtml(t('onboarding.namePh'))}" value="${escapeHtml(s.profile?.name || '')}" autocomplete="off" autofocus>
      </label>
      <div class="form-grid two">
        <label class="field"><span class="field-label">${escapeHtml(t('onboarding.start'))}</span><input type="time" class="input" data-ob="start" value="${escapeHtml(s.work.start)}"></label>
        <label class="field"><span class="field-label">${escapeHtml(t('onboarding.end'))}</span><input type="time" class="input" data-ob="end" value="${escapeHtml(s.work.end)}"></label>
        <label class="field"><span class="field-label">${escapeHtml(t('onboarding.standard'))}</span><input type="number" class="input" data-ob="standard" min="0.5" max="24" step="0.5" value="${hours}"></label>
        <label class="field"><span class="field-label">${escapeHtml(t('onboarding.payday'))}</span><input type="number" class="input" data-ob="payday" min="1" max="31" step="1" value="${Number(s.payday?.day) || 15}"></label>
      </div>
      <label class="field">
        <span class="field-label">${escapeHtml(t('onboarding.tracking'))}</span>
        <input type="date" class="input" data-ob="tracking" value="${escapeHtml(s.trackingStartDate || today)}" max="${today}">
      </label>
      <p class="field-hint">${escapeHtml(t('onboarding.trackingHint'))}</p>
    </div>`;
  const footer = `
    <button type="button" class="btn btn-ghost" data-ob-action="skip">${escapeHtml(t('onboarding.skip'))}</button>
    <span class="flex-spacer"></span>
    <button type="button" class="btn btn-soft" data-ob-action="demo">${icon('sparkles', 15)} ${escapeHtml(t('onboarding.demo'))}</button>
    <button type="button" class="btn btn-primary" data-ob-action="begin">${icon('check', 16)} ${escapeHtml(t('onboarding.begin'))}</button>`;
  const ctrl = openModal({
    title: t('onboarding.title'),
    icon: 'sparkles',
    size: 'md',
    className: 'onboard-modal',
    dismissible: false,
    body,
    footer,
  });
  const modal = ctrl.modal;
  const val = (f) => modal.querySelector(`[data-ob="${f}"]`)?.value ?? '';
  let pickedScene = '';

  function applySceneToForm(id) {
    pickedScene = id || '';
    modal.querySelectorAll('[data-ob-scene]').forEach((el) => {
      const on = el.dataset.obScene === pickedScene;
      el.classList.toggle('active', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (!pickedScene) return;
    const tpl = SCENE_TEMPLATES.find((x) => x.id === pickedScene);
    if (!tpl) return;
    const w = tpl.work;
    const setVal = (f, v) => { const el = modal.querySelector(`[data-ob="${f}"]`); if (el) el.value = v; };
    setVal('start', w.start);
    setVal('end', w.end);
    const stdH = w.standardMinutes / 60;
    setVal('standard', stdH % 1 === 0 ? String(stdH) : String(stdH));
  }

  modal.addEventListener('click', (e) => {
    const card = e.target.closest('[data-ob-scene]');
    if (!card) return;
    applySceneToForm(card.dataset.obScene || '');
  });

  modal.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ob-action]');
    if (!btn) return;
    const action = btn.dataset.obAction;
    if (action === 'skip') {
      const next = clone(state.settings);
      next.onboarded = true;
      await ctx.saveSettings(next, { shell: false });
      ctrl.close();
      renderView({ keepScroll: true });
      return;
    }
    if (action === 'demo') {
      ctrl.close();
      const range = await ctx.loadDemo();
      toast(t('data.demoDoneRange', demoRangeVars(range || demoRange(ctx.now()))), 'success');
      return;
    }
    if (action === 'begin') {
      const start = val('start');
      const end = val('end');
      const sm = timeToMinutes(start);
      const em = timeToMinutes(end);
      const stdH = Number(val('standard'));
      const payday = Number(val('payday'));
      const tracking = val('tracking');
      const okTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(start) && /^([01]\d|2[0-3]):[0-5]\d$/.test(end);
      if (!okTime || sm === null || em === null || sm >= em
        || !Number.isFinite(stdH) || stdH < 0.5 || stdH > 24
        || !Number.isInteger(payday) || payday < 1 || payday > 31
        || !/^\d{4}-\d{2}-\d{2}$/.test(tracking)) {
        toast(t('onboarding.invalid'), 'error');
        return;
      }
      let next = clone(state.settings);
      /* 先套场景模板（带出休息/加班/工作日等），再用手动字段覆盖表单四项 */
      if (pickedScene) {
        const applied = applySceneTemplate(next, pickedScene);
        if (applied) next = applied;
      }
      next.profile = { ...(next.profile || {}), name: val('name').trim().slice(0, 24) };
      next.work.start = start;
      next.work.end = end;
      if (timeToMinutes(next.work.flexEnd) === null || next.work.flexEnd < start || next.work.flexEnd > end) next.work.flexEnd = start;
      next.work.standardMinutes = Math.round(stdH * 60);
      next.payday.day = payday;
      next.trackingStartDate = tracking;
      next.onboarded = true;
      await ctx.saveSettings(next, { shell: true });
      state.ui.dashMonth = today.slice(0, 7);
      ctrl.close();
      renderView();
      toast(t('onboarding.done'), 'success');
    }
  });
}

/* ========================================================================== */
/*                                   CSV 导出                                  */
/* ========================================================================== */

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportCsvFile(scope = 'all') {
  const now = ctx.now();
  const today = todayStr(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const year = now.getFullYear();
  const recs = state.records;
  if (!recs.length) return 0;

  let start = scope === 'year' ? `${year}-01-01` : recs[0].date;
  const lastRec = recs[recs.length - 1].date;
  let end = scope === 'year' ? `${year}-12-31` : (lastRec > today ? lastRec : today);
  if (start > end) return 0;

  const headerKeys = [
    'export.csvHeaderDate', 'export.csvHeaderWeekday', 'export.csvHeaderType', 'export.csvHeaderDayKind',
    'export.csvHeaderIn', 'export.csvHeaderOut', 'export.csvHeaderBreak', 'export.csvHeaderWorked',
    'export.csvHeaderExpected', 'export.csvHeaderCounted', 'export.csvHeaderBalance', 'export.csvHeaderOvertime',
    'export.csvHeaderLate', 'export.csvHeaderEarly', 'export.csvHeaderLeaveType', 'export.csvHeaderLeaveMinutes',
    'export.csvHeaderStatus', 'export.csvHeaderNote', 'export.csvHeaderSource',
  ];

  const rows = [];
  const byDate = state.recordsByDate;
  let d = start;
  let guard = 0;
  while (d <= end && guard < 4000) {
    guard += 1;
    const rec = byDate.get(d) || null;
    const c = state.engine.calcRecord(rec || { date: d, type: 'auto' }, today, nowMin);
    const hasSomething = Boolean(rec) || (c.tracked && c.settled) || (c.tracked && c.meta.scheduled && d <= today);
    if (hasSomething && (d <= today || rec)) {
      const typeText = rec
        ? (c.type === 'leave' ? `${leaveTypeLabel(rec.leaveType)} · ${leaveModeLabel(rec.leaveMode || 'full')}` : typeLabel(rec.type))
        : typeLabel('auto');
      rows.push([
        d,
        weekdayShort(d),
        typeText,
        dayKindLabel(c.meta.kind),
        c.clockIn || '',
        c.clockOut || '',
        c.breakMinutes || 0,
        c.worked || 0,
        c.expected || 0,
        c.counted || 0,
        c.settled ? c.balance : '',
        c.overtime || 0,
        c.late || 0,
        c.early || 0,
        c.type === 'leave' ? leaveTypeLabel(c.leaveType) : '',
        c.type === 'leave' ? (c.leaveApplied || c.leaveMinutes || 0) : 0,
        statusLabel(c.status),
        rec ? recordNote(rec) : '',
        rec ? sourceLabel(rec.source) : '',
      ]);
    }
    d = addDays(d, 1);
  }
  if (!rows.length) return 0;

  const csv = `\uFEFF${[headerKeys.map((k) => csvCell(t(k))).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n')}\r\n`;
  const scopeLabel = scope === 'year' ? String(year) : t('export.csvScopeAll');
  downloadText(csv, t('export.csvName', { scope: scopeLabel }), 'text/csv;charset=utf-8');
  return rows.length;
}

/* ========================================================================== */
/*                                 Service Worker                             */
/* ========================================================================== */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const { protocol, hostname } = location;
  const secure = protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
  if (!secure) return;
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('[attendance] service worker registration failed', err?.message || err);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/* ========================================================================== */
/*                                    启动                                     */
/* ========================================================================== */

function cacheEls() {
  els.main = document.getElementById('app-main');
  els.sidebar = document.getElementById('sidebar');
  els.sidebarScrim = document.getElementById('sidebar-scrim');
  els.sidebarClose = document.getElementById('sidebar-close');
  els.nav = document.getElementById('nav');
  els.menuBtn = document.getElementById('menu-btn');
  els.sidebarToggle = document.getElementById('sidebar-toggle');
  els.brandLogo = document.getElementById('brand-logo');
  els.brandVersion = document.getElementById('brand-version');
  els.quickOcr = document.getElementById('quick-ocr');
  els.quickAdd = document.getElementById('quick-add');
  els.quickImport = document.getElementById('quick-import');
  els.quickReport = document.getElementById('quick-report');
  els.quickLock = document.getElementById('quick-lock');
  els.sidebarLinks = document.getElementById('sidebar-links');
  els.sidebarLinksManage = document.getElementById('sidebar-links-manage');
  els.pageTitle = document.getElementById('page-title');
  els.topbar = document.getElementById('topbar');
  els.svcChip = document.getElementById('svc-chip');
  els.svcChipText = document.getElementById('svc-chip-text');
  els.themeBtn = document.getElementById('theme-btn');
  els.localeBtn = document.getElementById('locale-btn');
  els.localeBadge = document.getElementById('locale-badge');
  els.lockRoot = document.getElementById('lock-root');
}

async function boot() {
  cacheEls();
  captureInstallPrompt();
  notify.initDesktopNotify(); /* 桌面壳：缓存系统通知权限（异步刷新即可） */
  qsa('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon || 'info', Number(el.dataset.iconSize) || 18); });

  let data;
  try {
    data = await loadAll();
  } catch (err) {
    console.error('[attendance] failed to load local data', err);
    data = { settings: createDefaultSettings(), records: [] };
    setTimeout(() => toast(t('data.storageUnpersisted'), 'error', 5000), 400);
  }
  state.settings = normalizeSettings(data.settings);
  state.records = sortRecords(data.records || []);
  state.locale = state.settings.locale;
  setLocale(state.locale);
  setDurationDecimal(state.settings.decimalHours, state.settings.decimalPrecision);
  rebuildDerived();
  resetUiForData();

  /* 应用注册的 service worker 与 PWA 元信息在一切就绪后再初始化 */
  bindShell();
  bindWindow();
  applyTheme();
  translateStatic();
  initParticles();
  startRuntimeLoop();

  if (!location.hash) {
    try { history.replaceState(null, '', `${location.pathname}${location.search}#/dashboard`); } catch { location.hash = '#/dashboard'; }
  }
  state.booted = true;
  renderView();
  startServiceLoop();
  registerServiceWorker();

  if (!state.settings.onboarded) {
    openOnboarding();
  } else if (!state.settings.profile?.name && state.records.length === 0) {
    /* 已跳过引导且没有任何数据的用户，不再打扰 */
  }

  /* 启动后补一次周快照（不阻塞首屏） */
  setTimeout(() => { ctx.maybeAutoSnapshot('weekly').catch(() => {}); }, 1200);
}

boot().catch((err) => {
  console.error('[attendance] boot failed', err);
  const main = document.getElementById('app-main');
  if (main) {
    main.innerHTML = `<div class="view"><div class="card"><div class="empty">
      <div class="empty-ic">${icon('alert', 24)}</div>
      <div class="empty-title">${escapeHtml(t('app.name'))}</div>
      <p class="empty-sub">${escapeHtml(String(err?.message || err))}</p>
      <div class="empty-extra"><button type="button" class="btn btn-primary" onclick="location.reload()">${escapeHtml(t('common.reset'))}</button></div>
    </div></div></div>`;
  }
});

/* 切回前台时刷新一次时间敏感内容（日期跨天等） */
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.booted) return;
  const today = todayStr(new Date());
  if (state.route.name === 'dashboard' && state.ui.dashMonth && state.ui.dashMonth !== today.slice(0, 7)) {
    state.ui.dashMonth = today.slice(0, 7);
    renderView({ keepScroll: true });
  }
});

/* 供调试 / 自动化测试读取的非敏感状态（不含 token，不参与业务） */
window.__attendance = {
  version: APP_VERSION,
  get route() { return state.route.name; },
  get records() { return state.records.length; },
  get recordList() { return state.records; },
  get settings() { return state.settings; },
  get runtime() { return state.runtime; },
  fmtDuration: (mins) => fmtDuration(mins),
  createSnapshot: (reason) => ctx.createSnapshot(reason),
  listSnapshots: () => listSnapshots(),
  deleteSnapshot: (id) => ctx.deleteSnapshot(id),
  restoreFromSnapshot: (id, mode) => ctx.restoreFromSnapshot(id, mode),
  maybeAutoSnapshot: (reason) => ctx.maybeAutoSnapshot(reason),
};

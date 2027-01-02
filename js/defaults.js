import { BUILTIN_HOLIDAYS } from './holidays-data.js';
import { todayStr } from './calc.js';
import { LOGO_PRESET_IDS } from './icons.js';

export const APP_VERSION = '1.21.6';
export const DB_NAME = 'attendance-assistant';
export const DB_VERSION = 2;
export const DEFAULT_SERVICE_PORT = 47821;
export const REPO_URL = 'https://github.com/stellar1024/attendance-assistant';

/** 场景模板上限：自动快照份数与总字节（防 IndexedDB 被历史快照撑爆） */
export const SNAPSHOT_MAX_COUNT = 5;
export const SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;
/** 记录数较上次快照变化超过该值时自动打一份快照 */
export const SNAPSHOT_RECORD_DELTA = 20;
/** 自动快照间隔（毫秒）：7 天 */
export const SNAPSHOT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 新手场景模板 —— 引导第一步选择，自动带出作息 / 休息 / 标准工时 / 加班阈值。
 * 字段与 settings.work 对齐；未写的字段沿用默认值。
 * i18n 键：scene.<id>.name / scene.<id>.desc / scene.<id>.badge
 */
export const SCENE_TEMPLATES = [
  {
    id: 'standard',
    icon: 'briefcase',
    /* 标准朝九晚六 · 午休 1 小时 · 双休（第二休息放在下班之后，仅加班时扣晚餐） */
    work: {
      start: '09:00', end: '18:00', flexEnd: '09:00',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
      break2Enabled: true, break2Start: '18:00', break2End: '18:30',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeThreshold: 30,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
  },
  {
    id: 'early',
    icon: 'sunrise',
    /* 早八晚五半 · 午休 1.5 小时 · 双休 */
    work: {
      start: '08:00', end: '17:30', flexEnd: '08:00',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '17:30', break2End: '18:00',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeThreshold: 30,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
  },
  {
    id: 'flexible',
    icon: 'sunrise',
    /* 弹性到岗 · 10 点前不算迟到 · 午休 1.5 小时 · 双休（9:00–18:30 正好 8 小时） */
    work: {
      start: '09:00', end: '18:30', flexEnd: '10:00',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '18:30', break2End: '19:00',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeThreshold: 30,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
  },
  {
    id: 'flex9',
    icon: 'clock',
    /* 九点弹性 · 9:30 前到不算迟到 · 午休 1.5 小时 · 双休（9:00–18:30 正好 8 小时） */
    work: {
      start: '09:00', end: '18:30', flexEnd: '09:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '18:30', break2End: '19:00',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeThreshold: 30,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
  },
  {
    id: 'ninehalf',
    icon: 'briefcase',
    /* 朝九晚六半 · 午休 1.5 小时 · 双休 */
    work: {
      start: '09:00', end: '18:30', flexEnd: '09:00',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '18:30', break2End: '19:00',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeThreshold: 30,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
  },
  {
    id: 'flex10',
    icon: 'timer',
    /* 十点弹性 · 10:30 前到不算迟到 · 午休 1.5 小时 · 双休（10:00–19:30 正好 8 小时） */
    work: {
      start: '10:00', end: '19:30', flexEnd: '10:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '19:30', break2End: '20:00',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeThreshold: 30,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
  },
  {
    id: 'shift',
    icon: 'timer',
    /* 综合工时 / 轮班 · 12 小时长白班 · 做六休一 · 双段休息共 2 小时（在岗 12h − 休息 2h = 10h） */
    work: {
      start: '08:00', end: '20:00', flexEnd: '08:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
      break2Enabled: true, break2Start: '17:30', break2End: '18:30',
      break2AfterOvertime: true,
      standardMinutes: 600,
      overtimeThreshold: 60,
      overtimeCountsInTotal: false,
      workdayOtCounted: true, workdayOtRate: 0,
      restOtCounted: false, restOtRate: 2,
      holidayOtCounted: false, holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5, 6],
    },
  },
  {
    id: 'hourly',
    icon: 'clock',
    /* 小时工 / 兼职 · 半天 4 小时 · 无午休 · 每日按实际时长 */
    work: {
      start: '09:00', end: '13:00', flexEnd: '09:30',
      breakEnabled: false, breakStart: '12:00', breakEnd: '13:00',
      break2Enabled: true, break2Start: '17:30', break2End: '18:00',
      break2AfterOvertime: true,
      standardMinutes: 240,
      overtimeThreshold: 0,
      overtimeCountsInTotal: true,
      workdayOtCounted: true, workdayOtRate: 1,
      restOtCounted: true, restOtRate: 1,
      holidayOtCounted: true, holidayOtRate: 1,
      workdays: [1, 2, 3, 4, 5, 6],
    },
  },
];

export const SCENE_TEMPLATE_IDS = SCENE_TEMPLATES.map((x) => x.id);

export function getSceneTemplate(id) {
  return SCENE_TEMPLATES.find((x) => x.id === id) || null;
}

/**
 * 把场景模板套用到设置上（只覆盖 work 字段，其余设置保持不动）。
 * 返回新的 settings 对象；id 非法时返回 null。
 */
export function applySceneTemplate(settings, templateId) {
  const tpl = getSceneTemplate(templateId);
  if (!tpl) return null;
  const next = clone(settings || createDefaultSettings());
  next.work = { ...(next.work || {}), ...clone(tpl.work) };
  next.sceneTemplate = tpl.id;
  return normalizeSettings(next);
}

export const LINK_COLORS = ['#2F6BE0', '#1E9E83', '#D9772B', '#7C5CE0', '#C24D7A', '#0E8FA8'];

/**
 * 主体色（预置配色组）—— 覆盖 --accent / --brand / 焦点环 / Hero 渐变等一组变量。
 * 具体色值在 css/base.css 的 html[data-accent="…"] 中定义；这里只存 id 与默认项。
 * i18n 键：accent.<id>.name / accent.<id>.desc
 */
export const ACCENT_SCHEMES = [
  { id: 'jade', name: '青竹绿' },
  { id: 'blue', name: '深海蓝' },
  { id: 'violet', name: '暮山紫' },
  { id: 'amber', name: '琥珀橙' },
  { id: 'rose', name: '胭脂红' },
  { id: 'slate', name: '石墨灰' },
];
export const ACCENT_IDS = ACCENT_SCHEMES.map((x) => x.id);
export const DEFAULT_ACCENT = 'jade';

/**
 * 侧栏风格 —— 经典（默认）/ 紧凑 / 卡片。
 * 具体样式在 css/base.css 的 html[data-sidebar-style="…"] 中定义。
 * i18n 键：sidebarStyle.<id>.name / sidebarStyle.<id>.desc
 */
export const SIDEBAR_STYLES = [
  { id: 'classic', name: '经典' },
  { id: 'compact', name: '紧凑' },
  { id: 'card', name: '卡片' },
];
export const SIDEBAR_STYLE_IDS = SIDEBAR_STYLES.map((x) => x.id);
export const DEFAULT_SIDEBAR_STYLE = 'classic';

export const RECORD_PAGE_SIZES = [5, 10, 20, 50];
/* 默认按「锁屏 + 提醒」「番茄钟 + 倒计时」成对排列，两列逐行等高 */
export const TOOL_IDS = ['lock', 'reminders', 'pomodoro', 'countdown'];
const LEGACY_TOOL_ORDER = ['lock', 'pomodoro', 'countdown', 'reminders'];

export function defaultToolOrder() {
  return [...TOOL_IDS];
}

export function normalizeToolOrder(input) {
  if (!Array.isArray(input)) return defaultToolOrder();
  const seen = [];
  for (const id of input) {
    if (TOOL_IDS.includes(id) && !seen.includes(id)) seen.push(id);
  }
  if (seen.length !== TOOL_IDS.length) return defaultToolOrder();
  /* 1.0.3 的旧默认顺序迁移为新默认顺序（成对等高布局） */
  if (seen.join(',') === LEGACY_TOOL_ORDER.join(',')) return defaultToolOrder();
  return seen;
}

export function quickLinkDisplayName(link, locale = 'zh') {
  if (!link) return '';
  return locale === 'en' ? (link.nameEn || link.name || '') : (link.name || '');
}

export function quickLinkColor(link, index = 0, locale = 'zh') {
  const display = quickLinkDisplayName(link, locale);
  return LINK_COLORS[(index + (display.charCodeAt(0) || 0)) % LINK_COLORS.length];
}

export function uid(prefix = 'id') {
  const rnd = (globalThis.crypto && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
    : Math.random().toString(16).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rnd}`;
}

export function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function defaultReminders() {
  return [
    {
      id: 'builtin-work-start',
      builtin: 'workStart',
      label: '上班提醒',
      time: '08:50',
      days: [1, 2, 3, 4, 5],
      enabled: false,
    },
    {
      id: 'builtin-work-end',
      builtin: 'workEnd',
      label: '下班提醒',
      time: '18:05',
      days: [1, 2, 3, 4, 5],
      enabled: false,
    },
  ];
}

export function defaultQuickLinks() {
  return [
    { id: 'link-wecom', name: '企业微信', nameEn: 'WeCom', url: 'https://work.weixin.qq.com', builtin: true },
    { id: 'link-feishu', name: '飞书', nameEn: 'Feishu', url: 'https://www.feishu.cn', builtin: true },
    { id: 'link-dingtalk', name: '钉钉', nameEn: 'DingTalk', url: 'https://www.dingtalk.com', builtin: true },
    { id: 'link-tax', name: '个税', nameEn: 'IIT Portal', url: 'https://etax.chinatax.gov.cn', builtin: true },
  ];
}

/** 侧栏快捷操作：可拖拽排序，顺序保存在 settings.quickActionOrder */
export const QUICK_ACTION_IDS = ['ocr', 'add', 'import', 'report', 'lock', 'countdown', 'pomodoro'];

export function defaultQuickActionOrder() {
  return [...QUICK_ACTION_IDS];
}

function normalizeQuickActionOrder(input) {
  if (!Array.isArray(input)) return defaultQuickActionOrder();
  const seen = [];
  for (const id of input) {
    if (QUICK_ACTION_IDS.includes(id) && !seen.includes(id)) seen.push(id);
  }
  for (const id of QUICK_ACTION_IDS) {
    if (!seen.includes(id)) seen.push(id);
  }
  return seen;
}

export function createDefaultSettings() {
  return {
    version: 1,
    schemaRev: 3,
    profile: { name: '' },
    locale: 'zh',
    theme: 'light',
    decimalHours: false,
    decimalPrecision: 3,
    accentScheme: DEFAULT_ACCENT,
    sidebarStyle: DEFAULT_SIDEBAR_STYLE,
    /* 侧栏折叠为图标栏（仅桌面端生效，移动端仍为抽屉） */
    sidebarCollapsed: false,
    logo: null,
    logoPreset: 'classic',
    recordsPageSize: 10,
    toolOrder: defaultToolOrder(),
    quickActionOrder: defaultQuickActionOrder(),
    work: {
      start: '08:00',
      end: '17:30',
      flexEnd: '09:00',
      breakEnabled: true,
      breakStart: '12:00',
      breakEnd: '13:30',
      break2Enabled: true,
      break2Start: '17:30',
      break2End: '18:00',
      break2AfterOvertime: true,
      standardMinutes: 480,
      overtimeCountsInTotal: false,
      overtimeThreshold: 30,
      /* 加班口径三档：计入总工时 + 计薪倍率（0=义务不计薪 / 1 / 1.5 / 2 / 3 倍） */
      workdayOtCounted: true,
      workdayOtRate: 0,
      restOtCounted: true,
      restOtRate: 2,
      holidayOtCounted: true,
      holidayOtRate: 3,
      workdays: [1, 2, 3, 4, 5],
    },
    payday: { day: 15, adjust: 'previous' },
    periods: [],
    holidays: clone(BUILTIN_HOLIDAYS),
    reminders: defaultReminders(),
    quickLinks: defaultQuickLinks(),
    localServiceUrl: `http://127.0.0.1:${DEFAULT_SERVICE_PORT}`,
    trackingStartDate: todayStr(),
    importMap: null,
    lastBackupAt: null,
    sceneTemplate: null,
    lastSnapshotAt: null,
    snapshotAuto: true,
    folderBackupDir: null,
    /* 本月对账：已确认异常（按日期+类型）、月度工时单生成记录（按月份）、处理日志（按月份） */
    reconcile: { acks: {}, reports: {}, log: {} },
    onboarded: false,
    createdAt: new Date().toISOString(),
  };
}

/** 导入备份时补齐缺失字段，保证旧备份可用 */
export function normalizeSettings(input = {}) {
  const base = createDefaultSettings();
  const s = input && typeof input === 'object' ? input : {};
  const merged = {
    ...base,
    ...s,
    profile: { ...base.profile, ...(s.profile || {}) },
    work: { ...base.work, ...(s.work || {}) },
    payday: { ...base.payday, ...(s.payday || {}) },
    periods: Array.isArray(s.periods) ? s.periods : [],
    holidays: Array.isArray(s.holidays) ? s.holidays : base.holidays,
    reminders: Array.isArray(s.reminders) ? s.reminders : base.reminders,
    quickLinks: Array.isArray(s.quickLinks) ? s.quickLinks : base.quickLinks,
  };
  merged.work.workdays = Array.isArray(merged.work.workdays) && merged.work.workdays.length
    ? merged.work.workdays.filter((d) => d >= 1 && d <= 7)
    : [1, 2, 3, 4, 5];
  merged.work.standardMinutes = clampNumber(merged.work.standardMinutes, 30, 1440, 480);
  merged.work.overtimeThreshold = clampNumber(merged.work.overtimeThreshold ?? 30, 0, 240, 30);
  /* 加班口径三档迁移：旧备份仅有全局开关 overtimeCountsInTotal 时，三档同值迁移；
     两者皆缺（远古备份）则保留新默认值 */
  const srcWork = s.work || {};
  const hasLegacyOtSwitch = 'overtimeCountsInTotal' in srcWork;
  const legacyOtCount = Boolean(srcWork.overtimeCountsInTotal ?? merged.work.overtimeCountsInTotal);
  if (hasLegacyOtSwitch) {
    if (!('workdayOtCounted' in srcWork)) merged.work.workdayOtCounted = legacyOtCount;
    if (!('restOtCounted' in srcWork)) merged.work.restOtCounted = legacyOtCount;
    if (!('holidayOtCounted' in srcWork)) merged.work.holidayOtCounted = legacyOtCount;
  }
  merged.work.workdayOtCounted = Boolean(merged.work.workdayOtCounted);
  merged.work.restOtCounted = Boolean(merged.work.restOtCounted);
  merged.work.holidayOtCounted = Boolean(merged.work.holidayOtCounted);
  /* 一次性迁移（schemaRev < 2）：旧版本保存的设置里工作日加班开关默认关闭，
     升级后统一按新默认开启一次；用户之后手动关闭不受影响（已带 schemaRev） */
  const srcRev = Number(s.schemaRev) || 0;
  if (srcRev < 2 && srcWork.workdayOtCounted === false) merged.work.workdayOtCounted = true;
  /* 一次性迁移（schemaRev < 3）：修正旧场景模板里第二休息与正常班次重叠的问题。
     仅当当前规则与旧模板配置逐项完全一致时才修正，用户手动改过的规则不动。 */
  if (srcRev < 3) applyOldSceneFixes(merged.work);
  merged.schemaRev = 3;
  const otRate = (v, dflt) => { const n = Number(v); return [0, 1, 1.5, 2, 3].includes(n) ? n : dflt; };
  merged.work.workdayOtRate = otRate(merged.work.workdayOtRate, 0);
  merged.work.restOtRate = otRate(merged.work.restOtRate, 2);
  merged.work.holidayOtRate = otRate(merged.work.holidayOtRate, 3);
  merged.work.start = validTime(merged.work.start) ? merged.work.start : '08:00';
  merged.work.end = validTime(merged.work.end) ? merged.work.end : '17:30';
  merged.work.flexEnd = validTime(merged.work.flexEnd) ? merged.work.flexEnd : '09:00';
  merged.work.breakStart = validTime(merged.work.breakStart) ? merged.work.breakStart : '12:00';
  merged.work.breakEnd = validTime(merged.work.breakEnd) ? merged.work.breakEnd : '13:30';
  merged.work.break2Enabled = Boolean(merged.work.break2Enabled);
  merged.work.break2Start = validTime(merged.work.break2Start) ? merged.work.break2Start : '17:30';
  merged.work.break2End = validTime(merged.work.break2End) ? merged.work.break2End : '18:00';
  merged.work.break2AfterOvertime = merged.work.break2AfterOvertime !== false;
  merged.payday.day = clampNumber(merged.payday.day, 1, 31, 15);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(merged.trackingStartDate || ''))) merged.trackingStartDate = todayStr();
  if (!['previous', 'none'].includes(merged.payday.adjust)) merged.payday.adjust = 'previous';
  if (!['zh', 'en'].includes(merged.locale)) merged.locale = 'zh';
  if (!['light', 'dark'].includes(merged.theme)) merged.theme = 'light';
  merged.decimalHours = Boolean(merged.decimalHours);
  merged.decimalPrecision = [1, 2, 3].includes(Number(merged.decimalPrecision)) ? Number(merged.decimalPrecision) : 3;
  if (!ACCENT_IDS.includes(merged.accentScheme)) merged.accentScheme = DEFAULT_ACCENT;
  if (!SIDEBAR_STYLE_IDS.includes(merged.sidebarStyle)) merged.sidebarStyle = DEFAULT_SIDEBAR_STYLE;
  merged.sidebarCollapsed = Boolean(merged.sidebarCollapsed);
  if (typeof merged.logo !== 'string' || !merged.logo.trim()) merged.logo = null;
  if (!LOGO_PRESET_IDS.includes(merged.logoPreset)) merged.logoPreset = 'classic';
  const pageSize = Number(merged.recordsPageSize);
  merged.recordsPageSize = RECORD_PAGE_SIZES.includes(pageSize) ? pageSize : 10;
  merged.toolOrder = normalizeToolOrder(merged.toolOrder);
  merged.quickActionOrder = normalizeQuickActionOrder(merged.quickActionOrder);
  /* 表格导入的列映射记忆：{ date, clockIn, clockOut, leave, note } → 表头文本 */
  merged.importMap = normalizeImportMap(merged.importMap);
  merged.sceneTemplate = SCENE_TEMPLATE_IDS.includes(merged.sceneTemplate) ? merged.sceneTemplate : null;
  if (typeof merged.lastSnapshotAt !== 'string' || !merged.lastSnapshotAt) merged.lastSnapshotAt = null;
  merged.snapshotAuto = merged.snapshotAuto !== false;
  /* 对账状态：只接受纯对象，避免旧备份或脏数据把对账页拖垮 */
  const srcRecon = s.reconcile && typeof s.reconcile === 'object' ? s.reconcile : {};
  const objOr = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  merged.reconcile = {
    acks: objOr(srcRecon.acks),
    reports: objOr(srcRecon.reports),
    log: objOr(srcRecon.log),
  };
  return merged;
}

/**
 * 旧版场景模板的工时修正（schemaRev < 3）。
 * 旧模板把第二休息放在下班前（17:30–18:00）或班次中间，导致正常上下班被多扣 30–60 分钟。
 * 逐项完全匹配旧模板组合才修正，避免覆盖用户手动调整过的规则。
 */
const OLD_SCENE_FIXES = [
  {
    from: {
      start: '09:00', end: '18:00', flexEnd: '09:00',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
      break2Enabled: true, break2Start: '17:30', break2End: '18:00',
      standardMinutes: 480,
    },
    patch: { break2Start: '18:00', break2End: '18:30' },
  },
  {
    from: {
      start: '09:00', end: '18:00', flexEnd: '10:00',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '17:30', break2End: '18:00',
      standardMinutes: 480,
    },
    patch: { end: '18:30', break2Start: '18:30', break2End: '19:00' },
  },
  {
    from: {
      start: '09:00', end: '18:00', flexEnd: '09:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '17:30', break2End: '18:00',
      standardMinutes: 480,
    },
    patch: { end: '18:30', break2Start: '18:30', break2End: '19:00' },
  },
  {
    from: {
      start: '10:00', end: '19:00', flexEnd: '10:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
      break2Enabled: true, break2Start: '18:00', break2End: '18:30',
      standardMinutes: 480,
    },
    patch: { end: '19:30', break2Start: '19:30', break2End: '20:00' },
  },
  {
    from: {
      start: '08:00', end: '20:00', flexEnd: '08:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
      break2Enabled: true, break2Start: '17:30', break2End: '18:00',
      standardMinutes: 600,
    },
    patch: { break2End: '18:30' },
  },
];

function applyOldSceneFixes(work) {
  for (const { from, patch } of OLD_SCENE_FIXES) {
    const hit = Object.keys(from).every((key) => {
      if (key === 'standardMinutes') return Number(work[key]) === from[key];
      if (typeof from[key] === 'boolean') return Boolean(work[key]) === from[key];
      return String(work[key] ?? '') === from[key];
    });
    if (hit) {
      Object.assign(work, patch);
      return;
    }
  }
}

function normalizeImportMap(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  let any = false;
  for (const key of ['date', 'clockIn', 'clockOut', 'leave', 'note']) {
    const v = input[key];
    if (typeof v === 'string' && v.trim()) { out[key] = v.trim(); any = true; }
  }
  return any ? out : null;
}

function clampNumber(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}


export function validTime(v) {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

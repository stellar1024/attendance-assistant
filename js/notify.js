/**
 * 通知协调器：
 * - 桌面安装包（Pake / Tauri 壳）内：直接发系统通知，无需另装本机服务
 * - 本机服务在线时，由 Node 本地服务在后台准点触发系统通知（页面关闭也不丢）
 * - 其余场景退化为页面内的浏览器通知（页面需保持打开）
 */
import { t, reminderLabel } from './i18n.js';
import { timeToMinutes } from './calc.js';
import { DEFAULT_SERVICE_PORT } from './defaults.js';

const listeners = new Set();
let state = { connected: false, checkedAt: 0, platform: '', version: '', url: '' };
const lastBrowserReminder = new Map();

/* --------------------------- 桌面壳系统通知 --------------------------- */

/** 桌面壳（Pake / Tauri）原生桥；浏览器环境无此对象 */
function deskInvoke() {
  try {
    return window.__PAKE_NATIVE__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke || null;
  } catch {
    return null;
  }
}

export function inDesktopShell() {
  return typeof window !== 'undefined' && typeof deskInvoke() === 'function';
}

let deskPerm = null; // 'granted' | 'denied' | 'prompt' | 'unsupported' | null（未知）

/** 刷新桌面壳通知权限缓存；返回权限态字符串 */
export async function initDesktopNotify() {
  if (!inDesktopShell()) { deskPerm = 'unsupported'; return deskPerm; }
  try {
    const granted = await deskInvoke()('plugin:notification|is_permission_granted');
    deskPerm = granted === true ? 'granted' : granted === false ? 'denied' : 'prompt';
  } catch {
    deskPerm = 'unsupported';
  }
  return deskPerm;
}

export function desktopPermission() {
  return deskPerm || 'prompt';
}

export async function requestDesktopPermission() {
  if (!inDesktopShell()) return 'unsupported';
  try {
    const res = await deskInvoke()('plugin:notification|request_permission');
    deskPerm = res === 'granted' ? 'granted' : res === 'denied' ? 'denied' : 'prompt';
  } catch {
    deskPerm = 'unsupported';
  }
  return deskPerm;
}

async function showDesktopNotification(title, body) {
  try {
    await deskInvoke()('plugin:notification|notify', { options: { title, body } });
    return true;
  } catch {
    return false;
  }
}

/**
 * 同步窗口标题（含界面语言切换后的应用名）：
 * 先写 document.title（macOS 标签页标题跟随），再尝试桌面壳 set_title（原生标题栏）。
 */
export function syncDesktopTitle(title) {
  try {
    if (typeof document !== 'undefined') document.title = title;
  } catch { /* node 测试环境忽略 */ }
  if (!inDesktopShell()) return;
  try {
    const label = window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
    const args = label ? { label, title } : { title };
    deskInvoke()('plugin:window|set_title', args).catch(() => { /* 权限缺失时静默 */ });
  } catch { /* 忽略 */ }
}

export function onServiceChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getServiceState() {
  return { ...state };
}

function setState(patch) {
  const prev = state;
  state = { ...state, ...patch };
  if (prev.connected !== state.connected || prev.url !== state.url) {
    for (const fn of listeners) { try { fn(getServiceState()); } catch { /* ignore */ } }
  }
}

export function resolveServiceUrl(settings) {
  const configured = String(settings?.localServiceUrl || '').trim().replace(/\/+$/, '');
  const fallback = `http://127.0.0.1:${DEFAULT_SERVICE_PORT}`;
  const isDefault = !configured || configured === fallback || configured === `http://localhost:${DEFAULT_SERVICE_PORT}`;
  try {
    const loc = globalThis.location;
    /* 页面本身由本机服务托管时（任意端口），直接与同源服务通信，避免端口不一致 */
    if (isDefault && loc && loc.protocol === 'http:' && loc.port
      && (loc.hostname === '127.0.0.1' || loc.hostname === 'localhost')) {
      return loc.origin;
    }
  } catch { /* ignore */ }
  return configured || fallback;
}

async function fetchWithTimeout(url, options = {}, timeout = 2500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkService(settings) {
  const url = resolveServiceUrl(settings);
  try {
    const res = await fetchWithTimeout(`${url}/api/health`, { method: 'GET' }, 2000);
    if (!res.ok) throw new Error('not ok');
    const data = await res.json();
    if (!data || data.app !== 'attendance-assistant') throw new Error('not our service');
    setState({ connected: true, checkedAt: Date.now(), platform: data.platform || '', version: data.version || '', url });
    return true;
  } catch {
    setState({ connected: false, checkedAt: Date.now(), url });
    return false;
  }
}

/** 把「提醒 + 进行中的计时器」同步给本机服务；服务会持久化并准点触发 */
export async function syncJobs(settings, runtime) {
  const url = resolveServiceUrl(settings);
  const jobs = buildJobs(settings, runtime);
  try {
    const res = await fetchWithTimeout(`${url}/api/jobs/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobs }),
    }, 2500);
    if (!res.ok) throw new Error('sync failed');
    const data = await res.json();
    if (state.connected !== true || state.url !== url) setState({ connected: true, checkedAt: Date.now(), platform: data.platform || state.platform, version: data.version || state.version, url });
    return { ok: true, jobs };
  } catch {
    if (state.connected || state.url !== url) setState({ connected: false, checkedAt: Date.now(), url });
    return { ok: false, jobs };
  }
}

export function buildJobs(settings, runtime) {
  const jobs = [];
  for (const r of settings.reminders || []) {
    if (!r.enabled || !/^\d{2}:\d{2}$/.test(r.time || '') || !Array.isArray(r.days) || !r.days.length) continue;
    let body = t('tools.reminderBodyCustom');
    if (r.builtin === 'workStart') body = t('tools.reminderBodyStart');
    else if (r.builtin === 'workEnd') body = t('tools.reminderBodyEnd');
    jobs.push({
      id: `reminder:${r.id}`,
      kind: 'weekly',
      time: r.time,
      days: [...new Set(r.days)].sort(),
      title: reminderLabel(r),
      body,
    });
  }
  const p = runtime?.pomodoro;
  if (p && p.status === 'running' && p.endAt) {
    const isFocus = p.mode === 'focus';
    jobs.push({
      id: 'timer:pomodoro',
      kind: 'once',
      dueAt: new Date(p.endAt).toISOString(),
      title: t(isFocus ? 'tools.pomodoroDoneTitle' : 'tools.breakDoneTitle'),
      body: p.task ? `${t(isFocus ? 'tools.pomodoroDoneBody' : 'tools.breakDoneBody')} · ${p.task}` : t(isFocus ? 'tools.pomodoroDoneBody' : 'tools.breakDoneBody'),
    });
  }
  const c = runtime?.countdown;
  if (c && c.status === 'running' && c.endAt) {
    jobs.push({
      id: 'timer:countdown',
      kind: 'once',
      dueAt: new Date(c.endAt).toISOString(),
      title: t('tools.countdownDoneTitle'),
      body: t('tools.countdownDoneBody', { label: c.label || t('tools.countdownDefault') }),
    });
  }
  return jobs;
}

export async function sendTestNotification(settings) {
  /* 桌面壳：无需本机服务，直接发系统通知 */
  if (inDesktopShell()) {
    return showBrowserNotification(t('notify.testTitle'), t('notify.testBody'));
  }
  const url = resolveServiceUrl(settings);
  try {
    const res = await fetchWithTimeout(`${url}/api/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: t('notify.testTitle'), body: t('notify.testBody') }),
    }, 3000);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * 请求本机服务调用系统锁屏指令。
 * 服务离线、平台不支持或命令失败时返回 { ok: false }，由页面锁屏兜底。
 */
export async function requestSystemLock(settings) {
  const url = resolveServiceUrl(settings);
  try {
    const res = await fetchWithTimeout(`${url}/api/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }, 2500);
    if (!res.ok) return { ok: false };
    const data = await res.json();
    if (data && data.ok === true) return { ok: true, channel: data.channel || '' };
    return { ok: false, error: data?.error || '' };
  } catch {
    return { ok: false };
  }
}

/* ------------------------- 浏览器通知（兜底） ------------------------- */

export function browserPermission() {
  if (inDesktopShell()) return desktopPermission();
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

export async function requestBrowserPermission() {
  if (inDesktopShell()) return requestDesktopPermission();
  if (typeof Notification === 'undefined') return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export async function showBrowserNotification(title, body, tag = 'attendance') {
  /* 桌面壳优先：直接发系统通知（WKWebView 无网页通知，必须走原生通道） */
  if (inDesktopShell()) {
    if (desktopPermission() !== 'granted') return false;
    return showDesktopNotification(title, body);
  }
  if (browserPermission() !== 'granted') return false;
  const opts = {
    body,
    tag,
    renotify: true,
    icon: new URL('../icons/icon-192.png', import.meta.url).href,
    badge: new URL('../icons/badge-72.png', import.meta.url).href,
    data: { url: new URL('../index.html#/tools', import.meta.url).href },
  };
  try {
    if (navigator.serviceWorker?.ready) {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) => setTimeout(() => reject(new Error('sw timeout')), 800)),
      ]);
      if (reg?.showNotification) {
        await reg.showNotification(title, opts);
        return true;
      }
    }
  } catch { /* fall through */ }
  try {
    const n = new Notification(title, opts);
    n.onclick = () => { try { window.focus(); n.close(); } catch { /* ignore */ } };
    return true;
  } catch {
    return false;
  }
}

/** 本机服务在线时由服务发系统通知；离线时页面兜底。返回是否使用了浏览器通知 */
export async function notifyExternal(title, body, tag) {
  if (state.connected) return false;
  return showBrowserNotification(title, body, tag);
}

/**
 * 浏览器兜底提醒调度：每 tick 调用；本机服务在线时不重复弹浏览器通知
 * @returns {Array<{id:string,title:string,body:string}>} 本次触发的提醒（用于页内提示）
 */
export async function tickBrowserReminders(settings, today, nowMin, isoWeekdayNum) {
  const fired = [];
  if (state.connected) return fired;
  for (const r of settings.reminders || []) {
    if (!r.enabled || !Array.isArray(r.days) || !r.days.includes(isoWeekdayNum)) continue;
    const target = timeToMinutes(r.time);
    if (target === null) continue;
    if (nowMin < target || nowMin > target + 2) continue;
    const key = `${r.id}:${today}`;
    if (lastBrowserReminder.get(r.id) === key) continue;
    lastBrowserReminder.set(r.id, key);
    let body = t('tools.reminderBodyCustom');
    if (r.builtin === 'workStart') body = t('tools.reminderBodyStart');
    else if (r.builtin === 'workEnd') body = t('tools.reminderBodyEnd');
    const title = reminderLabel(r);
    const shown = await showBrowserNotification(title, body, `reminder-${r.id}`);
    fired.push({ id: r.id, title, body, shown });
  }
  return fired;
}

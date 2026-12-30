/**
 * 安装与分享 —— PWA 安装引导（beforeinstallprompt）与分享链接复制。
 * 纯浏览器侧工具：平台判定为纯函数，便于单元测试；提示捕获与复制仅在调用时触碰 DOM。
 */

/** 依据 UA 判断安装引导的目标平台：'ios' | 'android' | 'desktop' */
export function detectInstallPlatform(ua = '') {
  const s = String(ua || '');
  if (/Android/i.test(s)) return 'android';
  if (/iPhone|iPad|iPod/i.test(s)) return 'ios';
  return 'desktop';
}

/** 是否已运行在独立窗口（PWA / 桌面壳）中 */
export function isStandalone() {
  try {
    if (typeof navigator !== 'undefined' && navigator.standalone === true) return true;
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(display-mode: standalone)').matches;
  } catch {
    return false;
  }
}

let deferredPrompt = null;
let installedFlag = false;
const listeners = new Set();

function emit() {
  const state = getInstallState();
  listeners.forEach((fn) => { try { fn(state); } catch { /* 忽略订阅者异常 */ } });
}

/** 捕获浏览器的安装提示事件（需在页面加载早期调用一次） */
export function captureInstallPrompt() {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installedFlag = true;
    emit();
  });
}

/** 当前安装状态 */
export function getInstallState() {
  return {
    canPrompt: Boolean(deferredPrompt),
    installed: installedFlag || isStandalone(),
  };
}

/** 订阅安装状态变化，返回取消订阅函数 */
export function onInstallStateChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 触发浏览器一键安装弹窗；返回 { ok, reason } */
export async function triggerInstall() {
  if (!deferredPrompt) return { ok: false, reason: 'unavailable' };
  const promptEvt = deferredPrompt;
  deferredPrompt = null;
  try {
    promptEvt.prompt();
    const choice = await promptEvt.userChoice;
    emit();
    return { ok: choice?.outcome === 'accepted', reason: choice?.outcome || 'dismissed' };
  } catch {
    emit();
    return { ok: false, reason: 'error' };
  }
}

/** 复制分享链接（clipboard API 兼容回退），返回是否成功 */
export async function copyShareLink(url) {
  const text = String(url || '');
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 回退到 execCommand */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 当前可分享的应用链接（去掉 hash 路由参数） */
export function shareableUrl() {
  try {
    return `${location.origin}${location.pathname}`;
  } catch {
    return '';
  }
}

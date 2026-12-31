/** 通用 UI：Toast、Modal、确认框、下载与转义 */
import { icon } from './icons.js';
import { t } from './i18n.js';

export function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function qs(sel, root = document) { return root.querySelector(sel); }
export function qsa(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

export function debounce(fn, ms = 200) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.flush = (...args) => { clearTimeout(timer); fn(...args); };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function uidSafe() {
  return Math.random().toString(36).slice(2, 9);
}

/* ------------------------------- Toast ------------------------------- */

let toastSeq = 0;
export function toast(message, type = 'success', duration = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const id = `toast-${++toastSeq}`;
  const ic = type === 'error' ? 'alert' : type === 'info' ? 'info' : 'check';
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.id = id;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-ic">${icon(ic, 16, 2.2)}</span><span class="toast-msg">${escapeHtml(message)}</span>`;
  root.appendChild(el);
  while (root.children.length > 3) root.firstElementChild?.remove();
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 260);
  }, duration);
}

/* ------------------------------- Modal ------------------------------- */

const modalStack = [];

function onKeydown(e) {
  if (!modalStack.length) return;
  const top = modalStack[modalStack.length - 1];
  if (e.key === 'Escape' && top.dismissible) {
    e.preventDefault();
    top.close();
    return;
  }
  if (e.key === 'Tab') {
    const focusables = qsa(
      'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      top.modal,
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}
document.addEventListener('keydown', onKeydown);

/**
 * @param {{title?:string, subtitle?:string, body?:string, footer?:string, size?:'sm'|'md'|'lg'|'xl', className?:string, dismissible?:boolean, onClose?:Function, icon?:string}} opts
 */
export function openModal(opts = {}) {
  const {
    title = '', subtitle = '', body = '', footer = '', size = 'md', className = '',
    dismissible = true, onClose = null, icon: iconName = '',
  } = opts;
  const root = document.getElementById('modal-root');
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const titleId = `modal-title-${uidSafe()}`;
  backdrop.innerHTML = `
    <div class="modal modal-${size} ${className}" role="dialog" aria-modal="true" ${title ? `aria-labelledby="${titleId}"` : ''} tabindex="-1">
      ${title || subtitle ? `
        <div class="modal-head">
          <div class="modal-head-text">
            ${title ? `<h2 class="modal-title" id="${titleId}">${iconName ? `<span class="modal-title-ic">${icon(iconName, 18)}</span>` : ''}${escapeHtml(title)}</h2>` : ''}
            ${subtitle ? `<p class="modal-sub">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          ${dismissible ? `<button type="button" class="icon-btn modal-x" data-modal-close aria-label="${escapeHtml(t('common.close'))}">${icon('x', 18)}</button>` : ''}
        </div>` : ''}
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-footer">${footer}</div>` : ''}
    </div>`;
  root.appendChild(backdrop);
  const modal = backdrop.querySelector('.modal');
  const bodyEl = backdrop.querySelector('.modal-body');
  const footerEl = backdrop.querySelector('.modal-footer');
  let closed = false;
  let previousFocus = document.activeElement;

  const controller = {
    backdrop, modal, body: bodyEl, footer: footerEl, dismissible,
    setBody(html) { bodyEl.innerHTML = html; },
    setFooter(html) { if (footerEl) footerEl.innerHTML = html; },
    close(result) {
      if (closed) return;
      closed = true;
      const i = modalStack.indexOf(controller);
      if (i >= 0) modalStack.splice(i, 1);
      backdrop.classList.remove('show');
      setTimeout(() => backdrop.remove(), 180);
      if (!modalStack.length) document.body.classList.remove('modal-open');
      try { previousFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
      onClose?.(result);
    },
  };

  modalStack.push(controller);
  document.body.classList.add('modal-open');

  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop && dismissible) controller.close();
  });
  backdrop.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', () => controller.close()));

  /* 立即聚焦，避免延迟到下一帧时抢走用户/自动化正在输入的焦点；若此刻元素尚不可聚焦，再在下一帧补一次 */
  const autofocus = modal.querySelector('[autofocus]');
  const focusNow = () => {
    const target = (autofocus && modal.contains(autofocus)) ? autofocus : modal;
    try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
  };
  if (!modal.contains(document.activeElement)) focusNow();
  requestAnimationFrame(() => {
    backdrop.classList.add('show');
    if (!modal.contains(document.activeElement)) focusNow();
  });

  return controller;
}

export function confirmDialog({
  title, message, confirmText, cancelText, danger = false, iconName = '', onConfirm, onCancel, dismissible = true,
}) {
  const ctrl = openModal({
    title,
    size: 'sm',
    icon: iconName,
    dismissible,
    body: `<div class="confirm-body"><p>${message}</p></div>`,
    footer: `
      <button type="button" class="btn btn-ghost" data-act="cancel">${escapeHtml(cancelText || t('common.cancel'))}</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${escapeHtml(confirmText || t('common.confirm'))}</button>`,
  });
  ctrl.footer.querySelector('[data-act="cancel"]').addEventListener('click', () => {
    ctrl.close();
    onCancel?.();
  });
  ctrl.footer.querySelector('[data-act="ok"]').addEventListener('click', () => {
    ctrl.close('ok');
    onConfirm?.();
  });
  return ctrl;
}

/* ------------------------------ File utils ------------------------------ */

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(text, filename, mime = 'text/plain;charset=utf-8') {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

export function pickFile({ accept = '*/*', multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      input.remove();
      resolve(files);
    }, { once: true });
    input.click();
  });
}

export function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('read error'));
    reader.readAsText(file, 'utf-8');
  });
}

export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('read error'));
    reader.readAsDataURL(file);
  });
}

/** 将上传的 Logo 压缩为 256px 以内的 PNG / 保持 SVG 原样 */
export async function processLogoFile(file) {
  if (!file || !/^image\/(png|jpeg|jpg|webp|svg\+xml|gif)$/i.test(file.type)) throw new Error('invalid');
  const dataUrl = await readFileAsDataURL(file);
  if (file.type === 'image/svg+xml') {
    if (dataUrl.length > 300000) throw new Error('too-large');
    return dataUrl;
  }
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('decode'));
    im.src = dataUrl;
  });
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const ox = Math.round((size - w) / 2);
  const oy = Math.round((size - h) / 2);
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(img, ox, oy, w, h);
  return canvas.toDataURL('image/png');
}

export function renderEmpty(iconName, title, sub = '', extra = '') {
  return `<div class="empty">
    <div class="empty-ic">${icon(iconName, 24)}</div>
    <div class="empty-title">${escapeHtml(title)}</div>
    ${sub ? `<p class="empty-sub">${escapeHtml(sub)}</p>` : ''}
    ${extra ? `<div class="empty-extra">${extra}</div>` : ''}
  </div>`;
}

export function debounceInput(fn, ms = 300) {
  return debounce(fn, ms);
}

/**
 * 指针拖拽排序（鼠标 / 触摸统一）：按住手柄上下（或网格内）拖动调整顺序。
 * @param {HTMLElement} container 排序容器
 * @param {{ itemSelector: string, handleSelector: string, onEnd?: () => void }} opts
 * @returns {() => void} 解绑函数
 */
export function enableDragSort(container, { itemSelector, handleSelector, onEnd }) {
  if (!container) return () => {};
  let drag = null;

  const onMove = (e) => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.startX) < 4 && Math.abs(e.clientY - drag.startY) < 4) return;
    drag.moved = true;
    e.preventDefault();
    const siblings = [...container.querySelectorAll(itemSelector)].filter((el) => el !== drag.item);
    let best = null;
    let bestDist = Infinity;
    let after = false;
    for (const sib of siblings) {
      const r = sib.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dist = Math.hypot(e.clientX - cx, (e.clientY - cy) * 1.4);
      if (dist < bestDist) {
        bestDist = dist;
        best = sib;
        const dy = e.clientY - cy;
        /* 纵向列表按 Y 判定前后；同一行（网格）时按 X 判定 */
        after = dy > 2 ? true : dy < -2 ? false : e.clientX > cx;
      }
    }
    if (!best) return;
    const ref = after ? best.nextSibling : best;
    if (ref === drag.item) return;
    container.insertBefore(drag.item, ref);
  };

  const onUp = () => {
    if (!drag) return;
    const { item, moved } = drag;
    drag = null;
    item.classList.remove('dragging');
    container.classList.remove('drag-sorting');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    if (moved) {
      /* 拖拽结束后抑制紧跟着的 click，避免误触发按钮动作 */
      const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      container.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => container.removeEventListener('click', stop, true), 80);
      onEnd?.();
    }
  };

  const onDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    const handle = e.target?.closest?.(handleSelector);
    if (!handle || !container.contains(handle)) return;
    const item = handle.closest(itemSelector);
    if (!item || !container.contains(item)) return;
    e.preventDefault();
    drag = { item, startX: e.clientX, startY: e.clientY, moved: false };
    item.classList.add('dragging');
    container.classList.add('drag-sorting');
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  container.addEventListener('pointerdown', onDown);
  return () => {
    container.removeEventListener('pointerdown', onDown);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };
}

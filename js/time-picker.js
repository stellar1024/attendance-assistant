/**
 * 自定义时间选择器（浮层下拉）。
 * 桌面打包 WebView 里 input[type=time] 往往没有可用的原生选择器、只能键入数字，
 * 这里统一用自绘浮层：点输入框任意位置弹出「时 / 分」两列直接选，全端一致。
 * 高亮选择 → 点「确定」写回 input 并派发 input / change 事件，与原生输入行为兼容。
 */
import { pad2 } from './calc.js';
import { t } from './i18n.js';

/* 浮层最小宽度：容纳底部按钮（现宽度跟随时间输入框） */
const POP_MIN_W = 190;

let pop = null;
let activeInput = null;
let popRefs = null;

function parseValue(v) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || ''));
  if (!m) return { h: null, m: null };
  return { h: Number(m[1]), m: Number(m[2]) };
}

function closePicker() {
  if (!pop) return;
  pop.remove();
  pop = null;
  activeInput = null;
  popRefs = null;
}

function commit(input, h, m) {
  const value = h == null ? '' : `${pad2(h)}:${pad2(m == null ? 0 : m)}`;
  closePicker();
  if (input.value !== value) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function buildOption(kind, val, active) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `time-pop-opt${active ? ' active' : ''}`;
  btn.dataset.tpKind = kind;
  btn.dataset.tpVal = String(val);
  btn.textContent = pad2(val);
  return btn;
}

function selectedVal(col) {
  const b = col.querySelector('.time-pop-opt.active');
  return b ? Number(b.dataset.tpVal) : null;
}

function positionPop(pop, input) {
  const r = input.getBoundingClientRect();
  /* 浮层宽度跟随时间输入框（请假时段等窄输入框也一致），极窄时保底 190px 容纳底部按钮 */
  const w = Math.max(POP_MIN_W, Math.min(Math.round(r.width), window.innerWidth - 16));
  const h = pop.offsetHeight || 300;
  const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 8));
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.width = `${w}px`;
}

function scrollColTo(col, btn) {
  if (!col || !btn) return;
  col.scrollTop = btn.offsetTop - col.clientHeight / 2 + btn.offsetHeight / 2;
}

/**
 * 打开时间选择浮层。同一输入框重复调用保持打开（写值后自动关闭）。
 * @param {HTMLInputElement} input
 * @returns {boolean}
 */
export function openTimePicker(input) {
  if (!input || input.disabled || input.readOnly || input.type !== 'time') return false;
  if (pop && activeInput === input) return true;
  closePicker();
  activeInput = input;
  const cur = parseValue(input.value);
  const now = new Date();
  const initH = cur.h == null ? now.getHours() : cur.h;
  const initM = cur.m == null ? now.getMinutes() : cur.m;

  pop = document.createElement('div');
  pop.className = 'time-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t('timePicker.title'));
  const cols = document.createElement('div');
  cols.className = 'time-pop-cols';
  const hCol = document.createElement('div');
  hCol.className = 'time-pop-col';
  for (let h = 0; h < 24; h += 1) hCol.appendChild(buildOption('h', h, h === initH));
  const mCol = document.createElement('div');
  mCol.className = 'time-pop-col';
  for (let m = 0; m < 60; m += 1) mCol.appendChild(buildOption('m', m, m === initM));
  cols.appendChild(hCol);
  cols.appendChild(mCol);
  pop.appendChild(cols);

  const foot = document.createElement('div');
  foot.className = 'time-pop-foot';
  foot.innerHTML = `
    <button type="button" class="btn btn-ghost btn-sm" data-tp-now>${t('timePicker.now')}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-tp-clear>${t('timePicker.clear')}</button>
    <span class="flex-spacer"></span>
    <button type="button" class="btn btn-primary btn-sm" data-tp-ok>${t('timePicker.ok')}</button>`;
  pop.appendChild(foot);

  document.body.appendChild(pop);
  positionPop(pop, input);
  scrollColTo(hCol, hCol.querySelector('.active'));
  scrollColTo(mCol, mCol.querySelector('.active'));
  popRefs = { hCol, mCol };
  try { input.focus({ preventScroll: true }); } catch { /* ignore */ }

  pop.addEventListener('click', (e) => {
    const opt = e.target.closest('.time-pop-opt');
    if (opt) {
      const col = opt.dataset.tpKind === 'h' ? hCol : mCol;
      col.querySelectorAll('.time-pop-opt').forEach((b) => b.classList.toggle('active', b === opt));
      return;
    }
    if (e.target.closest('[data-tp-now]')) {
      const n = new Date();
      commit(input, n.getHours(), n.getMinutes());
      return;
    }
    if (e.target.closest('[data-tp-clear]')) {
      commit(input, null, null);
      return;
    }
    if (e.target.closest('[data-tp-ok]')) {
      commit(input, selectedVal(hCol), selectedVal(mCol));
    }
  });

  return true;
}

export function isTimePickerOpen() {
  return Boolean(pop);
}

/* 全局托管：任何 input[type=time] 点击即弹出（替代原生 showPicker，全端一致） */
export function initTimePicker() {
  /* 拦截按下：阻止移动端弹出系统选择器 / 桌面端抢焦点，改用统一浮层 */
  document.addEventListener('pointerdown', (e) => {
    const input = e.target?.closest?.('input[type="time"]');
    if (input && !input.disabled && !input.readOnly) e.preventDefault();
  }, true);
  document.addEventListener('click', (e) => {
    const input = e.target?.closest?.('input[type="time"]');
    if (input) openTimePicker(input);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pop) {
      e.preventDefault();
      closePicker();
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return;
    const input = e.target?.closest?.('input[type="time"]');
    if (input) {
      e.preventDefault();
      openTimePicker(input);
    }
  });
  /* 点击浮层与时间输入框之外 → 关闭 */
  document.addEventListener('pointerdown', (e) => {
    if (!pop) return;
    if (pop.contains(e.target)) return;
    if (e.target?.closest?.('input[type="time"]')) return;
    closePicker();
  });
  /* 滚动 / 缩放时跟随输入框重新定位 */
  const reposition = () => {
    if (pop && activeInput && activeInput.isConnected) positionPop(pop, activeInput);
    else if (pop) closePicker();
  };
  window.addEventListener('resize', reposition);
  document.addEventListener('scroll', reposition, true);
}

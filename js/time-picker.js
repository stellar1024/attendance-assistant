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
 * @param {{ focus?: boolean }} [options] 触摸打开时不聚焦输入框（避免部分安卓浏览器在聚焦时再唤起原生选择器 / 软键盘）
 * @returns {boolean}
 */
export function openTimePicker(input, options = {}) {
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
  if (options.focus !== false) {
    try { input.focus({ preventScroll: true }); } catch { /* ignore */ }
  }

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
  /* 只接管可用的时间输入框（禁用 / 只读 / 非时间类型一律放行给原生） */
  const timeInputOf = (target) => {
    const input = target?.closest?.('input[type="time"]');
    if (!input || input.disabled || input.readOnly) return null;
    return input;
  };

  /* 拦截按下：阻止移动端抢焦点 / 桌面端文字选区，改用统一浮层 */
  document.addEventListener('pointerdown', (e) => {
    if (timeInputOf(e.target)) e.preventDefault();
  }, true);

  /* 触摸端 tap：在 touchend 就取消默认行为，不再派发合成 click——安卓 Chrome / iOS Safari
     的原生时间对话框由这次 click 的默认行为唤起，这里掐断后只剩自绘浮层一个。
     记录起点，只有未移动的轻触才算 tap，滚动列表经过输入框时不误弹。 */
  let touchStart = null;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { touchStart = null; return; }
    const input = timeInputOf(e.target);
    const touch = e.touches[0];
    touchStart = input ? { input, x: touch.clientX, y: touch.clientY } : null;
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!touchStart) return;
    const touch = e.touches[0];
    if (!touch || Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y) > 10) touchStart = null;
  }, { capture: true, passive: true });
  document.addEventListener('touchcancel', () => { touchStart = null; }, true);
  document.addEventListener('touchend', (e) => {
    const start = touchStart;
    touchStart = null;
    if (!start || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) return;
    if (!start.input.isConnected) return;
    e.preventDefault(); /* 取消合成 click → 原生时间选择器不会被唤起 */
    openTimePicker(start.input, { focus: false });
  }, { capture: true, passive: false });

  /* 鼠标 / 触控笔 / 键盘激活的 click：先取消默认行为再弹浮层。
     click 默认行为正是浏览器唤起原生时间选择器的入口（安卓 Chrome 点输入框、桌面 Chrome 点右侧时钟图标都会走这里），
     preventDefault 之后原生对话框不再出现；触摸端已在 touchend 处理，若仍有 click 到达，openTimePicker 会幂等复用。 */
  document.addEventListener('click', (e) => {
    const input = timeInputOf(e.target);
    if (!input) return;
    e.preventDefault();
    const fromTouch = Boolean(e.sourceCapabilities?.firesTouchEvents);
    openTimePicker(input, { focus: !fromTouch });
  }, true);

  /* 键盘：捕获阶段先于弹窗的 Esc 关闭逻辑处理，浮层打开时只关浮层、不误关编辑弹窗；
     Enter / 空格 / 方向键唤起选择器 */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pop) {
      e.preventDefault();
      e.stopPropagation();
      closePicker();
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return;
    const input = timeInputOf(e.target);
    if (input) {
      e.preventDefault();
      openTimePicker(input);
    }
  }, true);

  /* 点击浮层与时间输入框之外 → 关闭 */
  document.addEventListener('pointerdown', (e) => {
    if (!pop) return;
    if (pop.contains(e.target)) return;
    if (timeInputOf(e.target)) return;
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

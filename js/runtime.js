/** 计时器运行时状态（番茄钟 / 倒计时）：保存在本机，并同步给本机提醒服务 */
import { todayStr } from './calc.js';

export const RUNTIME_KEY = 'aa_runtime_v1';
export const POMODORO_PRESETS = { focus: 25 * 60000, short: 5 * 60000, long: 15 * 60000 };

function newPomodoro(mode = 'focus') {
  return { mode, status: 'idle', endAt: null, remainingMs: POMODORO_PRESETS[mode] || POMODORO_PRESETS.focus, totalMs: POMODORO_PRESETS[mode] || POMODORO_PRESETS.focus, task: '', cycles: 0 };
}

export function defaultRuntime(now = new Date()) {
  return {
    pomodoro: newPomodoro('focus'),
    countdown: { status: 'idle', endAt: null, remainingMs: 0, totalMs: 0, durationMs: 10 * 60000, label: '' },
    focusDone: { date: todayStr(now), count: 0 },
    /* 侧栏迷你计时展示用：最近一次启动的计时器（'pomodoro' | 'countdown' | null） */
    lastStarted: null,
  };
}

export function loadRuntime(now = new Date()) {
  let rt = defaultRuntime(now);
  try {
    const raw = localStorage.getItem(RUNTIME_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      rt = {
        pomodoro: { ...rt.pomodoro, ...(parsed.pomodoro || {}) },
        countdown: { ...rt.countdown, ...(parsed.countdown || {}) },
        focusDone: { ...rt.focusDone, ...(parsed.focusDone || {}) },
        lastStarted: parsed.lastStarted ?? null,
      };
    }
  } catch { /* ignore corrupted runtime */ }
  validateRuntime(rt);
  const ended = tickRuntime(rt, now);
  try { localStorage.setItem(RUNTIME_KEY, JSON.stringify(rt)); } catch { /* ignore */ }
  return { runtime: rt, ended };
}

function validateRuntime(rt) {
  if (!['focus', 'short', 'long'].includes(rt.pomodoro.mode)) rt.pomodoro.mode = 'focus';
  if (!['idle', 'running', 'paused'].includes(rt.pomodoro.status)) rt.pomodoro.status = 'idle';
  if (!['idle', 'running', 'paused'].includes(rt.countdown.status)) rt.countdown.status = 'idle';
  const pTotal = POMODORO_PRESETS[rt.pomodoro.mode];
  if (!Number.isFinite(rt.pomodoro.totalMs) || rt.pomodoro.totalMs <= 0) rt.pomodoro.totalMs = pTotal;
  if (!Number.isFinite(rt.pomodoro.remainingMs) || rt.pomodoro.remainingMs < 0) rt.pomodoro.remainingMs = rt.pomodoro.totalMs;
  if (!Number.isFinite(rt.countdown.durationMs) || rt.countdown.durationMs <= 0) rt.countdown.durationMs = 10 * 60000;
  if (!Number.isFinite(rt.countdown.totalMs) || rt.countdown.totalMs < 0) rt.countdown.totalMs = 0;
  if (!Number.isFinite(rt.countdown.remainingMs) || rt.countdown.remainingMs < 0) rt.countdown.remainingMs = 0;
  if (typeof rt.pomodoro.task !== 'string') rt.pomodoro.task = '';
  if (typeof rt.countdown.label !== 'string') rt.countdown.label = '';
  if (!Number.isFinite(rt.focusDone.count) || rt.focusDone.count < 0) rt.focusDone.count = 0;
  if (!rt.focusDone.date) rt.focusDone.date = todayStr();
  if (rt.lastStarted !== 'pomodoro' && rt.lastStarted !== 'countdown') rt.lastStarted = null;
}

export function saveRuntime(rt) {
  try { localStorage.setItem(RUNTIME_KEY, JSON.stringify(rt)); } catch { /* ignore quota */ }
}

export function pomodoroModeMs(mode) {
  return POMODORO_PRESETS[mode] || POMODORO_PRESETS.focus;
}

/** 按已过时间推进；返回刚刚结束的计时器列表 */
export function tickRuntime(rt, now = new Date()) {
  const nowMs = now.getTime();
  const ended = [];
  const today = todayStr(now);
  if (rt.focusDone.date !== today) rt.focusDone = { date: today, count: 0 };

  const p = rt.pomodoro;
  if (p.status === 'running' && p.endAt && nowMs >= p.endAt) {
    const endedMode = p.mode;
    if (endedMode === 'focus') {
      const day = todayStr(new Date(p.endAt));
      if (rt.focusDone.date === day) rt.focusDone.count += 1;
      else rt.focusDone = { date: day, count: 1 };
      p.cycles = (p.cycles || 0) + 1;
      p.mode = p.cycles % 4 === 0 ? 'long' : 'short';
    } else {
      if (endedMode === 'long') p.cycles = 0;
      p.mode = 'focus';
    }
    p.status = 'idle';
    p.endAt = null;
    p.totalMs = pomodoroModeMs(p.mode);
    p.remainingMs = p.totalMs;
    ended.push({ type: 'pomodoro', endedMode });
  } else if (p.status === 'running' && p.endAt) {
    p.remainingMs = Math.max(0, p.endAt - nowMs);
  }

  const c = rt.countdown;
  if (c.status === 'running' && c.endAt && nowMs >= c.endAt) {
    c.status = 'idle';
    c.endAt = null;
    c.remainingMs = 0;
    ended.push({ type: 'countdown' });
  } else if (c.status === 'running' && c.endAt) {
    c.remainingMs = Math.max(0, c.endAt - nowMs);
  }
  return ended;
}

/* ----------------------------- Pomodoro ----------------------------- */

export function switchPomodoroMode(rt, mode) {
  if (!POMODORO_PRESETS[mode]) return;
  rt.pomodoro = { ...rt.pomodoro, mode, status: 'idle', endAt: null, totalMs: POMODORO_PRESETS[mode], remainingMs: POMODORO_PRESETS[mode] };
}

export function startOrResumePomodoro(rt, now = new Date()) {
  const p = rt.pomodoro;
  if (p.status === 'running') return;
  if (p.status === 'paused') {
    p.endAt = now.getTime() + Math.max(0, p.remainingMs);
    p.status = 'running';
    rt.lastStarted = 'pomodoro';
    return;
  }
  const total = pomodoroModeMs(p.mode);
  p.totalMs = total;
  p.remainingMs = total;
  p.endAt = now.getTime() + total;
  p.status = 'running';
  rt.lastStarted = 'pomodoro';
}

export function pausePomodoro(rt, now = new Date()) {
  const p = rt.pomodoro;
  if (p.status !== 'running' || !p.endAt) return;
  p.remainingMs = Math.max(0, p.endAt - now.getTime());
  p.endAt = null;
  p.status = 'paused';
}

export function resetPomodoro(rt) {
  const p = rt.pomodoro;
  const total = pomodoroModeMs(p.mode);
  p.status = 'idle';
  p.endAt = null;
  p.totalMs = total;
  p.remainingMs = total;
}

/* ----------------------------- Countdown ----------------------------- */

export function setCountdownConfig(rt, { durationMs, label }) {
  const c = rt.countdown;
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
    c.durationMs = Math.min(durationMs, 24 * 3600000);
  }
  if (label !== undefined) c.label = String(label).slice(0, 60);
  if (c.status === 'idle') {
    c.totalMs = c.durationMs;
    c.remainingMs = 0;
  }
}

export function startOrResumeCountdown(rt, now = new Date()) {
  const c = rt.countdown;
  if (c.status === 'running') return;
  if (c.status === 'paused') {
    const remaining = Math.max(1, c.remainingMs);
    c.endAt = now.getTime() + remaining;
    c.status = 'running';
    rt.lastStarted = 'countdown';
    return;
  }
  const dur = Math.max(1, c.durationMs);
  c.totalMs = dur;
  c.remainingMs = dur;
  c.endAt = now.getTime() + dur;
  c.status = 'running';
  rt.lastStarted = 'countdown';
}

export function pauseCountdown(rt, now = new Date()) {
  const c = rt.countdown;
  if (c.status !== 'running' || !c.endAt) return;
  c.remainingMs = Math.max(0, c.endAt - now.getTime());
  c.endAt = null;
  c.status = 'paused';
}

export function resetCountdown(rt) {
  const c = rt.countdown;
  c.status = 'idle';
  c.endAt = null;
  c.remainingMs = 0;
  c.totalMs = 0;
}

/**
 * 侧栏 / 胶囊应展示的活动计时器：最近启动的优先，其次任一运行中或暂停的。
 * 返回 'pomodoro' | 'countdown' | null。
 */
export function activeTimerOf(rt) {
  if (!rt) return null;
  const act = (s) => s === 'running' || s === 'paused';
  const p = act(rt.pomodoro?.status);
  const c = act(rt.countdown?.status);
  if (!p && !c) return null;
  if (rt.lastStarted === 'pomodoro' && p) return 'pomodoro';
  if (rt.lastStarted === 'countdown' && c) return 'countdown';
  return p ? 'pomodoro' : 'countdown';
}

/* ----------------------------- 格式化与声音 ----------------------------- */

export function fmtClock(ms) {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

let audioCtx = null;

export function primeAudio() {
  try {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  } catch { /* ignore */ }
}

export function playChime() {
  try {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime + 0.03;
    const notes = [
      [659.25, 0.0, 0.34],
      [880.0, 0.22, 0.42],
      [1318.5, 0.46, 0.55],
    ];
    for (const [freq, offset, dur] of notes) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + offset);
      gain.gain.exponentialRampToValueAtTime(0.14, t0 + offset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + dur);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + dur + 0.05);
    }
  } catch { /* ignore */ }
}

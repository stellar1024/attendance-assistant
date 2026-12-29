/**
 * 全局粒子动效背景
 * - 固定铺满视口的轻量 canvas，位于所有界面内容之下
 * - 粒子缓慢漂浮、邻近连线，随鼠标靠近产生柔和排斥并连向指针
 * - 跟随主题色；尊重 prefers-reduced-motion；页面隐藏时暂停
 */

export function initParticles() {
  const canvas = document.getElementById('bg-particles');
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return null;

  const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const LINK_DIST = 130;
  const MOUSE_RADIUS = 170;
  const MOUSE_FORCE = 0.26;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let rafId = 0;
  let lastTime = 0;
  let paused = false;
  let accent = '#176b57';
  let ink = '#8a8f98';
  const pointer = { x: -9999, y: -9999, active: false };

  function refreshColors() {
    const styles = getComputedStyle(document.documentElement);
    accent = styles.getPropertyValue('--accent').trim() || accent;
    ink = styles.getPropertyValue('--ink-3').trim() || ink;
  }

  function particleCount() {
    const area = width * height;
    if (area < 420000) return 26;
    if (area < 900000) return 38;
    if (area < 1500000) return 52;
    return 64;
  }

  function seed() {
    const count = particleCount();
    particles = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.26,
      vy: (Math.random() - 0.5) * 0.26,
      r: 1.4 + Math.random() * 2.4,
      phase: Math.random() * Math.PI * 2,
      tone: Math.random() < 0.72 ? 0 : 1,
    }));
  }

  function resize() {
    width = window.innerWidth || document.documentElement.clientWidth || 0;
    height = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!width || !height) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seed();
    if (reduceQuery?.matches) drawStatic();
  }

  function drawStatic() {
    ctx.clearRect(0, 0, width, height);
    for (const p of particles) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.tone === 0 ? accent : ink;
      ctx.globalAlpha = 0.34;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function step(now) {
    rafId = 0;
    if (paused) return;
    const dt = Math.min(2.4, lastTime ? (now - lastTime) / 16.667 : 1);
    lastTime = now;

    ctx.clearRect(0, 0, width, height);

    /* 鼠标交互：靠近指针的粒子被柔和推开 */
    if (pointer.active) {
      for (const p of particles) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const dist = Math.hypot(dx, dy) || 0.001;
        if (dist < MOUSE_RADIUS) {
          const strength = (1 - dist / MOUSE_RADIUS) * MOUSE_FORCE * dt;
          p.vx += (dx / dist) * strength;
          p.vy += (dy / dist) * strength;
        }
      }
    }

    for (const p of particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      /* 阻尼让粒子回到缓慢漂浮的基线，避免被鼠标推飞 */
      p.vx *= 0.988;
      p.vy *= 0.988;
      const base = 0.22;
      if (Math.abs(p.vx) < 0.02) p.vx += (Math.random() - 0.5) * 0.01;
      if (Math.abs(p.vy) < 0.02) p.vy += (Math.random() - 0.5) * 0.01;
      p.vx = Math.max(-base * 3, Math.min(base * 3, p.vx));
      p.vy = Math.max(-base * 3, Math.min(base * 3, p.vy));
      if (p.x < -12) p.x = width + 12;
      else if (p.x > width + 12) p.x = -12;
      if (p.y < -12) p.y = height + 12;
      else if (p.y > height + 12) p.y = -12;
      p.phase += 0.012 * dt;
    }

    /* 粒子之间的连线 */
    ctx.lineWidth = 1;
    for (let i = 0; i < particles.length; i += 1) {
      const a = particles[i];
      for (let j = i + 1; j < particles.length; j += 1) {
        const b = particles[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist < LINK_DIST) {
          ctx.strokeStyle = accent;
          ctx.globalAlpha = (1 - dist / LINK_DIST) * 0.22;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
      /* 指针与粒子连线 */
      if (pointer.active) {
        const dx = a.x - pointer.x;
        const dy = a.y - pointer.y;
        const dist = Math.hypot(dx, dy);
        if (dist < MOUSE_RADIUS) {
          ctx.strokeStyle = accent;
          ctx.globalAlpha = (1 - dist / MOUSE_RADIUS) * 0.34;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.stroke();
        }
      }
    }

    /* 粒子本体 */
    for (const p of particles) {
      const pulse = 0.85 + Math.sin(p.phase) * 0.15;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * pulse, 0, Math.PI * 2);
      ctx.fillStyle = p.tone === 0 ? accent : ink;
      ctx.globalAlpha = (p.tone === 0 ? 0.42 : 0.28) * pulse;
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    rafId = requestAnimationFrame(step);
  }

  function start() {
    if (reduceQuery?.matches) { drawStatic(); return; }
    if (rafId || paused) return;
    lastTime = 0;
    rafId = requestAnimationFrame(step);
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function onPointerMove(e) {
    if (reduceQuery?.matches) return;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
  }

  function onPointerLeave() {
    pointer.active = false;
    pointer.x = -9999;
    pointer.y = -9999;
  }

  let resizeRaf = 0;
  function onResize() {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      resize();
      if (!reduceQuery?.matches) start();
    });
  }

  function onVisibilityChange() {
    paused = document.hidden;
    if (paused) stop();
    else start();
  }

  resize();
  refreshColors();
  start();

  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave, { passive: true });
  window.addEventListener('blur', onPointerLeave);
  document.documentElement.addEventListener('mouseleave', onPointerLeave, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);

  /* 主题切换时重新取色 */
  if (typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver(() => { refreshColors(); if (reduceQuery?.matches) drawStatic(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  if (reduceQuery && reduceQuery.addEventListener) {
    reduceQuery.addEventListener('change', () => {
      if (reduceQuery.matches) { stop(); drawStatic(); } else { start(); }
    });
  }

  return { stop };
}

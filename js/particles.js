/**
 * 全局粒子动效背景
 * - 固定铺满视口的轻量 canvas，位于所有界面内容之下
 * - 粒子大小不一、持续缓慢漂浮并沿曲线漂移，邻近连线；随鼠标靠近产生排斥并连向指针
 * - 跟随主题色；尊重 prefers-reduced-motion；页面隐藏时暂停
 */

export function initParticles() {
  const canvas = document.getElementById('bg-particles');
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return null;

  const reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  /* 连线只在邻近且未超过每颗粒子连线上限时绘制，避免出现过于密集的线网 */
  const LINK_DIST = 140;
  const LINK_MAX_PER = 4;
  const MOUSE_RADIUS = 180;
  const MOUSE_FORCE = 1.7;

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
    return Math.max(76, Math.min(200, Math.round(area / 8500)));
  }

  function seed() {
    const count = particleCount();
    particles = Array.from({ length: count }, () => {
      /* 幂分布：多数是小粒子，少数明显偏大，形成层次感 */
      const r = 0.8 + Math.pow(Math.random(), 2) * 5;
      /* 小粒子漂得快一点，大粒子更沉稳 */
      const baseSpeed = (1.0 - Math.min(0.5, r * 0.075)) * (0.75 + Math.random() * 0.65);
      const angle = Math.random() * Math.PI * 2;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r,
        bvx: Math.cos(angle) * baseSpeed,
        bvy: Math.sin(angle) * baseSpeed,
        vx: 0,
        vy: 0,
        turn: (Math.random() - 0.5) * 0.009,
        phase: Math.random() * Math.PI * 2,
        pulseSpeed: 0.008 + Math.random() * 0.014,
        tone: Math.random() < 0.68 ? 0 : 1,
      };
    });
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

  function alphaFor(p, pulse) {
    return (0.26 + Math.min(0.24, p.r * 0.055)) * pulse;
  }

  function drawStatic() {
    ctx.clearRect(0, 0, width, height);
    for (const p of particles) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.tone === 0 ? accent : ink;
      ctx.globalAlpha = alphaFor(p, 1);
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
      /* 沿基础方向缓慢转弯，形成自然的曲线漂移 */
      const cos = Math.cos(p.turn * dt);
      const sin = Math.sin(p.turn * dt);
      const nvx = p.bvx * cos - p.bvy * sin;
      const nvy = p.bvx * sin + p.bvy * cos;
      p.bvx = nvx;
      p.bvy = nvy;

      p.x += (p.bvx + p.vx) * dt;
      p.y += (p.bvy + p.vy) * dt;
      /* 鼠标推力带来的附加速度逐渐衰减，基础漂移保持不变 */
      p.vx -= p.vx * 0.045 * dt;
      p.vy -= p.vy * 0.045 * dt;
      p.vx = Math.max(-3, Math.min(3, p.vx));
      p.vy = Math.max(-3, Math.min(3, p.vy));

      const margin = 20;
      if (p.x < -margin) p.x = width + margin;
      else if (p.x > width + margin) p.x = -margin;
      if (p.y < -margin) p.y = height + margin;
      else if (p.y > height + margin) p.y = -margin;
      p.phase += p.pulseSpeed * dt;
    }

    /* 粒子之间的连线：间距超过 LINK_DIST 不连，每颗粒子最多连 LINK_MAX_PER 条 */
    ctx.lineWidth = 1;
    const linkCount = new Array(particles.length).fill(0);
    for (let i = 0; i < particles.length; i += 1) {
      const a = particles[i];
      for (let j = i + 1; j < particles.length; j += 1) {
        if (linkCount[i] >= LINK_MAX_PER) break;
        if (linkCount[j] >= LINK_MAX_PER) continue;
        const b = particles[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist < LINK_DIST) {
          ctx.strokeStyle = accent;
          ctx.globalAlpha = (1 - dist / LINK_DIST) * 0.26;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          linkCount[i] += 1;
          linkCount[j] += 1;
        }
      }
      /* 指针与粒子连线 */
      if (pointer.active) {
        const dx = a.x - pointer.x;
        const dy = a.y - pointer.y;
        const dist = Math.hypot(dx, dy);
        if (dist < MOUSE_RADIUS) {
          ctx.strokeStyle = accent;
          ctx.globalAlpha = (1 - dist / MOUSE_RADIUS) * 0.42;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.stroke();
        }
      }
    }

    /* 粒子本体：呼吸缩放 + 大小对应不同透明度 */
    for (const p of particles) {
      const pulse = 0.78 + Math.sin(p.phase) * 0.22;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.4, p.r * pulse), 0, Math.PI * 2);
      ctx.fillStyle = p.tone === 0 ? accent : ink;
      ctx.globalAlpha = alphaFor(p, pulse);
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

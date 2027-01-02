/* 考勤统计助手 · Service Worker
 * 预缓存应用外壳、脚本与本地 OCR / 图表依赖，保证断网也能完整使用。
 * 策略：同源静态资源缓存优先并后台更新；导航请求回退到缓存的 index.html；
 * 绝不拦截本地提醒服务的 /api/* 接口。
 */
const VERSION = '1.21.1';
const CACHE = `attendance-assistant-v${VERSION}`;

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './manifest.en.webmanifest',
  './css/base.css',
  './css/views.css',
  './css/report.css',
  './css/import.css',
  './js/app.js',
  './js/calc.js',
  './js/db.js',
  './js/defaults.js',
  './js/demo.js',
  './js/holidays-data.js',
  './js/i18n.js',
  './js/icons.js',
  './js/import-parse.js',
  './js/import-table.js',
  './js/report.js',
  './js/reconcile.js',
  './js/notify.js',
  './js/ocr.js',
  './js/ocr-modal.js',
  './js/ocr-parser.js',
  './js/particles.js',
  './js/record-editor.js',
  './js/runtime.js',
  './js/snapshots.js',
  './js/ui.js',
  './js/views/dashboard.js',
  './js/views/records.js',
  './js/views/analytics.js',
  './js/views/tools.js',
  './js/views/settings.js',
  './js/views/about.js',
  './js/views/reconcile.js',
  './vendor/echarts.min.js',
  './vendor/xlsx.full.min.js',
  './vendor/html2canvas.min.js',
  './vendor/jspdf.umd.min.js',
  './vendor/tesseract/tesseract.min.js',
  './vendor/tesseract/worker.min.js',
  './vendor/tesseract/tesseract-core-simd-lstm.wasm.js',
  './vendor/tesseract/tesseract-core-lstm.wasm.js',
  './vendor/tesseract/lang/eng.traineddata.gz',
  './vendor/tesseract/lang/chi_sim.traineddata.gz',
  './icons/icon.svg',
  './icons/favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/badge-72.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(PRECACHE.map(async (url) => {
      try {
        const req = new Request(url, { cache: 'reload' });
        const res = await fetch(req);
        if (res && (res.ok || res.type === 'opaque')) await cache.put(url, res);
      } catch (err) {
        /* 单个资源失败不阻塞安装，运行时再按需缓存 */
        console.warn('[sw] precache skipped', url, err && err.message);
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('attendance-assistant-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isBypassed(url) {
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.startsWith('/api/')) return true;
  return false;
}

async function cacheFirst(request, { navigation = false } = {}) {
  const cache = await caches.open(CACHE);
  const key = navigation ? new URL('./index.html', self.registration.scope).href : request;
  const cached = await cache.match(key, { ignoreSearch: navigation });
  const network = fetch(request).then(async (res) => {
    if (res && res.ok && res.type === 'basic') {
      try { await cache.put(key, res.clone()); } catch { /* quota */ }
    }
    return res;
  }).catch(() => null);

  if (cached) {
    /* 后台静默更新（不阻塞响应） */
    network.catch(() => {});
    return cached;
  }
  const fresh = await network;
  if (fresh) return fresh;
  if (navigation) {
    const fallback = await cache.match(new URL('./index.html', self.registration.scope).href);
    if (fallback) return fallback;
  }
  return new Response(
    JSON.stringify({ error: 'offline', message: '资源未缓存且当前处于离线状态' }),
    { status: 504, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (isBypassed(url)) return;

  if (request.mode === 'navigate') {
    /* 单页应用：任何导航都返回同一个外壳，由前端 hash 路由接管 */
    event.respondWith(cacheFirst(request, { navigation: true }));
    return;
  }
  event.respondWith(cacheFirst(request));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification?.data?.url || new URL('./index.html#/tools', self.registration.scope).href;
  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clientList) {
      if ('focus' in client) {
        try { await client.focus(); } catch { /* ignore */ }
        if ('navigate' in client) { try { await client.navigate(target); } catch { /* ignore */ } }
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

#!/usr/bin/env node
/**
 * 考勤统计助手 · 本机提醒服务（零依赖，Node.js 18+）
 *
 * 做三件事：
 *   1. 在 127.0.0.1 上静态托管整个应用（离线可用、无需构建）
 *   2. 接收前端同步来的提醒 / 计时器任务并持久化，到点由系统通知送达
 *        - Windows：PowerShell + WinRT Toast
 *        - macOS：osascript display notification
 *        - Linux：notify-send（找不到则只写日志）
 *   3. 提供 /api/health、/api/jobs/sync、/api/jobs、/api/notify、/api/lock 五个本地接口
 *
 * 仅监听本机回环地址，不接收外部连接，也不会上传任何数据。
 *
 * 用法：node server/local-service.mjs [--port 47821] [--no-open] [--data-dir <dir>]
 * 环境变量：AA_PORT / AA_NO_OPEN=1 / AA_DATA_DIR / AA_NO_SYSTEM_NOTIFY=1 / AA_NO_SYSTEM_LOCK=1
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFile } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const VERSION = '1.15.0';
const APP_ID = 'attendance-assistant';
const HOST = '127.0.0.1';

/* ------------------------------ 参数解析 ------------------------------ */
function parseArgs(argv) {
  const out = { port: null, noOpen: false, dataDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port' || a === '-p') { out.port = Number(argv[++i]); }
    else if (a.startsWith('--port=')) out.port = Number(a.split('=')[1]);
    else if (a === '--no-open') out.noOpen = true;
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a.startsWith('--data-dir=')) out.dataDir = a.split('=')[1];
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('考勤统计助手 · 本机提醒服务\n\n用法: node server/local-service.mjs [--port 47821] [--no-open] [--data-dir <目录>]\n');
  process.exit(0);
}

const PORT = Number.isFinite(args.port) && args.port > 0 ? args.port : Number(process.env.AA_PORT) || 47821;
const NO_OPEN = args.noOpen || process.env.AA_NO_OPEN === '1';
const NO_SYSTEM_NOTIFY = process.env.AA_NO_SYSTEM_NOTIFY === '1';

function defaultDataDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), APP_ID);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_ID);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), APP_ID);
}
const DATA_DIR = path.resolve(args.dataDir || process.env.AA_DATA_DIR || defaultDataDir());
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const FIRED_FILE = path.join(DATA_DIR, 'fired.json');
const LOG_FILE = path.join(DATA_DIR, 'notifications.log');

/* ------------------------------ 日志 ------------------------------ */
function ts() {
  const d = new Date();
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function log(...parts) { console.log(`[${ts()}]`, ...parts); }
function logErr(...parts) { console.error(`[${ts()}]`, ...parts); }

/* ------------------------------ 持久化 ------------------------------ */
async function ensureDataDir() {
  await fsp.mkdir(DATA_DIR, { recursive: true }).catch(() => {});
}
async function readJson(file, fallback) {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch { return fallback; }
}
async function writeJsonAtomic(file, data) {
  await ensureDataDir();
  const tmp = `${file}.tmp-${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fsp.rename(tmp, file);
}

/** jobs: [{id, kind:'weekly', time:'HH:mm', days:[1..7], title, body} | {id, kind:'once', dueAt:'ISO', title, body}] */
let jobs = [];
let fired = {}; // weekly: { [jobId]: 'YYYY-MM-DD|HH:mm' }；once: { ['once:'+jobId]: '<dueAt>|once' }

async function loadState() {
  await ensureDataDir();
  const rawJobs = await readJson(JOBS_FILE, []);
  jobs = Array.isArray(rawJobs) ? rawJobs.filter(isValidJob) : [];
  const rawFired = await readJson(FIRED_FILE, {});
  fired = rawFired && typeof rawFired === 'object' ? rawFired : {};
}

function isValidJob(j) {
  if (!j || typeof j !== 'object' || typeof j.id !== 'string') return false;
  if (j.kind === 'weekly') return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(j.time || '')) && Array.isArray(j.days) && j.days.length > 0;
  if (j.kind === 'once') return Number.isFinite(Date.parse(j.dueAt));
  return false;
}

function sanitizeJob(j) {
  const base = { id: String(j.id).slice(0, 120), kind: j.kind, title: String(j.title || '考勤提醒').slice(0, 120), body: String(j.body || '').slice(0, 400) };
  if (j.kind === 'weekly') {
    return { ...base, time: j.time, days: [...new Set(j.days.map(Number).filter((d) => d >= 1 && d <= 7))].sort() };
  }
  return { ...base, dueAt: new Date(j.dueAt).toISOString() };
}

let persistChain = Promise.resolve();
function persistJobs() {
  persistChain = persistChain.then(() => writeJsonAtomic(JOBS_FILE, jobs)).catch((err) => logErr('写入任务失败:', err.message));
  return persistChain;
}
let firedChain = Promise.resolve();
function persistFired() {
  /* 只保留最近 2 天的触发记录，避免文件无限增长 */
  const cutoff = Date.now() - 2 * 86400000;
  for (const [id, sig] of Object.entries(fired)) {
    const t = Date.parse(String(sig).split('|')[0]);
    if (Number.isFinite(t) && t < cutoff) delete fired[id];
  }
  firedChain = firedChain.then(() => writeJsonAtomic(FIRED_FILE, fired)).catch((err) => logErr('写入触发记录失败:', err.message));
  return firedChain;
}

/* ------------------------------ 系统通知 ------------------------------ */
function xmlEscape(s) {
  return String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function runFile(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, argv, { timeout: 8000, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, error: err.message, stderr: String(stderr || '').slice(0, 300) });
      else resolve({ ok: true, stdout: String(stdout || '').slice(0, 300) });
    });
    child.on('error', (err) => resolve({ ok: false, error: err.message }));
  });
}

async function notifyWindows(title, body) {
  const icon = path.join(ROOT, 'icons', 'icon-192.png');
  const iconFile = fs.existsSync(icon) ? pathToFileURL(icon).href : '';
  const xml = '<toast><visual><binding template="ToastGeneric">'
    + `<text>${xmlEscape(title)}</text><text>${xmlEscape(body)}</text>`
    + (iconFile ? `<image placement="appLogoOverride" hint-crop="circle" src="${xmlEscape(iconFile)}"/>` : '')
    + '</binding></visual><audio silent="false"/></toast>';
  const xmlB64 = Buffer.from(xml, 'utf8').toString('base64');
  const ps = `
$ErrorActionPreference = 'Stop'
$xmlText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${xmlB64}'))
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($xmlText)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$toast.ExpirationTime = [DateTimeOffset]::Now.AddMinutes(20)
$appId = 'Microsoft.Windows.Shell.RunDialog'
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
$notifier.Show($toast)
`;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  const res = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded]);
  if (res.ok) return { ok: true, channel: 'toast' };
  return { ok: false, error: res.error || res.stderr || 'powershell failed' };
}

async function notifyMac(title, body) {
  const esc = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
  const script = `display notification ${esc(body)} with title ${esc(title)} sound name "Glass"`;
  const res = await runFile('/usr/bin/osascript', ['-e', script]);
  if (res.ok) return { ok: true, channel: 'osascript' };
  return { ok: false, error: res.error || res.stderr };
}

async function notifyLinux(title, body) {
  const res = await runFile('notify-send', ['-a', '考勤统计助手', '-u', 'normal', String(title), String(body)]);
  if (res.ok) return { ok: true, channel: 'notify-send' };
  return { ok: false, error: res.error || 'notify-send unavailable' };
}

async function logNotification(title, body, meta = {}) {
  try {
    await ensureDataDir();
    await fsp.appendFile(LOG_FILE, `${JSON.stringify({ at: new Date().toISOString(), title, body, ...meta })}\n`, 'utf8');
  } catch { /* ignore log failure */ }
}

/* ------------------------------ 系统锁屏 ------------------------------ */
async function runSystemLock(platform = process.platform) {
  if (process.env.AA_NO_SYSTEM_LOCK === '1') return { ok: false, error: 'system lock disabled' };
  if (platform === 'win32') {
    const res = await runFile('rundll32.exe', ['user32.dll,LockWorkStation']);
    return res.ok ? { ok: true, channel: 'rundll32' } : { ok: false, error: res.error || res.stderr || 'rundll32 failed' };
  }
  if (platform === 'darwin') {
    const res = await runFile('/usr/bin/osascript', ['-e', 'tell application "System Events" to keystroke "q" using {command down, control down}']);
    if (res.ok) return { ok: true, channel: 'osascript' };
    const legacy = await runFile('/System/Library/CoreServices/Menu Extras/User.menu/Contents/Resources/CGSession', ['-suspend']);
    if (legacy.ok) return { ok: true, channel: 'CGSession' };
    return { ok: false, error: legacy.error || res.error || 'macOS lock failed' };
  }
  /* Linux / 其它类 Unix：依次尝试常见锁屏命令 */
  const candidates = [
    ['loginctl', ['lock-session']],
    ['xdg-screensaver', ['lock']],
    ['gnome-screensaver-command', ['-l']],
    ['i3lock', []],
  ];
  let lastError = 'no system lock command available';
  for (const [cmd, argv] of candidates) {
    const res = await runFile(cmd, argv);
    if (res.ok) return { ok: true, channel: cmd };
    if (res.error) lastError = res.error;
  }
  /* swaylock / hyprlock 会前台阻塞直到解锁，放到后台启动即可 */
  for (const cmd of ['swaylock', 'hyprlock']) {
    const started = await new Promise((resolve) => {
      try {
        const child = spawn(cmd, [], { detached: true, stdio: 'ignore' });
        child.once('error', () => resolve(false));
        child.once('spawn', () => { child.unref(); resolve(true); });
      } catch { resolve(false); }
    });
    if (started) return { ok: true, channel: cmd };
  }
  return { ok: false, error: lastError };
}

async function sendSystemNotification(title, body, meta = {}) {
  const cleanTitle = String(title || '考勤提醒').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cleanBody = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  await logNotification(cleanTitle, cleanBody, meta);
  log(`通知 → ${cleanTitle}：${cleanBody}`);
  if (NO_SYSTEM_NOTIFY) return { ok: true, channel: 'log-only' };
  let result;
  try {
    if (process.platform === 'win32') result = await notifyWindows(cleanTitle, cleanBody);
    else if (process.platform === 'darwin') result = await notifyMac(cleanTitle, cleanBody);
    else result = await notifyLinux(cleanTitle, cleanBody);
  } catch (err) {
    result = { ok: false, error: err.message };
  }
  if (!result.ok) logErr('系统通知发送失败:', result.error || 'unknown');
  return result;
}

/* ------------------------------ 调度器 ------------------------------ */
let scheduleTimer = null;
let firing = false;

function isoWeekdayLocal(d) {
  return d.getDay() === 0 ? 7 : d.getDay();
}
function dateKeyLocal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function checkJobs() {
  if (firing) return;
  firing = true;
  try {
    const now = new Date();
    let jobsChanged = false;
    let firedChanged = false;

    /* once：到点触发（容错窗口 15 分钟，服务停机过久则静默丢弃） */
    const remainingOnce = [];
    for (const job of jobs) {
      if (job.kind !== 'once') { remainingOnce.push(job); continue; }
      const due = Date.parse(job.dueAt);
      if (!Number.isFinite(due)) { jobsChanged = true; continue; }
      if (due <= now.getTime() + 300) {
        jobsChanged = true;
        if (now.getTime() - due <= 15 * 60 * 1000) {
          const key = `once:${job.id}`;
          const sig = `${job.dueAt}|once`;
          if (fired[key] !== sig) {
            fired[key] = sig;
            firedChanged = true;
            await sendSystemNotification(job.title, job.body, { jobId: job.id, kind: 'once' });
          }
        } else {
          log(`跳过过期的计时任务 ${job.id}（已过期 ${Math.round((now.getTime() - due) / 60000)} 分钟）`);
        }
      } else {
        remainingOnce.push(job);
      }
    }
    if (jobsChanged) {
      jobs = remainingOnce;
      await persistJobs();
    }

    /* weekly：本地时间 HH:mm + ISO 星期匹配，同一分钟只触发一次 */
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const iso = isoWeekdayLocal(now);
    const dk = dateKeyLocal(now);
    for (const job of jobs) {
      if (job.kind !== 'weekly') continue;
      if (!job.days.includes(iso)) continue;
      const [hh, mm] = job.time.split(':').map(Number);
      const target = hh * 60 + mm;
      if (nowMin < target || nowMin > target + 1) continue;
      const sig = `${dk}|${job.time}`;
      if (fired[job.id] === sig) continue;
      fired[job.id] = sig;
      firedChanged = true;
      await sendSystemNotification(job.title, job.body, { jobId: job.id, kind: 'weekly' });
    }
    if (firedChanged) await persistFired();
  } catch (err) {
    logErr('调度检查出错:', err.message);
  } finally {
    firing = false;
  }
}

/* ------------------------------ 静态文件服务 ------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.gz': 'application/octet-stream',
  '.command': 'application/octet-stream',
  '.bat': 'application/octet-stream',
  '.ps1': 'text/plain; charset=utf-8',
};
const NO_CACHE_EXT = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.webmanifest', '.md']);
/* 只对外托管前端运行所需的目录与文件，避免把 package.json、server/、tests/ 等项目文件暴露给浏览器 */
const PUBLIC_TOP = new Set(['css', 'js', 'vendor', 'icons', 'docs', 'launchers']);
const PUBLIC_FILES = new Set(['index.html', 'sw.js', 'manifest.webmanifest', 'favicon.ico']);
const PRIVATE_TOP = new Set(['server', 'tests', 'scripts', 'node_modules']);
function isPublicPath(relPath) {
  const segs = relPath.split('/').filter(Boolean);
  if (!segs.length) return true;
  if (segs.length === 1) return PUBLIC_FILES.has(segs[0]);
  return PUBLIC_TOP.has(segs[0]);
}

function resolveSafePath(urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  let rel = decoded.replace(/^\/+/, '');
  if (!rel) rel = 'index.html';
  if (rel.split('/').some((seg) => seg.startsWith('.') && seg !== '.well-known')) return null;
  const abs = path.resolve(ROOT, rel);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) return null;
  return abs;
}

/** 自包含启动器场景的内置状态页：未附带前端文件时，打开 http://127.0.0.1:<port>/ 显示服务状态 */
function statusPageHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>考勤统计助手 · 本机服务</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
    background: #f4f5f7; color: #1c1e21; }
  @media (prefers-color-scheme: dark) { body { background: #0d0e10; color: #f5f5f7; } }
  main { width: min(520px, calc(100vw - 48px)); padding: 32px 30px; border-radius: 18px;
    background: #fff; border: 1px solid rgba(0,0,0,.08); box-shadow: 0 10px 30px rgba(0,0,0,.07); }
  @media (prefers-color-scheme: dark) { main { background: #16181b; border-color: rgba(255,255,255,.1); } }
  h1 { margin: 0 0 6px; font-size: 20px; }
  .ok { margin: 0 0 18px; font-size: 13.5px; color: #0a7d55; font-weight: 600; }
  @media (prefers-color-scheme: dark) { .ok { color: #4ade80; } }
  ul { margin: 0 0 18px; padding-left: 20px; font-size: 13.5px; line-height: 1.9; }
  .muted { margin: 0; font-size: 12px; opacity: .65; line-height: 1.7; }
</style>
</head>
<body>
<main>
  <h1>考勤统计助手</h1>
  <p class="ok">✓ 本机服务已就绪 · v${VERSION}</p>
  <ul>
    <li>系统通知、到点提醒与一键锁屏已可使用</li>
    <li>本服务仅监听 127.0.0.1，不会上传任何数据</li>
    <li>请在浏览器中打开考勤统计助手应用，即可连接本机服务</li>
  </ul>
  <p class="muted">保持本窗口运行即可接收通知与锁屏指令；关闭窗口即停止本机服务。</p>
</main>
</body>
</html>`;
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  let pathname = url.pathname;
  if (pathname === '/favicon.ico') pathname = '/icons/favicon-32.png';
  if (pathname === '/') pathname = '/index.html';
  let file = resolveSafePath(pathname);
  if (!file) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad Request'); return; }

  let stat = null;
  if (isPublicPath(pathname.replace(/^\/+/, ''))) {
    try { stat = await fsp.stat(file); } catch { stat = null; }
    if (stat && stat.isDirectory()) {
      file = path.join(file, 'index.html');
      try { stat = await fsp.stat(file); } catch { stat = null; }
    }
  }
  if (!stat || !stat.isFile()) {
    /* 单页应用回退：没有扩展名、且不是项目内部路径的请求都返回 index.html */
    const relPath = pathname.replace(/^\/+/, '');
    if (!path.extname(pathname) && !PRIVATE_TOP.has(relPath.split('/')[0])) {
      file = path.join(ROOT, 'index.html');
      try { stat = await fsp.stat(file); } catch { stat = null; }
    }
    if (!stat) {
      /* 自包含启动器（未附带前端文件）场景：页面导航请求返回内置服务状态页 */
      if (pathname === '/' || pathname === '/index.html' || !path.extname(pathname)) {
        const html = statusPageHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
  }

  const ext = path.extname(file).toLowerCase();
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'ETag': etag,
    'Last-Modified': stat.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': ext === '.gz' || path.basename(file) === 'sw.js'
      ? 'no-cache'
      : NO_CACHE_EXT.has(ext) ? 'no-cache' : 'public, max-age=86400',
  };
  /* 语言包 .gz 原样输出（不带 Content-Encoding），由 tesseract.js 自行检测并解压 */
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': headers['Cache-Control'] });
    res.end();
    return;
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
  stream.pipe(res);
}

/* ------------------------------ CORS 与 API ------------------------------ */
function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (origin === 'null') return true; // file:// 直接打开
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  if (/^https:\/\/([a-z0-9-]+\.)?github\.io$/i.test(origin)) return true;
  return false;
}

/**
 * 客户端在到点瞬间结束计时并同步新的任务列表时，一次性任务会在服务 1 秒轮询前被移除。
 * 这里补发「刚刚到期却被移除」的任务，并用 fired 去重，避免页面开着时漏掉系统通知。
 */
async function fireMissedOnce(beforeJobs, nextJobs) {
  const now = Date.now();
  const nextOnce = new Set(nextJobs.filter((j) => j.kind === 'once').map((j) => j.id));
  let changed = false;
  for (const job of beforeJobs) {
    if (job.kind !== 'once' || nextOnce.has(job.id)) continue;
    const due = Date.parse(job.dueAt);
    if (!Number.isFinite(due)) continue;
    if (due > now + 300 || now - due > 15 * 60 * 1000) continue;
    const key = `once:${job.id}`;
    const sig = `${job.dueAt}|once`;
    if (fired[key] === sig) continue;
    fired[key] = sig;
    changed = true;
    await sendSystemNotification(job.title, job.body, { jobId: job.id, kind: 'once', relayed: true });
  }
  if (changed) await persistFired();
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.headers['access-control-request-private-network'] === 'true' || req.headers['access-control-request-private-network'] === '1') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, {
      app: APP_ID, ok: true, platform: process.platform, version: VERSION,
      port: PORT, now: new Date().toISOString(),
    });
    return;
  }

  if (pathname === '/api/jobs' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, jobs, platform: process.platform, version: VERSION });
    return;
  }

  if (pathname === '/api/jobs/sync' && req.method === 'POST') {
    let raw;
    try { raw = await readBody(req); } catch (err) { sendJson(res, 413, { ok: false, error: err.message }); return; }
    let data;
    try { data = JSON.parse(raw || '{}'); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
    if (!data || !Array.isArray(data.jobs)) { sendJson(res, 400, { ok: false, error: 'jobs array required' }); return; }
    const incoming = [];
    const seen = new Set();
    for (const j of data.jobs) {
      if (!isValidJob(j)) continue;
      const clean = sanitizeJob(j);
      if (seen.has(clean.id)) continue;
      seen.add(clean.id);
      incoming.push(clean);
    }
    const prevJobs = jobs;
    jobs = incoming;
    await persistJobs();
    log(`已同步 ${jobs.length} 个任务（提醒 ${jobs.filter((j) => j.kind === 'weekly').length}，计时器 ${jobs.filter((j) => j.kind === 'once').length}）`);
    sendJson(res, 200, { ok: true, platform: process.platform, version: VERSION, count: jobs.length });
    await fireMissedOnce(prevJobs, incoming);
    return;
  }

  if (pathname === '/api/notify' && req.method === 'POST') {
    let raw;
    try { raw = await readBody(req); } catch (err) { sendJson(res, 413, { ok: false, error: err.message }); return; }
    let data;
    try { data = JSON.parse(raw || '{}'); } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return; }
    const title = String(data.title || '考勤统计助手').slice(0, 120);
    const body = String(data.body || '').slice(0, 400);
    const result = await sendSystemNotification(title, body, { jobId: 'test', kind: 'test' });
    sendJson(res, 200, { ok: true, platform: process.platform, channel: result.channel || null });
    return;
  }

  if (pathname === '/api/lock' && req.method === 'POST') {
    const result = await runSystemLock();
    log(result.ok ? `系统锁屏 → ${result.channel}` : `系统锁屏不可用：${result.error || 'unknown'}`);
    sendJson(res, 200, {
      ok: Boolean(result.ok),
      channel: result.ok ? result.channel : null,
      error: result.ok ? null : (result.error || 'system lock failed'),
      platform: process.platform,
      version: VERSION,
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not found' });
}

/* ------------------------------ HTTP 服务器 ------------------------------ */
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url || '/', `http://${HOST}:${PORT}`); } catch { res.writeHead(400); res.end(); return; }
  try {
    if (url.pathname.startsWith('/api/')) { await handleApi(req, res, url); return; }
    await serveStatic(req, res, url);
  } catch (err) {
    logErr('请求处理失败:', req.method, url.pathname, err.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    try { res.end('Internal Server Error'); } catch { /* ignore */ }
  }
});
server.keepAliveTimeout = 5000;
server.headersTimeout = 15000;

function probeExisting() {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: '/api/health', timeout: 1200 }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { const d = JSON.parse(raw); resolve(Boolean(d && d.app === APP_ID && d.ok)); } catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function openBrowser(url) {
  if (NO_OPEN) return;
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch (err) {
    logErr('无法自动打开浏览器，请手动访问', url, err.message);
  }
}

async function main() {
  await loadState();
  log(`数据目录：${DATA_DIR}`);
  log(`已载入 ${jobs.length} 个持久化任务`);

  server.on('error', async (err) => {
    if (err && err.code === 'EADDRINUSE') {
      const ours = await probeExisting();
      if (ours) {
        log(`本机提醒服务已在 http://${HOST}:${PORT} 运行，直接打开页面。`);
        openBrowser(`http://${HOST}:${PORT}/`);
        process.exit(0);
      }
      logErr(`端口 ${PORT} 已被其它程序占用。可使用 --port 指定其它端口，或在页面「设置 → 通知服务」中修改服务地址。`);
      process.exit(1);
      return;
    }
    logErr('服务启动失败:', err.message);
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    log(`考勤统计助手已就绪：http://${HOST}:${PORT}/`);
    log(`提醒服务在线（${process.platform}，v${VERSION}）`);
    openBrowser(`http://${HOST}:${PORT}/`);
  });

  clearInterval(scheduleTimer);
  scheduleTimer = setInterval(() => { checkJobs(); }, 1000);
  setTimeout(() => { checkJobs(); }, 300);
}

let shuttingDown = false;
function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`收到 ${sig}，正在关闭服务…`);
  clearInterval(scheduleTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1200).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => logErr('未捕获异常:', err.message));
process.on('unhandledRejection', (err) => logErr('未处理的 Promise 拒绝:', err && err.message ? err.message : String(err)));

main();

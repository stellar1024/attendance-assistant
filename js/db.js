/**
 * IndexedDB 封装 —— 所有考勤数据只保存在当前浏览器 / 设备中
 * stores: records (keyPath: date) / settings (keyPath: key)
 */
import {
  DB_NAME, DB_VERSION, APP_VERSION, createDefaultSettings, normalizeSettings,
  SNAPSHOT_MAX_COUNT, SNAPSHOT_MAX_BYTES,
} from './defaults.js';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: 'date' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      /* v2：本地自动快照（防误删 / 误覆盖，不防清缓存） */
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function reqResult(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadAll() {
  const db = await openDb();
  const tx = db.transaction(['records', 'settings'], 'readonly');
  const recordsReq = tx.objectStore('records').getAll();
  const settingsReq = tx.objectStore('settings').get('app');
  const [records, settingsRow] = await Promise.all([reqResult(recordsReq), reqResult(settingsReq)]);
  await txDone(tx);
  const settings = settingsRow?.value ? normalizeSettings(settingsRow.value) : createDefaultSettings();
  return {
    settings,
    records: (records || []).filter((r) => r && r.date).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export async function saveSettings(settings) {
  const db = await openDb();
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ key: 'app', value: settings, updatedAt: new Date().toISOString() });
  await txDone(tx);
}

export async function putRecord(record) {
  const db = await openDb();
  const tx = db.transaction('records', 'readwrite');
  tx.objectStore('records').put(record);
  await txDone(tx);
}

export async function putRecords(records) {
  if (!records?.length) return;
  const db = await openDb();
  const tx = db.transaction('records', 'readwrite');
  const store = tx.objectStore('records');
  for (const r of records) store.put(r);
  await txDone(tx);
}

export async function deleteRecord(date) {
  const db = await openDb();
  const tx = db.transaction('records', 'readwrite');
  tx.objectStore('records').delete(date);
  await txDone(tx);
}

export async function clearRecords() {
  const db = await openDb();
  const tx = db.transaction('records', 'readwrite');
  tx.objectStore('records').clear();
  await txDone(tx);
}

export async function replaceAll({ settings, records }) {
  const db = await openDb();
  const tx = db.transaction(['records', 'settings'], 'readwrite');
  const recStore = tx.objectStore('records');
  recStore.clear();
  for (const r of records || []) recStore.put(r);
  tx.objectStore('settings').put({ key: 'app', value: normalizeSettings(settings), updatedAt: new Date().toISOString() });
  await txDone(tx);
}

export async function resetEverything() {
  await replaceAll({ settings: createDefaultSettings(), records: [] });
}

export async function exportPayload() {
  const data = await loadAll();
  return buildBackupPayload(data.settings, data.records);
}

export function buildBackupPayload(settings, records) {
  return {
    app: 'attendance-assistant',
    schema: 1,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    settings,
    records,
  };
}

/* ========================================================================== */
/*                              本地自动快照（D）                               */
/* ========================================================================== */
/**
 * 快照结构：{ id, createdAt, reason, recordCount, size, settings, records }
 * reason: 'manual' | 'auto' | 'pre-destructive' | 'weekly' | 'record-delta'
 * 只保留最近 SNAPSHOT_MAX_COUNT 份且总字节不超过 SNAPSHOT_MAX_BYTES（先丢最旧）。
 */

function snapshotId() {
  return `snap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function buildSnapshot(settings, records, reason = 'manual') {
  const payload = buildBackupPayload(settings, records);
  const body = JSON.stringify(payload);
  return {
    id: snapshotId(),
    createdAt: payload.exportedAt,
    reason,
    recordCount: (records || []).length,
    size: body.length,
    settings: payload.settings,
    records: payload.records,
  };
}

export async function putSnapshot(snapshot) {
  if (!snapshot?.id) return null;
  const db = await openDb();
  const tx = db.transaction('snapshots', 'readwrite');
  tx.objectStore('snapshots').put(snapshot);
  await txDone(tx);
  await pruneSnapshots();
  return snapshot;
}

/** 读取全部快照，按时间倒序（最新在前） */
export async function listSnapshots() {
  const db = await openDb();
  const tx = db.transaction('snapshots', 'readonly');
  const all = await reqResult(tx.objectStore('snapshots').getAll());
  await txDone(tx);
  return (all || [])
    .filter((s) => s && s.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getSnapshot(id) {
  const db = await openDb();
  const tx = db.transaction('snapshots', 'readonly');
  const row = await reqResult(tx.objectStore('snapshots').get(id));
  await txDone(tx);
  return row || null;
}

export async function deleteSnapshot(id) {
  const db = await openDb();
  const tx = db.transaction('snapshots', 'readwrite');
  tx.objectStore('snapshots').delete(id);
  await txDone(tx);
}

export async function clearSnapshots() {
  const db = await openDb();
  const tx = db.transaction('snapshots', 'readwrite');
  tx.objectStore('snapshots').clear();
  await txDone(tx);
}

/** 超出份数或总大小限制时，从最旧开始淘汰 */
export async function pruneSnapshots() {
  const all = await listSnapshots(); // 最新在前
  const doomed = [];
  let total = 0;
  const keep = [];
  for (const s of all) {
    const size = Number(s.size) || JSON.stringify({ settings: s.settings, records: s.records }).length;
    if (keep.length >= SNAPSHOT_MAX_COUNT || total + size > SNAPSHOT_MAX_BYTES) {
      doomed.push(s.id);
    } else {
      keep.push(s);
      total += size;
    }
  }
  if (doomed.length) {
    const db = await openDb();
    const tx = db.transaction('snapshots', 'readwrite');
    for (const id of doomed) tx.objectStore('snapshots').delete(id);
    await txDone(tx);
  }
  return { kept: keep.length, removed: doomed.length };
}

/* ========================================================================== */
/*                        可选文件夹备份（File System Access）                   */
/* ========================================================================== */
/**
 * 目录句柄可被 IndexedDB 结构化克隆存储；权限在浏览器重启后可能需要重新授权。
 * 不支持该 API 的浏览器只返回 null，界面降级为「仅导出 JSON」。
 */

const FOLDER_HANDLE_KEY = 'folderBackup';

export async function saveFolderBackup(handle) {
  const db = await openDb();
  const tx = db.transaction('settings', 'readwrite');
  if (handle) tx.objectStore('settings').put({ key: FOLDER_HANDLE_KEY, value: handle, updatedAt: new Date().toISOString() });
  else tx.objectStore('settings').delete(FOLDER_HANDLE_KEY);
  await txDone(tx);
}

export async function loadFolderBackup() {
  try {
    const db = await openDb();
    const tx = db.transaction('settings', 'readonly');
    const row = await reqResult(tx.objectStore('settings').get(FOLDER_HANDLE_KEY));
    await txDone(tx);
    return row?.value || null;
  } catch {
    return null;
  }
}

/** 把 JSON 文本写入备份文件夹；返回写入的文件名，失败返回 null */
export async function writeFolderBackupFile(jsonText, filename) {
  const dir = await loadFolderBackup();
  if (!dir || typeof dir.getFileHandle !== 'function') return null;
  let perm = 'granted';
  try {
    if (dir.queryPermission) perm = await dir.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted' && dir.requestPermission) perm = await dir.requestPermission({ mode: 'readwrite' });
  } catch {
    return null;
  }
  if (perm !== 'granted') return null;
  try {
    const fh = await dir.getFileHandle(filename, { create: true });
    const w = await fh.createWritable();
    await w.write(jsonText);
    await w.close();
    return filename;
  } catch {
    return null;
  }
}

export function folderBackupSupported() {
  return typeof globalThis.showDirectoryPicker === 'function';
}

/** 简单校验备份结构；返回 {ok, error, settings, records} */
export function validateBackup(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return { ok: false, error: 'invalidJson' }; }
  }
  if (!data || typeof data !== 'object') return { ok: false, error: 'invalidFormat' };
  if (data.app && data.app !== 'attendance-assistant') return { ok: false, error: 'wrongApp' };
  if (!Array.isArray(data.records)) return { ok: false, error: 'missingRecords' };
  const cleanRecords = [];
  for (const r of data.records) {
    if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date))) continue;
    cleanRecords.push({
      date: r.date,
      type: ['auto', 'work', 'rest', 'leave'].includes(r.type) ? r.type : 'auto',
      clockIn: typeof r.clockIn === 'string' ? r.clockIn : '',
      clockOut: typeof r.clockOut === 'string' ? r.clockOut : '',
      breakStart: typeof r.breakStart === 'string' ? r.breakStart : '',
      breakEnd: typeof r.breakEnd === 'string' ? r.breakEnd : '',
      break2Start: typeof r.break2Start === 'string' ? r.break2Start : '',
      break2End: typeof r.break2End === 'string' ? r.break2End : '',
      leaveType: r.leaveType || 'personal',
      leaveMode: ['full', 'am', 'pm', 'custom'].includes(r.leaveMode) ? r.leaveMode : 'full',
      leaveSegments: Array.isArray(r.leaveSegments)
        ? r.leaveSegments.filter((s) => s && typeof s.start === 'string' && typeof s.end === 'string')
        : [],
      note: typeof r.note === 'string' ? r.note : '',
      source: r.source || 'import',
      ocrConfidence: typeof r.ocrConfidence === 'number' ? r.ocrConfidence : null,
      createdAt: r.createdAt || new Date().toISOString(),
      updatedAt: r.updatedAt || new Date().toISOString(),
    });
  }
  const settings = data.settings ? normalizeSettings(data.settings) : null;
  return { ok: true, settings, records: cleanRecords.sort((a, b) => a.date.localeCompare(b.date)) };
}

export async function storageEstimate() {
  if (navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return { usage: est.usage || 0, quota: est.quota || 0 };
    } catch { /* ignore */ }
  }
  return { usage: 0, quota: 0 };
}

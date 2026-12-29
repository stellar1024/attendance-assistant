/**
 * IndexedDB 封装 —— 所有考勤数据只保存在当前浏览器 / 设备中
 * stores: records (keyPath: date) / settings (keyPath: key)
 */
import { DB_NAME, DB_VERSION, createDefaultSettings, normalizeSettings } from './defaults.js';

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
    appVersion: '1.1.0',
    exportedAt: new Date().toISOString(),
    settings,
    records,
  };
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

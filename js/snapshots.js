/**
 * 本地快照策略（纯函数层）——D「数据安全感」
 * 快照存在 IndexedDB，防误删 / 误覆盖；不防清缓存（真防丢需文件夹备份）。
 */
import { SNAPSHOT_MAX_COUNT, SNAPSHOT_MAX_BYTES, SNAPSHOT_INTERVAL_MS, SNAPSHOT_RECORD_DELTA } from './defaults.js';

/**
 * 判断此刻是否应自动打快照。
 * @param {object} p
 * @param {boolean} p.autoOn 设置里的开关
 * @param {string|null} p.lastSnapshotAt ISO 时间
 * @param {number} p.recordCount 当前记录数
 * @param {number} p.lastSnapshotRecords 上次快照的记录数
 * @param {number} p.now 毫秒时间戳
 * @param {'weekly'|'record-delta'|'pre-destructive'|'manual'} p.reason 触发来源
 */
export function shouldAutoSnapshot(p = {}) {
  if (p.reason === 'manual' || p.reason === 'pre-destructive') return true;
  if (!p.autoOn) return false;
  const now = Number(p.now) || Date.now();
  const last = p.lastSnapshotAt ? Date.parse(p.lastSnapshotAt) : NaN;
  const stale = !Number.isFinite(last) || now - last >= SNAPSHOT_INTERVAL_MS;
  if (p.reason === 'weekly') return stale;
  if (p.reason === 'record-delta') {
    const delta = Math.abs((Number(p.recordCount) || 0) - (Number(p.lastSnapshotRecords) || 0));
    return delta >= SNAPSHOT_RECORD_DELTA;
  }
  return stale;
}

/**
 * 按「最新优先」决定保留与淘汰：先受份数限制，再受总字节限制。
 * @param {Array<{id:string,size?:number,createdAt?:string}>} items
 */
export function pickSnapshotsToKeep(items, { maxCount = SNAPSHOT_MAX_COUNT, maxBytes = SNAPSHOT_MAX_BYTES } = {}) {
  const sorted = [...(items || [])].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const keep = [];
  const drop = [];
  let total = 0;
  for (const s of sorted) {
    const size = Number(s.size) || 0;
    if (keep.length >= maxCount || total + size > maxBytes) drop.push(s.id);
    else { keep.push(s); total += size; }
  }
  return { keep: keep.map((s) => s.id), drop };
}

export function snapshotFileName(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `attendance-snapshot-${stamp}.json`;
}

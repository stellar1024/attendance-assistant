/**
 * 表格考勤导入 · 纯解析模块（无 DOM 依赖）
 * 输入：CSV / TSV 文本 或 XLSX 单元格网格（string | number | Date）
 * 输出：统一的导入行与记录草稿，供 import-table.js 写入 IndexedDB。
 */

/* ------------------------------ 文本解析 ------------------------------ */

/** 解析 CSV / TSV 文本为字符串二维数组（支持 BOM、逗号/制表符/分号、引号转义、CRLF） */
export function parseDelimited(text) {
  const src = String(text || '').replace(/^﻿/, '');
  if (!src.trim()) return [];
  /* 取前若干行探测分隔符：逗号 / 制表符 / 分号 */
  const sample = src.split(/\r\n|\n|\r/).slice(0, 10).join('\n');
  const counts = [
    [',', (sample.match(/,/g) || []).length],
    ['\t', (sample.match(/\t/g) || []).length],
    [';', (sample.match(/;/g) || []).length],
  ].sort((a, b) => b[1] - a[1]);
  const delim = counts[0][1] > 0 ? counts[0][0] : ',';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === delim) { row.push(field); field = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
      continue;
    }
    field += ch;
  }
  row.push(field);
  rows.push(row);
  /* 去掉尾部全空行 */
  while (rows.length && rows[rows.length - 1].every((c) => String(c ?? '').trim() === '')) rows.pop();
  return rows.map((r) => r.map((c) => String(c ?? '').trim()));
}

/* ------------------------------ 单元格解析 ------------------------------ */

const pad2 = (n) => String(n).padStart(2, '0');

function ymd(y, m, d) {
  if (!(y >= 1900 && y <= 2100) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** Excel 序列号 → 'YYYY-MM-DD'（1900 日期系统） */
function excelSerialToDate(serial) {
  if (!Number.isFinite(serial) || serial < 1 || serial > 80000) return null;
  const ms = Math.round((serial - 25569) * 86400000);
  const dt = new Date(ms);
  return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * 日期单元格 → 'YYYY-MM-DD' | null
 * 支持：Date 对象、Excel 序列号、YYYYMMDD、YYYY-M-D / YYYY/M/D / YYYY.M.D、
 * YYYY年M月D日、M/D 或 M-D 或 M月D日（年份取 refYear）、带时间的日期时间串。
 */
export function parseDateCell(value, refYear = new Date().getFullYear()) {
  if (value == null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    /* UTC 零点整视为「无时区日期」（XLSX 序列号转换产物），按 UTC 取年月日 */
    const utcMidnight = value.getUTCHours() === 0 && value.getUTCMinutes() === 0
      && value.getUTCSeconds() === 0 && value.getUTCMilliseconds() === 0;
    if (utcMidnight) return ymd(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
    return ymd(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 19000101 && value <= 21001231) {
      return ymd(Math.floor(value / 10000), Math.floor((value % 10000) / 100), value % 100);
    }
    /* 小整数（序号 / 行号）不当作 Excel 序列号；真实序列号日期不早于 1927（10000） */
    return value >= 10000 ? excelSerialToDate(value) : null;
  }
  let s = String(value).trim().replace(/[ 　]/g, ' ');
  if (!s) return null;
  /* 先剥离星期后缀与时间部分 */
  s = s.replace(/[(（].*?[)）]/g, '').replace(/(?:周|星期|礼拜)[一二三四五六日天]/g, '').trim();
  const timeSplit = s.match(/^(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)\s+(?:[上下]午|AM|PM|\d{1,2}[:：时])/i);
  if (timeSplit) s = timeSplit[1];
  let m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.月](\d{1,2})日?$/);
  if (m) return ymd(refYear, +m[1], +m[2]);
  /* 纯数字再兜底一次（88888、45000 等）；小于 10000 的整数（序号 / 行号）不是日期 */
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n >= 10000 ? parseDateCell(n, refYear) : null;
  }
  return null;
}

function hhmm(h, min) {
  if (!(h >= 0 && h <= 23) || !(min >= 0 && min <= 59)) return null;
  return `${pad2(h)}:${pad2(min)}`;
}

/**
 * 时间单元格 → 'HH:mm' | null
 * 支持：Date 对象（XLSX cellDates）、一天的小数分数（Excel 时间）、HHmm 整数（830/1830）、
 * HH:mm(:ss)、H:mm、全角冒号、上午/下午 与 AM/PM 前后缀、8点30分 / 8时30分、日期时间串。
 */
export function parseTimeCell(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return hhmm(value.getHours(), value.getMinutes());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (value >= 0 && value < 1) {
      const mins = Math.round(value * 1440);
      return hhmm(Math.floor(mins / 60), mins % 60);
    }
    if (Number.isInteger(value) && value >= 100 && value <= 2359 && value % 100 < 60) {
      return hhmm(Math.floor(value / 100), value % 100);
    }
    /* Excel 日期时间序列号（带小数，如 46357.335）→ 取小数部分的时刻 */
    if (value >= 10000 && value <= 80000 && !Number.isInteger(value)) {
      const mins = Math.round((value - Math.floor(value)) * 1440);
      if (mins > 0 && mins < 1440) return hhmm(Math.floor(mins / 60), mins % 60);
    }
    return null;
  }
  let s = String(value).trim().replace(/[ 　]/g, ' ');
  if (!s) return null;
  let period = ''; // 'am' | 'pm'
  if (/上午|AM|A\.M\./i.test(s)) period = 'am';
  else if (/下午|PM|P\.M\./i.test(s)) period = 'pm';
  s = s.replace(/上午|下午|AM|PM|A\.M\.|P\.M\./gi, '').trim();
  /* 日期时间串 → 取时间部分 */
  const dtSplit = s.match(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s+(.+)$/);
  if (dtSplit) s = dtSplit[1].trim();
  let m = s.match(/^(\d{1,2})[:：时点](\d{1,2})?(?:[:：分]?(\d{1,2})?)?(?:\s*分)?$/);
  if (m) {
    let h = +m[1];
    const min = m[2] != null ? +m[2] : 0;
    if (period === 'pm' && h < 12) h += 12;
    if (period === 'am' && h === 12) h = 0;
    return hhmm(h, min);
  }
  m = s.match(/^(\d{1,2})时$/);
  if (m) {
    let h = +m[1];
    if (period === 'pm' && h < 12) h += 12;
    if (period === 'am' && h === 12) h = 0;
    return hhmm(h, 0);
  }
  /* 3/4 位 HHmm */
  m = s.match(/^(\d{3,4})$/);
  if (m) {
    const v = +m[1];
    if (v % 100 < 60 && Math.floor(v / 100) < 24) return hhmm(Math.floor(v / 100), v % 100);
    return null;
  }
  /* 兜底：纯数字（1-2 位整数多为序号 / 行号，不当作时间） */
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isInteger(n) && n < 100) return null;
    return parseTimeCell(n);
  }
  return null;
}

const LEAVE_TYPE_PATTERNS = [
  [/年假|annual/i, 'annual'],
  [/病假|病事|sick/i, 'sick'],
  [/调休|补休|comp/i, 'comp'],
  [/婚假|marriage/i, 'marriage'],
  [/丧(事)?假|丧|bereavement|funeral/i, 'bereavement'],
  [/产检|产前检查|prenatal/i, 'prenatal'],
  [/哺乳|nursing|breastfeed/i, 'nursing'],
  [/流产|miscarriage/i, 'miscarriage'],
  [/陪产|陪护|paternity/i, 'paternity'],
  [/育儿|parental/i, 'parental'],
  [/事假|personal|请假|缺勤|absence/i, 'personal'],
];

/** 请假单元格 → { leaveType, leaveMode } | null（空单元格返回 null） */
export function parseLeaveCell(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  let leaveMode = 'full';
  if (/上午|AM|A\.M\./i.test(s) && !/下午|PM/i.test(s)) leaveMode = 'am';
  else if (/下午|PM|P\.M\./i.test(s) && !/上午|AM/i.test(s)) leaveMode = 'pm';
  let leaveType = 'personal';
  for (const [re, type] of LEAVE_TYPE_PATTERNS) {
    if (re.test(s)) { leaveType = type; break; }
  }
  return { leaveType, leaveMode };
}

/**
 * 单列「上下班时间」单元格 → { clockIn, clockOut } | null
 * 兼容同一列里同时出现上下班打卡时间的格式：
 *   '09:00-18:00'、'09:00 ~ 18:00'、'09:00～18:00'、'09:00至18:00'、'9:00/18:00'、
 *   '09:00 18:00'、'09:00\n18:00'、'上午 9:00-下午 6:00'、'09:00-12:00 13:00-18:00'（取最早与最晚）
 * 仅有一个可解析时间时返回 { clockIn, clockOut: '' }；完全无法解析返回 null。
 */
export function parseClockPair(value) {
  if (value == null) return null;
  /* 日期时间对象 / Excel 日期时间序列号：单点打卡（同日多行按最早 / 最晚配对） */
  if (value instanceof Date || typeof value === 'number') {
    const t = parseTimeCell(value);
    return t ? { clockIn: t, clockOut: '' } : null;
  }
  let s = String(value).trim();
  if (!s) return null;
  /* 去掉括号注记（如「09:00-18:00（三）」）与星期标注（如「周三」） */
  s = s.replace(/[（(][^）)]*[）)]/g, ' ').replace(/星期[一二三四五六日天]|周[一二三四五六日天]/g, ' ').trim();
  /* 剥离前导日期时间串中的日期部分 */
  const dtSplit = s.match(/^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s+(.+)$/);
  if (dtSplit) s = dtSplit[1].trim();
  /* 先按显式分隔符（连字符 / 波浪线 / 至 / 斜杠 / 分号 / 换行）拆段 */
  let parts = s.split(/\s*[-~–—〜～至到/｜|;；、]+\s*/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  let times = parts.map((p) => parseTimeCell(p)).filter(Boolean);
  if (times.length < 2) {
    /* 再尝试空格 / 制表符拆段（如 '09:00 18:00'）；仅当能解析出 ≥2 个时间才采用，避免切坏 '上午 9:00' */
    const sub = parts.join(' ').split(/[\s 　]+/).map((p) => p.trim()).filter(Boolean);
    const subTimes = sub.map((p) => parseTimeCell(p)).filter(Boolean);
    if (subTimes.length >= 2) times = subTimes;
  }
  if (!times.length) return null;
  if (times.length === 1) return { clockIn: times[0], clockOut: '' };
  return { clockIn: times[0], clockOut: times[times.length - 1] };
}

/**
 * 「日期 + 时刻」打卡流水时间戳（如 2026/12/01 08:02、2026-12-01 上午8:02:15）→ 日期 'YYYY-MM-DD' | null。
 * 纯日期、零点整（Excel 日期串常见形态）不算时间戳；含整段时间段（09:00-18:00）时取其日期部分。
 */
export function parseStampDate(value) {
  if (value == null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    /* XLSX 序列号转换产物（UTC 零点整）视为纯日期，不算时间戳 */
    const utcMidnight = value.getUTCHours() === 0 && value.getUTCMinutes() === 0
      && value.getUTCSeconds() === 0 && value.getUTCMilliseconds() === 0;
    if (utcMidnight) return null;
    if (value.getHours() === 0 && value.getMinutes() === 0) return null;
    return ymd(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }
  if (typeof value === 'number') {
    /* Excel 日期时间序列号：整数为纯日期（零点）不算时间戳，小数部分为时刻 */
    if (!Number.isFinite(value) || value < 10000 || value > 80000) return null;
    if (Number.isInteger(value)) return null;
    const mins = Math.round((value - Math.floor(value)) * 1440);
    if (mins <= 0 || mins >= 1440) return null;
    return excelSerialToDate(Math.floor(value));
  }
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(/[（(][^）)]*[）)]/g, ' ').replace(/(?:星期|周|礼拜)[一二三四五六日天]/g, ' ').trim();
  const m = s.match(/^(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)\s*(?:[上下]午|AM|PM|am|pm)?\s*(\d{1,2}[:：时]\d{0,2}(?::\d{2})?)/);
  if (!m) return null;
  const time = parseTimeCell(m[2]);
  if (!time || time === '00:00') return null;
  return parseDateCell(m[1]);
}

/**
 * 原始数据预览展示格式化：Date 对象 / Excel 日期时间序列号 → 人读字符串，
 * 其余原样转字符串（序号 / 文本不动）。
 */
export function formatCellDisplay(value) {
  if (value == null) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const utcMidnight = value.getUTCHours() === 0 && value.getUTCMinutes() === 0
      && value.getUTCSeconds() === 0 && value.getUTCMilliseconds() === 0;
    if (utcMidnight) return `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
    return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())} ${pad2(value.getHours())}:${pad2(value.getMinutes())}`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 10000 && value <= 80000) {
      const date = excelSerialToDate(Math.floor(value));
      if (date) {
        if (Number.isInteger(value)) return date;
        const mins = Math.round((value - Math.floor(value)) * 1440);
        if (mins > 0 && mins < 1440) return `${date} ${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
        return date;
      }
    }
    if (value > 0 && value < 1) {
      const mins = Math.round(value * 1440);
      return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
    }
  }
  return String(value);
}

/* ------------------------------ 列映射 ------------------------------ */

/**
 * 去掉表格顶部的标题行（如「本月考勤」整行合并单元格），
 * 判定：当前行非空单元格少于下一行、且解析不出任何日期 / 时间 → 视为标题行。
 * 返回剥掉标题后的网格（不修改原数组）。
 */
export function stripImportTitleRows(rows) {
  let start = 0;
  while (start < rows.length - 1) {
    const cur = rows[start].filter((c) => String(c ?? '').trim() !== '');
    const next = rows[start + 1].filter((c) => String(c ?? '').trim() !== '');
    if (!cur.length || !next.length || cur.length >= next.length) break;
    if (rows[start].some((c) => parseDateCell(c) || parseTimeCell(c))) break;
    start += 1;
  }
  return start ? rows.slice(start) : rows;
}

export const IMP_FIELDS = ['date', 'clockIn', 'clockOut', 'clockInOut', 'leave', 'note'];

const FIELD_PATTERNS = {
  date: [/日期|考勤日期|打卡日期|月份日期|date|day(?!.*out)/i],
  leave: [/请假|假别|假种|假勤|leave|absence/i],
  note: [/备注|说明|注释|remark|note|comment/i],
};

/* 时间类表头排他分类：单侧（上班/下班）与单列打卡（上下班 / 通用时间）互斥 */
const RE_HALF_IN = /上班(?!.*假)|签到(?!签退)|到岗|进场|上班时间|上半[天班]|clock[\s_-]*in|check[\s_-]*in|^in$/i;
const RE_HALF_OUT = /下班(?!.*假)(?!.*上班)|签退|离岗|离场|下班时间|下半[天班]|clock[\s_-]*out|check[\s_-]*out|^out$/i;
const RE_PAIR = /上下班|上班.*下班|下班.*上班|签到签退|上[／/]下班|in[\s_/-]*out/i;
const RE_TIME_ANY = /打卡(?!.*假)|考勤时间|出勤时间|打卡记录|工时(?!单)|punch[\s_-]*time|attendance[\s_-]*time|^时间$|^time$|考勤$|打卡$|出勤$/i;

/** 表头 → 'clockIn' | 'clockOut' | 'clockInOut' | null（两侧齐全或通用时间列归单列打卡） */
export function classifyTimeHeader(h) {
  const s = String(h || '').trim();
  if (!s) return null;
  if (RE_PAIR.test(s)) return 'clockInOut';
  const inHit = RE_HALF_IN.test(s);
  const outHit = RE_HALF_OUT.test(s);
  if (inHit && !outHit) return 'clockIn';
  if (outHit && !inHit) return 'clockOut';
  if (RE_TIME_ANY.test(s)) return 'clockInOut';
  return null;
}

/** 表头匹配顺序：日期优先（避免「打卡日期」被时间规则抢走），其余排他分类 */
const HEADER_MATCH_ORDER = ['date', 'clockIn', 'clockOut', 'clockInOut', 'leave', 'note'];

/**
 * 自动猜测列映射。savedMap 为 { field: 表头文本 }，表头完全一致时优先复用。
 * 返回 { field: colIndex | null }
 */
export function guessColumnMap(rows, savedMap = null, hasHeader = true) {
  rows = stripImportTitleRows(rows);
  const header = hasHeader && rows.length ? rows[0].map((c) => String(c ?? '').trim()) : [];
  const map = { date: null, clockIn: null, clockOut: null, clockInOut: null, leave: null, note: null };
  const used = new Set();

  /* 1) 上次保存的表头映射 */
  if (savedMap && hasHeader) {
    for (const field of IMP_FIELDS) {
      const label = savedMap[field];
      if (!label) continue;
      const idx = header.findIndex((h, i) => h === label && !used.has(i));
      if (idx >= 0) { map[field] = idx; used.add(idx); }
    }
  }

  /* 2) 表头关键词匹配（时间列走排他分类，避免「上下班时间」被拆给上班列） */
  if (hasHeader) {
    for (const field of HEADER_MATCH_ORDER) {
      if (map[field] != null) continue;
      for (let i = 0; i < header.length; i += 1) {
        if (used.has(i) || !header[i]) continue;
        const isTimeField = field === 'clockIn' || field === 'clockOut' || field === 'clockInOut';
        const hit = isTimeField
          ? classifyTimeHeader(header[i]) === field
          : FIELD_PATTERNS[field].some((re) => re.test(header[i]));
        if (hit) {
          map[field] = i; used.add(i); break;
        }
      }
    }
  }

  /* 3) 按内容猜剩余列：日期列看日期解析命中率；时间列取前两列命中的（上班在前）；
        若上班/下班均未命中，优先找「单列含上下班两个时间」的列（如 '09:00-18:00'） */
  const body = (hasHeader ? rows.slice(1) : rows).slice(0, 20);
  const scoreCol = (idx, parseFn) => {
    let hit = 0;
    for (const r of body) {
      const v = r[idx];
      if (v != null && String(v).trim() !== '' && parseFn(v)) hit += 1;
    }
    return hit;
  };
  /* 3a) 打卡流水列：单元格为「日期 + 时刻」时间戳（如 2026/12/01 08:02）。
        一列视为单列打卡（同日多行按最早 / 最晚配对），两列视为上班 / 下班流水；
        此类列自带日期，不再参与日期列猜测（序号等小整数列也不会被误判为日期）。 */
  if (map.clockInOut == null && map.clockIn == null && map.clockOut == null) {
    const stampCols = [];
    for (let i = 0; i < (rows[0]?.length || 0); i += 1) {
      if (used.has(i)) continue;
      let nonEmpty = 0;
      const hit = scoreCol(i, (v) => parseStampDate(v));
      for (const r of body) {
        const v = r[i];
        if (v != null && String(v).trim() !== '') nonEmpty += 1;
      }
      if (hit > 0 && nonEmpty > 0 && hit >= nonEmpty * 0.6) stampCols.push(i);
    }
    if (stampCols.length === 1) { map.clockInOut = stampCols[0]; used.add(stampCols[0]); }
    else if (stampCols.length >= 2) {
      map.clockIn = stampCols[0]; used.add(stampCols[0]);
      map.clockOut = stampCols[1]; used.add(stampCols[1]);
    }
  }
  if (map.date == null) {
    let best = null;
    let bestScore = 0;
    for (let i = 0; i < (rows[0]?.length || 0); i += 1) {
      if (used.has(i)) continue;
      const sc = scoreCol(i, (v) => parseDateCell(v));
      if (sc > bestScore) { bestScore = sc; best = i; }
    }
    if (best != null && bestScore > 0) { map.date = best; used.add(best); }
  }
  /* 2b) 自愈：归到上班/下班的列若内容实为「单列上下班」（单个时间解析失败、能拆出一对），移给单列打卡 */
  for (const f of ['clockIn', 'clockOut']) {
    if (map[f] == null || map.clockInOut != null) continue;
    const single = scoreCol(map[f], (v) => parseTimeCell(v));
    const pair = scoreCol(map[f], (v) => {
      const p = parseClockPair(v);
      return p && p.clockIn && p.clockOut ? p : null;
    });
    if (pair > 0 && pair >= single) { map.clockInOut = map[f]; map[f] = null; }
  }
  if (map.clockInOut == null && map.clockIn == null && map.clockOut == null) {
    let best = null;
    let bestScore = 0;
    for (let i = 0; i < (rows[0]?.length || 0); i += 1) {
      if (used.has(i)) continue;
      /* 单列上下班的单元格整体解析不出单个时间，用 parseClockPair 计分；
         仅当能拆出「上班 + 下班」两个时间才算命中，避免把单时间列误判为单列打卡 */
      const sc = scoreCol(i, (v) => {
        const pair = parseClockPair(v);
        return pair && pair.clockIn && pair.clockOut ? pair : null;
      });
      if (sc > bestScore) { bestScore = sc; best = i; }
    }
    if (best != null && bestScore > 0) { map.clockInOut = best; used.add(best); }
  }
  const timeCols = [];
  for (let i = 0; i < (rows[0]?.length || 0); i += 1) {
    if (used.has(i)) continue;
    const sc = scoreCol(i, (v) => parseTimeCell(v));
    if (sc > 0) timeCols.push(i);
  }
  if (map.clockIn == null && timeCols.length) { map.clockIn = timeCols[0]; used.add(timeCols[0]); }
  if (map.clockOut == null && timeCols.length > 1) {
    const idx = timeCols.find((c) => !used.has(c));
    if (idx != null) { map.clockOut = idx; used.add(idx); }
  }
  return map;
}

/** 首行是否为表头：首行无法解析出日期、而后续行可以 */
export function detectHeader(rows) {
  rows = stripImportTitleRows(rows);
  if (!rows.length) return false;
  const body = rows.slice(1, 8);
  const rowHasDate = (r) => r.some((c) => parseDateCell(c));
  if (rowHasDate(rows[0])) return false;
  return body.some(rowHasDate) || rows[0].some((c) => /[一-龥a-zA-Z]/.test(String(c || '')));
}

/* ------------------------------ 行构建 ------------------------------ */

/**
 * 将网格构建为导入行。
 * opts: { today='YYYY-MM-DD', merge='combine'|'first'|'last', hasHeader }
 * 返回 { items, rejected, blank, scanned }
 *   items: [{ date, clockIn, clockOut, leave, note, status:'ok'|'pending', reasons, line }]
 *   rejected: [{ line, reason }]（坏行隔离，不参与导入）
 */
export function buildImportRows(rows, mapping, opts = {}) {
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const merge = ['combine', 'first', 'last'].includes(opts.merge) ? opts.merge : 'combine';
  const lineOffset = rows.length - stripImportTitleRows(rows).length;
  rows = stripImportTitleRows(rows);
  const hasHeader = opts.hasHeader !== false;
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const refYear = Number(today.slice(0, 4)) || new Date().getFullYear();

  const parsed = [];
  const rejected = [];
  let blank = 0;
  dataRows.forEach((row, i) => {
    const line = i + lineOffset + (hasHeader ? 2 : 1);
    const cellOf = (field) => (mapping[field] != null ? row[mapping[field]] : null);
    const rawAll = row.map((c) => String(c ?? '').trim()).join('');
    if (!rawAll) { blank += 1; return; }

    const rawIn = cellOf('clockIn');
    const rawOut = cellOf('clockOut');
    const rawPair = mapping.clockInOut != null ? cellOf('clockInOut') : null;
    /* 打卡流水：时间单元格内嵌日期（2026/12/01 08:02）时，无日期列也能取到日期 */
    let stampDate = null;
    for (const v of [rawPair, rawIn, rawOut]) {
      if (v == null || String(v).trim() === '') continue;
      const d = parseStampDate(v);
      if (d) { stampDate = d; break; }
    }
    const date = parseDateCell(cellOf('date'), refYear) || stampDate;
    if (!date) { rejected.push({ line, reason: 'badDate' }); return; }
    if (date > today) { rejected.push({ line, reason: 'futureDate' }); return; }

    const leave = mapping.leave != null ? parseLeaveCell(cellOf('leave')) : null;
    const reasons = [];
    let clockIn = parseTimeCell(rawIn);
    let clockOut = parseTimeCell(rawOut);
    /* 单列兜底：独立列解析失败但整串能拆出「上班 + 下班」一对（列被误映射到上班/下班）时按单列打卡补全 */
    if ((!clockIn || !clockOut) && (rawIn != null || rawOut != null)) {
      for (const v of [rawIn, rawOut]) {
        if (v == null || String(v).trim() === '') continue;
        const p = parseClockPair(v);
        if (p && p.clockIn && p.clockOut) {
          if (!clockIn) clockIn = parseTimeCell(p.clockIn);
          if (!clockOut) clockOut = parseTimeCell(p.clockOut);
          break;
        }
      }
    }
    if (rawIn != null && String(rawIn).trim() !== '' && !clockIn) reasons.push('badTime');
    if (rawOut != null && String(rawOut).trim() !== '' && !clockOut) reasons.push('badTime');
    /* 单列上下班打卡：独立列缺失的部分从该列拆分补全 */
    if (rawPair != null && String(rawPair).trim() !== '') {
      const pair = parseClockPair(rawPair);
      if (!pair) reasons.push('badTime');
      else {
        if (!clockIn && pair.clockIn) clockIn = parseTimeCell(pair.clockIn);
        if (!clockOut && pair.clockOut) clockOut = parseTimeCell(pair.clockOut);
      }
    }

    const note = mapping.note != null ? String(cellOf('note') ?? '').trim() : '';

    if (!leave && !clockIn && !clockOut) { rejected.push({ line, reason: 'noData' }); return; }

    let status = 'ok';
    if (!leave) {
      if (clockIn && clockOut) {
        if (clockOut === clockIn) { status = 'pending'; reasons.push('timeOrder'); }
      } else if (clockIn && !clockOut) { status = 'pending'; reasons.push('missingOut'); }
      else { status = 'pending'; reasons.push('missingIn'); }
    }
    parsed.push({ date, clockIn: clockIn || '', clockOut: clockOut || '', leave, note, status, reasons, line });
  });

  /* 同日期合并 */
  const byDate = new Map();
  for (const it of parsed) {
    if (!byDate.has(it.date)) { byDate.set(it.date, []); }
    byDate.get(it.date).push(it);
  }
  const items = [];
  for (const [date, list] of byDate) {
    if (list.length === 1 || merge === 'first') { items.push(list[0]); continue; }
    if (merge === 'last') { items.push(list[list.length - 1]); continue; }
    /* combine：首次上班 + 末次下班；纯单点打卡流水（整组无下班字段）按最早 / 最晚时间配对 */
    const leave = list.find((r) => r.leave)?.leave || null;
    const notes = list.map((r) => r.note).filter(Boolean);
    const reasons = [];
    let clockIn = '';
    let clockOut = '';
    if (!list.some((r) => r.clockOut)) {
      const times = [...new Set(list.map((r) => r.clockIn).filter(Boolean))].sort();
      clockIn = times[0] || '';
      clockOut = times.length > 1 ? times[times.length - 1] : '';
    } else {
      const firstIn = list.find((r) => r.clockIn);
      const lastOut = [...list].reverse().find((r) => r.clockOut);
      clockIn = firstIn?.clockIn || '';
      clockOut = lastOut?.clockOut || '';
    }
    let status = 'ok';
    if (!leave) {
      if (clockIn && clockOut) {
        if (clockOut === clockIn) { status = 'pending'; reasons.push('timeOrder'); }
      } else if (clockIn && !clockOut) { status = 'pending'; reasons.push('missingOut'); }
      else if (!clockIn && clockOut) { status = 'pending'; reasons.push('missingIn'); }
      else { status = 'pending'; reasons.push('missingIn', 'missingOut'); }
    }
    if (list.some((r) => r.reasons.includes('badTime'))) reasons.push('badTime');
    items.push({ date, clockIn, clockOut, leave, note: notes.join(' / '), status, reasons, line: list[0].line });
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  return { items, rejected, blank, scanned: parsed.length + rejected.length };
}

/* ------------------------------ 冲突解决 ------------------------------ */

/** 单行导入草稿 → 完整记录对象 */
export function toRecord(item, nowIso = new Date().toISOString()) {
  const isLeave = Boolean(item.leave);
  return {
    date: item.date,
    type: isLeave ? 'leave' : 'auto',
    clockIn: item.clockIn || '',
    clockOut: item.clockOut || '',
    breakStart: '', breakEnd: '', break2Start: '', break2End: '',
    leaveType: item.leave?.leaveType || 'personal',
    leaveMode: item.leave?.leaveMode || 'full',
    leaveSegments: [],
    note: item.note || '',
    source: 'table',
    ocrConfidence: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * 与已有记录的冲突解决。
 * policy: 'skip'（跳过已有）| 'overwrite'（覆盖）| 'fill'（仅补空缺：只填空字段）
 * 返回 { writes, skipped, filled }，writes 为可直接 putRecords 的记录数组。
 */
export function resolveConflicts(items, existingByDate, policy = 'skip', nowIso = new Date().toISOString()) {
  const writes = [];
  let skipped = 0;
  let filled = 0;
  for (const item of items) {
    const existing = existingByDate?.get?.(item.date) || null;
    if (!existing) {
      writes.push(toRecord(item, nowIso));
      continue;
    }
    if (policy === 'skip') { skipped += 1; continue; }
    if (policy === 'overwrite') {
      const rec = toRecord(item, nowIso);
      rec.createdAt = existing.createdAt || nowIso;
      writes.push(rec);
      continue;
    }
    /* fill：只补齐空字段，不动已有值 */
    const rec = { ...existing };
    const src = toRecord(item, nowIso);
    for (const key of ['clockIn', 'clockOut', 'breakStart', 'breakEnd', 'break2Start', 'break2End', 'note']) {
      if (!rec[key] && src[key]) rec[key] = src[key];
    }
    if (rec.type !== 'leave' && src.type === 'leave') {
      rec.type = 'leave';
      rec.leaveType = src.leaveType;
      rec.leaveMode = src.leaveMode;
    }
    rec.updatedAt = nowIso;
    writes.push(rec);
    filled += 1;
  }
  return { writes, skipped, filled };
}

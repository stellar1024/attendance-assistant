/**
 * 打卡截图 OCR 文本解析器（纯函数）
 * 输入：Tesseract 识别出的纯文本
 * 输出：日期、上班时间、下班时间，以及每个字段是「明确标注」还是「推断」
 */

import { isValidDateStr, pad2, todayStr, strToDate, addDays } from './calc.js';

const RE_IN = /(上班|签到|到岗|入场|开始工作|上班打卡|clock[\s-]?in|check[\s-]?in)/i;
const RE_OUT = /(下班|签退|离岗|出场|结束工作|下班打卡|clock[\s-]?out|check[\s-]?out)/i;

/** 常见 OCR 字符混淆清理（只针对数字/时间上下文，避免误伤中文与英文标签） */
export function normalizeOcrText(raw) {
  let s = String(raw || '').normalize('NFKC');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[：﹕]/g, ':').replace(/[／]/g, '/').replace(/[．]/g, '.');
  // 数字之间的 O/o → 0，I/l/| → 1
  s = s.replace(/(\d)[Oo](\d)/g, '$10$2').replace(/(\d)[Il|](\d)/g, '$11$2');
  // 冒号后的 O → 0，如 09:O2
  s = s.replace(/(\d{1,2}:[0-5]?)[Oo](\d)(?!\w)/g, '$10$2');
  s = s.replace(/(\d{1,2}:[0-5]?)[Il|](\d)(?!\w)/g, '$11$2');
  // 时间开头的 O → 0，如 O9:02 / O9:O2（放在冒号修正之后，才能识别 O9:O2）
  s = s.replace(/(^|[\s(（])[Oo](\d{1,2}:\d{2})/g, '$10$2');
  return s;
}

function nfkcDigits(str) {
  return String(str)
    .replace(/[Oo]/g, '0')
    .replace(/[Il|]/g, '1');
}

function validYMD(y, m, d) {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const ds = `${y}-${pad2(m)}-${pad2(d)}`;
  if (!isValidDateStr(ds)) return null;
  return ds;
}

/** 从文本中提取日期；支持 2026-12-24、2026年12月24日、2026/12/24、20261224、12月24日 */
export function extractDate(text, today = todayStr()) {
  const s = text;
  // 1) 完整日期
  const full = s.match(/(20\d{2})\s*[年./\-]\s*(\d{1,2})\s*[月./\-]\s*(\d{1,2})\s*[日号]?/);
  if (full) {
    const ds = validYMD(Number(full[1]), Number(full[2]), Number(full[3]));
    if (ds) return { date: ds, explicit: true, kind: 'full' };
  }
  // 2) 紧凑 8 位
  const compact = s.match(/(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/);
  if (compact) {
    const ds = validYMD(Number(compact[1]), Number(compact[2]), Number(compact[3]));
    if (ds) return { date: ds, explicit: true, kind: 'compact' };
  }
  // 3) 中文月日（不带年份）——选择最接近今天且不晚于今天太多的年份
  const md = s.match(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (md) {
    const m = Number(md[1]);
    const d = Number(md[2]);
    const baseYear = strToDate(today).getFullYear();
    let ds = validYMD(baseYear, m, d);
    if (ds && ds > addDays(today, 7)) ds = validYMD(baseYear - 1, m, d);
    if (!ds) ds = validYMD(baseYear - 1, m, d);
    if (ds) return { date: ds, explicit: true, kind: 'month-day' };
  }
  // 4) 斜杠 / 短横线两段式：12/24 或 12-24（需独立出现）
  const short = s.match(/(?<![\d./-])(\d{1,2})[/](\d{1,2})(?![\d./-])/);
  if (short) {
    const m = Number(short[1]);
    const d = Number(short[2]);
    const baseYear = strToDate(today).getFullYear();
    let ds = validYMD(baseYear, m, d);
    if (ds && ds > addDays(today, 7)) ds = validYMD(baseYear - 1, m, d);
    if (ds) return { date: ds, explicit: true, kind: 'short' };
  }
  return { date: '', explicit: false, kind: 'none' };
}

/** 提取文本中所有日期及其位置（用于多日期截图分段），按出现顺序去重 */
export function extractDateSpans(text, today = todayStr()) {
  const s = String(text || '');
  const spans = [];
  const push = (span) => {
    if (spans.some((e) => span.index < e.end && span.end > e.index)) return;
    spans.push(span);
  };
  const baseYear = strToDate(today).getFullYear();
  const resolveNoYear = (mo, d) => {
    let ds = validYMD(baseYear, mo, d);
    if (ds && ds > addDays(today, 7)) ds = validYMD(baseYear - 1, mo, d);
    if (!ds) ds = validYMD(baseYear - 1, mo, d);
    return ds;
  };
  const fullRe = /(20\d{2})\s*[年./\-]\s*(\d{1,2})\s*[月./\-]\s*(\d{1,2})\s*[日号]?/g;
  let m;
  while ((m = fullRe.exec(s))) {
    const ds = validYMD(Number(m[1]), Number(m[2]), Number(m[3]));
    if (ds) push({ date: ds, index: m.index, end: fullRe.lastIndex, kind: 'full' });
  }
  const compactRe = /(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/g;
  while ((m = compactRe.exec(s))) {
    const ds = validYMD(Number(m[1]), Number(m[2]), Number(m[3]));
    if (ds) push({ date: ds, index: m.index, end: compactRe.lastIndex, kind: 'compact' });
  }
  const mdRe = /(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g;
  while ((m = mdRe.exec(s))) {
    const ds = resolveNoYear(Number(m[1]), Number(m[2]));
    if (ds) push({ date: ds, index: m.index, end: mdRe.lastIndex, kind: 'month-day' });
  }
  const shortRe = /(?<![\d./-])(\d{1,2})[/](\d{1,2})(?![\d./-])/g;
  while ((m = shortRe.exec(s))) {
    const ds = resolveNoYear(Number(m[1]), Number(m[2]));
    if (ds) push({ date: ds, index: m.index, end: shortRe.lastIndex, kind: 'short' });
  }
  spans.sort((a, b) => a.index - b.index);
  return spans;
}

function collectTimes(text) {
  const results = [];
  // 冒号形式 09:02 / 9:02:15
  const re = /(?<![\dA-Za-z])([0-9OoIl]{1,2})\s*:\s*([0-9OoIl]{2})(?:\s*:\s*[0-9OoIl]{2})?/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const hh = Number(nfkcDigits(m[1]));
    const mm = Number(nfkcDigits(m[2]));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      results.push({ raw: m[0], value: `${pad2(hh)}:${pad2(mm)}`, index: m.index, end: m.index + m[0].length });
    }
  }
  // 中文 9点02分 / 18时30分
  const reCn = /(?<![\d])(\d{1,2})\s*[点时]\s*(?:(\d{1,2})\s*分?)?/g;
  while ((m = reCn.exec(text)) !== null) {
    const hh = Number(m[1]);
    const mm = m[2] ? Number(m[2]) : 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      const value = `${pad2(hh)}:${pad2(mm)}`;
      if (!results.some((r) => r.value === value && Math.abs(r.index - m.index) < 3)) {
        results.push({ raw: m[0], value, index: m.index, end: m.index + m[0].length });
      }
    }
  }
  results.sort((a, b) => a.index - b.index);
  // 去重（同一位置）
  return results.filter((r, i) => i === 0 || r.index >= results[i - 1].end - 1);
}

/**
 * 从给定（已归一化的）文本中提取上下班时间与候选时间。
 * 不处理日期，供单条解析与多日期分段解析共用。
 */
function parseTimes(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

  const inTimes = [];
  const outTimes = [];
  const freeTimes = [];
  let pendingLabel = null; // 标签单独成行时，把标签传递给下一行的时间
  let inExplicit = false;
  let outExplicit = false;

  for (const line of lines) {
    const times = collectTimes(line);
    const hasIn = RE_IN.test(line);
    const hasOut = RE_OUT.test(line);
    // 同一行里同时出现「上班」「下班」时，按各自关键字位置就近归属
    if (times.length) {
      if (hasIn && hasOut) {
        const inPos = line.search(RE_IN);
        const outPos = line.search(RE_OUT);
        for (const t of times) {
          const dIn = Math.abs(t.index - inPos);
          const dOut = Math.abs(t.index - outPos);
          if (dIn < dOut) inTimes.push(t); else outTimes.push(t);
        }
        inExplicit = outExplicit = true;
        pendingLabel = null;
        continue;
      }
      let label = hasIn ? 'in' : hasOut ? 'out' : pendingLabel;
      for (const t of times) {
        if (label === 'in') inTimes.push(t);
        else if (label === 'out') outTimes.push(t);
        else freeTimes.push(t);
      }
      // 标签单独成行、时间在下一行时同样视为「明确标注」
      if (hasIn || label === 'in') inExplicit = true;
      if (hasOut || label === 'out') outExplicit = true;
      // 一行多个时间且带「上班/下班」标签时，后续时间沿用标签
      pendingLabel = null;
      continue;
    }
    // 无时间的行：如果带标签，把标签留给下一行的时间
    if (hasIn && !hasOut) pendingLabel = 'in';
    else if (hasOut && !hasIn) pendingLabel = 'out';
    else if (!hasIn && !hasOut) {
      // 空白/标题行不清除 pendingLabel，避免「上班打卡」与时间之间隔着说明文字
      if (line.length > 24) pendingLabel = null;
    }
  }

  // 去重
  const dedupe = (arr) => {
    const seen = new Set();
    return arr.filter((t) => {
      const k = t.value;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const ins = dedupe(inTimes).map((t) => t.value).sort();
  const outs = dedupe(outTimes).map((t) => t.value).sort();
  const frees = dedupe(freeTimes).map((t) => t.value).sort();

  let clockIn = ins.length ? ins[0] : '';
  let clockOut = outs.length ? outs[outs.length - 1] : '';

  // 用未标注时间补齐缺失字段
  if (!clockIn) {
    if (clockOut) {
      const before = frees.filter((t) => t < clockOut);
      if (before.length) clockIn = before[0];
    } else if (frees.length >= 2) {
      clockIn = frees[0];
      clockOut = frees[frees.length - 1];
    } else if (frees.length === 1) {
      clockIn = frees[0];
    }
  } else if (!clockOut) {
    const after = frees.filter((t) => t > clockIn);
    if (after.length) clockOut = after[after.length - 1];
  }

  // 若下班时间显式早于上班时间（如夜班或 OCR 错误），尝试交换未标注的候选
  if (clockIn && clockOut && clockIn === clockOut) clockOut = '';

  return {
    clockIn,
    clockOut,
    inExplicit: inExplicit && Boolean(clockIn) && ins.includes(clockIn),
    outExplicit: outExplicit && Boolean(clockOut) && outs.includes(clockOut),
    candidates: { in: ins, out: outs, free: frees },
  };
}

/**
 * @param {string} rawText
 * @param {{today?: string}} options
 */
export function parseOcrText(rawText, options = {}) {
  const today = options.today || todayStr();
  const text = normalizeOcrText(rawText);
  const dateInfo = extractDate(text, today);
  const times = parseTimes(text);
  return {
    date: dateInfo.date,
    dateExplicit: dateInfo.explicit,
    ...times,
    rawText: text,
  };
}

/**
 * 同一天被识别成多行（如两行各带日期、一行只有上班一行只有下班）时，
 * 合并为一条完整记录：最早上班 + 最晚下班，候选时间并集。
 * 仅当同 date 确实合并了多条时，才用剩余候选补齐缺失的下班时间。
 */
function mergeSameDateRecords(records) {
  const merged = [];
  const indexByDate = new Map();
  const multi = new Set();
  for (const rec of records) {
    if (!rec.date || !indexByDate.has(rec.date)) {
      if (rec.date) indexByDate.set(rec.date, merged.length);
      merged.push({
        ...rec,
        candidates: {
          in: [...(rec.candidates?.in || [])],
          out: [...(rec.candidates?.out || [])],
          free: [...(rec.candidates?.free || [])],
        },
      });
      continue;
    }
    multi.add(rec.date);
    const target = merged[indexByDate.get(rec.date)];
    if (rec.clockIn && (!target.clockIn || rec.clockIn < target.clockIn)) {
      target.clockIn = rec.clockIn;
      target.inExplicit = rec.inExplicit;
    }
    if (rec.clockOut && (!target.clockOut || rec.clockOut > target.clockOut)) {
      target.clockOut = rec.clockOut;
      target.outExplicit = rec.outExplicit;
    }
    for (const k of ['in', 'out', 'free']) {
      target.candidates[k] = [...new Set([...target.candidates[k], ...(rec.candidates?.[k] || [])])].sort();
    }
    target.rawText = `${target.rawText}\n${rec.rawText}`;
    if (rec.dateExplicit) target.dateExplicit = true;
  }
  for (const rec of merged) {
    if (!multi.has(rec.date) || !rec.clockIn || rec.clockOut) continue;
    const later = [...rec.candidates.out, ...rec.candidates.free, ...rec.candidates.in]
      .filter((t) => t > rec.clockIn)
      .sort();
    if (later.length) {
      rec.clockOut = later[later.length - 1];
      rec.outExplicit = rec.candidates.out.includes(rec.clockOut);
    }
  }
  return merged;
}

/**
 * 解析可能包含多个日期的截图文本（如多天打卡长图 / 列表）。
 * - 只有一个或没有日期时，回退为单条（与 parseOcrText 行为一致）。
 * - 存在多个日期时，按日期位置分段，每段解析一条上下班记录。
 * - 同一天被拆成多行时合并为一条（最早上班 + 最晚下班）。
 * @returns {Array<{date:string, clockIn:string, clockOut:string, dateExplicit:boolean, inExplicit:boolean, outExplicit:boolean, candidates:object, rawText:string}>}
 */
export function parseOcrRecords(rawText, options = {}) {
  const today = options.today || todayStr();
  const text = normalizeOcrText(rawText);
  const spans = extractDateSpans(text, today);
  if (spans.length <= 1) return [parseOcrText(rawText, options)];

  const results = [];
  for (let i = 0; i < spans.length; i += 1) {
    const segStart = spans[i].index;
    const segEnd = i + 1 < spans.length ? spans[i + 1].index : text.length;
    const segText = text.slice(segStart, segEnd);
    const times = parseTimes(segText);
    results.push({ date: spans[i].date, dateExplicit: true, ...times, rawText: segText });
  }
  return mergeSameDateRecords(results);
}

/**
 * 综合 Tesseract 置信度与解析完整度，给出核对等级
 * high: 可直接写入；medium: 建议核对；low: 必须人工核对
 */
export function assessOcrResult(parsed, ocrConfidence = 0, today = todayStr()) {
  const reasons = [];
  let level = 'high';
  const lower = (lv) => {
    const order = { low: 0, medium: 1, high: 2 };
    if (order[lv] < order[level]) level = lv;
  };
  if (!parsed.date) {
    lower('low');
    reasons.push('missingDate');
  } else if (parsed.date > today) {
    lower('low');
    reasons.push('futureDate');
  }
  if (!parsed.clockIn) {
    lower('low');
    reasons.push('missingClockIn');
  }
  if (!parsed.clockOut) {
    lower('medium');
    reasons.push('missingClockOut');
  }
  if (parsed.clockIn && parsed.clockOut && parsed.clockOut === parsed.clockIn) {
    lower('low');
    reasons.push('timeOrder');
  }
  if ((parsed.clockIn && !parsed.inExplicit) || (parsed.clockOut && !parsed.outExplicit)) {
    lower('medium');
    reasons.push('inferred');
  }
  if (ocrConfidence < 62) {
    lower('low');
    reasons.push('lowOcr');
  } else if (ocrConfidence < 80) {
    lower('medium');
    reasons.push('mediumOcr');
  }
  return { level, reasons, ocrConfidence: Math.round(Number(ocrConfidence) || 0) };
}

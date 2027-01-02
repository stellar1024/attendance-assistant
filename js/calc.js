/**
 * 考勤规则计算引擎（纯函数，不依赖 DOM / 存储，可在 Node 中直接测试）
 *
 * 计算口径（与界面「计算明细」完全一致）：
 * 1. 标准工时 = 分时段工时标准（若日期命中）或默认标准；休息日 / 法定节假日为 0。
 * 2. 实际工时 = 有效在岗时长 − 班次内休息时段 − 与请假时段重叠的部分（按分钟计，同一分钟只扣一次）。
 *    工作日早于上班时间的打卡不计入在岗（从上班时间起算）；下班晚于下班时间全部计入；
 *    下班时间早于上班时间按跨午夜（次日）累计。休息日 / 法定节假日加班按实际打卡全段计算。
 *    休息时段只在正常班次（上班～下班）内扣除：下班后的加班时段不再扣午休 / 第二休息。
 * 3. 应出勤 = 标准工时 − 当日已批准的请假分钟数（仅工作日生效，最低为 0）。
 * 4. 加班：工作日 = max(0, 实际工时 − 应出勤)；休息日 / 节假日 = 全部实际工时。
 *    加班起算阈值只决定是否「计为加班」（及计薪倍率）；未达阈值的在岗时间仍计入实际工时，
 *    只要工作日加班开关开启，总工时就按实际工时累计。
 * 5. 差额 = 计入工时 − 应出勤。加班口径按「工作日 / 休息日 / 法定节假日」三档独立配置：
 *    各档可分别决定加班是否计入总工时（否则工作日计入 = min(实际, 应出勤)，非工作日计入 = 0）
 *    以及计薪倍率。计薪工时 = 工作日正常在岗（1 倍）+ 加班分钟 × 档位倍率；
 *    休息日 / 节假日整段工时按倍率计薪。义务加班倍率为 0（记时长不计薪）。
 * 6. 迟到：上班打卡晚于「弹性截止」。若请假覆盖弹性截止时刻，截止时刻顺延至请假结束。
 * 7. 早退：下班打卡早于「正常下班参照点」（从上班时间起累计标准工时、跳过班次内休息的时刻，不晚于设定下班时间）。
 *    若请假覆盖该参照点，参照点提前至连续请假（含紧邻休息）的开始时刻。
 * 8. 结算口径：过去日期 + 今日已完成下班打卡（或全天请假 / 今日为休息日）才计入「已结算」；
 *    进行中的今天不计入应出勤与差额，避免白天误报欠工时。
 */

export const MINUTE = 60 * 1000;

/* ------------------------------------------------------------------ */
/* 日期与时间工具                                                      */
/* ------------------------------------------------------------------ */

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function dateToStr(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayStr(now = new Date()) {
  return dateToStr(now);
}

export function strToDate(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = strToDate(s);
  return dateToStr(d) === s;
}

export function addDays(dateStr, n) {
  const d = strToDate(dateStr);
  d.setDate(d.getDate() + n);
  return dateToStr(d);
}

export function addMonths(year, monthIndex, delta) {
  const d = new Date(year, monthIndex + delta, 1, 12);
  return { year: d.getFullYear(), month: d.getMonth() };
}

export function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function monthRange(year, monthIndex) {
  return {
    start: `${year}-${pad2(monthIndex + 1)}-01`,
    end: `${year}-${pad2(monthIndex + 1)}-${pad2(daysInMonth(year, monthIndex))}`,
  };
}

export function yearRange(year) {
  return { start: `${year}-01-01`, end: `${year}-12-31` };
}

/** ISO 星期：1=周一 … 7=周日 */
export function isoWeekday(dateStr) {
  const js = strToDate(dateStr).getDay();
  return js === 0 ? 7 : js;
}

/** 周一为一周第一天的列索引：0=周一 … 6=周日 */
export function mondayIndex(dateStr) {
  return isoWeekday(dateStr) - 1;
}

/** b - a 的日历天数差（纯日历计算，不受时区 / 夏令时影响） */
export function daysBetween(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

export function compareDates(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function nowMinutes(now = new Date()) {
  return now.getHours() * 60 + now.getMinutes();
}

/** 解析 HH:mm，返回 0–1439 的分钟数；非法返回 null */
export function timeToMinutes(t) {
  if (typeof t !== 'string') return null;
  const m = t.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

export function minutesToTime(mins) {
  if (!Number.isFinite(mins)) return '';
  const v = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(v / 60))}:${pad2(v % 60)}`;
}

export function overlap(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

export function unionIntervals(intervals) {
  const list = intervals
    .filter((i) => Array.isArray(i) && i.length === 2 && i[1] > i[0])
    .map((i) => [i[0], i[1]])
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const cur of list) {
    if (!merged.length || cur[0] > merged[merged.length - 1][1]) merged.push(cur);
    else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], cur[1]);
  }
  return merged;
}

/** 区间并集与 [start,end] 的交集总分钟数 */
export function overlapUnion(intervals, start, end) {
  return unionIntervals(intervals).reduce((sum, [a, b]) => sum + overlap(a, b, start, end), 0);
}

export function formatHM(mins) {
  const v = Math.round(Math.abs(Number(mins) || 0));
  const h = Math.floor(v / 60);
  const m = v % 60;
  if (h && m) return `${h}h${pad2(m)}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

/* ------------------------------------------------------------------ */
/* 计算引擎                                                            */
/* ------------------------------------------------------------------ */

/** 判断一个记录是否包含真实内容（仅有日期与 auto 的占位对象视为无记录） */
export function hasRecordContent(record) {
  if (!record) return false;
  if (record.clockIn || record.clockOut) return true;
  if (['leave', 'work', 'rest'].includes(record.type)) return true;
  if (record.breakStart || record.breakEnd) return true;
  if (typeof record.note === 'string' && record.note.trim()) return true;
  return false;
}

export function createEngine(settings) {
  const w = settings.work;
  const standardDefault = Number(w.standardMinutes) || 480;
  const workStart = timeToMinutes(w.start) ?? 480;
  const workEnd = timeToMinutes(w.end) ?? 1050;
  const flexEnd = Math.max(workStart, timeToMinutes(w.flexEnd) ?? workStart);
  const breakStart = timeToMinutes(w.breakStart) ?? 720;
  const breakEnd = timeToMinutes(w.breakEnd) ?? 780;
  const breakEnabled = Boolean(w.breakEnabled) && breakEnd > breakStart;
  const defaultBreak = breakEnabled ? [breakStart, breakEnd] : null;
  const break2Start = timeToMinutes(w.break2Start) ?? 1080;
  const break2End = timeToMinutes(w.break2End) ?? 1110;
  const break2Enabled = Boolean(w.break2Enabled) && break2End > break2Start;
  const defaultBreak2 = break2Enabled ? [break2Start, break2End] : null;
  const break2AfterOvertime = w.break2AfterOvertime !== false;
  const workdays = new Set((w.workdays || [1, 2, 3, 4, 5]).map(Number));
  /* 加班口径三档（工作日 / 休息日 / 法定节假日）：各自「计入总工时」+「计薪倍率」；
     旧版全局开关 overtimeCountsInTotal 作为三档的兜底默认。 */
  const otRateOf = (v, dflt) => { const n = Number(v); return [0, 1, 1.5, 2, 3].includes(n) ? n : dflt; };
  const legacyOtCount = Boolean(w.overtimeCountsInTotal);
  const otPolicy = {
    workday: { counted: Boolean(w.workdayOtCounted ?? legacyOtCount), rate: otRateOf(w.workdayOtRate, 0) },
    rest: { counted: Boolean(w.restOtCounted ?? legacyOtCount), rate: otRateOf(w.restOtRate, 2) },
    holiday: { counted: Boolean(w.holidayOtCounted ?? legacyOtCount), rate: otRateOf(w.holidayOtRate, 3) },
  };
  const overtimeThreshold = Math.max(0, Math.round(Number(w.overtimeThreshold ?? 30) || 0));
  const trackingStart = isValidDateStr(settings.trackingStartDate) ? settings.trackingStartDate : '0000-01-01';

  const holidayMap = new Map();
  for (const h of settings.holidays || []) {
    if (h && h.date) holidayMap.set(h.date, h);
  }
  const periods = (settings.periods || [])
    .filter((p) => p && isValidDateStr(p.start) && isValidDateStr(p.end) && p.end >= p.start)
    .slice()
    .sort((a, b) => a.start.localeCompare(b.start));

  function getPeriodFor(dateStr) {
    let found = null;
    for (const p of periods) {
      if (dateStr >= p.start && dateStr <= p.end) found = p;
    }
    return found;
  }

  function getDayMeta(dateStr) {
    const iso = isoWeekday(dateStr);
    const holiday = holidayMap.get(dateStr) || null;
    let kind = 'weekend';
    let scheduled = workdays.has(iso);
    if (scheduled) kind = 'workday';
    if (holiday) {
      if (holiday.type === 'work') {
        kind = 'makeup';
        scheduled = true;
      } else {
        kind = 'holiday';
        scheduled = false;
      }
    }
    const period = getPeriodFor(dateStr);
    return {
      date: dateStr,
      weekday: iso, // 1=Mon … 7=Sun
      kind,
      scheduled,
      holidayName: holiday?.name || '',
      holidayType: holiday?.type || null,
      periodName: period?.name || '',
      periodId: period?.id || null,
      dailyMinutes: period ? Math.max(1, Number(period.dailyMinutes) || standardDefault) : standardDefault,
    };
  }

  function midMinutes() {
    return Math.round((workStart + Math.max(workStart, workEnd)) / 2);
  }

  /** 请假分钟数（按标准工作日窗口，扣除休息时段，最高为标准工时） */
  function getLeaveMinutes(record, meta) {
    if (!record || record.type !== 'leave') return 0;
    const std = meta?.dailyMinutes || standardDefault;
    const mode = record.leaveMode || 'full';
    if (mode === 'full') return std;
    let intervals;
    if (mode === 'am') {
      const end = breakEnabled && breakStart > workStart ? breakStart : midMinutes();
      intervals = [[workStart, Math.max(workStart, end)]];
    } else if (mode === 'pm') {
      const start = breakEnabled && breakEnd < workEnd ? breakEnd : midMinutes();
      intervals = [[Math.min(workEnd, start), workEnd]];
    } else {
      intervals = (record.leaveSegments || [])
        .map((s) => [timeToMinutes(s.start), timeToMinutes(s.end)])
        .filter(([a, b]) => a !== null && b !== null && b > a);
    }
    const leaveUnion = unionIntervals(intervals);
    let mins = 0;
    for (const [a, b] of leaveUnion) {
      const clippedA = Math.max(a, workStart);
      const clippedB = Math.min(b, workEnd);
      if (clippedB > clippedA) {
        mins += clippedB - clippedA - (defaultBreak ? overlap(clippedA, clippedB, defaultBreak[0], defaultBreak[1]) : 0);
      }
    }
    return Math.max(0, Math.min(std, mins));
  }

  /** 用于从在岗时长中扣除的请假区间（绝对分钟） */
  function getLeaveIntervals(record) {
    if (!record || record.type !== 'leave') return [];
    const mode = record.leaveMode || 'full';
    if (mode === 'full') return [[workStart, workEnd]];
    if (mode === 'am') {
      const end = breakEnabled && breakStart > workStart ? breakStart : midMinutes();
      return [[workStart, Math.max(workStart, end)]];
    }
    if (mode === 'pm') {
      const start = breakEnabled && breakEnd < workEnd ? breakEnd : midMinutes();
      return [[Math.min(workEnd, start), workEnd]];
    }
    return (record.leaveSegments || [])
      .map((s) => [timeToMinutes(s.start), timeToMinutes(s.end)])
      .filter(([a, b]) => a !== null && b !== null && b > a);
  }

  function getBreakInterval(record) {
    if (record) {
      const rs = timeToMinutes(record.breakStart);
      const re = timeToMinutes(record.breakEnd);
      if (rs !== null && re !== null && re > rs) return [rs, re];
    }
    return defaultBreak;
  }

  /** 第二个休息时段：记录可单独覆盖，否则跟随全局设置 */
  function getBreak2Interval(record) {
    if (record) {
      const rs = timeToMinutes(record.break2Start);
      const re = timeToMinutes(record.break2End);
      if (rs !== null && re !== null && re > rs) return [rs, re];
    }
    return defaultBreak2;
  }

  /** 全部休息时段（午休 + 第二休息时段），用于扣除与推荐下班跳过 */
  function getBreakIntervals(record) {
    const list = [];
    const b1 = getBreakInterval(record);
    if (b1) list.push(b1);
    const b2 = getBreak2Interval(record);
    if (b2) list.push(b2);
    return list;
  }

  /** 只保留落在正常班次（上班～下班）内的休息时段；下班后的加班时间不扣休息 */
  function getShiftBreakIntervals(record) {
    return getBreakIntervals(record)
      .map(([a, b]) => [Math.max(a, workStart), Math.min(b, workEnd)])
      .filter(([a, b]) => b > a);
  }

  function leaveEndsAt(record, point) {
    for (const [a, b] of getLeaveIntervals(record)) {
      if (a <= point && point < b) return b;
    }
    return null;
  }

  /** 覆盖 point（含边界）且向左延伸的连续区间块起点；无则返回 null */
  function blockStartsAt(intervals, point) {
    for (const [a, b] of unionIntervals(intervals)) {
      if (a < point && b >= point) return a;
    }
    return null;
  }

  function lateDeadline(record) {
    let deadline = flexEnd;
    if (record && record.type === 'leave') {
      // 请假（以及紧邻的午休）覆盖弹性截止点时，截止点顺延到该连续时段的结束
      const blocked = unionIntervals([
        ...getLeaveIntervals(record),
        ...(defaultBreak ? [defaultBreak] : []),
      ]);
      for (const [a, b] of blocked) {
        if (a <= deadline && deadline < b) deadline = Math.max(deadline, b);
      }
    }
    return Math.min(workEnd, deadline);
  }

  /**
   * 当日的正常下班参照点：从上班时间起累计完成标准工时（跳过班次内全部休息时段）的时刻，
   * 不晚于设定下班时间。两段休息都落在班次内时，两段都会计入（如综合轮班 8:00–20:00 休 1h+1h → 20:00）。
   */
  function dayEndBaseline(standard, record = null) {
    let need = Math.max(0, Number(standard) || 0);
    if (need <= 0) return workStart;
    const breaks = getShiftBreakIntervals(record);
    let cur = workStart;
    let guard = 0;
    while (need > 0 && cur < workEnd && guard < 1440 * 2) {
      guard += 1;
      const inBreak = breaks.some(([a, b]) => cur >= a && cur < b);
      if (!inBreak) need -= 1;
      cur += 1;
    }
    return Math.min(workEnd, cur);
  }

  function earlyDeadline(record, standard = standardDefault) {
    const baseline = dayEndBaseline(standard, record);
    if (!record || record.type !== 'leave') return baseline;
    // 请假与紧邻休息（如 12:00–13:00 午休紧接 13:00 起的下午请假）合并为连续块，参照点取块起点
    const blocked = unionIntervals([...getLeaveIntervals(record), ...getBreakIntervals(record)]);
    const start = blockStartsAt(blocked, baseline);
    return start !== null ? start : baseline;
  }

  /**
   * 推荐下班时间：从上班打卡起，累计完成「应出勤分钟数」（跳过休息与请假时段），
   * 且不早于当日的正常下班参照点（若请假覆盖下班时间，则参照点提前至请假开始）。
   */
  function recommendedEnd(record, expected, standard = standardDefault) {
    if (!record) return null;
    const inMin = timeToMinutes(record.clockIn);
    if (inMin === null || expected <= 0) return null;
    const breaks = getShiftBreakIntervals(record);
    const leave = unionIntervals(getLeaveIntervals(record));
    const baseline = earlyDeadline(record, standard);
    /* 工作日早于上班时间到岗不计入工时，从上班时间开始累计 */
    let cur = Math.max(inMin, workStart);
    let need = expected;
    let guard = 0;
    while (need > 0 && guard < 1440 * 2) {
      guard += 1;
      const inBreak = breaks.some(([a, b]) => cur >= a && cur < b);
      const inLeave = leave.some(([a, b]) => cur >= a && cur < b);
      if (!inBreak && !inLeave) need -= 1;
      cur += 1;
    }
    if (need > 0) return null;
    return Math.max(cur, baseline);
  }

  /**
   * 计算单日考勤结果
   * @param {object|null} record
   * @param {string} today YYYY-MM-DD
   * @param {number} nowMin 当前分钟数（仅用于未来日期的兼容，不参与已结算判断）
   */
  function calcRecord(record, today = todayStr(), nowMin = nowMinutes(), options = {}) {
    const date = record?.date;
    if (!date || !isValidDateStr(date)) return null;
    const meta = getDayMeta(date);
    const hasRecord = hasRecordContent(record);
    if (date < trackingStart && !hasRecord && !options.forceTrack) {
      const isHoliday = meta.kind === 'holiday';
      return {
        date, meta, record: null, type: 'auto', leaveType: null, leaveMode: null,
        tracked: false, scheduled: false, standard: 0, expected: 0, expectedFull: 0,
        leaveMinutes: 0, leaveApplied: 0, breakMinutes: 0, leaveDeducted: 0, presence: 0, rawWorked: 0,
        worked: 0, counted: 0, rawOvertime: 0, overtime: 0, overtimeCounted: 0, payMinutes: 0, balance: 0,
        late: 0, early: 0, settled: false, inProgress: false,
        status: isHoliday ? 'holiday' : 'rest', statusGroup: 'rest',
        flags: { late: false, early: false, missing: false, absent: false, short: false, overtime: false, abnormal: false },
        invalidTime: false, recommendedEnd: null, clockIn: '', clockOut: '',
        breakStart: breakEnabled ? w.breakStart : '', breakEnd: breakEnabled ? w.breakEnd : '',
        source: null, note: '', leaveSegments: [],
      };
    }
    const isLeave = record?.type === 'leave';
    const leaveMode = isLeave ? (record.leaveMode || 'full') : null;
    const fullLeave = isLeave && leaveMode === 'full';

    let scheduled = meta.scheduled;
    if (record?.type === 'rest') scheduled = false;
    if (record?.type === 'work') scheduled = true;

    const standard = scheduled ? meta.dailyMinutes : 0;
    const leaveMinutesRaw = isLeave ? getLeaveMinutes(record, meta) : 0;
    const leaveApplied = scheduled ? Math.min(standard, leaveMinutesRaw) : 0;
    const expected = Math.max(0, standard - leaveApplied);

    const inMin = timeToMinutes(record?.clockIn || '');
    const rawOutMin = timeToMinutes(record?.clockOut || '');
    const hasIn = inMin !== null;
    const hasOut = rawOutMin !== null;
    /* 下班时间早于上班时间：按跨午夜（次日）处理；完全相同无法区分 0 与 24 小时，视为时间无效 */
    let outMin = rawOutMin;
    if (hasIn && hasOut && rawOutMin < inMin) outMin = rawOutMin + 1440;
    const validPunchOrder = hasIn && hasOut && outMin > inMin;
    const invalidTime = hasIn && hasOut && outMin === inMin;
    /* 工作日早到不计：在岗从上班时间起算；休息日 / 节假日加班按实际打卡全段计算 */
    const effIn = hasIn ? (scheduled ? Math.max(inMin, workStart) : inMin) : 0;

    const breakIntervals = getShiftBreakIntervals(record);
    const leaveIntervals = isLeave ? getLeaveIntervals(record) : [];
    const deductionIntervals = unionIntervals([...(validPunchOrder ? breakIntervals : []), ...leaveIntervals]);

    let presence = 0;
    let breakDeducted = 0;
    let leaveDeducted = 0;
    let worked = 0;
    if (validPunchOrder) {
      presence = Math.max(0, outMin - effIn);
      breakDeducted = overlapUnion(breakIntervals, effIn, outMin);
      leaveDeducted = leaveIntervals.length ? overlapUnion(leaveIntervals, effIn, outMin) : 0;
      worked = Math.max(0, presence - overlapUnion(deductionIntervals, effIn, outMin));
    }

    const isPast = date < today;
    const isToday = date === today;
    /* 演示数据覆盖「上一年 + 当年」两个完整年度：今天的未来日期仍按示例记录结算，便于体验完整年度 */
    const isDemoFuture = date > today && record?.source === 'demo';
    const isFuture = date > today && !isDemoFuture;
    const settled = isPast || isDemoFuture || (isToday && (!scheduled || fullLeave || validPunchOrder || record?.type === 'rest'));

    let rawOvertime = 0;
    let overtime = 0;
    let counted = 0;
    let payMinutes = 0;
    /* 档位：调休上班 / 工作日 → workday；法定节假日 → holiday；周末等 → rest */
    const dayPolicy = scheduled ? otPolicy.workday : (meta.kind === 'holiday' ? otPolicy.holiday : otPolicy.rest);
    if (validPunchOrder) {
      if (scheduled) {
        // 休息时段2之后上班是否算加班：开关关闭时，加班基数只统计到休息时段2开始之前
        let otWorked = worked;
        const b2Cap = getBreak2Interval(record);
        if (!break2AfterOvertime && b2Cap) {
          const capEnd = b2Cap[0];
          const presenceCap = Math.max(0, Math.min(outMin, capEnd) - effIn);
          const deductionCap = overlapUnion(deductionIntervals, effIn, Math.min(outMin, capEnd));
          otWorked = Math.max(0, presenceCap - deductionCap);
        }
        rawOvertime = Math.max(0, otWorked - expected);
        // 工作日加班满起算阈值才计入加班；休息日 / 法定节假日的全部实际工时都算加班
        overtime = rawOvertime > 0 && rawOvertime >= overtimeThreshold ? rawOvertime : 0;
        /* 开启「计入总工时」时，按实际工时累计：未达阈值的晚走零头也计入总工时，
           阈值只影响 overtime（是否计为加班/计薪），不再把零头从工时里扣掉 */
        if (dayPolicy.counted) counted = worked;
        else counted = expected > 0 ? Math.min(worked, expected) : 0;
        /* 计薪工时 = 正常在岗（1 倍）+ 工作日加班 × 倍率（义务加班倍率为 0，记时长不计薪） */
        payMinutes = Math.min(worked, expected) + Math.round(overtime * dayPolicy.rate);
      } else {
        rawOvertime = worked;
        overtime = worked;
        counted = dayPolicy.counted ? worked : 0;
        /* 休息日 / 节假日整段工时按档位倍率计薪（如周末双倍、节假日 3 倍；不计薪时为 0） */
        payMinutes = Math.round(worked * dayPolicy.rate);
      }
    }
    const balance = settled ? counted - expected : 0;

    const late = scheduled && !isFuture && hasIn ? Math.max(0, inMin - lateDeadline(record)) : 0;
    const early = scheduled && !isFuture && validPunchOrder && settled && expected > 0
      ? Math.max(0, earlyDeadline(record, standard) - outMin)
      : 0;

    let missingPunch = false;
    let absent = false;
    if (scheduled && !isFuture && !fullLeave) {
      if (isPast) {
        if (hasIn && !hasOut) missingPunch = true;
        else if (!hasIn && hasOut) missingPunch = true;
        else if (!hasIn && !hasOut) {
          if (isLeave) missingPunch = true; // 部分请假却没有任何打卡 → 缺卡
          else absent = true;
        }
        if (invalidTime) missingPunch = true;
      } else if (isToday) {
        if (!hasIn && hasOut) missingPunch = true;
        if (invalidTime) missingPunch = true;
      }
    }

    const inProgress = !isFuture && Boolean(hasIn) && !hasOut && (scheduled || isToday) && !fullLeave;
    const short = scheduled && settled && validPunchOrder && counted < expected && late === 0 && early === 0;

    let status;
    if (isFuture) {
      status = 'upcoming';
    } else if (fullLeave) {
      status = 'leave';
    } else if (!scheduled) {
      if (isToday && hasIn && !hasOut) status = 'working';
      else if (worked > 0) status = 'overtime';
      else if (isLeave) status = 'leave';
      else status = meta.kind === 'holiday' ? 'holiday' : 'rest';
    } else if (isToday && inProgress) {
      status = late > 0 ? 'late' : 'working';
    } else if (missingPunch) {
      status = 'missing';
    } else if (absent) {
      status = 'absent';
    } else if (isToday && !hasIn && !hasOut) {
      status = 'pending';
    } else if (validPunchOrder) {
      if (late > 0 && early > 0) status = 'late_early';
      else if (late > 0) status = 'late';
      else if (early > 0) status = 'early';
      else if (short) status = 'short';
      else if (overtime > 0) status = 'overtime';
      else status = 'normal';
    } else if (isLeave) {
      status = 'leave';
    } else {
      status = isToday ? 'pending' : 'missing';
    }

    const abnormal = !isFuture && (late > 0 || early > 0 || missingPunch || absent || short);
    const recEnd = recommendedEnd(record, expected, standard);

    return {
      date,
      meta,
      tracked: true,
      record: record || null,
      type: record?.type || 'auto',
      leaveType: isLeave ? (record.leaveType || 'personal') : null,
      leaveMode,
      holiday: isLeave, // 兼容旧命名占位（不使用）
      scheduled,
      standard,
      expected,
      expectedFull: standard,
      leaveMinutes: leaveMinutesRaw,
      leaveApplied,
      breakMinutes: breakDeducted,
      leaveDeducted,
      presence,
      rawWorked: worked,
      worked,
      counted,
      rawOvertime,
      overtime,
      overtimeCounted: dayPolicy.counted ? overtime : 0,
      payMinutes,
      balance,
      late,
      early,
      settled,
      inProgress,
      status,
      statusGroup: statusGroupOf(status),
      flags: {
        late: late > 0,
        early: early > 0,
        missing: missingPunch,
        absent,
        short,
        overtime: overtime > 0,
        abnormal,
      },
      invalidTime,
      recommendedEnd: recEnd,
      clockIn: record?.clockIn || '',
      clockOut: record?.clockOut || '',
      breakStart: record?.breakStart || (breakEnabled ? w.breakStart : ''),
      breakEnd: record?.breakEnd || (breakEnabled ? w.breakEnd : ''),
      break2Start: record?.break2Start || (break2Enabled ? w.break2Start : ''),
      break2End: record?.break2End || (break2Enabled ? w.break2End : ''),
      source: record?.source || null,
      note: record?.note || '',
      leaveSegments: isLeave ? cloneLeaveSegments(record) : [],
    };
  }

  function cloneLeaveSegments(record) {
    return (record?.leaveSegments || []).map((s) => ({ start: s.start, end: s.end }));
  }

  /**
   * 直接根据记录数组计算范围汇总（主要入口）
   */
  function summarizePeriod(start, end, records, today = todayStr()) {
    const map = new Map();
    for (const r of records || []) if (r?.date) map.set(r.date, r);
    const days = [];
    let cur = start;
    let guard = 0;
    while (cur <= end && guard < 800) {
      guard += 1;
      days.push(calcRecord(map.get(cur) || { date: cur, type: 'auto' }, today, 0));
      cur = addDays(cur, 1);
    }
    return finalizeSummary(days, today);
  }

  function finalizeSummary(days, today) {
    let rawWorked = 0;
    let counted = 0;
    let expected = 0;
    let overtime = 0;
    let overtimeCounted = 0;
    let payMinutes = 0;
    let breakMinutes = 0;
    let expectedFull = 0;
    let expectedToDate = 0;
    let countedToDate = 0;
    let overtimeToDate = 0;
    let lateMinutes = 0;
    let earlyMinutes = 0;
    let attendanceDays = 0;
    let workdaysTotal = 0;
    let workdaysElapsed = 0;
    let settledWorkdays = 0;
    let lateDays = 0;
    let earlyDays = 0;
    let abnormalDays = 0;
    let absentDays = 0;
    let missingDays = 0;
    let shortDays = 0;
    let overtimeDays = 0;
    let leaveDays = 0;
    let leaveRecords = 0;
    const leaveByType = Object.fromEntries(LEAVE_TYPES.map((k) => [k, 0]));
    let leaveMinutesTotal = 0;
    let inSum = 0;
    let inCount = 0;
    let outSum = 0;
    let outCount = 0;
    let latestOut = null;
    let longestDay = null;
    const statusCounts = {
      normal: 0, overtime: 0, irregular: 0, absent: 0, leave: 0, pending: 0,
    };
    let workdayStatusBase = 0;

    for (const d of days) {
      if (!d.tracked) continue;
      expectedFull += d.expected;
      if (d.meta.scheduled) workdaysTotal += 1;
      if (d.date <= today || d.source === 'demo') {
        if (d.meta.scheduled) workdaysElapsed += 1;
        if (d.settled) {
          rawWorked += d.rawWorked;
          counted += d.counted;
          expected += d.expected;
          overtime += d.overtime;
          overtimeCounted += d.overtimeCounted || 0;
          payMinutes += d.payMinutes || 0;
          breakMinutes += d.breakMinutes;
          if (d.scheduled && d.expected > 0) settledWorkdays += 1;
        }
        countedToDate += d.settled ? d.counted : 0;
        expectedToDate += d.expected;
        overtimeToDate += d.settled ? d.overtime : 0;
        if (d.worked > 0) {
          attendanceDays += 1;
          if (!longestDay || d.worked > longestDay.worked) longestDay = d;
        }
        if (d.flags.late) { lateDays += 1; lateMinutes += d.late; }
        if (d.flags.early) { earlyDays += 1; earlyMinutes += d.early; }
        if (d.flags.abnormal) abnormalDays += 1;
        if (d.flags.absent) absentDays += 1;
        if (d.flags.missing) missingDays += 1;
        if (d.flags.short) shortDays += 1;
        if (d.overtime > 0) overtimeDays += 1;
        if (d.statusGroup && Object.hasOwn(statusCounts, d.statusGroup)) {
          if (['normal', 'overtime', 'irregular', 'absent', 'leave', 'pending'].includes(d.statusGroup)) {
            statusCounts[d.statusGroup] += 1;
            workdayStatusBase += 1;
          }
        }
        if (d.clockIn && d.settled) { inSum += timeToMinutes(d.clockIn); inCount += 1; }
        if (d.clockOut && d.settled) {
          const om = timeToMinutes(d.clockOut);
          outSum += om;
          outCount += 1;
          if (latestOut === null || om > latestOut) latestOut = om;
        }
      }
      if (d.leaveMinutes > 0) {
        leaveMinutesTotal += d.leaveMinutes;
        leaveDays += d.leaveMinutes / standardDefault;
        leaveRecords += 1;
        const lk = Object.hasOwn(leaveByType, d.leaveType) ? d.leaveType : 'other';
        leaveByType[lk] += d.leaveMinutes;
      }
    }

    return {
      start: days[0]?.date || '',
      end: days[days.length - 1]?.date || '',
      days,
      rawWorked,
      worked: rawWorked,
      counted,
      expected,
      balance: counted - expected,
      overtime,
      rawOvertime: days.reduce((sum, d) => sum + ((d.date <= today || d.source === 'demo') && d.settled ? d.rawOvertime || 0 : 0), 0),
      overtimeCounted,
      payMinutes,
      expectedFull,
      expectedToDate,
      countedToDate,
      overtimeToDate,
      breakMinutes,
      attendanceDays,
      workdaysTotal,
      workdaysElapsed,
      settledWorkdays,
      lateDays,
      lateMinutes,
      earlyDays,
      earlyMinutes,
      abnormalDays,
      absentDays,
      missingDays,
      shortDays,
      overtimeDays,
      leaveDays,
      leaveRecords,
      leaveMinutes: leaveMinutesTotal,
      leaveByType,
      statusCounts,
      workdayStatusBase,
      avgDaily: attendanceDays ? counted / attendanceDays : 0,
      avgIn: inCount ? Math.round(inSum / inCount) : null,
      avgOut: outCount ? Math.round(outSum / outCount) : null,
      latestOut,
      longestDay: longestDay ? { date: longestDay.date, worked: longestDay.worked } : null,
      totals: {
        rawWorked, counted, expected, overtime, leaveMinutes: leaveMinutesTotal,
      },
    };
  }

  function paydayForMonth(year, monthIndex) {
    const day = Math.min(Math.max(1, Number(settings.payday?.day) || 1), daysInMonth(year, monthIndex));
    const raw = `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
    let date = raw;
    if (settings.payday?.adjust === 'previous') {
      let guard = 0;
      while (guard < 20) {
        guard += 1;
        if (getDayMeta(date).scheduled) break;
        date = addDays(date, -1);
      }
    }
    return { rawDate: raw, date, adjusted: date !== raw, year, month: monthIndex + 1 };
  }

  function getNextPayday(today = todayStr()) {
    const base = strToDate(today);
    let y = base.getFullYear();
    let m = base.getMonth();
    let p = paydayForMonth(y, m);
    if (p.date < today) {
      const next = addMonths(y, m, 1);
      y = next.year;
      m = next.month;
      p = paydayForMonth(y, m);
    }
    return { ...p, daysUntil: Math.max(0, daysBetween(today, p.date)), isToday: p.date === today };
  }

  /** 连续且同名的放假日合并为假期段 */
  function getHolidayGroups() {
    const offs = [...holidayMap.values()].filter((h) => h.type === 'off').sort((a, b) => a.date.localeCompare(b.date));
    const groups = [];
    for (const h of offs) {
      const last = groups[groups.length - 1];
      if (last && last.name === h.name && addDays(last.end, 1) === h.date) {
        last.end = h.date;
        last.days += 1;
      } else {
        groups.push({ name: h.name, start: h.date, end: h.date, days: 1 });
      }
    }
    return groups;
  }

  function getUpcomingHolidays(today = todayStr(), limit = 4) {
    return getHolidayGroups()
      .filter((g) => g.end >= today)
      .map((g) => ({
        ...g,
        ongoing: g.start <= today && g.end >= today,
        daysUntil: g.start > today ? daysBetween(today, g.start) : 0,
      }))
      .slice(0, limit);
  }

  function getUpcomingMakeupDays(today = todayStr(), limit = 4) {
    return [...holidayMap.values()]
      .filter((h) => h.type === 'work' && h.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, limit)
      .map((h) => ({ ...h, daysUntil: daysBetween(today, h.date) }));
  }

  /** 指定年月的所有日期（用于渲染日历网格补齐） */
  function monthGridDates(year, monthIndex) {
    const first = `${year}-${pad2(monthIndex + 1)}-01`;
    const lead = mondayIndex(first);
    const start = addDays(first, -lead);
    const total = Math.ceil((lead + daysInMonth(year, monthIndex)) / 7) * 7;
    return Array.from({ length: total }, (_, i) => addDays(start, i));
  }

  return {
    settings,
    standardDefault,
    workStart,
    workEnd,
    flexEnd,
    breakStart,
    breakEnd,
    breakEnabled,
    defaultBreak,
    defaultBreak2,
    break2AfterOvertime,
    workdays,
    otPolicy,
    getPeriodFor,
    getDayMeta,
    getLeaveMinutes,
    getLeaveIntervals,
    lateDeadline,
    earlyDeadline,
    recommendedEnd,
    calcRecord,
    summarizePeriod,
    paydayForMonth,
    getNextPayday,
    getHolidayGroups,
    getUpcomingHolidays,
    getUpcomingMakeupDays,
    monthGridDates,
  };
}

export function statusGroupOf(status) {
  switch (status) {
    case 'normal':
    case 'working':
      return 'normal';
    case 'overtime':
      return 'overtime';
    case 'late':
    case 'early':
    case 'late_early':
    case 'short':
      return 'irregular';
    case 'missing':
    case 'absent':
      return 'absent';
    case 'leave':
      return 'leave';
    case 'pending':
      return 'pending';
    case 'rest':
    case 'holiday':
      return 'rest';
    default:
      return 'upcoming';
  }
}

/* 常用状态元信息（与语言无关的 key 与色调） */
export const STATUS_META = {
  normal: { key: 'status.normal', tone: 'green' },
  overtime: { key: 'status.overtime', tone: 'blue' },
  working: { key: 'status.working', tone: 'green' },
  late: { key: 'status.late', tone: 'amber' },
  early: { key: 'status.early', tone: 'amber' },
  late_early: { key: 'status.late_early', tone: 'amber' },
  short: { key: 'status.short', tone: 'amber' },
  missing: { key: 'status.missing', tone: 'red' },
  absent: { key: 'status.absent', tone: 'red' },
  leave: { key: 'status.leave', tone: 'violet' },
  pending: { key: 'status.pending', tone: 'gray' },
  rest: { key: 'status.rest', tone: 'gray' },
  holiday: { key: 'status.holiday', tone: 'gray' },
  upcoming: { key: 'status.upcoming', tone: 'gray' },
};

export const STATUS_GROUP_META = {
  normal: { key: 'group.normal', color: '#2E9B76' },
  overtime: { key: 'group.overtime', color: '#4B7FE8' },
  irregular: { key: 'group.irregular', color: '#E59A2F' },
  absent: { key: 'group.absent', color: '#D95A4E' },
  leave: { key: 'group.leave', color: '#8A7CE0' },
  pending: { key: 'group.pending', color: '#B7BCC2' },
};

export const LEAVE_TYPES = ['annual', 'comp', 'personal', 'sick', 'marriage', 'bereavement', 'prenatal', 'nursing', 'miscarriage', 'paternity', 'parental', 'other'];

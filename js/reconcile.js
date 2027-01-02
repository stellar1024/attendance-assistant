/**
 * 本月对账（Reconcile）领域逻辑
 *
 * 目标：把「发现异常 → 解释清楚 → 核对确认 → 输出可信工时单」串成一条月度主线。
 * 本模块不依赖 DOM，全部结果都由既有计算引擎（calc.js）与记录派生，保证与首页 / 工时单口径一致；
 * 核对确认（ack）与月度工时单生成记录保存在 settings.reconcile 中，随备份一起迁移。
 */
import { pad2, daysInMonth, monthRange, minutesToTime } from './calc.js';

/** 需要人工处理的异常类型（顺序即排序优先级） */
export const ISSUE_ORDER = ['missing', 'leaveClash', 'late', 'early', 'short', 'restPunch'];

/** 来源统计的展示顺序（实际只展示出现过的来源） */
const SOURCE_ORDER = ['ocr', 'table', 'manual', 'demo', 'punch', 'import', 'none'];

/** 计算单日记录签名：记录关键字段变动后，旧的「已确认」自动失效 */
export function recordSig(rec) {
  if (!rec) return '';
  const segs = (rec.leaveSegments || []).map((s) => `${s.start}-${s.end}`).join(',');
  return [
    rec.type || 'auto',
    rec.clockIn || '',
    rec.clockOut || '',
    rec.leaveType || '',
    rec.leaveMode || '',
    segs,
  ].join('|');
}

export function issueKey(date, type) {
  return `${date}|${type}`;
}

export function currentMonthOf(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

export function shiftMonthLabel(month, delta) {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** FNV-1a 32 位散列（用于展示级数据指纹） */
function hash32(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const DIGEST_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function digestFromString(str) {
  const h1 = hash32(str, 2166136261);
  const h2 = hash32(str, 0x9e3779b9);
  let out = '';
  for (let i = 0; i < 4; i += 1) out += DIGEST_ALPHABET[(h1 >>> (i * 5)) & 31];
  out += '-';
  for (let i = 0; i < 4; i += 1) out += DIGEST_ALPHABET[(h2 >>> (i * 5)) & 31];
  return out;
}

function issueActions(type, variant) {
  if (type === 'missing') {
    if (variant === 'missingOut') return ['fixOut', 'ack'];
    if (variant === 'missingIn') return ['fixIn', 'ack'];
    return ['open', 'ack'];
  }
  if (type === 'leaveClash') return ['leave', 'work'];
  if (type === 'restPunch') return ['ot', 'open'];
  return ['ack', 'open'];
}

/**
 * 构建某个月的对账模型（纯函数，便于单测）
 *
 * @param {object} args
 * @param {object} args.engine      createEngine(settings) 的返回值
 * @param {object} args.settings    当前设置（读取 reconcile.acks 与本机规则）
 * @param {Map}    args.recordsByDate  日期 → 记录
 * @param {string} args.month       YYYY-MM
 * @param {string} args.today       YYYY-MM-DD
 * @param {number} [args.nowMin]    当前分钟数
 */
export function buildReconcileModel({ engine, settings, recordsByDate, month, today, nowMin = 0 }) {
  const [year, monthNum] = String(month).split('-').map(Number);
  const range = monthRange(year, monthNum - 1);
  const dim = daysInMonth(year, monthNum - 1);
  const acks = settings?.reconcile?.acks && typeof settings.reconcile.acks === 'object'
    ? settings.reconcile.acks
    : {};

  const days = [];
  const issues = [];
  const monthRecords = [];

  for (let d = 1; d <= dim; d += 1) {
    const date = `${month}-${pad2(d)}`;
    const rec = recordsByDate.get(date) || null;
    /* 未来日期：只有演示数据（完整年度示例）参与对账，真实记录仍不进入未来日期 */
    if (date > today && rec?.source !== 'demo') continue;
    const c = engine.calcRecord(rec || { date, type: 'auto' }, today, nowMin);
    if (!c) continue;
    /* 无记录的日期只纳入已经过去的计划工作日：今天尚未打卡不当作异常，未来日期不参与对账 */
    const relevant = Boolean(rec) || (c.tracked && c.meta.scheduled && date < today);
    if (!relevant) continue;
    if (rec) monthRecords.push(rec);

    const day = {
      date,
      rec,
      c,
      meta: c.meta,
      source: rec?.source || 'none',
      isFullLeave: Boolean(rec && rec.type === 'leave' && (rec.leaveMode || 'full') === 'full'),
      issues: [],
      open: 0,
      reviewed: false,
    };
    const sig = recordSig(rec);

    const addIssue = (type, variant, data = {}) => {
      const id = issueKey(date, type);
      const ack = acks[id];
      const ackable = type !== 'leaveClash';
      const validAck = ackable && ack && ack.sig === sig ? ack : null;
      const issue = {
        id,
        type,
        variant,
        date,
        day,
        rec,
        c,
        data,
        actions: issueActions(type, variant),
        ackable,
        resolved: Boolean(validAck),
        ack: validAck,
        resolution: validAck ? (validAck.action || (type === 'restPunch' ? 'ot' : 'ack')) : '',
      };
      day.issues.push(issue);
      issues.push(issue);
    };

    /* 1. 全天请假与打卡并存：二者互斥，必须先确定以哪一份为准 */
    let leaveClash = false;
    if (day.isFullLeave && (rec.clockIn || rec.clockOut)) {
      leaveClash = true;
      addIssue('leaveClash', 'fullLeave', {
        clockIn: rec.clockIn || '',
        clockOut: rec.clockOut || '',
        leaveType: rec.leaveType || 'personal',
        leaveMinutes: c.leaveMinutes || c.expected || 0,
        leaveApplied: c.leaveApplied || 0,
      });
    }

    /* 2. 缺卡 / 缺勤（工作日） */
    if (c.scheduled && !day.isFullLeave && (c.flags.missing || c.flags.absent)) {
      let variant = 'absent';
      if (c.invalidTime || (c.clockIn && c.clockOut && c.clockIn === c.clockOut)) variant = 'invalidTime';
      else if (c.clockIn && !c.clockOut) variant = 'missingOut';
      else if (!c.clockIn && c.clockOut) variant = 'missingIn';
      const fixOutTime = c.recommendedEnd != null
        ? minutesToTime(c.recommendedEnd)
        : (settings?.work?.end || '18:00');
      const fixInTime = settings?.work?.start || '09:00';
      addIssue('missing', variant, {
        clockIn: c.clockIn || '',
        clockOut: c.clockOut || '',
        deficit: Math.max(0, c.expected - c.counted) || c.expected,
        fixOutTime,
        fixInTime,
      });
    }

    /* 3. 迟到 / 早退 / 工时不足（全天请假与打卡冲突时先不叠加，等用户二选一后重算） */
    if (!leaveClash && c.flags.late) {
      addIssue('late', 'late', {
        minutes: c.late,
        deadline: engine.lateDeadline(rec),
        clockIn: c.clockIn || '',
      });
    }
    if (!leaveClash && c.flags.early) {
      addIssue('early', 'early', {
        minutes: c.early,
        deadline: engine.earlyDeadline(rec, c.standard),
        clockOut: c.clockOut || '',
      });
    }
    if (!leaveClash && c.flags.short) {
      addIssue('short', 'short', {
        deficit: Math.max(0, c.expected - c.counted),
        expected: c.expected,
        counted: c.counted,
      });
    }

    /* 4. 休息日 / 节假日有完整打卡：引擎已按加班档位计算，此处请用户确认是否保留 */
    if (!c.scheduled && rec && rec.type !== 'leave' && !day.isFullLeave
      && rec.clockIn && rec.clockOut && c.worked > 0) {
      addIssue('restPunch', 'rest', {
        worked: c.worked,
        overtime: c.overtime,
        overtimeCounted: c.overtimeCounted,
      });
    }

    day.open = day.issues.filter((it) => !it.resolved).length;
    day.reviewed = day.open === 0;
    days.push(day);
  }

  const summary = engine.summarizePeriod(range.start, range.end, monthRecords, today);

  const openIssues = issues.filter((it) => !it.resolved);
  const resolvedIssues = issues.filter((it) => it.resolved);
  const pendingDays = days.filter((day) => day.open > 0).length;
  const reviewedDays = days.filter((day) => day.reviewed).length;
  const totalDays = days.length;

  const sourceCounts = {};
  for (const day of days) {
    if (!day.rec) continue;
    const key = day.source || 'manual';
    sourceCounts[key] = (sourceCounts[key] || 0) + 1;
  }
  const sources = SOURCE_ORDER
    .filter((key) => sourceCounts[key] > 0)
    .map((key) => ({
      key,
      count: sourceCounts[key],
      /* 演示数据归入「其他」色系展示，避免被误认为真实截图 / 表格 */
    }));

  const model = {
    month,
    year,
    monthIndex: monthNum - 1,
    range,
    today,
    days,
    issues,
    openIssues,
    resolvedIssues,
    pending: openIssues.length,
    pendingDays,
    totalDays,
    reviewedDays,
    progressPct: totalDays ? Math.round((reviewedDays / totalDays) * 100) : 0,
    sources,
    summary,
    totals: {
      expected: summary.expected,
      counted: summary.counted,
      leave: summary.leaveMinutes,
      overtime: summary.overtime,
      overtimeCounted: summary.overtimeCounted,
      balance: summary.balance,
    },
    hasData: days.some((day) => Boolean(day.rec)),
    acks,
  };
  model.digest = reconcileDigest(model);
  return model;
}

/** 数据指纹：按日期顺序折叠记录关键字段 + 已确认结果，生成稳定可展示的 8 位校验码 */
export function reconcileDigest(model) {
  const parts = [model.month];
  for (const day of model.days) {
    const c = day.c;
    parts.push([
      day.date,
      c.type || '',
      c.clockIn || '',
      c.clockOut || '',
      c.leaveType || '',
      c.leaveMode || '',
      day.rec?.source || '',
      c.expected,
      c.counted,
      c.overtime,
      c.status,
    ].join(','));
  }
  const resolved = model.issues
    .filter((it) => it.resolved)
    .map((it) => `${it.id}:${it.resolution}`)
    .sort();
  parts.push(...resolved);
  return digestFromString(parts.join('\n'));
}

/** 记录一次处理动作（用于工时单的「异常处理记录」） */
export function appendResolutionLog(reconcile, month, entry) {
  const log = { ...(reconcile.log || {}) };
  const list = Array.isArray(log[month]) ? log[month].slice() : [];
  list.push({
    date: entry.date,
    type: entry.type,
    action: entry.action,
    detail: entry.detail || '',
    at: entry.at || new Date().toISOString(),
  });
  log[month] = list.slice(-400);
  return log;
}

/** 校验码短横线拆分（复制 / 展示用） */
export function formatDigest(code) {
  return String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
}

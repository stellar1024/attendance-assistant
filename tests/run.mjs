#!/usr/bin/env node
/**
 * 考勤统计助手 · 单元测试（零依赖）
 *
 * 运行：node tests/run.mjs   或   npm test
 *
 * 覆盖范围：
 *   1. 基础时间/日期工具
 *   2. 考勤计算引擎（迟到、弹性、早退、加班阈值、请假、分时段标准、节假日/调休、汇总、发薪日）
 *   3. OCR 文本解析与置信度分级
 *   4. 设置归一化与备份校验
 *   5. 番茄钟 / 倒计时运行时状态机
 *   6. 本机提醒服务的 HTTP API、任务调度与静态资源安全（真实启动子进程）
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  timeToMinutes, minutesToTime, overlap, unionIntervals, overlapUnion, formatHM, hasRecordContent,
  isValidDateStr, addDays, daysInMonth, monthRange, yearRange, isoWeekday, mondayIndex, daysBetween,
  compareDates, createEngine, statusGroupOf, LEAVE_TYPES,
} from '../js/calc.js';
import {
  createDefaultSettings, normalizeSettings, validTime, clone, APP_VERSION, DB_NAME,
  LINK_COLORS, RECORD_PAGE_SIZES, TOOL_IDS, defaultToolOrder, normalizeToolOrder,
  QUICK_ACTION_IDS, defaultQuickActionOrder,
  quickLinkDisplayName, quickLinkColor,
  SCENE_TEMPLATES, SCENE_TEMPLATE_IDS, getSceneTemplate, applySceneTemplate,
  SNAPSHOT_MAX_COUNT, SNAPSHOT_MAX_BYTES,
  ACCENT_IDS, SIDEBAR_STYLE_IDS,
} from '../js/defaults.js';
import {
  LOGO_PRESETS, LOGO_PRESET_IDS, getLogoPreset, brandMark, brandFavicon, logoPresetDataUrl, BRAND_FAVICON,
} from '../js/icons.js';
import { setLocale, getLocale, t, fmtDuration, fmtHourValue, setDurationDecimal, setDurationPrecision, getDurationPrecision, holidayName, holidayShortName } from '../js/i18n.js';
import { parseOcrText, parseOcrRecords, assessOcrResult, normalizeOcrText, extractDate } from '../js/ocr-parser.js';
import {
  parseDelimited, parseDateCell, parseTimeCell, parseLeaveCell, parseClockPair, parseStampDate, formatCellDisplay,
  guessColumnMap, detectHeader, buildImportRows, toRecord, resolveConflicts, IMP_FIELDS,
  classifyTimeHeader, stripImportTitleRows,
} from '../js/import-parse.js';
import * as rt from '../js/runtime.js';
import {
  detectInstallPlatform, getInstallState, onInstallStateChange, triggerInstall, captureInstallPrompt, isStandalone,
} from '../js/install.js';
import { buildBackupPayload, validateBackup } from '../js/db.js';
import { createDemoData, demoRange, demoRangeVars } from '../js/demo.js';
import {
  ISSUE_ORDER, recordSig, issueKey, currentMonthOf, shiftMonthLabel,
  buildReconcileModel, reconcileDigest, appendResolutionLog, formatDigest,
} from '../js/reconcile.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* -------------------------------------------------------------------------- */
/*                                 迷你测试框架                                */
/* -------------------------------------------------------------------------- */
const TESTS = [];
function test(name, fn) { TESTS.push({ name, fn }); }
function section(title) { TESTS.push({ section: title }); }

function eq(actual, expected, msg = '') {
  assert.deepEqual(actual, expected, msg);
}
function ok(cond, msg = '') {
  assert.ok(cond, msg);
}

/* -------------------------------------------------------------------------- */
/*                              1. 基础时间/日期工具                           */
/* -------------------------------------------------------------------------- */
section('基础时间 / 日期工具');

test('timeToMinutes / minutesToTime 互转与非法值', () => {
  eq(timeToMinutes('09:00'), 540);
  eq(timeToMinutes('18:30'), 1110);
  eq(timeToMinutes('00:00'), 0);
  eq(timeToMinutes('24:00'), null);
  eq(timeToMinutes('9:5'), null);
  eq(timeToMinutes(''), null);
  eq(timeToMinutes(null), null);
  eq(minutesToTime(540), '09:00');
  eq(minutesToTime(1110), '18:30');
  eq(minutesToTime(0), '00:00');
  eq(minutesToTime(1440), '00:00'); // 按 24 小时取模
});

test('区间交集与并集', () => {
  eq(overlap(540, 1080, 720, 780), 60);
  eq(overlap(540, 700, 720, 780), 0);
  eq(overlap(700, 800, 720, 780), 60);
  eq(unionIntervals([[540, 600], [590, 660], [700, 720]]), [[540, 660], [700, 720]]);
  eq(unionIntervals([[600, 600], [700, 650]]), []);
  eq(overlapUnion([[540, 600], [700, 800]], 560, 720), 40 + 20);
});

test('formatHM 与 hasRecordContent', () => {
  eq(formatHM(0), '0m');
  eq(formatHM(45), '45m');
  eq(formatHM(480), '8h');
  eq(formatHM(510), '8h30m');
  eq(formatHM(-30), '30m'); // 差额方向由界面单独标注，格式化取绝对值
  ok(!hasRecordContent(null));
  ok(!hasRecordContent({ date: '2026-12-24', type: 'auto', clockIn: '', clockOut: '', note: '' }));
  ok(hasRecordContent({ date: '2026-12-24', type: 'auto', clockIn: '09:00' }));
  ok(hasRecordContent({ date: '2026-12-24', type: 'leave' }));
  ok(hasRecordContent({ date: '2026-12-24', type: 'auto', note: '补卡' }));
});

test('日期工具：校验、加减、月份范围与星期', () => {
  ok(isValidDateStr('2026-12-28'));
  ok(isValidDateStr('2028-02-29'));
  ok(!isValidDateStr('2026-02-29'));
  ok(!isValidDateStr('2026-13-01'));
  ok(!isValidDateStr('2026-1-1'));
  eq(addDays('2026-12-31', 1), '2027-01-01');
  eq(addDays('2026-03-01', -1), '2026-02-28');
  eq(daysInMonth(2026, 1), 28);
  eq(daysInMonth(2024, 1), 29);
  eq(monthRange(2026, 11), { start: '2026-12-01', end: '2026-12-31' });
  eq(monthRange(2026, 1), { start: '2026-02-01', end: '2026-02-28' });
  eq(yearRange(2026), { start: '2026-01-01', end: '2026-12-31' });
  eq(isoWeekday('2026-12-28'), 1); // 周一
  eq(isoWeekday('2026-12-27'), 7); // 周日
  eq(mondayIndex('2026-12-01'), 1); // 周二 → 距周一 1 天
  eq(daysBetween('2026-12-28', '2027-01-01'), 4);
  eq(daysBetween('2027-01-01', '2026-12-28'), -4);
  ok(compareDates('2026-12-01', '2026-12-02') < 0);
});

test('状态分组映射', () => {
  eq(statusGroupOf('normal'), 'normal');
  eq(statusGroupOf('working'), 'normal');
  eq(statusGroupOf('overtime'), 'overtime');
  eq(['late', 'early', 'late_early', 'short'].map(statusGroupOf), ['irregular', 'irregular', 'irregular', 'irregular']);
  eq(['missing', 'absent'].map(statusGroupOf), ['absent', 'absent']);
  eq(statusGroupOf('leave'), 'leave');
  eq(statusGroupOf('rest'), 'rest');
  eq(statusGroupOf('holiday'), 'rest');
  eq(statusGroupOf('upcoming'), 'upcoming');
  eq(statusGroupOf('pending'), 'pending');
  eq(statusGroupOf('unknown-status'), 'upcoming'); // 未识别状态按「未到日期」保守处理
  eq(LEAVE_TYPES, ['annual', 'comp', 'personal', 'sick', 'marriage', 'bereavement', 'prenatal', 'nursing', 'miscarriage', 'paternity', 'parental', 'other']);
});

/* -------------------------------------------------------------------------- */
/*                              2. 考勤计算引擎                                */
/* -------------------------------------------------------------------------- */
section('考勤计算引擎');

/** 构造引擎：固定 09:00–18:00、弹性截止 09:30、午休 12:00–13:00、无第二休息、标准 8h、加班阈值 30 分钟（与产品默认作息解耦） */
function makeEngine(overrides = {}) {
  const base = createDefaultSettings();
  const settings = normalizeSettings({
    ...base,
    ...overrides,
    work: {
      ...base.work,
      start: '09:00', end: '18:00', flexEnd: '09:30',
      breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
      break2Enabled: false, break2Start: '18:00', break2End: '18:30',
      ...(overrides.work || {}),
    },
    payday: { ...base.payday, ...(overrides.payday || {}) },
    trackingStartDate: overrides.trackingStartDate || '2026-01-01',
  });
  return { engine: createEngine(settings), settings };
}
const TODAY = '2026-12-28';
const rec = (date, extra = {}) => ({ date, type: 'auto', ...extra });
const calc = (engine, date, extra) => engine.calcRecord(rec(date, extra), TODAY);

test('标准工作日：09:00–18:00 记 8h，状态正常，余额为 0', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '18:00' });
  eq(r.worked, 480);
  eq(r.breakMinutes, 60);
  eq(r.expected, 480);
  eq(r.counted, 480);
  eq(r.balance, 0);
  eq(r.late, 0);
  eq(r.early, 0);
  eq(r.overtime, 0);
  eq(r.status, 'normal');
  eq(r.settled, true);
  eq(r.recommendedEnd, timeToMinutes('18:00'));
});

test('迟到：超过弹性截止 09:30 的部分计入迟到分钟', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-24', { clockIn: '09:42', clockOut: '18:50' });
  eq(r.late, 12);
  eq(r.status, 'late');
  eq(r.statusGroup, 'irregular');
  eq(r.flags.abnormal, true);
  // 在岗 9h08m − 午休 1h = 8h08m（488 分钟），未达 30 分钟加班阈值 → 不计加班；晚走零头仍计入总工时
  eq(r.worked, 488);
  eq(r.rawOvertime, 8);
  eq(r.overtime, 0);
  eq(r.counted, 488);
  eq(r.balance, 8);
});

test('弹性上班：09:20 到岗不迟到，推荐下班顺延至 18:20', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-24', { clockIn: '09:20', clockOut: '18:20' });
  eq(r.late, 0);
  eq(r.worked, 480);
  eq(r.status, 'normal');
  eq(r.recommendedEnd, timeToMinutes('18:20'));
  // 09:30 恰好踩线不算迟到
  eq(calc(engine, '2026-12-24', { clockIn: '09:30', clockOut: '18:30' }).late, 0);
  eq(calc(engine, '2026-12-24', { clockIn: '09:31', clockOut: '18:31' }).late, 1);
});

test('早退：17:30 下班早退 30 分钟，欠工时 30 分钟', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '17:30' });
  eq(r.early, 30);
  eq(r.status, 'early');
  eq(r.worked, 450);
  eq(r.counted, 450);
  eq(r.balance, -30);
  eq(r.flags.abnormal, true);
});

test('加班阈值：未达 30 分钟不计加班，达到阈值全额计入', () => {
  const { engine } = makeEngine();
  const below = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '18:20' });
  eq(below.rawOvertime, 20);
  eq(below.overtime, 0);
  eq(below.status, 'normal');
  // 未达阈值只影响「加班」判定，多出的 20 分钟仍计入实际工时
  eq(below.worked, 500);
  eq(below.counted, 500);
  eq(below.balance, 20);

  const hit = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '19:00' });
  eq(hit.rawOvertime, 60);
  eq(hit.overtime, 60);
  eq(hit.overtimeCounted, 60); // 默认义务加班：计入总量（不计薪）
  eq(hit.counted, 540);
  eq(hit.balance, 60);
  eq(hit.status, 'overtime');
});

test('加班计入总量 / 阈值可配置为首个分钟即算', () => {
  const { engine } = makeEngine({ work: { workdayOtCounted: true } });
  const r = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '19:00' });
  eq(r.overtime, 60);
  eq(r.overtimeCounted, 60);
  eq(r.counted, 540);
  eq(r.balance, 60);

  const { engine: e0 } = makeEngine({ work: { overtimeThreshold: 0 } });
  const r0 = calc(e0, '2026-12-24', { clockIn: '09:00', clockOut: '18:20' });
  eq(r0.overtime, 20);
  eq(r0.status, 'overtime');
});

test('加班口径三档：义务加班记时长不计薪，周末 / 节假日按倍率计薪', () => {
  const { engine } = makeEngine();
  // 工作日 09:00–19:30（午休 1h）→ 实际 570，加班 90；默认义务（0 倍）：计薪 = 正常 480
  const wd = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '19:30' });
  eq(wd.overtime, 90);
  eq(wd.payMinutes, 480);
  // 工作日加班 1.5 倍：计薪 = 480 + 90 × 1.5 = 615
  const { engine: e15 } = makeEngine({ work: { workdayOtRate: 1.5 } });
  eq(calc(e15, '2026-12-24', { clockIn: '09:00', clockOut: '19:30' }).payMinutes, 615);
  // 周六 09:00–12:00 → 180 分钟全算加班；默认双倍：计薪 = 360
  const sat = calc(engine, '2026-12-26', { clockIn: '09:00', clockOut: '12:00' });
  eq(sat.overtime, 180);
  eq(sat.payMinutes, 360);
  // 周末不计总工时：计入 0，计薪仍按倍率
  const { engine: eNo } = makeEngine({ work: { restOtCounted: false } });
  const satNo = calc(eNo, '2026-12-26', { clockIn: '09:00', clockOut: '12:00' });
  eq(satNo.counted, 0);
  eq(satNo.overtime, 180);
  eq(satNo.payMinutes, 360);
  // 法定节假日（2026-01-01 元旦）默认 3 倍：180 × 3 = 540
  const hol = calc(engine, '2026-01-01', { clockIn: '09:00', clockOut: '12:00' });
  eq(hol.meta.kind, 'holiday');
  eq(hol.payMinutes, 540);
  // 义务口径（倍率 0）：记时长不计薪
  const { engine: e0 } = makeEngine({ work: { restOtRate: 0 } });
  eq(calc(e0, '2026-12-26', { clockIn: '09:00', clockOut: '12:00' }).payMinutes, 0);
});

test('加班口径迁移：旧版全局开关迁移为三档同值，非法倍率回退默认', () => {
  const n1 = normalizeSettings({ work: { overtimeCountsInTotal: true } });
  eq([n1.work.workdayOtCounted, n1.work.restOtCounted, n1.work.holidayOtCounted], [true, true, true]);
  const n2 = normalizeSettings({ work: { overtimeCountsInTotal: false } });
  eq([n2.work.workdayOtCounted, n2.work.restOtCounted, n2.work.holidayOtCounted], [false, false, false]);
  // 新字段显式给值时不迁移（v1.17 之前的旧设置中工作日加班开关会被一次性开启）
  const n3 = normalizeSettings({ work: { overtimeCountsInTotal: true, workdayOtCounted: false, restOtCounted: true, holidayOtCounted: false } });
  eq([n3.work.workdayOtCounted, n3.work.restOtCounted, n3.work.holidayOtCounted], [true, true, false]);
  // 已带 schemaRev 的新设置：显式关闭不会被迁移覆盖
  const n3b = normalizeSettings({ schemaRev: 3, work: { workdayOtCounted: false, restOtCounted: true, holidayOtCounted: false } });
  eq([n3b.work.workdayOtCounted, n3b.work.restOtCounted, n3b.work.holidayOtCounted], [false, true, false]);
  // 旧版本（无 schemaRev）保存的工作日加班关闭 → 升级后自动开启一次
  const n3c = normalizeSettings({ work: { workdayOtCounted: false, restOtCounted: false, holidayOtCounted: false } });
  eq(n3c.work.workdayOtCounted, true);
  eq(n3c.schemaRev, 3);
  // 倍率默认 0 / 2 / 3
  eq([n2.work.workdayOtRate, n2.work.restOtRate, n2.work.holidayOtRate], [0, 2, 3]);
  const n4 = normalizeSettings({ work: { workdayOtRate: 7, restOtRate: 1.5, holidayOtRate: 3 } });
  eq([n4.work.workdayOtRate, n4.work.restOtRate, n4.work.holidayOtRate], [0, 1.5, 3]);
});

test('第二休息时段：班次内扣除、下班后不扣，且可关闭「休息时段2后算加班」', () => {
  // 班次内第二休息 17:00–17:30：09:00–20:00 在岗 11h，午休 1h + 晚餐 0.5h → 实际 9.5h，加班 1.5h
  const { engine } = makeEngine({ work: { break2Enabled: true, break2Start: '17:00', break2End: '17:30', break2AfterOvertime: true } });
  const r = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '20:00' });
  eq(r.worked, 570);
  eq(r.breakMinutes, 90);
  eq(r.rawOvertime, 90);
  eq(r.overtime, 90);
  eq(r.status, 'overtime');

  // 下班后的第二休息（18:00–18:30，班次 18:00 结束）不扣：晚走全部计入
  const { engine: after } = makeEngine({ work: { break2Enabled: true, break2Start: '18:00', break2End: '18:30', break2AfterOvertime: true } });
  const ra = calc(after, '2026-12-24', { clockIn: '09:00', clockOut: '20:00' });
  eq(ra.worked, 600);
  eq(ra.breakMinutes, 60);
  eq(ra.overtime, 120);
  eq(ra.status, 'overtime');

  // 关闭开关：18:00 之后的在岗时间不再计入加班 → 加班 0，状态正常
  const { engine: e2 } = makeEngine({ work: { break2Enabled: true, break2Start: '18:00', break2End: '18:30', break2AfterOvertime: false } });
  const r2 = calc(e2, '2026-12-24', { clockIn: '09:00', clockOut: '20:00' });
  eq(r2.worked, 600);
  eq(r2.rawOvertime, 0);
  eq(r2.overtime, 0);
  eq(r2.status, 'normal');

  // 周末加班不受该开关影响，全部实际工时都算加班
  const sat = calc(e2, '2026-12-26', { clockIn: '09:00', clockOut: '20:00' });
  eq(sat.worked, 600);
  eq(sat.overtime, 600);
  eq(sat.status, 'overtime');

  // 单条记录可覆盖第二休息时段：全局关闭时，记录自身仍按 17:00–17:30 扣除并跳过
  const { engine: e3 } = makeEngine({ work: { break2Enabled: false } });
  const r3 = calc(e3, '2026-12-24', { clockIn: '09:00', clockOut: '20:00', break2Start: '17:00', break2End: '17:30' });
  eq(r3.worked, 570);
  eq(r3.breakMinutes, 90);
  const r3rec = calc(e3, '2026-12-24', { clockIn: '09:00', clockOut: '18:30', break2Start: '17:00', break2End: '17:30' });
  eq(r3rec.worked, 480);
  eq(r3rec.breakMinutes, 90);
  eq(e3.recommendedEnd({ date: '2026-12-24', clockIn: '09:00', break2Start: '17:00', break2End: '17:30' }), 1080);
});

test('请假：全天病假不记缺勤，应出勤为 0', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-22', { type: 'leave', leaveType: 'sick', leaveMode: 'full' });
  eq(r.leaveMinutes, 480);
  eq(r.leaveApplied, 480);
  eq(r.expected, 0);
  eq(r.counted, 0);
  eq(r.balance, 0);
  eq(r.status, 'leave');
  eq(r.flags.absent, false);
  eq(r.flags.missing, false);
  eq(r.flags.abnormal, false);
  eq(r.settled, true);
});

test('请假：上午 / 下午 / 自定义时段按工作时段扣减（午休不计入请假）', () => {
  const { engine } = makeEngine();
  const am = calc(engine, '2026-12-23', { type: 'leave', leaveType: 'personal', leaveMode: 'am' });
  eq(am.leaveMinutes, 180); // 09:00–12:00
  eq(am.expected, 300);
  eq(am.status, 'missing'); // 半天请假但完全没有打卡 → 缺卡

  const pm = calc(engine, '2026-12-23', { type: 'leave', leaveType: 'personal', leaveMode: 'pm' });
  eq(pm.leaveMinutes, 300); // 13:00–18:00
  eq(pm.expected, 180);

  const custom = calc(engine, '2026-12-23', {
    type: 'leave', leaveMode: 'custom', leaveSegments: [{ start: '10:00', end: '12:00' }],
  });
  eq(custom.leaveMinutes, 120);
  eq(custom.expected, 360);

  // 跨午休的自定义时段：只扣工作时段 09:00–13:00 中的 3 小时
  const across = calc(engine, '2026-12-23', {
    type: 'leave', leaveMode: 'custom', leaveSegments: [{ start: '10:00', end: '14:00' }],
  });
  eq(across.leaveMinutes, 180);
});

test('请假：上午请假、下午到岗 13:00–18:00 记正常，不判迟到早退', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-23', {
    type: 'leave', leaveType: 'personal', leaveMode: 'am', clockIn: '13:00', clockOut: '18:00',
  });
  eq(r.expected, 300);
  eq(r.worked, 300);
  eq(r.counted, 300);
  eq(r.late, 0);
  eq(r.early, 0);
  eq(r.status, 'normal');
  eq(r.balance, 0);
});

test('请假：下午请假，坐满 3 小时后推荐下班为 12:00（午休开始、请假前）', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-24', {
    type: 'leave', leaveType: 'annual', leaveMode: 'pm', clockIn: '09:00',
  });
  eq(r.expected, 180);
  eq(r.recommendedEnd, timeToMinutes('12:00'));
});

test('请假：下午请假、上午坐满 12:00 记正常，不判早退', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-23', {
    type: 'leave', leaveType: 'sick', leaveMode: 'pm', clockIn: '09:00', clockOut: '12:00',
  });
  eq(r.worked, 180);
  eq(r.expected, 180);
  eq(r.counted, 180);
  eq(r.balance, 0);
  eq(r.late, 0);
  eq(r.early, 0);
  eq(r.status, 'normal');
  eq(r.recommendedEnd, timeToMinutes('12:00'));
  // 午休内离岗（12:30）仍按 12:00 完成应出勤，不判早退
  const withinBreak = calc(engine, '2026-12-23', {
    type: 'leave', leaveType: 'sick', leaveMode: 'pm', clockIn: '09:00', clockOut: '12:30',
  });
  eq(withinBreak.worked, 180);
  eq(withinBreak.early, 0);
  eq(withinBreak.status, 'normal');
  // 11:30 离岗：少 30 分钟，仍判早退 30 分钟
  const early = calc(engine, '2026-12-23', {
    type: 'leave', leaveType: 'sick', leaveMode: 'pm', clockIn: '09:00', clockOut: '11:30',
  });
  eq(early.worked, 150);
  eq(early.early, 30);
  eq(early.status, 'early');
});

test('综合轮班早退基准：两段休息都在班次内，参照点为 20:00', () => {
  const st = normalizeSettings(applySceneTemplate(createDefaultSettings(), 'shift'));
  st.trackingStartDate = '2026-01-01';
  const engine = createEngine(st);
  const r = (clockOut) => calc(engine, '2026-12-24', { clockIn: '08:00', clockOut });
  const onTime = r('20:00');
  eq(onTime.worked, 600);
  eq(onTime.early, 0);
  eq(onTime.status, 'normal');
  eq(onTime.recommendedEnd, timeToMinutes('20:00'));
  // 19:00 下班：少 60 分钟，判早退 60 分钟（此前只显示少工时）
  const out19 = r('19:00');
  eq(out19.worked, 540);
  eq(out19.early, 60);
  eq(out19.status, 'early');
  eq(out19.balance, -60);
  // 18:00 下班：少 120 分钟，早退 120 分钟（此前只算 60）
  const out18 = r('18:00');
  eq(out18.worked, 510);
  eq(out18.early, 120);
  eq(out18.status, 'early');
  // 19:30：早已过第二休息开始，仍按 20:00 参照（早退 30）
  const out1930 = r('19:30');
  eq(out1930.worked, 570);
  eq(out1930.early, 30);
});

test('推荐下班：上班 + 标准工时 + 休息，且不早于正常下班参照点', () => {
  const { engine } = makeEngine();
  eq(calc(engine, '2026-12-24', { clockIn: '09:00' }).recommendedEnd, 1080); // 18:00
  eq(calc(engine, '2026-12-24', { clockIn: '09:20' }).recommendedEnd, 1100); // 18:20
  eq(calc(engine, '2026-12-24', { clockIn: '08:30' }).recommendedEnd, 1080); // 早到也按 18:00 参照
  eq(calc(engine, '2026-12-24', {}).recommendedEnd, null); // 未打卡无法推荐
});

test('单条记录的休息时段覆盖：09:00–18:30 休 12:30–13:30 记 8h30m → 加班 30 分钟', () => {
  const { engine } = makeEngine();
  const r = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '18:30', breakStart: '12:30', breakEnd: '13:30' });
  eq(r.breakMinutes, 60);
  eq(r.worked, 510);
  eq(r.overtime, 30);
  eq(r.status, 'overtime');
});

test('周末 / 法定节假日 / 调休工作日', () => {
  const { engine } = makeEngine();
  // 周六加班：全部工时算加班，默认按休息日档计入总工时
  const sat = calc(engine, '2026-12-26', { clockIn: '10:00', clockOut: '18:00' });
  eq(sat.meta.kind, 'weekend');
  eq(sat.scheduled, false);
  eq(sat.expected, 0);
  eq(sat.worked, 420);
  eq(sat.overtime, 420);
  eq(sat.counted, 420);
  eq(sat.status, 'overtime');
  // 项目规定「周末加班不计入总工时」：关闭休息日档计入开关
  const { engine: e2 } = makeEngine({ work: { restOtCounted: false } });
  eq(calc(e2, '2026-12-26', { clockIn: '10:00', clockOut: '18:00' }).counted, 0);
  // 周末无记录 → 休息
  eq(calc(engine, '2026-12-26', {}).status, 'rest');
  // 法定节假日：2026-01-01 元旦（周四）
  const hol = calc(engine, '2026-01-01', {});
  eq(hol.meta.kind, 'holiday');
  eq(hol.meta.holidayName, '元旦');
  eq(hol.status, 'holiday');
  eq(hol.scheduled, false);
  // 调休工作日：2026-01-04（周日但需上班）
  const mk = calc(engine, '2026-01-04', {});
  eq(mk.meta.kind, 'makeup');
  eq(mk.scheduled, true);
  eq(mk.expected, 480);
  eq(mk.status, 'absent');
  eq(mk.flags.absent, true);
  // 手动把工作日标成休息日
  const rest = calc(engine, '2026-12-24', { type: 'rest' });
  eq(rest.scheduled, false);
  eq(rest.status, 'rest');
  eq(rest.expected, 0);
  // 手动把周末标成工作日
  const workSun = calc(engine, '2026-12-27', { type: 'work', clockIn: '09:00', clockOut: '18:00' });
  eq(workSun.scheduled, true);
  eq(workSun.expected, 480);
  eq(workSun.status, 'normal');
});

test('分时段工时标准：指定日期范围内按 7h 计算', () => {
  const { engine } = makeEngine({
    periods: [{ id: 'p-summer', name: '暑期', start: '2026-07-01', end: '2026-08-31', dailyMinutes: 420 }],
  });
  const inP = calc(engine, '2026-07-15', { clockIn: '09:00', clockOut: '17:00' });
  eq(inP.meta.periodName, '暑期');
  eq(inP.standard, 420);
  eq(inP.expected, 420);
  eq(inP.worked, 420);
  eq(inP.status, 'normal');
  eq(inP.recommendedEnd, timeToMinutes('17:00'));
  const outP = calc(engine, '2026-09-15', { clockIn: '09:00', clockOut: '17:00' });
  eq(outP.standard, 480);
  eq(outP.meta.periodName, '');
  eq(outP.early, 60);
  // 边界日期包含在内
  eq(calc(engine, '2026-08-31', {}).standard, 420);
  eq(calc(engine, '2026-09-01', {}).standard, 480);
});

test('未结算 / 未来 / 缺勤 / 缺卡 / 时间倒置', () => {
  const { engine } = makeEngine();
  const future = calc(engine, '2026-12-29', {});
  eq(future.status, 'upcoming');
  eq(future.settled, false);
  eq(future.flags.absent, false);

  const todayNone = calc(engine, '2026-12-28', {});
  eq(todayNone.status, 'pending');
  eq(todayNone.settled, false);
  eq(todayNone.flags.absent, false);

  const absent = calc(engine, '2026-12-17', {});
  eq(absent.status, 'absent');
  eq(absent.flags.absent, true);
  eq(absent.settled, true);
  eq(absent.balance, -480);

  const missingOut = calc(engine, '2026-12-17', { clockIn: '09:00' });
  eq(missingOut.status, 'missing');
  eq(missingOut.flags.missing, true);
  eq(missingOut.flags.absent, false);
  eq(missingOut.worked, 0);

  const missingIn = calc(engine, '2026-12-17', { clockOut: '18:00' });
  eq(missingIn.status, 'missing');

  // 相同时间无法判断工时 → 时间无效；下班早于上班按跨午夜（次日）累计
  const same = calc(engine, '2026-12-17', { clockIn: '09:00', clockOut: '09:00' });
  eq(same.invalidTime, true);
  eq(same.status, 'missing');
  eq(same.worked, 0);
  eq(same.overtime, 0);

  const cross = calc(engine, '2026-12-17', { clockIn: '09:00', clockOut: '00:30' });
  eq(cross.invalidTime, false);
  eq(cross.worked, 870); // 15.5h 在岗 − 1h 午休
  eq(cross.overtime, 390);
  eq(cross.status, 'overtime');
});

test('进行中的今天：只打卡上班 → working / late，且不计缺勤', () => {
  const { engine } = makeEngine();
  const onTime = calc(engine, '2026-12-28', { clockIn: '09:05' });
  eq(onTime.status, 'working');
  eq(onTime.inProgress, true);
  eq(onTime.settled, false);
  eq(onTime.late, 0);
  const late = calc(engine, '2026-12-28', { clockIn: '09:45' });
  eq(late.status, 'late');
  eq(late.late, 15);
  eq(late.flags.abnormal, true);
});

test('统计起始日：之前无记录的日期不计入统计，有记录仍正常计算', () => {
  const { engine } = makeEngine({ trackingStartDate: '2026-12-01' });
  const before = engine.calcRecord(rec('2026-11-30'), TODAY);
  eq(before.tracked, false);
  eq(before.settled, false);
  eq(before.status, 'rest');
  const beforeWithRec = engine.calcRecord(rec('2026-11-30', { clockIn: '09:00', clockOut: '18:00' }), TODAY);
  eq(beforeWithRec.tracked, true);
  eq(beforeWithRec.status, 'normal');
  eq(beforeWithRec.counted, 480);
});

test('区间汇总：出勤、加班、异常、请假与平均上下班时间', () => {
  const { engine } = makeEngine();
  const records = [
    rec('2026-12-21', { clockIn: '09:42', clockOut: '18:50' }), // 迟到
    rec('2026-12-22', { type: 'leave', leaveType: 'sick', leaveMode: 'full' }),
    rec('2026-12-23', { type: 'leave', leaveType: 'personal', leaveMode: 'am', clockIn: '13:00', clockOut: '18:00' }),
    rec('2026-12-24', { clockIn: '09:00', clockOut: '18:00' }),
    rec('2026-12-25', { clockIn: '09:00', clockOut: '19:00' }), // 加班 60 分钟
  ];
  const s = engine.summarizePeriod('2026-12-21', '2026-12-27', records, TODAY);
  eq(s.days.length, 7);
  eq(s.expected, 480 + 0 + 300 + 480 + 480);
  eq(s.counted, 488 + 0 + 300 + 480 + 540); // 12-21 迟到但晚走 8 分钟零头仍计入；12-25 加班 60 分钟默认计入总量
  eq(s.balance, 68);
  eq(s.overtime, 60);
  eq(s.overtimeDays, 1);
  eq(s.lateDays, 1);
  eq(s.earlyDays, 0);
  eq(s.abnormalDays, 1);
  eq(s.absentDays, 0);
  eq(s.missingDays, 0);
  eq(s.shortDays, 0);
  eq(s.attendanceDays, 4);
  eq(s.workdaysTotal, 5);
  eq(s.settledWorkdays, 4);
  eq(s.leaveRecords, 2);
  eq(s.leaveMinutes, 480 + 180);
  eq(s.leaveDays, 1.375);
  eq(s.leaveByType.sick, 480);
  eq(s.leaveByType.personal, 180);
  eq(s.statusCounts, { normal: 2, overtime: 1, irregular: 1, absent: 0, leave: 1, pending: 0 });
  eq(s.avgDaily, 1808 / 4);
  eq(s.avgIn, 611); // (09:42 + 13:00 + 09:00 + 09:00) / 4
  eq(s.avgOut, 1108); // (18:50 + 18:00 + 18:00 + 19:00) / 4
  eq(s.latestOut, timeToMinutes('19:00'));
  eq(s.longestDay, { date: '2026-12-25', worked: 540 });
});

/* -------------------------------------------------------------------------- */
/*                              本月对账（Reconcile）                          */
/* -------------------------------------------------------------------------- */
section('本月对账');

/** 2026-12 工作日 12-01~12-25 共 19 天（12-27 周日为 today，12-28 周一尚未到）；另加 12-26 周六加班记录 */
function makeReconcileFixture() {
  const { engine, settings } = makeEngine();
  const records = [];
  for (let d = 1; d <= 18; d += 1) {
    const date = `2026-12-${String(d).padStart(2, '0')}`;
    if (engine.calcRecord({ date, type: 'auto' }, '2026-12-27').meta.scheduled) {
      records.push({ date, type: 'auto', clockIn: '09:00', clockOut: '18:00', source: 'ocr' });
    }
  }
  records.push(
    { date: '2026-12-21', type: 'auto', clockIn: '09:42', clockOut: '18:50', source: 'ocr' }, // 迟到 12 分钟
    { date: '2026-12-22', type: 'leave', leaveType: 'sick', leaveMode: 'full', clockIn: '09:00', clockOut: '18:00', source: 'manual' }, // 全天请假 + 打卡冲突
    { date: '2026-12-23', type: 'auto', clockOut: '18:00', source: 'table' }, // 只打下班：缺上班卡
    { date: '2026-12-24', type: 'auto', clockIn: '09:00', clockOut: '17:30', source: 'ocr' }, // 早退 30 分钟
    { date: '2026-12-25', type: 'auto', clockIn: '09:00', clockOut: '18:00', breakStart: '12:00', breakEnd: '13:30', source: 'manual' }, // 午休 90 分钟 → 工时不足 30 分钟
    { date: '2026-12-26', type: 'auto', clockIn: '10:00', clockOut: '15:00', source: 'manual' }, // 周六打卡 → 休息日打卡
  );
  const map = new Map(records.map((r) => [r.date, r]));
  return { engine, settings, records, map };
}
const REC_TODAY = '2026-12-27';
const buildRec = (ctx, patch = {}) => buildReconcileModel({
  engine: ctx.engine,
  settings: patch.settings || ctx.settings,
  recordsByDate: patch.map || ctx.map,
  month: patch.month || '2026-12',
  today: patch.today || REC_TODAY,
  nowMin: 0,
});
const recAcks = (ctx, acks) => normalizeSettings({ ...ctx.settings, reconcile: { ...ctx.settings.reconcile, acks } });

test('对账：逐日异常推导（缺卡 / 迟到 / 早退 / 工时不足 / 请假冲突 / 休息日打卡）', () => {
  const ctx = makeReconcileFixture();
  const m = buildRec(ctx);
  eq(m.hasData, true);
  eq(m.totalDays, 20);
  eq(m.pending, 6);
  eq(m.pendingDays, 6);
  eq(m.reviewedDays, 14);
  eq(m.progressPct, 70);
  const byDate = new Map(m.days.map((d) => [d.date, d]));
  // 12-21 迟到
  eq(byDate.get('2026-12-21').issues.map((i) => [i.type, i.variant]), [['late', 'late']]);
  eq(byDate.get('2026-12-21').issues[0].data.minutes, 12);
  eq(byDate.get('2026-12-21').issues[0].data.deadline, timeToMinutes('09:30'));
  eq(byDate.get('2026-12-21').issues[0].actions, ['ack', 'open']);
  // 12-22 全天请假与打卡并存：不可确认，只能二选一，且不叠加迟到 / 早退 / 不足
  eq(byDate.get('2026-12-22').issues.map((i) => [i.type, i.variant]), [['leaveClash', 'fullLeave']]);
  eq(byDate.get('2026-12-22').issues[0].ackable, false);
  eq(byDate.get('2026-12-22').issues[0].actions, ['leave', 'work']);
  eq(byDate.get('2026-12-22').issues[0].data.leaveApplied, 480);
  // 12-23 缺上班卡
  eq(byDate.get('2026-12-23').issues.map((i) => [i.type, i.variant]), [['missing', 'missingIn']]);
  eq(byDate.get('2026-12-23').issues[0].actions, ['fixIn', 'ack']);
  eq(byDate.get('2026-12-23').issues[0].data.fixInTime, '09:00');
  eq(byDate.get('2026-12-23').issues[0].data.deficit, 480);
  // 12-24 早退
  eq(byDate.get('2026-12-24').issues.map((i) => [i.type, i.variant]), [['early', 'early']]);
  eq(byDate.get('2026-12-24').issues[0].data.minutes, 30);
  eq(byDate.get('2026-12-24').issues[0].data.clockOut, '17:30');
  // 12-25 工时不足（午休扣除导致 450 < 480）
  eq(byDate.get('2026-12-25').issues.map((i) => [i.type, i.variant]), [['short', 'short']]);
  eq(byDate.get('2026-12-25').issues[0].data.deficit, 30);
  eq(byDate.get('2026-12-25').issues[0].data.counted, 450);
  // 12-26 休息日打卡：按加班档位计算，提示确认
  eq(byDate.get('2026-12-26').issues.map((i) => [i.type, i.variant]), [['restPunch', 'rest']]);
  eq(byDate.get('2026-12-26').issues[0].data.worked, 240);
  eq(byDate.get('2026-12-26').issues[0].data.overtimeCounted, 240);
  eq(byDate.get('2026-12-26').issues[0].actions, ['ot', 'open']);
  // 已核对 / 未核对
  eq(byDate.get('2026-12-01').reviewed, true);
  eq(byDate.get('2026-12-21').reviewed, false);
  // 今天无记录不纳入、未来日期与周日无记录不纳入
  ok(!byDate.has('2026-12-27'));
  ok(!byDate.has('2026-12-28'));
  // 来源统计按固定顺序展示
  eq(m.sources, [{ key: 'ocr', count: 16 }, { key: 'table', count: 1 }, { key: 'manual', count: 3 }]);
  eq(m.totals.expected, m.summary.expected);
  eq(m.totals.overtime, m.summary.overtime);
  ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(m.digest), `digest: ${m.digest}`);
  // 异常排序：按日期，每天内按 ISSUE_ORDER 顺序
  eq(m.issues.map((i) => i.id), [
    '2026-12-21|late', '2026-12-22|leaveClash', '2026-12-23|missing', '2026-12-24|early', '2026-12-25|short', '2026-12-26|restPunch',
  ]);
  eq(ISSUE_ORDER, ['missing', 'leaveClash', 'late', 'early', 'short', 'restPunch']);
});

test('对账：核对确认按记录签名绑定，记录改动后旧确认自动失效', () => {
  const ctx = makeReconcileFixture();
  const base = buildRec(ctx);
  const sig = recordSig(ctx.map.get('2026-12-21'));
  eq(sig, 'auto|09:42|18:50|||');
  const settings2 = recAcks(ctx, { [issueKey('2026-12-21', 'late')]: { action: 'ack', at: '2026-12-27T10:00:00.000Z', sig } });
  const m2 = buildRec(ctx, { settings: settings2 });
  eq(m2.pending, 5);
  eq(m2.resolvedIssues.length, 1);
  eq(m2.resolvedIssues[0].resolution, 'ack');
  const day21 = m2.days.find((d) => d.date === '2026-12-21');
  eq(day21.issues[0].resolved, true);
  eq(day21.issues[0].ack.action, 'ack');
  eq(day21.reviewed, true);
  eq(m2.reviewedDays, 15);
  ok(m2.digest !== base.digest, '确认后校验码应变化');
  // 记录改动（09:42 → 09:50）：签名变化 → 旧确认失效，异常按新时间重算
  const map2 = new Map(ctx.map);
  map2.set('2026-12-21', { ...ctx.map.get('2026-12-21'), clockIn: '09:50' });
  const m3 = buildRec(ctx, { settings: settings2, map: map2 });
  const issue3 = m3.days.find((d) => d.date === '2026-12-21').issues[0];
  eq(issue3.resolved, false);
  eq(issue3.data.minutes, 20);
  eq(m3.pending, 6);
  // 签名不匹配的旧确认不生效
  const stale = recAcks(ctx, { [issueKey('2026-12-21', 'late')]: { action: 'ack', sig: 'auto|09:40|18:50|||' } });
  eq(buildRec(ctx, { settings: stale }).pending, 6);
});

test('对账：全天请假冲突不可确认，补记打卡后异常按引擎结果重算', () => {
  const ctx = makeReconcileFixture();
  const sigLeave = recordSig(ctx.map.get('2026-12-22'));
  eq(sigLeave, 'leave|09:00|18:00|sick|full|');
  const settings = recAcks(ctx, { [issueKey('2026-12-22', 'leaveClash')]: { action: 'ack', sig: sigLeave } });
  const m = buildRec(ctx, { settings });
  eq(m.issues.find((i) => i.type === 'leaveClash').resolved, false);
  eq(m.pending, 6);
  // 给 12-23 补记上班卡 09:00：缺卡消失，当天转为正常
  const map2 = new Map(ctx.map);
  map2.set('2026-12-23', { date: '2026-12-23', type: 'auto', clockIn: '09:00', clockOut: '18:00', source: 'table' });
  const m2 = buildRec(ctx, { map: map2 });
  eq(m2.days.find((d) => d.date === '2026-12-23').issues.length, 0);
  eq(m2.days.find((d) => d.date === '2026-12-23').reviewed, true);
  eq(m2.pending, 5);
  // 给 12-24 补记到 18:00：早退消失
  const map3 = new Map(ctx.map);
  map3.set('2026-12-24', { ...ctx.map.get('2026-12-24'), clockOut: '18:00' });
  const m3 = buildRec(ctx, { map: map3 });
  eq(m3.days.find((d) => d.date === '2026-12-24').issues.length, 0);
});

test('对账：数据指纹稳定、对记录变化敏感，缺省设置与空月份安全', () => {
  const ctx = makeReconcileFixture();
  const m1 = buildRec(ctx);
  const m2 = buildRec(ctx);
  eq(m1.digest, m2.digest);
  eq(reconcileDigest(m1), m1.digest);
  // 任一记录变化 → 指纹变化
  const map2 = new Map(ctx.map);
  map2.set('2026-12-01', { ...ctx.map.get('2026-12-01'), clockOut: '18:05' });
  ok(buildRec(ctx, { map: map2 }).digest !== m1.digest);
  // 无数据月份：hasData 为 false，仍给出合法指纹
  const empty = buildRec(ctx, { map: new Map(), month: '2026-11' });
  eq(empty.hasData, false);
  ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(empty.digest));
  // 设置里没有 reconcile 字段也能构建
  const bare = { ...ctx.settings, reconcile: undefined };
  eq(buildRec(ctx, { settings: bare }).pending, 6);
});

test('对账：处理日志追加、设置兜底、月份工具与校验码格式化', () => {
  const log1 = appendResolutionLog({}, '2026-12', {
    date: '2026-12-21', type: 'late', action: 'ack', detail: '确认迟到 12 分钟', at: '2026-12-27T10:00:00.000Z',
  });
  eq(Object.keys(log1), ['2026-12']);
  eq(log1['2026-12'], [{
    date: '2026-12-21', type: 'late', action: 'ack', detail: '确认迟到 12 分钟', at: '2026-12-27T10:00:00.000Z',
  }]);
  // 追加不修改原对象；detail / at 可省略
  const src = { log: { '2026-12': log1['2026-12'] } };
  const log2 = appendResolutionLog(src, '2026-12', { date: '2026-12-23', type: 'missing', action: 'fixIn' });
  eq(src.log['2026-12'].length, 1, '原对象不应被修改');
  eq(log2['2026-12'].length, 2);
  eq(log2['2026-12'][1].detail, '');
  ok(!Number.isNaN(Date.parse(log2['2026-12'][1].at)));
  // 只保留最近 400 条
  const big = {
    log: {
      '2026-12': Array.from({ length: 400 }, (_, i) => ({
        date: '2026-12-01', type: 'late', action: 'ack', detail: String(i), at: '2026-12-27T10:00:00.000Z',
      })),
    },
  };
  const log3 = appendResolutionLog(big, '2026-12', { date: '2026-12-02', type: 'short', action: 'ack', detail: 'last' });
  eq(log3['2026-12'].length, 400);
  eq(log3['2026-12'][0].detail, '1');
  eq(log3['2026-12'][399].detail, 'last');
  // 月份工具与校验码
  eq(currentMonthOf(new Date(2026, 11, 31)), '2026-12');
  eq(shiftMonthLabel('2026-01', -1), '2025-12');
  eq(shiftMonthLabel('2026-12', 1), '2027-01');
  eq(shiftMonthLabel('2026-12', 0), '2026-12');
  eq(formatDigest('ab12-cd34'), 'AB12CD34');
  // 默认设置含对账结构；非法值归一为空对象
  const def = createDefaultSettings();
  eq(def.reconcile, { acks: {}, reports: {}, log: {} });
  const norm = normalizeSettings({ reconcile: { acks: [], reports: 'x', log: null } });
  eq(norm.reconcile, { acks: {}, reports: {}, log: {} });
  const keep = normalizeSettings({
    reconcile: {
      acks: { '2026-12-21|late': { action: 'ack' } },
      reports: { '2026-12': { status: 'draft' } },
      log: { '2026-12': [] },
    },
  });
  eq(keep.reconcile.acks['2026-12-21|late'], { action: 'ack' });
  eq(keep.reconcile.reports['2026-12'], { status: 'draft' });
  eq(keep.reconcile.log['2026-12'], []);
});

test('发薪日：周末提前到最近工作日，且支持「不调整」', () => {
  const { engine } = makeEngine({ payday: { day: 10, adjust: 'previous' } });
  const jan = engine.paydayForMonth(2026, 0); // 2026-01-10 周六 → 01-09 周五
  eq(jan.rawDate, '2026-01-10');
  eq(jan.date, '2026-01-09');
  eq(jan.adjusted, true);
  const feb = engine.paydayForMonth(2026, 1); // 2026-02-10 周二
  eq(feb.date, '2026-02-10');
  eq(feb.adjusted, false);
  const may = engine.paydayForMonth(2026, 4); // 2026-05-10 周日，05-09 为调休工作日 → 05-09
  eq(may.date, '2026-05-09');
  eq(may.adjusted, true);

  eq(engine.getNextPayday('2026-01-05'), { ...jan, daysUntil: 4, isToday: false });
  eq(engine.getNextPayday('2026-01-09'), { ...jan, daysUntil: 0, isToday: true });
  const next = engine.getNextPayday('2026-01-10');
  eq(next.rawDate, '2026-02-10');
  eq(next.daysUntil, 31);

  // 31 号发薪遇小月按当月最后一天
  const { engine: e31 } = makeEngine({ payday: { day: 31, adjust: 'none' } });
  eq(e31.paydayForMonth(2026, 1).date, '2026-02-28');
  eq(e31.paydayForMonth(2026, 0).date, '2026-01-31');
  // 不调整时周末不发
  const { engine: eNone } = makeEngine({ payday: { day: 10, adjust: 'none' } });
  eq(eNone.paydayForMonth(2026, 0).date, '2026-01-10');
});

test('节假日分组与即将到来的假期 / 调休日', () => {
  const { engine } = makeEngine();
  const groups2026 = engine.getHolidayGroups().filter((g) => g.start.startsWith('2026'));
  eq(groups2026.map((g) => g.name), ['元旦', '春节', '清明节', '劳动节', '端午节', '中秋节', '国庆节']);
  eq(groups2026[0], { name: '元旦', start: '2026-01-01', end: '2026-01-03', days: 3 });
  eq(groups2026.find((g) => g.name === '国庆节').days, 7);
  const upcoming = engine.getUpcomingHolidays('2026-12-28', 4);
  eq(upcoming[0].name, '元旦');
  eq(upcoming[0].start, '2027-01-01');
  eq(upcoming[0].daysUntil, 4);
  eq(upcoming[1].daysUntil, 39);
  eq(upcoming[1].days, 9);
  const makeup = engine.getUpcomingMakeupDays('2026-12-28', 4);
  eq(makeup[0].date, '2027-01-31');
  eq(makeup[0].daysUntil, 34);
  eq(makeup.length, 4);
});

test('日历网格：整周对齐、覆盖整月、首尾连续', () => {
  const { engine } = makeEngine();
  const grid = engine.monthGridDates(2026, 11); // 2026 年 12 月
  eq(grid.length % 7, 0);
  eq(grid.length, 35);
  eq(grid[0], '2026-11-30');
  eq(grid[1], '2026-12-01');
  ok(grid.includes('2026-12-31'));
  eq(isoWeekday(grid[0]), 1);
  ok(grid.every((d, i) => i === 0 || addDays(grid[i - 1], 1) === d));
  const oct = engine.monthGridDates(2026, 9);
  eq(oct.length, 35);
  eq(oct[0], '2026-09-28');
  ok(oct.includes('2026-10-31'));
});

/* -------------------------------------------------------------------------- */
/*                              3. OCR 文本解析                                */
/* -------------------------------------------------------------------------- */
section('OCR 文本解析与置信度分级');

test('OCR 字符混淆清理', () => {
  eq(normalizeOcrText('O9:O2 打卡'), '09:02 打卡');
  eq(normalizeOcrText('09:O2'), '09:02');
  eq(normalizeOcrText('09:l2'), '09:12');
  eq(normalizeOcrText('18:l5'), '18:15');
  eq(normalizeOcrText('2026／12／26　09：04'), '2026/12/26 09:04');
});

test('日期提取：完整日期、中文日期、紧凑 8 位、月日与非法日期', () => {
  eq(extractDate('2026-12-26 打卡', '2026-12-28'), { date: '2026-12-26', explicit: true, kind: 'full' });
  eq(extractDate('2026年12月26日', '2026-12-28').date, '2026-12-26');
  eq(extractDate('2026/12/26', '2026-12-28').date, '2026-12-26');
  eq(extractDate('打卡 20261226', '2026-12-28').date, '2026-12-26');
  eq(extractDate('12月24日 星期四', '2026-12-28'), { date: '2026-12-24', explicit: true, kind: 'month-day' });
  // 12 月的日期在 1 月看应落到上一年
  eq(extractDate('12月24日', '2027-01-05').date, '2026-12-24');
  eq(extractDate('12/24', '2026-12-28').date, '2026-12-24');
  eq(extractDate('没有日期 09:00 18:00', '2026-12-28'), { date: '', explicit: false, kind: 'none' });
  eq(extractDate('2026-02-30 无效', '2026-12-28').date, '');
});

test('多日期截图解析为多条记录，单日期回退单条', () => {
  const multi = parseOcrRecords('2026-12-24\n上班 09:04\n下班 18:12\n2026-12-25\n上班 09:01\n下班 18:30', { today: TODAY });
  eq(multi.length, 2);
  eq(multi[0].date, '2026-12-24');
  eq(multi[0].clockIn, '09:04');
  eq(multi[0].clockOut, '18:12');
  eq(multi[1].date, '2026-12-25');
  eq(multi[1].clockIn, '09:01');
  eq(multi[1].clockOut, '18:30');

  // 表格形式：每行一个日期 + 两个时间
  const table = parseOcrRecords('2026-12-24 09:04 18:12\n2026-12-25 09:01 18:30', { today: TODAY });
  eq(table.length, 2);
  eq(table[0].date, '2026-12-24');
  eq(table[0].clockIn, '09:04');
  eq(table[0].clockOut, '18:12');

  // 中文日期 + 无标签时间
  const cn = parseOcrRecords('12月24日\n09:03 18:09\n12月25日\n09:05 18:20', { today: TODAY });
  eq(cn.length, 2);
  eq(cn[0].date, '2026-12-24');
  eq(cn[1].date, '2026-12-25');
  eq(cn[1].clockIn, '09:05');

  // 单日期回退为单条
  eq(parseOcrRecords('2026-12-26\n上班 09:04\n下班 18:12', { today: TODAY }).length, 1);
});

test('同一天两行合并为一行：最早上班 + 最晚下班', () => {
  // 日期与时刻同列、一天拆两行（无标签）
  const two = parseOcrRecords('2026-12-24 09:04\n2026-12-24 18:12', { today: TODAY });
  eq(two.length, 1);
  eq(two[0].date, '2026-12-24');
  eq(two[0].clockIn, '09:04');
  eq(two[0].clockOut, '18:12');

  // 带上班 / 下班标签的两行
  const labeled = parseOcrRecords('2026-12-24 上班 09:04\n2026-12-24 下班 18:12', { today: TODAY });
  eq(labeled.length, 1);
  eq(labeled[0].clockIn, '09:04');
  eq(labeled[0].clockOut, '18:12');
  eq(labeled[0].inExplicit, true);
  eq(labeled[0].outExplicit, true);

  // 同日多行取最早上班 + 最晚下班；不同日期仍各自独立
  const mix = parseOcrRecords('2026-12-24 09:10 12:00\n2026-12-24 13:00 18:12\n2026-12-25 09:01 18:30', { today: TODAY });
  eq(mix.length, 2);
  eq(mix[0].date, '2026-12-24');
  eq(mix[0].clockIn, '09:10');
  eq(mix[0].clockOut, '18:12');
  eq(mix[1].date, '2026-12-25');
  eq(mix[1].clockIn, '09:01');
  eq(mix[1].clockOut, '18:30');
});

test('解析带标签的打卡文本', () => {
  const p = parseOcrText('2026-12-26\n上班 09:04\n下班 18:12', { today: TODAY });
  eq(p.date, '2026-12-26');
  eq(p.clockIn, '09:04');
  eq(p.clockOut, '18:12');
  eq(p.dateExplicit, true);
  eq(p.inExplicit, true);
  eq(p.outExplicit, true);
  eq(p.candidates, { in: ['09:04'], out: ['18:12'], free: [] });
});

test('标签与时间分行、同分行同时出现上下班标签', () => {
  const p1 = parseOcrText('2026年12月26日 打卡记录\n上班打卡\n09:04\n下班打卡\n18:12', { today: TODAY });
  eq(p1.date, '2026-12-26');
  eq(p1.clockIn, '09:04');
  eq(p1.clockOut, '18:12');
  eq(p1.inExplicit, true);
  eq(p1.outExplicit, true);

  const p2 = parseOcrText('2026-12-26 上班 09:04 下班 18:12', { today: TODAY });
  eq(p2.clockIn, '09:04');
  eq(p2.clockOut, '18:12');

  const p3 = parseOcrText('下班时间 18:12\n上班时间 09:04', { today: TODAY });
  eq(p3.clockIn, '09:04');
  eq(p3.clockOut, '18:12');
});

test('无标签时间按先后顺序推断，中文时间写法可识别', () => {
  const p = parseOcrText('12月24日\n09:03 18:09', { today: TODAY });
  eq(p.date, '2026-12-24');
  eq(p.clockIn, '09:03');
  eq(p.clockOut, '18:09');
  eq(p.inExplicit, false);
  eq(p.outExplicit, false);

  const cn = parseOcrText('2026-12-24\n上班 9点4分\n下班 18时12分', { today: TODAY });
  eq(cn.clockIn, '09:04');
  eq(cn.clockOut, '18:12');
  eq(cn.inExplicit, true);
  eq(cn.outExplicit, true);
});

test('只有上班时间时下班留空；相同时间不当作上下班', () => {
  const p = parseOcrText('2026-12-23\n上班 09:01\n未打下班卡', { today: TODAY });
  eq(p.clockIn, '09:01');
  eq(p.clockOut, '');
  eq(p.outExplicit, false);

  const same = parseOcrText('2026-12-23\n上班 09:01 下班 09:01', { today: TODAY });
  eq(same.clockIn, '09:01');
  eq(same.clockOut, '');
});

test('置信度分级：高 / 中 / 低与原因码', () => {
  const good = parseOcrText('2026-12-26\n上班 09:04\n下班 18:12', { today: TODAY });
  eq(assessOcrResult(good, 90, TODAY), { level: 'high', reasons: [], ocrConfidence: 90 });

  const noOut = parseOcrText('2026-12-23\n上班 09:01', { today: TODAY });
  eq(assessOcrResult(noOut, 86, TODAY), { level: 'medium', reasons: ['missingClockOut'], ocrConfidence: 86 });

  const noDate = parseOcrText('上班 09:01\n下班 18:00', { today: TODAY });
  eq(assessOcrResult(noDate, 88, TODAY), { level: 'low', reasons: ['missingDate'], ocrConfidence: 88 });

  const future = parseOcrText('2027-01-05\n上班 09:01\n下班 18:00', { today: TODAY });
  eq(assessOcrResult(future, 90, TODAY), { level: 'low', reasons: ['futureDate'], ocrConfidence: 90 });

  const noIn = parseOcrText('2026-12-20\n下班 18:00', { today: TODAY });
  eq(assessOcrResult(noIn, 90, TODAY), { level: 'low', reasons: ['missingClockIn'], ocrConfidence: 90 });

  // 下班早于上班按跨午夜处理，不再判低置信度
  const order = parseOcrText('2026-12-20\n上班 18:00\n下班 08:00', { today: TODAY });
  eq(order.clockIn, '18:00');
  eq(order.clockOut, '08:00');
  const ao = assessOcrResult(order, 90, TODAY);
  ok(!ao.reasons.includes('timeOrder'));
  // 上下班完全相同无法判断工时 → 低置信度
  const samePunch = assessOcrResult(
    { date: '2026-12-20', clockIn: '18:00', clockOut: '18:00', inExplicit: true, outExplicit: true, dateExplicit: true },
    90, TODAY,
  );
  eq(samePunch.level, 'low');
  ok(samePunch.reasons.includes('timeOrder'));

  const inferred = parseOcrText('2026-12-24\n09:03 18:09', { today: TODAY });
  eq(assessOcrResult(inferred, 90, TODAY), { level: 'medium', reasons: ['inferred'], ocrConfidence: 90 });

  const blurry = parseOcrText('2026-12-24\n09:03 18:09', { today: TODAY });
  eq(assessOcrResult(blurry, 55, TODAY).level, 'low');
  ok(assessOcrResult(blurry, 55, TODAY).reasons.includes('lowOcr'));
  eq(assessOcrResult(good, 70, TODAY), { level: 'medium', reasons: ['mediumOcr'], ocrConfidence: 70 });
  // 多个原因同时出现时取最严格等级
  const multi = assessOcrResult(noDate, 50, TODAY);
  eq(multi.level, 'low');
  eq(multi.reasons, ['missingDate', 'lowOcr']);
  const none = parseOcrText('今日无有效信息', { today: TODAY });
  eq(none.clockIn, '');
  eq(none.clockOut, '');
  eq(assessOcrResult(none, 50, TODAY).reasons, ['missingDate', 'missingClockIn', 'missingClockOut', 'lowOcr']);
});

/* -------------------------------------------------------------------------- */
/*                          4. 设置归一化与备份校验                            */
/* -------------------------------------------------------------------------- */
section('表格考勤导入解析（CSV / XLSX）');

test('parseDelimited：逗号 / 制表符 / 引号转义 / BOM / CRLF', () => {
  eq(parseDelimited('日期,上班,下班\n2026-12-01,09:00,18:00\n'), [
    ['日期', '上班', '下班'], ['2026-12-01', '09:00', '18:00'],
  ]);
  eq(parseDelimited('\uFEFF日期\t上班\r\n2026/12/1\t9:00'), [
    ['日期', '上班'], ['2026/12/1', '9:00'],
  ]);
  eq(parseDelimited('a;b\n1;"x;y"'), [['a', 'b'], ['1', 'x;y']]);
  eq(parseDelimited('a,b\n1,"say ""hi"""'), [['a', 'b'], ['1', 'say "hi"']]);
  eq(parseDelimited('日期;上班\n2026-12-01;09:00'), [['日期', '上班'], ['2026-12-01', '09:00']]);
  eq(parseDelimited('  \n\n'), []);
});

test('parseDateCell：多格式日期与 Excel 序列号', () => {
  eq(parseDateCell('2026-12-01'), '2026-12-01');
  eq(parseDateCell('2026/12/1'), '2026-12-01');
  eq(parseDateCell('2026.12.01'), '2026-12-01');
  eq(parseDateCell('2026年12月1日'), '2026-12-01');
  eq(parseDateCell('2026年12月1日 周二'), '2026-12-01');
  eq(parseDateCell('20261201'), '2026-12-01');
  eq(parseDateCell('2026-12-01 09:00'), '2026-12-01');
  eq(parseDateCell('2026-12-01 09:00:00'), '2026-12-01');
  eq(parseDateCell('12/1', 2026), '2026-12-01');
  eq(parseDateCell('12月1日', 2026), '2026-12-01');
  eq(parseDateCell(new Date(2026, 11, 1)), '2026-12-01');
  eq(parseDateCell(46357), '2026-12-01'); // Excel 序列号
  eq(parseDateCell('46357'), '2026-12-01');
  eq(parseDateCell(''), null);
  eq(parseDateCell('不是日期'), null);
  eq(parseDateCell('2026-02-30'), null);
  eq(parseDateCell('13/40', 2026), null);
  /* 小整数（序号 / 行号）不是 Excel 序列号日期 */
  eq(parseDateCell('1'), null);
  eq(parseDateCell('62'), null);
  eq(parseDateCell(15), null);
  eq(parseDateCell('9999'), null);
});

test('parseTimeCell：多格式时间、Excel 时间分数与 HHmm', () => {
  eq(parseTimeCell('09:00'), '09:00');
  eq(parseTimeCell('9:5'), '09:05');
  eq(parseTimeCell('9：5'), '09:05');
  eq(parseTimeCell('09:00:30'), '09:00');
  eq(parseTimeCell('8:30'), '08:30');
  eq(parseTimeCell('830'), '08:30');
  eq(parseTimeCell('1830'), '18:30');
  eq(parseTimeCell('8点30分'), '08:30');
  eq(parseTimeCell('8时'), '08:00');
  eq(parseTimeCell('下午 6:05'), '18:05');
  eq(parseTimeCell('上午12:00'), '00:00');
  eq(parseTimeCell('下午12:00'), '12:00');
  eq(parseTimeCell('6:05 PM'), '18:05');
  eq(parseTimeCell('2026-12-01 09:00'), '09:00');
  eq(parseTimeCell(0.3541666666666667), '08:30'); // Excel 时间分数
  eq(parseTimeCell(new Date(2026, 11, 1, 18, 40)), '18:40');
  eq(parseTimeCell(''), null);
  eq(parseTimeCell('早班'), null);
  eq(parseTimeCell(9999), null);
  /* 1-2 位纯整数（序号）不是时间；HHmm 需 3-4 位 */
  eq(parseTimeCell('1'), null);
  eq(parseTimeCell('62'), null);
  eq(parseTimeCell(30), null);
});

test('parseLeaveCell：假别与时段映射', () => {
  eq(parseLeaveCell(''), null);
  eq(parseLeaveCell(null), null);
  eq(parseLeaveCell('年假'), { leaveType: 'annual', leaveMode: 'full' });
  eq(parseLeaveCell('病假(上午)'), { leaveType: 'sick', leaveMode: 'am' });
  eq(parseLeaveCell('事假 下午'), { leaveType: 'personal', leaveMode: 'pm' });
  eq(parseLeaveCell('调休'), { leaveType: 'comp', leaveMode: 'full' });
  eq(parseLeaveCell('婚假'), { leaveType: 'marriage', leaveMode: 'full' });
  eq(parseLeaveCell('丧事假'), { leaveType: 'bereavement', leaveMode: 'full' });
  eq(parseLeaveCell('产检假(上午)'), { leaveType: 'prenatal', leaveMode: 'am' });
  eq(parseLeaveCell('哺乳假 下午'), { leaveType: 'nursing', leaveMode: 'pm' });
  eq(parseLeaveCell('流产假'), { leaveType: 'miscarriage', leaveMode: 'full' });
  eq(parseLeaveCell('陪产假'), { leaveType: 'paternity', leaveMode: 'full' });
  eq(parseLeaveCell('育儿假'), { leaveType: 'parental', leaveMode: 'full' });
  eq(parseLeaveCell('全天'), { leaveType: 'personal', leaveMode: 'full' });
  eq(parseLeaveCell('AM'), { leaveType: 'personal', leaveMode: 'am' });
});

test('parseClockPair：单列上下班时间拆分', () => {
  eq(parseClockPair('09:00-18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00 ~ 18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00～18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('9:00/18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00 18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00\n18:30'), { clockIn: '09:00', clockOut: '18:30' });
  eq(parseClockPair('上午 9:00-下午 6:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00-12:00 13:00-18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('2026-12-30 09:00-18:00'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00'), { clockIn: '09:00', clockOut: '' });
  eq(parseClockPair('请假'), null);
  eq(parseClockPair(''), null);
  eq(parseClockPair(null), null);
});

test('parseStampDate：日期+时刻打卡流水时间戳提取日期', () => {
  eq(parseStampDate('2026/12/01 08:02'), '2026-12-01');
  eq(parseStampDate('2026-12-01 08:02:15'), '2026-12-01');
  eq(parseStampDate('2026年12月1日 8:02'), '2026-12-01');
  eq(parseStampDate('2026/12/1 上午8:02'), '2026-12-01');
  eq(parseStampDate('2026/12/1 8时30分'), '2026-12-01');
  eq(parseStampDate('2026-12-30 09:00-18:00'), '2026-12-30');
  eq(parseStampDate('2026-12-01 08:02（三）'), '2026-12-01');
  /* 纯日期、零点整不算时间戳 */
  eq(parseStampDate('2026-12-01'), null);
  eq(parseStampDate('2026-12-01 00:00'), null);
  eq(parseStampDate('08:02'), null);
  eq(parseStampDate('1'), null);
  eq(parseStampDate(''), null);
  eq(parseStampDate(null), null);
});

test('Excel 日期时间序列号：时间戳 / 时间 / 预览格式化', () => {
  /* 2026-12-01 08:02 / 17:31 的序列号（小数部分为时刻） */
  const s1 = 46357.33472222222;
  const s2 = 46357.72986111111;
  /* 时间戳列：带小数 → 取日期；整数（零点整）为纯日期不算时间戳 */
  eq(parseStampDate(s1), '2026-12-01');
  eq(parseStampDate(s2), '2026-12-01');
  eq(parseStampDate(46357), null);
  /* 时间列：序列号取小数部分的时刻 */
  eq(parseTimeCell(s1), '08:02');
  eq(parseTimeCell(s2), '17:31');
  eq(parseTimeCell(0.3347222222222222), '08:02');
  /* 单列打卡：单点时间返回上班占位 */
  eq(parseClockPair(s1), { clockIn: '08:02', clockOut: '' });
  /* Date 对象（cellDates）同语义 */
  eq(parseStampDate(new Date(Date.UTC(2026, 11, 1, 8, 2))), '2026-12-01');
  eq(parseStampDate(new Date(Date.UTC(2026, 11, 1, 0, 0, 0))), null);
  /* 原始数据预览：序列号与 Date 展示为可读日期时间，文本与序号原样 */
  eq(formatCellDisplay(s1), '2026-12-01 08:02');
  eq(formatCellDisplay(46357), '2026-12-01');
  eq(formatCellDisplay(0.5), '12:00');
  eq(formatCellDisplay(new Date(Date.UTC(2026, 11, 1, 0, 0, 0))), '2026-12-01');
  eq(formatCellDisplay(new Date(2026, 11, 1, 8, 2)), '2026-12-01 08:02');
  eq(formatCellDisplay('2026/12/01 08:02'), '2026/12/01 08:02');
  eq(formatCellDisplay(3), '3');
  eq(formatCellDisplay(null), '');
});

test('打卡流水导入：Excel 序列号日期+时刻单列、同日两行配对', () => {
  /* XLSX 打卡流水（cellDates:false）：日期与时间合并在一列的数值序列号 */
  const rows = [
    ['序号', '姓名', '上下班时间'],
    [1, '知夏', 46357.33472222222],
    [2, '知夏', 46357.72986111111],
    [3, '知夏', 46358.33194444444],
    [4, '知夏', 46358.728472222225],
    [5, '知夏', 46359.34027777778],
  ];
  eq(guessColumnMap(rows, null, true), { date: null, clockIn: null, clockOut: null, clockInOut: 2, leave: null, note: null });
  const res = buildImportRows(rows, guessColumnMap(rows, null, true), { today: '2026-12-31', hasHeader: true });
  eq(res.rejected.length, 0);
  eq(res.items.length, 3);
  eq([res.items[0].date, res.items[0].clockIn, res.items[0].clockOut, res.items[0].status], ['2026-12-01', '08:02', '17:31', 'ok']);
  eq([res.items[1].date, res.items[1].clockIn, res.items[1].clockOut, res.items[1].status], ['2026-12-02', '07:58', '17:29', 'ok']);
  /* 仅上午一行 → 缺下班待核对 */
  eq([res.items[2].date, res.items[2].clockIn, res.items[2].status], ['2026-12-03', '08:10', 'pending']);
});

test('打卡流水导入：日期+时刻单列、同日多行配对（无日期列）', () => {
  /* 真实样例形态：序号 / 姓名 / 上下班时间（每行一个时间戳，一天两行） */
  const rows = [
    ['序号', '姓名', '上下班时间'],
    ['1', '知夏', '2026/12/01 08:02'],
    ['2', '知夏', '2026/12/01 17:31'],
    ['3', '知夏', '2026/12/02 07:58'],
    ['4', '知夏', '2026/12/02 17:29'],
    ['5', '知夏', '2026/12/03 09:10'],
    ['6', '知夏', '2026/12/03 16:35'],
    ['7', '知夏', '2026/12/04 08:00'],
  ];
  /* 序号列不得误判为日期列；时间戳列归单列打卡 */
  eq(guessColumnMap(rows, null, true), { date: null, clockIn: null, clockOut: null, clockInOut: 2, leave: null, note: null });
  const m = guessColumnMap(rows, null, true);
  const res = buildImportRows(rows, m, { today: '2026-12-31', hasHeader: true });
  eq(res.rejected.length, 0);
  eq(res.items.length, 4);
  /* 日期取自时间戳内嵌日期；同日两行按最早上班 + 最晚下班配对 */
  eq([res.items[0].date, res.items[0].clockIn, res.items[0].clockOut, res.items[0].status], ['2026-12-01', '08:02', '17:31', 'ok']);
  eq([res.items[1].date, res.items[1].clockIn, res.items[1].clockOut], ['2026-12-02', '07:58', '17:29']);
  eq([res.items[2].date, res.items[2].clockIn, res.items[2].clockOut], ['2026-12-03', '09:10', '16:35']);
  /* 仅一行的日期缺下班 → 待核对 */
  eq([res.items[3].date, res.items[3].clockIn, res.items[3].status], ['2026-12-04', '08:00', 'pending']);

  /* 两列打卡流水：上班 / 下班各带时间戳 */
  const twoCol = [
    ['签到', '签退'],
    ['2026/12/01 08:02', '2026/12/01 17:31'],
    ['2026/12/02 07:58', '2026/12/02 17:29'],
  ];
  const m2 = guessColumnMap(twoCol, null, true);
  eq([m2.date, m2.clockIn, m2.clockOut], [null, 0, 1]);
  const r2 = buildImportRows(twoCol, m2, { today: '2026-12-31', hasHeader: true });
  eq(r2.items.length, 2);
  eq([r2.items[0].date, r2.items[0].clockIn, r2.items[0].clockOut, r2.items[0].status], ['2026-12-01', '08:02', '17:31', 'ok']);
});

test('单列上下班打卡：列识别与行拆分', () => {
  /* 表头命中 clockInOut */
  const rows = [
    ['日期', '打卡时间'],
    ['2026-12-29', '09:00-18:30'],
    ['2026-12-28', '08:55 - 19:00'],
  ];
  eq(guessColumnMap(rows, null, true), { date: 0, clockIn: null, clockOut: null, clockInOut: 1, leave: null, note: null });
  const { items } = buildImportRows(rows, { date: 0, clockInOut: 1, clockIn: null, clockOut: null, leave: null, note: null }, { today: '2026-12-30' });
  eq(items.length, 2);
  eq([items[0].clockIn, items[0].clockOut], ['08:55', '19:00']);
  eq([items[1].clockIn, items[1].clockOut], ['09:00', '18:30']);
  eq(items[0].status, 'ok');

  /* 无表头按内容识别：一列两时间 */
  const noHeader = [
    ['2026-12-01', '09:00-18:00'],
    ['2026-12-02', '09:05-18:10'],
  ];
  eq(guessColumnMap(noHeader, null, false), { date: 0, clockIn: null, clockOut: null, clockInOut: 1, leave: null, note: null });

  /* 独立上下班列缺失的一半可从单列补全 */
  const mixed = [
    ['日期', '上班', '打卡时间'],
    ['2026-12-01', '09:03', '09:00-18:00'],
    ['2026-12-02', '', '09:05-18:10'],
  ];
  const m2 = guessColumnMap(mixed, null, true);
  eq(m2, { date: 0, clockIn: 1, clockOut: null, clockInOut: 2, leave: null, note: null });
  const r2 = buildImportRows(mixed, m2, { today: '2026-12-30' });
  eq([r2.items[0].clockIn, r2.items[0].clockOut], ['09:03', '18:00']); // 独立列优先
  eq([r2.items[1].clockIn, r2.items[1].clockOut], ['09:05', '18:10']); // 单列补全
});

test('单列打卡进阶：表头排他分类、标题行剥离、注记与误映射自愈', () => {
  /* 表头排他分类：单侧（上班/下班）与单列（上下班 / 通用时间）互斥 */
  eq(classifyTimeHeader('上班打卡'), 'clockIn');
  eq(classifyTimeHeader('下班打卡'), 'clockOut');
  eq(classifyTimeHeader('上下班时间'), 'clockInOut');
  eq(classifyTimeHeader('上班下班时间'), 'clockInOut');
  eq(classifyTimeHeader('打卡时间'), 'clockInOut');
  eq(classifyTimeHeader('上班时间'), 'clockIn');
  eq(classifyTimeHeader('下班时间'), 'clockOut');
  eq(classifyTimeHeader('签到'), 'clockIn');
  eq(classifyTimeHeader('签到签退'), 'clockInOut');
  eq(classifyTimeHeader('本月考勤'), 'clockInOut');
  eq(classifyTimeHeader('Clock In'), 'clockIn');
  eq(classifyTimeHeader('In/Out'), 'clockInOut');
  eq(classifyTimeHeader('备注'), null);

  /* 括号注记 / 星期标注剥离 */
  eq(parseClockPair('09:00-18:00（三）'), { clockIn: '09:00', clockOut: '18:00' });
  eq(parseClockPair('09:00-18:00 周三'), { clockIn: '09:00', clockOut: '18:00' });

  /* 「本月考勤」标题行自动剥离 */
  const titleRows = [
    ['本月考勤', '', ''],
    ['日期', '打卡时间'],
    ['2026-12-29', '09:00-18:30'],
  ];
  eq(stripImportTitleRows(titleRows).length, 2);
  const tm = guessColumnMap(titleRows, null, true);
  eq(tm, { date: 0, clockIn: null, clockOut: null, clockInOut: 1, leave: null, note: null });
  const tr = buildImportRows(titleRows, tm, { today: '2026-12-30' });
  eq(tr.items.length, 1);
  eq([tr.items[0].clockIn, tr.items[0].clockOut], ['09:00', '18:30']);

  /* 单列被误映射到上班列时按整串自愈 */
  const rows = [
    ['日期', '上下班时间'],
    ['2026-12-29', '09:00-18:30'],
    ['2026-12-28', '08:55 - 19:00'],
  ];
  const healed = buildImportRows(rows, { date: 0, clockIn: 1, clockOut: null, clockInOut: null, leave: null, note: null }, { today: '2026-12-30' });
  eq(healed.items.length, 2);
  eq([healed.items[0].clockIn, healed.items[0].clockOut], ['08:55', '19:00']);
  eq(healed.items[0].status, 'ok');
});

test('detectHeader 与 guessColumnMap：表头关键词、保存映射与内容猜测', () => {
  const withHeader = [
    ['日期', '上班打卡', '下班打卡', '请假', '备注'],
    ['2026-12-01', '09:00', '18:00', '', ''],
    ['2026-12-02', '09:10', '18:20', '', ''],
  ];
  eq(detectHeader(withHeader), true);
  const map = guessColumnMap(withHeader, null, true);
  eq(map, { date: 0, clockIn: 1, clockOut: 2, clockInOut: null, leave: 3, note: 4 });

  /* 保存的表头映射优先 */
  const shuffled = [
    ['备注', '下班打卡', '日期', '上班打卡'],
    ['', '18:00', '2026-12-01', '09:00'],
    ['', '18:20', '2026-12-02', '09:10'],
  ];
  const saved = { date: '日期', clockIn: '上班打卡', clockOut: '下班打卡', note: '备注' };
  eq(guessColumnMap(shuffled, saved, true), { date: 2, clockIn: 3, clockOut: 1, clockInOut: null, leave: null, note: 0 });

  /* 无表头：按内容猜日期列与前后时间列 */
  const noHeader = [
    ['2026-12-01', '09:00', '18:00', ''],
    ['2026-12-02', '09:10', '18:20', ''],
  ];
  eq(detectHeader(noHeader), false);
  eq(guessColumnMap(noHeader, null, false), { date: 0, clockIn: 1, clockOut: 2, clockInOut: null, leave: null, note: null });

  /* 英文表头 */
  const en = [['Date', 'Clock In', 'Clock Out', 'Leave', 'Note'], ['2026-12-01', '09:00', '18:00', '', 'ok']];
  eq(guessColumnMap(en, null, true), { date: 0, clockIn: 1, clockOut: 2, clockInOut: null, leave: 3, note: 4 });
});

test('buildImportRows：正常 / 待核对 / 坏行隔离 / 未来日期拒绝', () => {
  const rows = [
    ['日期', '上班', '下班', '请假', '备注'],
    ['2026-12-01', '09:00', '18:00', '', '正常'],
    ['2026-12-02', '09:00', '', '', '缺下班'],
    ['2026-12-03', '', '18:00', '', '缺上班'],
    ['2026-12-04', '09:00', '09:00', '', '时间相同'],
    ['2026-12-07', '18:00', '00:30', '', '跨夜'],
    ['2026-12-05', '', '', '年假', '全天年假'],
    ['2026-12-06', '', '', '', '无信息'],
    ['坏日期', '09:00', '18:00', '', ''],
    ['2027-01-05', '09:00', '18:00', '', '未来'],
    ['', '', '', '', ''],
  ];
  const mapping = { date: 0, clockIn: 1, clockOut: 2, leave: 3, note: 4 };
  const { items, rejected, blank } = buildImportRows(rows, mapping, { today: '2026-12-10', hasHeader: true });
  eq(items.map((i) => i.date), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07']);
  eq(items[0].status, 'ok');
  eq(items[0].note, '正常');
  eq(items[1].status, 'pending');
  eq(items[1].reasons, ['missingOut']);
  eq(items[2].reasons, ['missingIn']);
  eq(items[3].reasons, ['timeOrder']);
  eq(items[4].leave, { leaveType: 'annual', leaveMode: 'full' });
  eq(items[4].status, 'ok');
  eq(items[5].status, 'ok');
  eq(items[5].clockIn, '18:00');
  eq(items[5].clockOut, '00:30');
  eq(rejected.map((r) => r.reason), ['noData', 'badDate', 'futureDate']);
  eq(blank, 1);
});

test('buildImportRows：同日期多行合并策略', () => {
  const rows = [
    ['2026-12-01', '09:00', ''],
    ['2026-12-01', '', '18:30'],
    ['2026-12-02', '09:10', '18:10'],
    ['2026-12-02', '09:20', '18:20'],
  ];
  const mapping = { date: 0, clockIn: 1, clockOut: 2, leave: null, note: null };
  const combined = buildImportRows(rows, mapping, { today: '2026-12-10', hasHeader: false, merge: 'combine' });
  eq(combined.items.length, 2);
  eq(combined.items[0], { date: '2026-12-01', clockIn: '09:00', clockOut: '18:30', leave: null, note: '', status: 'ok', reasons: [], line: 1 });
  eq(combined.items[1].clockIn, '09:10');
  eq(combined.items[1].clockOut, '18:20');
  const first = buildImportRows(rows, mapping, { today: '2026-12-10', hasHeader: false, merge: 'first' });
  eq(first.items[0].clockOut, '');
  eq(first.items[1].clockIn, '09:10');
  const last = buildImportRows(rows, mapping, { today: '2026-12-10', hasHeader: false, merge: 'last' });
  eq(last.items[0].clockIn, '');
  eq(last.items[0].clockOut, '18:30');
  eq(last.items[1].clockIn, '09:20');
});

test('toRecord 与 resolveConflicts：跳过 / 覆盖 / 仅补空缺', () => {
  const item = {
    date: '2026-12-01', clockIn: '09:00', clockOut: '18:00',
    leave: null, note: '表格', status: 'ok', reasons: [], line: 2,
  };
  const rec = toRecord(item, '2026-12-10T00:00:00.000Z');
  eq(rec.source, 'table');
  eq(rec.type, 'auto');
  eq(rec.leaveSegments, []);
  const leaveItem = {
    date: '2026-12-02', clockIn: '', clockOut: '',
    leave: { leaveType: 'annual', leaveMode: 'am' }, note: '', status: 'ok', reasons: [], line: 3,
  };
  eq(toRecord(leaveItem).type, 'leave');
  eq(toRecord(leaveItem).leaveMode, 'am');

  const existing = new Map([
    ['2026-12-01', {
      date: '2026-12-01', type: 'auto', clockIn: '08:50', clockOut: '',
      breakStart: '', breakEnd: '', break2Start: '', break2End: '',
      leaveType: 'personal', leaveMode: 'full', leaveSegments: [],
      note: '已有', source: 'manual', ocrConfidence: null,
      createdAt: 'T0', updatedAt: 'T0',
    }],
  ]);
  const skip = resolveConflicts([item, leaveItem], existing, 'skip', 'T1');
  eq(skip.writes.length, 1);
  eq(skip.writes[0].date, '2026-12-02');
  eq(skip.skipped, 1);

  const over = resolveConflicts([item], existing, 'overwrite', 'T1');
  eq(over.writes.length, 1);
  eq(over.writes[0].clockIn, '09:00');
  eq(over.writes[0].createdAt, 'T0');
  eq(over.writes[0].source, 'table');

  const fill = resolveConflicts([item], existing, 'fill', 'T1');
  eq(fill.writes[0].clockIn, '08:50'); // 已有值不动
  eq(fill.writes[0].clockOut, '18:00'); // 空字段补齐
  eq(fill.writes[0].note, '已有');
  eq(fill.filled, 1);
});

test('表格导入映射字段集合固定', () => {
  eq(IMP_FIELDS, ['date', 'clockIn', 'clockOut', 'clockInOut', 'leave', 'note']);
});

section('安装引导与分享');

test('平台判定：iOS / 安卓 / 桌面', () => {
  eq(detectInstallPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'ios');
  eq(detectInstallPlatform('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)'), 'ios');
  eq(detectInstallPlatform('Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)'), 'ios');
  eq(detectInstallPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36'), 'android');
  eq(detectInstallPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120'), 'desktop');
  eq(detectInstallPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'), 'desktop');
  eq(detectInstallPlatform(''), 'desktop');
  eq(detectInstallPlatform(undefined), 'desktop');
});

test('安装状态在无浏览器环境安全降级', async () => {
  captureInstallPrompt();
  const st = getInstallState();
  eq(st.canPrompt, false);
  ok(st.installed === true || st.installed === false, 'installed 为布尔值');
  eq(isStandalone(), false);
  const off = onInstallStateChange(() => {});
  eq(typeof off, 'function');
  off();
  const res = await triggerInstall();
  eq(res.ok, false);
  eq(res.reason, 'unavailable');
});

test('默认设置包含完整规则与内置节假日', () => {
  const s = createDefaultSettings();
  eq(APP_VERSION, '1.21.5');
  eq(DB_NAME, 'attendance-assistant');
  eq(s.work, {
    start: '08:00', end: '17:30', flexEnd: '09:00', breakEnabled: true, breakStart: '12:00', breakEnd: '13:30',
    break2Enabled: true, break2Start: '17:30', break2End: '18:00', break2AfterOvertime: true,
    standardMinutes: 480, overtimeCountsInTotal: false, overtimeThreshold: 30,
    workdayOtCounted: true, workdayOtRate: 0,
    restOtCounted: true, restOtRate: 2,
    holidayOtCounted: true, holidayOtRate: 3,
    workdays: [1, 2, 3, 4, 5],
  });
  eq(s.payday, { day: 15, adjust: 'previous' });
  eq(s.locale, 'zh');
  eq(s.theme, 'light');
  eq(s.schemaRev, 3);
  ok(s.holidays.length > 60);
  eq(s.reminders.length, 2);
  eq(s.quickLinks.length, 4);
  eq(s.quickActionOrder, ['ocr', 'add', 'import', 'report', 'lock', 'countdown', 'pomodoro']);
  eq(s.onboarded, false);
  eq(s.localServiceUrl, 'http://127.0.0.1:47821');
  eq(s.sceneTemplate, null);
  eq(s.snapshotAuto, true);
  eq(s.accentScheme, 'jade');
  eq(s.sidebarStyle, 'classic');
  eq(s.sidebarCollapsed, false);
  ok(validTime('09:00') && validTime('23:59'));
  ok(!validTime('24:00') && !validTime('9:00') && !validTime('') && !validTime(null));
});

test('主体色与侧栏风格：归一化只接受预置项', () => {
  eq(ACCENT_IDS, ['jade', 'blue', 'violet', 'amber', 'rose', 'slate']);
  eq(SIDEBAR_STYLE_IDS, ['classic', 'compact', 'card']);
  const s1 = normalizeSettings({ accentScheme: 'rose', sidebarStyle: 'compact' });
  eq(s1.accentScheme, 'rose');
  eq(s1.sidebarStyle, 'compact');
  const s2 = normalizeSettings({ accentScheme: 'neon', sidebarStyle: 'fancy' });
  eq(s2.accentScheme, 'jade');
  eq(s2.sidebarStyle, 'classic');
});

test('侧栏折叠状态：默认展开，归一化为布尔值', () => {
  eq(normalizeSettings({}).sidebarCollapsed, false);
  eq(normalizeSettings({ sidebarCollapsed: true }).sidebarCollapsed, true);
  eq(normalizeSettings({ sidebarCollapsed: 'yes' }).sidebarCollapsed, true);
  eq(normalizeSettings({ sidebarCollapsed: 0 }).sidebarCollapsed, false);
  eq(normalizeSettings({ sidebarCollapsed: null }).sidebarCollapsed, false);
});

test('场景模板：8 套定义完整，套用后只改 work 规则', () => {
  eq(SCENE_TEMPLATE_IDS, ['standard', 'early', 'flexible', 'flex9', 'ninehalf', 'flex10', 'shift', 'hourly']);
  for (const tpl of SCENE_TEMPLATES) {
    ok(tpl.id && tpl.icon && tpl.work, `模板 ${tpl.id} 完整`);
    ok(validTime(tpl.work.start) && validTime(tpl.work.end) && validTime(tpl.work.flexEnd), `${tpl.id} 时间合法`);
    ok(tpl.work.standardMinutes >= 30 && tpl.work.standardMinutes <= 1440, `${tpl.id} 标准工时合法`);
    ok(Array.isArray(tpl.work.workdays) && tpl.work.workdays.length >= 1, `${tpl.id} 工作日非空`);
    eq(tpl.work.workdayOtCounted, true, `${tpl.id} 默认开启工作日加班`);
    ok(tpl.work.break2Enabled === true && tpl.work.break2AfterOvertime === true, `${tpl.id} 默认开启第二休息段`);
  }
  eq(SCENE_TEMPLATES[0].work.start, '09:00');
  eq(SCENE_TEMPLATES[0].work.end, '18:00');
  // 早八晚五半：8:00–17:30，午休 1.5h（12:00–13:30），标准 8 小时
  const early = getSceneTemplate('early');
  eq([early.work.start, early.work.end, early.work.breakStart, early.work.breakEnd, early.work.standardMinutes], ['08:00', '17:30', '12:00', '13:30', 480]);
  // 九点弹性：9:00 上班，9:30 前不算迟到
  const flex9 = getSceneTemplate('flex9');
  eq([flex9.work.start, flex9.work.flexEnd], ['09:00', '09:30']);
  // 朝九晚六半 / 十点弹性
  eq([getSceneTemplate('ninehalf').work.start, getSceneTemplate('ninehalf').work.end], ['09:00', '18:30']);
  eq([getSceneTemplate('flex10').work.start, getSceneTemplate('flex10').work.flexEnd], ['10:00', '10:30']);
  // 模板作息与标准工时对齐：早点第二休息放到下班后，弹性场景 8 小时刚好在 end 结束
  eq([SCENE_TEMPLATES[0].work.end, SCENE_TEMPLATES[0].work.break2Start, SCENE_TEMPLATES[0].work.break2End], ['18:00', '18:00', '18:30']);
  eq([getSceneTemplate('flexible').work.end, getSceneTemplate('flexible').work.break2Start], ['18:30', '18:30']);
  eq([getSceneTemplate('flex9').work.end, getSceneTemplate('flex9').work.break2Start], ['18:30', '18:30']);
  eq([getSceneTemplate('flex10').work.end, getSceneTemplate('flex10').work.break2Start, getSceneTemplate('flex10').work.break2End], ['19:30', '19:30', '20:00']);
  eq([getSceneTemplate('shift').work.break2Start, getSceneTemplate('shift').work.break2End], ['17:30', '18:30']);
  eq(SCENE_TEMPLATES[2].work.flexEnd, '10:00');
  eq(SCENE_TEMPLATES[6].work.workdays, [1, 2, 3, 4, 5, 6]);
  eq(SCENE_TEMPLATES[7].work.standardMinutes, 240);

  eq(getSceneTemplate('nope'), null);
  eq(applySceneTemplate(createDefaultSettings(), 'nope'), null);

  const base = createDefaultSettings();
  base.payday.day = 20;
  base.trackingStartDate = '2026-12-01';
  base.profile = { name: '知夏' };
  const applied = applySceneTemplate(base, 'flexible');
  eq(applied.work.start, '09:00');
  eq(applied.work.end, '18:30');
  eq(applied.work.flexEnd, '10:00');
  eq(applied.work.breakEnd, '13:30');
  eq(applied.work.break2Start, '18:30');
  eq(applied.work.standardMinutes, 480);
  eq(applied.payday.day, 20, '套用模板不改发薪日');
  eq(applied.trackingStartDate, '2026-12-01', '套用模板不改统计起始日');
  eq(applied.profile.name, '知夏', '套用模板不改称呼');
  eq(applied.sceneTemplate, 'flexible');

  const hourly = applySceneTemplate(base, 'hourly');
  eq(hourly.work.standardMinutes, 240);
  eq(hourly.work.overtimeCountsInTotal, true);
  ok(hourly.work.breakEnabled === false);

  const normalized = normalizeSettings({ sceneTemplate: 'shift', snapshotAuto: false });
  eq(normalized.sceneTemplate, 'shift');
  eq(normalized.snapshotAuto, false);
  eq(normalizeSettings({ sceneTemplate: 'bogus' }).sceneTemplate, null);
});

test('场景模板：按模板正常上下班，8 套均恰好等于标准工时', () => {
  for (const tpl of SCENE_TEMPLATES) {
    const st = normalizeSettings(applySceneTemplate(createDefaultSettings(), tpl.id));
    const engine = createEngine(st);
    const r = engine.calcRecord({ date: '2026-12-24', clockIn: st.work.start, clockOut: st.work.end }, TODAY, 0);
    eq(r.worked, st.work.standardMinutes, `${tpl.id} 正常打卡工时=标准`);
    eq(r.balance, 0, `${tpl.id} 无差额`);
    eq(r.status, 'normal', `${tpl.id} 状态正常`);
    const recEnd = engine.recommendedEnd({ date: '2026-12-24', clockIn: st.work.start }, st.work.standardMinutes, st.work.standardMinutes);
    eq(minutesToTime(recEnd), st.work.end, `${tpl.id} 推荐下班=模板下班时间`);
  }
});

test('工时口径：工作日早到不计、晚走全计（零头与跨午夜都算）', () => {
  const { engine } = makeEngine(); // 09:00–18:00，午休 1h，无第二休息，阈值 30
  // 早到 1.5 小时不计：从 09:00 起算
  const early = calc(engine, '2026-12-24', { clockIn: '07:30', clockOut: '18:00' });
  eq(early.presence, 540);
  eq(early.worked, 480);
  eq(early.counted, 480);
  eq(early.balance, 0);
  eq(early.overtime, 0);

  // 晚走 10 分钟：未达阈值不计加班，但计入总工时
  const late10 = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '18:10' });
  eq(late10.worked, 490);
  eq(late10.rawOvertime, 10);
  eq(late10.overtime, 0);
  eq(late10.counted, 490);
  eq(late10.balance, 10);

  // 晚走跨午夜：按次日累计，全部计入
  const cross = calc(engine, '2026-12-24', { clockIn: '09:00', clockOut: '00:30' });
  eq(cross.invalidTime, false);
  eq(cross.worked, 870);
  eq(cross.overtime, 390);
  eq(cross.status, 'overtime');

  // 休息日加班不截早到：按实际打卡全段计算
  const sat = calc(engine, '2026-12-26', { clockIn: '07:30', clockOut: '11:30' });
  eq(sat.worked, 240);
  eq(sat.overtime, 240);

  // 班次内第二休息照常扣除（不因晚走而免扣）
  const { engine: withBreak2 } = makeEngine({ work: { break2Enabled: true, break2Start: '17:00', break2End: '17:30' } });
  const r2 = calc(withBreak2, '2026-12-24', { clockIn: '09:00', clockOut: '18:00' });
  eq(r2.worked, 450);
  eq(r2.breakMinutes, 90);
});

test('旧场景模板迁移（schemaRev 3）：仅在规则与旧模板完全一致时修正', () => {
  const oldWork = (over = {}) => ({
    start: '09:00', end: '18:00', flexEnd: '09:00',
    breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
    break2Enabled: true, break2Start: '17:30', break2End: '18:00',
    standardMinutes: 480, ...over,
  });
  const std = normalizeSettings({ schemaRev: 2, work: oldWork() });
  eq([std.work.break2Start, std.work.break2End, std.schemaRev], ['18:00', '18:30', 3]);

  const flex = normalizeSettings({ schemaRev: 2, work: oldWork({ flexEnd: '10:00', breakEnd: '13:30' }) });
  eq([flex.work.end, flex.work.break2Start, flex.work.break2End], ['18:30', '18:30', '19:00']);

  const flex9 = normalizeSettings({ schemaRev: 2, work: oldWork({ flexEnd: '09:30', breakEnd: '13:30' }) });
  eq([flex9.work.end, flex9.work.break2Start, flex9.work.break2End], ['18:30', '18:30', '19:00']);

  const flex10 = normalizeSettings({ schemaRev: 2, work: oldWork({
    start: '10:00', end: '19:00', flexEnd: '10:30', breakEnd: '13:30', break2Start: '18:00', break2End: '18:30',
  }) });
  eq([flex10.work.end, flex10.work.break2Start, flex10.work.break2End], ['19:30', '19:30', '20:00']);

  const shift = normalizeSettings({ schemaRev: 2, work: oldWork({
    start: '08:00', end: '20:00', flexEnd: '08:30', standardMinutes: 600, workdays: [1, 2, 3, 4, 5, 6],
  }) });
  eq([shift.work.break2Start, shift.work.break2End], ['17:30', '18:30']);

  // 用户手动改过下班时间 → 不自动改
  const custom = normalizeSettings({ schemaRev: 2, work: oldWork({ end: '18:15' }) });
  eq([custom.work.break2Start, custom.work.break2End], ['17:30', '18:00']);

  // 已经是 schemaRev 3 的设置不再迁移
  const keep = normalizeSettings({ schemaRev: 3, work: oldWork() });
  eq([keep.work.break2Start, keep.work.break2End], ['17:30', '18:00']);

  // 旧版默认设置（8:00–17:30，第二休息 17:30–18:00）不在修复范围，保持原样
  const def = normalizeSettings({
    schemaRev: 2,
    work: { start: '08:00', end: '17:30', flexEnd: '09:00', breakStart: '12:00', breakEnd: '13:30', break2Start: '17:30', break2End: '18:00', standardMinutes: 480 },
  });
  eq([def.work.start, def.work.end, def.work.break2Start, def.work.break2End], ['08:00', '17:30', '17:30', '18:00']);
});

test('快照策略：自动触发与份数/体积淘汰', async () => {
  const { shouldAutoSnapshot, pickSnapshotsToKeep, snapshotFileName } = await import('../js/snapshots.js');
  const T0 = Date.parse('2026-12-29T08:00:00Z');
  const weekMs = 7 * 24 * 60 * 60 * 1000;

  // manual / pre-destructive 一律允许
  ok(shouldAutoSnapshot({ reason: 'manual', autoOn: false, now: T0 }));
  ok(shouldAutoSnapshot({ reason: 'pre-destructive', autoOn: false, now: T0 }));

  // 关闭自动 → 每周/记录变化都不打
  ok(!shouldAutoSnapshot({ reason: 'weekly', autoOn: false, now: T0, lastSnapshotAt: null }));
  ok(!shouldAutoSnapshot({ reason: 'record-delta', autoOn: false, now: T0, recordCount: 50, lastSnapshotRecords: 0 }));

  // 周快照：超过 7 天才打
  ok(shouldAutoSnapshot({ reason: 'weekly', autoOn: true, now: T0, lastSnapshotAt: null }));
  ok(shouldAutoSnapshot({ reason: 'weekly', autoOn: true, now: T0, lastSnapshotAt: new Date(T0 - weekMs).toISOString() }));
  ok(!shouldAutoSnapshot({ reason: 'weekly', autoOn: true, now: T0, lastSnapshotAt: new Date(T0 - 86400000).toISOString() }));

  // 记录数变化 ≥ 20 才打
  ok(shouldAutoSnapshot({ reason: 'record-delta', autoOn: true, now: T0, recordCount: 30, lastSnapshotRecords: 5 }));
  ok(!shouldAutoSnapshot({ reason: 'record-delta', autoOn: true, now: T0, recordCount: 15, lastSnapshotRecords: 5 }));

  // 淘汰：先按份数，再按体积
  const items = [
    { id: 'a', size: 100, createdAt: '2026-12-28T10:00:00Z' },
    { id: 'b', size: 100, createdAt: '2026-12-27T10:00:00Z' },
    { id: 'c', size: 100, createdAt: '2026-12-26T10:00:00Z' },
    { id: 'd', size: 100, createdAt: '2026-12-25T10:00:00Z' },
    { id: 'e', size: 100, createdAt: '2026-12-24T10:00:00Z' },
    { id: 'f', size: 100, createdAt: '2026-12-23T10:00:00Z' },
  ];
  const byCount = pickSnapshotsToKeep(items, { maxCount: 5, maxBytes: 10 * 1024 * 1024 });
  eq(byCount.keep, ['a', 'b', 'c', 'd', 'e']);
  eq(byCount.drop, ['f']);

  const byBytes = pickSnapshotsToKeep(items, { maxCount: 5, maxBytes: 250 });
  eq(byBytes.keep, ['a', 'b']);
  eq(byBytes.drop, ['c', 'd', 'e', 'f']);

  eq(SNAPSHOT_MAX_COUNT, 5);
  eq(SNAPSHOT_MAX_BYTES, 5 * 1024 * 1024);
  ok(/^attendance-snapshot-\d{8}-\d{6}\.json$/.test(snapshotFileName(new Date('2026-12-29T12:08:37'))));
});

test('normalizeSettings 修正非法字段并补齐缺失项', () => {
  const n = normalizeSettings({
    work: { start: '25:00', end: 'bad', flexEnd: '', breakStart: '9:00', standardMinutes: 99999, overtimeThreshold: -10, workdays: [0, 8, 3] },
    payday: { day: 99, adjust: 'weird' },
    locale: 'fr',
    theme: 'neon',
    trackingStartDate: '2026/01/01',
    periods: 'oops',
    reminders: null,
  });
  eq(n.work.start, '08:00');
  eq(n.work.end, '17:30');
  eq(n.work.flexEnd, '09:00');
  eq(n.work.breakStart, '12:00');
  eq(n.work.standardMinutes, 1440);
  eq(n.work.overtimeThreshold, 0);
  eq(n.work.workdays, [3]);
  eq(n.payday.day, 31);
  eq(n.payday.adjust, 'previous');
  eq(n.locale, 'zh');
  eq(n.theme, 'light');
  // 已移除「跟随系统」：旧设置中的 system 迁移为 light
  eq(normalizeSettings({ theme: 'system' }).theme, 'light');
  ok(/^\d{4}-\d{2}-\d{2}$/.test(n.trackingStartDate));
  eq(n.periods, []);
  eq(n.reminders.length, 2);

  const n2 = normalizeSettings({ work: { standardMinutes: 1, overtimeThreshold: 999, workdays: [] } });
  eq(n2.work.standardMinutes, 30);
  eq(n2.work.overtimeThreshold, 240);
  eq(n2.work.workdays, [1, 2, 3, 4, 5]);

  const n3 = normalizeSettings({ locale: 'en', theme: 'dark', payday: { day: 25, adjust: 'none' } });
  eq(n3.locale, 'en');
  eq(n3.theme, 'dark');
  eq(n3.payday.day, 25);
  eq(n3.payday.adjust, 'none');

  // 幂等：归一化两次结果不变
  eq(normalizeSettings(n2), n2);
});

test('clone 深拷贝，修改副本不影响原对象', () => {
  const a = { list: [1, { x: 2 }] };
  const b = clone(a);
  b.list[1].x = 9;
  eq(a.list[1].x, 2);
});

test('备份载荷与校验：正常备份、损坏 JSON、错误应用、清洗非法记录', () => {
  const s = normalizeSettings({ ...createDefaultSettings(), profile: { name: '知夏' } });
  const records = [
    { date: '2026-12-24', type: 'auto', clockIn: '09:00', clockOut: '18:00', note: '正常' },
    { date: '2026-12-22', type: 'leave', leaveType: 'sick', leaveMode: 'full' },
  ];
  const payload = buildBackupPayload(s, records);
  eq(payload.app, 'attendance-assistant');
  eq(payload.schema, 1);
  eq(payload.appVersion, APP_VERSION);
  eq(payload.records.length, 2);
  eq(payload.settings.profile.name, '知夏');
  ok(typeof payload.exportedAt === 'string' && !Number.isNaN(Date.parse(payload.exportedAt)));

  const res = validateBackup(JSON.stringify(payload));
  eq(res.ok, true);
  eq(res.records.length, 2);
  eq(res.records.map((r) => r.date), ['2026-12-22', '2026-12-24']);
  eq(res.settings.profile.name, '知夏');
  eq(res.records[1].clockIn, '09:00');

  const bad = validateBackup('{not json');
  eq(bad, { ok: false, error: 'invalidJson' });
  eq(validateBackup(null), { ok: false, error: 'invalidFormat' });
  eq(validateBackup({ app: 'other-app', records: [] }), { ok: false, error: 'wrongApp' });
  eq(validateBackup({ app: 'attendance-assistant' }), { ok: false, error: 'missingRecords' });

  // 记录清洗：非法日期丢弃、未知类型归为 auto、非法请假模式归为 full、按日期排序
  const cleaned = validateBackup({
    app: 'attendance-assistant',
    records: [
      { date: 'bad-date' },
      { date: '2026-12-25', type: 'weird', leaveMode: 'xx', clockIn: 123 },
      { date: '2026-12-01', type: 'leave', leaveType: 'annual', leaveMode: 'pm', leaveSegments: [{ start: '13:00', end: '18:00' }, { bad: 1 }] },
    ],
  });
  ok(cleaned.ok);
  eq(cleaned.records.map((r) => r.date), ['2026-12-01', '2026-12-25']);
  eq(cleaned.records[0].leaveMode, 'pm');
  eq(cleaned.records[0].leaveSegments.length, 1);
  eq(cleaned.records[1].type, 'auto');
  eq(cleaned.records[1].clockIn, '');
  eq(cleaned.settings, null);

  // 没有 settings 字段的旧备份不会报错
  const noSettings = validateBackup({ records: [{ date: '2026-12-24' }] });
  ok(noSettings.ok);
  eq(noSettings.settings, null);
  // 带 settings 的备份会经过归一化，保证旧备份可用
  const withOldSettings = validateBackup({ records: [], settings: { work: { start: '08:30' } } });
  eq(withOldSettings.settings.work.start, '08:30');
  eq(withOldSettings.settings.work.end, '17:30');
  eq(withOldSettings.settings.work.flexEnd, '09:00'); // 旧备份缺失弹性截止时沿用默认 09:00
  ok(Array.isArray(withOldSettings.settings.holidays) && withOldSettings.settings.holidays.length > 0);
});

test('默认设置包含 Logo 预设、分页大小与工具顺序', () => {
  const s = createDefaultSettings();
  eq(s.logo, null);
  eq(s.logoPreset, 'classic');
  eq(s.recordsPageSize, 10);
  eq(s.toolOrder, ['lock', 'reminders', 'pomodoro', 'countdown']);
  eq(s.toolOrder, TOOL_IDS);
  eq(s.toolOrder, defaultToolOrder());
  eq(RECORD_PAGE_SIZES, [5, 10, 20, 50]);
  eq(LINK_COLORS.length, 6);
});

test('normalizeSettings 清洗 Logo 预设、分页大小与工具顺序', () => {
  const bad = normalizeSettings({
    logo: '   ',
    logoPreset: 'nonexistent',
    recordsPageSize: 7,
    toolOrder: ['lock', 'lock', 'unknown'],
  });
  eq(bad.logo, null);
  eq(bad.logoPreset, 'classic');
  eq(bad.recordsPageSize, 10);
  eq(bad.toolOrder, ['lock', 'reminders', 'pomodoro', 'countdown']);

  const good = normalizeSettings({
    logo: 'data:image/png;base64,abc',
    logoPreset: 'leaf',
    recordsPageSize: '20',
    toolOrder: ['reminders', 'countdown', 'pomodoro', 'lock'],
  });
  eq(good.logo, 'data:image/png;base64,abc');
  eq(good.logoPreset, 'leaf');
  eq(good.recordsPageSize, 20);
  eq(good.toolOrder, ['reminders', 'countdown', 'pomodoro', 'lock']);

  // 旧版本设置没有这些字段时自动补齐
  const legacy = normalizeSettings({ work: { start: '08:30' } });
  eq(legacy.logoPreset, 'classic');
  eq(legacy.recordsPageSize, 10);
  eq(legacy.toolOrder, defaultToolOrder());

  // 1.0.3 的旧默认顺序迁移为新默认顺序（成对等高），用户自定义顺序保持不变
  const migrated = normalizeSettings({ toolOrder: ['lock', 'pomodoro', 'countdown', 'reminders'] });
  eq(migrated.toolOrder, defaultToolOrder());
});

test('normalizeToolOrder 去重、补全与非法输入回退', () => {
  eq(normalizeToolOrder(null), TOOL_IDS);
  eq(normalizeToolOrder('oops'), TOOL_IDS);
  eq(normalizeToolOrder([]), TOOL_IDS);
  eq(normalizeToolOrder(['lock', 'lock', 'lock']), TOOL_IDS);
  eq(normalizeToolOrder(['reminders', 'lock', 'pomodoro', 'countdown']), ['reminders', 'lock', 'pomodoro', 'countdown']);
  eq(normalizeToolOrder(['reminders', 'countdown', 'pomodoro', 'lock', 'extra']), ['reminders', 'countdown', 'pomodoro', 'lock']);
  // 返回新数组，不共享默认常量引用
  const a = defaultToolOrder();
  a.push('x');
  eq(defaultToolOrder(), TOOL_IDS);
});

test('快捷操作顺序：默认顺序、去重补全与非法输入回退', () => {
  eq(QUICK_ACTION_IDS, ['ocr', 'add', 'import', 'report', 'lock', 'countdown', 'pomodoro']);
  eq(normalizeSettings({ quickActionOrder: null }).quickActionOrder, QUICK_ACTION_IDS);
  eq(normalizeSettings({ quickActionOrder: 'oops' }).quickActionOrder, QUICK_ACTION_IDS);
  // 去重 + 过滤非法项 + 补齐缺失项
  eq(normalizeSettings({ quickActionOrder: ['pomodoro', 'pomodoro', 'lock', 'bogus'] }).quickActionOrder,
    ['pomodoro', 'lock', 'ocr', 'add', 'import', 'report', 'countdown']);
  eq(normalizeSettings({ quickActionOrder: ['report', 'ocr'] }).quickActionOrder,
    ['report', 'ocr', 'add', 'import', 'lock', 'countdown', 'pomodoro']);
  // 返回新数组，不共享默认常量引用
  const a = defaultQuickActionOrder();
  a.push('x');
  eq(defaultQuickActionOrder(), QUICK_ACTION_IDS);
});

test('快捷入口显示名与配色按语言切换且稳定', () => {
  const link = { id: 'l1', name: '企业微信', nameEn: 'WeCom', url: 'https://example.com' };
  eq(quickLinkDisplayName(link, 'zh'), '企业微信');
  eq(quickLinkDisplayName(link, 'en'), 'WeCom');
  eq(quickLinkDisplayName({ name: '无英文' }, 'en'), '无英文');
  eq(quickLinkDisplayName(null, 'zh'), '');
  const c1 = quickLinkColor(link, 0, 'zh');
  const c2 = quickLinkColor(link, 0, 'zh');
  ok(LINK_COLORS.includes(c1));
  eq(c1, c2);
  ok(LINK_COLORS.includes(quickLinkColor(link, 3, 'en')));
});

test('内置 Logo 标识组完整且默认经典款', () => {
  eq(LOGO_PRESETS.length, 9);
  eq(LOGO_PRESET_IDS[0], 'classic');
  eq(new Set(LOGO_PRESET_IDS).size, 9);
  for (const p of LOGO_PRESETS) {
    ok(typeof p.bg === 'string' && /^#[0-9A-F]{6}$/i.test(p.bg), `${p.id} bg`);
    ok(typeof p.body === 'string' && p.body.includes('<'), `${p.id} body`);
    ok(typeof p.nameKey === 'string' && p.nameKey.startsWith('logo.'), `${p.id} nameKey`);
  }
  eq(getLogoPreset('classic').id, 'classic');
  eq(getLogoPreset('nope').id, 'classic');

  const classic = brandMark(40, { logoPreset: 'classic' });
  ok(classic.startsWith('<svg') && classic.includes('width="40"') && classic.includes('#E9F0EB'));
  /* 低对比度柔和配色：底色为浅色 */
  for (const p of LOGO_PRESETS) {
    const r = parseInt(p.bg.slice(1, 3), 16); const g = parseInt(p.bg.slice(3, 5), 16); const b = parseInt(p.bg.slice(5, 7), 16);
    ok((r + g + b) / 3 > 180, `${p.id} 柔和浅底`);
  }
  const leaf = brandMark(40, { logoPreset: 'leaf' });
  ok(leaf.includes('#E8F0EA') && !leaf.includes('#E9F0EB'));
  // 自定义图片优先于内置预设
  const custom = brandMark(40, { logo: 'data:image/png;base64,xyz', logoPreset: 'leaf' });
  ok(custom.includes('<img') && custom.includes('data:image/png;base64,xyz'));
  ok(!custom.includes('<svg'));

  eq(brandFavicon(null, 'classic'), BRAND_FAVICON);
  eq(brandFavicon(null, undefined), BRAND_FAVICON);
  eq(brandFavicon('data:image/png;base64,xyz', 'leaf'), 'data:image/png;base64,xyz');
  const leafIcon = brandFavicon(null, 'leaf');
  ok(leafIcon.startsWith('data:image/svg+xml,') && leafIcon !== BRAND_FAVICON);
  ok(decodeURIComponent(leafIcon).includes('#E8F0EA'));
  ok(decodeURIComponent(logoPresetDataUrl('classic', 18)).includes('viewBox="0 0 64 64"'));
});

test('时长中文化：中文显示小时/分钟，英文保留 h/m', () => {
  const prev = getLocale();
  try {
    setLocale('zh');
    eq(fmtDuration(0), '0 分钟');
    eq(fmtDuration(45), '45 分钟');
    eq(fmtDuration(60), '1 小时');
    eq(fmtDuration(500), '8 小时 20 分钟');
    eq(fmtDuration(500, { long: true }), '8 小时 20 分钟');
    eq(fmtDuration(-90, { signed: true }), '−1 小时 30 分钟');
    eq(fmtDuration(30, { signed: true }), '+30 分钟');
    eq(fmtHourValue(1.5), '1.5 小时');
    eq(fmtHourValue(8), '8 小时');
    eq(fmtHourValue(0.333, 1), '0.3 小时');
    eq(fmtHourValue(NaN), '—');
    eq(t('tools.minutes'), '分钟');
    eq(t('records.pageSize'), '每页');
    eq(t('logo.classic'), '经典时钟');

    setLocale('en');
    eq(fmtDuration(500), '8h 20m');
    eq(fmtDuration(60), '1h');
    eq(fmtDuration(45), '45m');
    eq(fmtHourValue(1.5), '1.5h');
    eq(t('tools.minutes'), 'min');
    eq(t('records.pageSize'), 'Per page');
  } finally {
    setLocale(prev);
  }
});

test('词典：中英键一一对应，标点 / 节假日短名 / 元信息随语言切换', () => {
  const prev = getLocale();
  try {
    const src = fs.readFileSync(path.join(ROOT, 'js', 'i18n.js'), 'utf8');
    const start = src.indexOf('const dict = {');
    const enAt = src.indexOf('\n  en: {');
    const end = src.indexOf('\n};', enAt);
    ok(start > 0 && enAt > start && end > enAt);
    const keysOf = (s) => new Set([...s.matchAll(/^\s{4}'([^']+)':/gm)].map((m) => m[1]));
    const zhKeys = keysOf(src.slice(start, enAt));
    const enKeys = keysOf(src.slice(enAt, end));
    eq([...zhKeys].filter((k) => !enKeys.has(k)), []);
    eq([...enKeys].filter((k) => !zhKeys.has(k)), []);
    ok(zhKeys.size > 1050);
    /* 英文词典除语言本名（简体中文）外不含中文字符 */
    const enPart = src.slice(enAt, end);
    const cjk = [...enPart.matchAll(/^\s{4}'([^']+)':\s*(['"])(.*?)\2,/gm)]
      .filter((m) => m[1] !== 'lang.zh' && /[\u4e00-\u9fff]/.test(m[3]))
      .map((m) => m[1]);
    eq(cjk, []);

    setLocale('zh');
    eq(t('punct.colon'), '：');
    eq(t('punct.comma'), '，');
    eq(t('punct.lparen'), '（');
    eq(t('punct.rparen'), '）');
    eq(t('punct.list'), '、');
    eq(holidayShortName('国庆节、中秋节'), '国庆·中秋');
    eq(holidayShortName('自定义节日'), '自定义节日');
    eq(t('meta.appShort'), '考勤助手');
    ok(t('meta.description').includes('考勤统计助手'));
    eq(t('report.fallbackName'), '用户');

    setLocale('en');
    eq(t('punct.colon'), ': ');
    eq(t('punct.comma'), ', ');
    eq(t('punct.lparen'), ' (');
    eq(t('punct.rparen'), ')');
    eq(t('punct.list'), ', ');
    eq(holidayShortName('元旦'), 'New Year');
    eq(holidayShortName('国庆节、中秋节'), 'National Day');
    eq(holidayName('国庆节、中秋节'), 'National Day & Mid-Autumn Festival');
    eq(holidayShortName('自定义节日'), '自定义节日');
    eq(t('meta.appShort'), 'Attendance');
    ok(t('meta.description').includes('Attendance Assistant'));
    eq(t('report.fallbackName'), 'user');
  } finally {
    setLocale(prev);
  }
});

test('时长小数小时显示规格：开关全局生效', () => {
  const prev = getLocale();
  try {
    setDurationDecimal(true);
    setLocale('zh');
    eq(fmtDuration(510), '8.5 小时');
    eq(fmtDuration(480), '8 小时');
    eq(fmtDuration(45), '0.75 小时');
    eq(fmtDuration(0), '0 小时');
    eq(fmtDuration(-90, { signed: true }), '−1.5 小时');
    eq(fmtDuration(500), '8.333 小时'); /* 默认 3 位精度 */
    setLocale('en');
    eq(fmtDuration(510), '8.5h');
    eq(fmtDuration(510, { long: true }), '8.5 hours');
    eq(fmtDuration(60, { long: true }), '1 hour');
    eq(fmtDuration(-30, { signed: true }), '−0.5h');
    /* 关闭后恢复 小时 / 分钟 规格 */
    setDurationDecimal(false);
    setLocale('zh');
    eq(fmtDuration(510), '8 小时 30 分钟');
  } finally {
    setDurationDecimal(false);
    setLocale(prev);
  }
});

test('时长小数小时精度：1 / 2 / 3 位可选，末尾 0 省略', () => {
  const prev = getLocale();
  try {
    setLocale('zh');
    setDurationDecimal(true, 3);
    eq(fmtDuration(500), '8.333 小时');
    eq(fmtDuration(510), '8.5 小时'); /* 末尾 0 省略 */
    setDurationDecimal(true, 2);
    eq(fmtDuration(500), '8.33 小时');
    eq(fmtDuration(510), '8.5 小时');
    setDurationDecimal(true, 1);
    eq(fmtDuration(500), '8.3 小时');
    eq(fmtDuration(510), '8.5 小时');
    /* 非法精度回退 3 位 */
    setDurationPrecision(9);
    eq(getDurationPrecision(), 3);
    eq(fmtDuration(500), '8.333 小时');
    /* 关闭开关后再开，精度保持 */
    setDurationDecimal(false);
    setDurationDecimal(true);
    eq(getDurationPrecision(), 3);
  } finally {
    setDurationDecimal(false, 3);
    setLocale(prev);
  }
});

/* -------------------------------------------------------------------------- */
/*                       4b. 演示数据范围与示例日期结算                        */
/* -------------------------------------------------------------------------- */
section('演示数据范围与示例日期结算');

test('演示数据范围：覆盖上一年与当年两个完整年度（24 个月），中英文范围文案正确', () => {
  const prev = getLocale();
  try {
    setLocale('zh');
    const r = demoRange(new Date('2027-01-02T10:00:00'));
    eq(r.startDate, '2026-01-01');
    eq(r.endDate, '2027-12-31');
    eq(r.startMonth, '2026-01');
    eq(r.endMonth, '2027-12');
    eq(r.months, 24);
    const v = demoRangeVars(r);
    eq(v.start, '2026年1月');
    eq(v.end, '2027年12月');
    eq(v.n, 24);
    setLocale('en');
    const ve = demoRangeVars(r);
    ok(/2026/.test(ve.start) && /2027/.test(ve.end) && ve.n === 24, '英文范围参数含年份与月数');
    const st = createDefaultSettings({ locale: 'zh' });
    ok(st && createDemoData(st, new Date('2027-01-02T10:00:00')).range.endMonth === '2027-12');
  } finally {
    setLocale(prev);
  }
});

test('演示数据：2027 年初载入也包含 2027 全年月份，未来示例日期按已记录结算', () => {
  const now = new Date('2027-01-02T09:30:00');
  const { settings, records, range } = createDemoData({ locale: 'zh' }, now);
  eq(range.startDate, '2026-01-01');
  eq(range.endDate, '2027-12-31');
  ok(records.length > 400, `演示记录覆盖两年（实际 ${records.length} 条）`);
  const months = new Set(records.map((r) => r.date.slice(0, 7)));
  eq(months.size, 24);
  ok(months.has('2026-01') && months.has('2027-01') && months.has('2027-12'), '月份集合覆盖 2026-01 至 2027-12');
  ok(records.every((r) => r.date >= range.startDate && r.date <= range.endDate), '所有记录均在演示范围内');
  ok(records.filter((r) => r.date.startsWith('2027-')).length > 150, '包含完整的 2027 年示例记录');

  const engine = createEngine(settings);
  const june = records.find((r) => r.date.startsWith('2027-06') && r.type === 'auto');
  ok(june, '存在 2027-06 的示例记录');
  const c = engine.calcRecord(june, '2027-01-02', 0);
  eq(c.settled, true);
  ok(c.status !== 'upcoming' && c.counted > 0, '未来月份的演示记录按已记录结算');
  const sum = engine.summarizePeriod('2027-06-01', '2027-06-30', records, '2027-01-02');
  ok(sum.counted > 0 && sum.attendanceDays >= 15 && sum.workdaysElapsed >= 20, '统计汇总包含未来月份的演示记录');
  const jan = engine.summarizePeriod('2027-01-01', '2027-01-31', records, '2027-01-02');
  ok(jan.counted > 0 && jan.settledWorkdays >= 15, '当月演示记录按整月结算，首页 KPI 不再近乎为空');

  const model = buildReconcileModel({
    engine, settings,
    recordsByDate: new Map(records.map((r) => [r.date, r])),
    month: '2027-06', today: '2027-01-02', nowMin: 0,
  });
  ok(model.hasData && model.totalDays >= 20 && model.summary.counted > 0, '未来月份演示数据可参与对账汇总');

  /* 非演示记录的未来日期仍按未到来处理 */
  const manual = engine.calcRecord({ date: '2027-06-15', type: 'auto', clockIn: '09:00', clockOut: '18:00', source: 'manual' }, '2027-01-02', 0);
  eq(manual.status, 'upcoming');
  eq(manual.settled, false);
  const sumManual = engine.summarizePeriod('2027-06-01', '2027-06-30', [{ date: '2027-06-15', type: 'auto', clockIn: '09:00', clockOut: '18:00', source: 'manual' }], '2027-01-02');
  eq(sumManual.counted, 0);
});

/* -------------------------------------------------------------------------- */
/*                          5. 番茄钟 / 倒计时 运行时                           */
/* -------------------------------------------------------------------------- */
section('计时器运行时状态机');

const T0 = new Date('2026-12-28T10:00:00');
const at = (ms) => new Date(T0.getTime() + ms);

test('默认运行时与番茄钟开始 / 暂停 / 继续 / 结束流转', () => {
  const r = rt.defaultRuntime(T0);
  eq(r.pomodoro.mode, 'focus');
  eq(r.pomodoro.status, 'idle');
  eq(r.pomodoro.remainingMs, 25 * 60000);
  eq(r.countdown.durationMs, 10 * 60000);
  eq(r.focusDone.date, '2026-12-28');

  rt.startOrResumePomodoro(r, T0);
  eq(r.pomodoro.status, 'running');
  eq(r.pomodoro.endAt, T0.getTime() + 25 * 60000);
  eq(rt.tickRuntime(r, at(10 * 60000)), []);
  eq(r.pomodoro.remainingMs, 15 * 60000);

  rt.pausePomodoro(r, at(10 * 60000));
  eq(r.pomodoro.status, 'paused');
  eq(r.pomodoro.endAt, null);
  eq(r.pomodoro.remainingMs, 15 * 60000);
  // 暂停期间不流逝
  eq(rt.tickRuntime(r, at(30 * 60000)), []);
  eq(r.pomodoro.remainingMs, 15 * 60000);

  rt.startOrResumePomodoro(r, at(30 * 60000));
  eq(r.pomodoro.status, 'running');
  eq(r.pomodoro.endAt, at(30 * 60000).getTime() + 15 * 60000);

  // 到点结束 → 进入短休息，完成 1 个番茄
  const ended = rt.tickRuntime(r, at(45 * 60000));
  eq(ended, [{ type: 'pomodoro', endedMode: 'focus' }]);
  eq(r.pomodoro.status, 'idle');
  eq(r.pomodoro.mode, 'short');
  eq(r.pomodoro.cycles, 1);
  eq(r.focusDone.count, 1);
  eq(r.pomodoro.totalMs, 5 * 60000);
  eq(r.pomodoro.remainingMs, 5 * 60000);
  eq(r.pomodoro.endAt, null);
  // 再次 tick 不重复产出结束事件
  eq(rt.tickRuntime(r, at(46 * 60000)), []);
});

test('番茄钟：4 个专注后进入长休息，长休息结束回到专注', () => {
  const r = rt.defaultRuntime(T0);
  let now = 0;
  for (let i = 0; i < 4; i += 1) {
    r.pomodoro.mode = 'focus';
    r.pomodoro.cycles = i;
    rt.startOrResumePomodoro(r, at(now));
    now += 25 * 60000;
    eq(rt.tickRuntime(r, at(now)), [{ type: 'pomodoro', endedMode: 'focus' }]);
    eq(r.pomodoro.mode, i === 3 ? 'long' : 'short');
    eq(r.pomodoro.cycles, i + 1);
    // 休息结束
    rt.startOrResumePomodoro(r, at(now));
    now += rt.pomodoroModeMs(r.pomodoro.mode);
    eq(rt.tickRuntime(r, at(now)), [{ type: 'pomodoro', endedMode: i === 3 ? 'long' : 'short' }]);
    eq(r.pomodoro.mode, 'focus');
    if (i === 3) eq(r.pomodoro.cycles, 0);
  }
  eq(r.focusDone.count, 4);
});

test('番茄钟：切换模式、重置与跨天专注计数', () => {
  const r = rt.defaultRuntime(T0);
  rt.startOrResumePomodoro(r, T0);
  rt.switchPomodoroMode(r, 'long');
  eq(r.pomodoro.mode, 'long');
  eq(r.pomodoro.status, 'idle');
  eq(r.pomodoro.remainingMs, 15 * 60000);
  rt.switchPomodoroMode(r, 'nope');
  eq(r.pomodoro.mode, 'long');

  rt.switchPomodoroMode(r, 'focus');
  rt.startOrResumePomodoro(r, at(23 * 3600000)); // 23:00 开始，25 分钟后跨天
  const end = new Date(at(23 * 3600000).getTime() + 25 * 60000);
  eq(rt.tickRuntime(r, end), [{ type: 'pomodoro', endedMode: 'focus' }]);
  eq(r.focusDone.date, '2026-12-29');
  eq(r.focusDone.count, 1);

  // 跨天结束后已切到短休息，重置回到短休息的初始时长
  eq(r.pomodoro.mode, 'short');
  rt.resetPomodoro(r);
  eq(r.pomodoro.status, 'idle');
  eq(r.pomodoro.endAt, null);
  eq(r.pomodoro.remainingMs, 5 * 60000);
  eq(r.focusDone.count, 1);

  // 切换回专注后重置为 25 分钟
  rt.switchPomodoroMode(r, 'focus');
  rt.startOrResumePomodoro(r, at(24 * 3600000));
  rt.resetPomodoro(r);
  eq(r.pomodoro.mode, 'focus');
  eq(r.pomodoro.status, 'idle');
  eq(r.pomodoro.remainingMs, 25 * 60000);
});

test('倒计时：配置、开始、暂停、恢复、到点与重置', () => {
  const r = rt.defaultRuntime(T0);
  rt.setCountdownConfig(r, { durationMs: 4000, label: '测试倒计时' });
  eq(r.countdown.durationMs, 4000);
  eq(r.countdown.totalMs, 4000);
  eq(r.countdown.label, '测试倒计时');
  // 非法时长 / 超长时长
  rt.setCountdownConfig(r, { durationMs: 0 });
  eq(r.countdown.durationMs, 4000);
  rt.setCountdownConfig(r, { durationMs: 99 * 3600000 });
  eq(r.countdown.durationMs, 24 * 3600000);
  rt.setCountdownConfig(r, { durationMs: 4000, label: 'x'.repeat(100) });
  eq(r.countdown.label.length, 60);

  rt.startOrResumeCountdown(r, T0);
  eq(r.countdown.status, 'running');
  eq(r.countdown.endAt, T0.getTime() + 4000);
  eq(r.countdown.remainingMs, 4000);
  eq(rt.tickRuntime(r, at(1500)), []);
  eq(r.countdown.remainingMs, 2500);

  rt.pauseCountdown(r, at(1500));
  eq(r.countdown.status, 'paused');
  eq(r.countdown.remainingMs, 2500);
  eq(r.countdown.endAt, null);
  eq(rt.tickRuntime(r, at(60000)), []);

  rt.startOrResumeCountdown(r, at(60000));
  eq(r.countdown.status, 'running');
  eq(r.countdown.endAt, at(60000).getTime() + 2500);
  eq(rt.tickRuntime(r, at(62000)), []);
  eq(rt.tickRuntime(r, at(62500)), [{ type: 'countdown' }]);
  eq(r.countdown.status, 'idle');
  eq(r.countdown.endAt, null);
  eq(r.countdown.remainingMs, 0);
  // 结束后保留配置，便于再次开始
  eq(r.countdown.durationMs, 4000);
  eq(r.countdown.label, 'x'.repeat(60));
  eq(rt.tickRuntime(r, at(70000)), []);

  rt.resetCountdown(r);
  eq(r.countdown.status, 'idle');
  eq(r.countdown.totalMs, 0);
  eq(r.countdown.remainingMs, 0);

  // 在非空闲状态下修改配置不会覆盖正在进行的计时
  rt.startOrResumeCountdown(r, at(70000));
  rt.setCountdownConfig(r, { durationMs: 60000 });
  eq(r.countdown.totalMs, 4000);
  eq(r.countdown.endAt, at(70000).getTime() + 4000);
});

test('fmtClock 格式与 23:59:59 上限', () => {
  eq(rt.fmtClock(0), '00:00');
  eq(rt.fmtClock(-5), '00:00');
  eq(rt.fmtClock(4000), '00:04');
  eq(rt.fmtClock(1500000), '25:00');
  eq(rt.fmtClock(3661000), '1:01:01');
  eq(rt.fmtClock(90000), '01:30');
});

test('运行时持久化：保存后重载一致，损坏数据可自愈', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const r = rt.defaultRuntime(T0);
  rt.setCountdownConfig(r, { durationMs: 3000, label: '泡茶' });
  rt.startOrResumeCountdown(r, T0);
  rt.saveRuntime(r);
  const loaded = rt.loadRuntime(at(1000));
  eq(loaded.ended, []);
  eq(loaded.runtime.countdown.status, 'running');
  eq(loaded.runtime.countdown.label, '泡茶');
  eq(loaded.runtime.countdown.remainingMs, 2000);

  // 页面关闭期间到点：重新加载时补发结束事件
  const later = rt.loadRuntime(at(5000));
  eq(later.ended, [{ type: 'countdown' }]);
  eq(later.runtime.countdown.status, 'idle');

  // 损坏的存储不会抛错
  store.set(rt.RUNTIME_KEY, '{oops');
  const broken = rt.loadRuntime(T0);
  eq(broken.runtime.pomodoro.status, 'idle');
  eq(broken.runtime.countdown.status, 'idle');

  // 字段类型错误会被纠正
  store.set(rt.RUNTIME_KEY, JSON.stringify({ pomodoro: { mode: 'x', status: 'y', remainingMs: -5, totalMs: 0 }, countdown: { status: 'z', durationMs: -1 }, focusDone: { count: -3, date: '' } }));
  const fixed = rt.loadRuntime(T0).runtime;
  eq(fixed.pomodoro.mode, 'focus');
  eq(fixed.pomodoro.status, 'idle');
  eq(fixed.pomodoro.remainingMs, 25 * 60000);
  eq(fixed.countdown.status, 'idle');
  eq(fixed.countdown.durationMs, 10 * 60000);
  eq(fixed.focusDone.count, 0);
  eq(fixed.focusDone.date, '2026-12-28');

  delete globalThis.localStorage;
});

test('lastStarted / activeTimerOf：侧栏展示最近启动的计时器', () => {
  const T0 = at(0);
  const r = rt.defaultRuntime(T0);
  eq(r.lastStarted, null);
  eq(rt.activeTimerOf(r), null);

  // 启动番茄钟 → lastStarted=pomodoro，活动计时为 pomodoro
  rt.startOrResumePomodoro(r, T0);
  eq(r.lastStarted, 'pomodoro');
  eq(rt.activeTimerOf(r), 'pomodoro');

  // 倒计时随后启动 → 接管展示，番茄钟仍后台运行
  rt.setCountdownConfig(r, { durationMs: 60000, label: '' });
  rt.startOrResumeCountdown(r, T0);
  eq(r.lastStarted, 'countdown');
  eq(rt.activeTimerOf(r), 'countdown');

  // 暂停倒计时仍算活动（暂停优先于番茄钟运行）
  rt.pauseCountdown(r, at(1000));
  eq(r.countdown.status, 'paused');
  eq(rt.activeTimerOf(r), 'countdown');

  // 重置倒计时 → 回落到番茄钟
  rt.resetCountdown(r);
  eq(rt.activeTimerOf(r), 'pomodoro');

  // 暂停番茄钟仍活动；重置后无活动计时
  rt.pausePomodoro(r, at(2000));
  eq(rt.activeTimerOf(r), 'pomodoro');
  rt.resetPomodoro(r);
  eq(rt.activeTimerOf(r), null);

  // 只有倒计时运行时，lastStarted 不影响回落选择
  r.lastStarted = null;
  rt.startOrResumeCountdown(r, at(3000));
  eq(rt.activeTimerOf(r), 'countdown');

  // lastStarted 非法值被纠正
  const bad = rt.defaultRuntime(T0);
  bad.lastStarted = 'bogus';
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  store.set(rt.RUNTIME_KEY, JSON.stringify({ lastStarted: 'bogus' }));
  const fixed = rt.loadRuntime(T0).runtime;
  eq(fixed.lastStarted, null);
  delete globalThis.localStorage;
});

/* -------------------------------------------------------------------------- */
/*                         6. 本机提醒服务（真实进程）                         */
/* -------------------------------------------------------------------------- */
section('本机提醒服务：静态托管 / API / 调度 / 安全');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, { timeout = 6000, interval = 80, desc = 'condition' } = {}) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`等待超时：${desc}`);
    await sleep(interval);
  }
}

test('本机服务：健康检查、任务同步与清理、到点通知、动态补发、CORS 与路径安全', async () => {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-unit-svc-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'local-service.mjs'), '--port', String(port), '--no-open'], {
    env: { ...process.env, AA_NO_OPEN: '1', AA_NO_SYSTEM_NOTIFY: '1', AA_NO_SYSTEM_LOCK: '1', AA_DATA_DIR: dataDir },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const api = async (p, opts = {}) => {
    const res = await fetch(base + p, opts);
    let body = null;
    try { body = await res.json(); } catch { /* 非 JSON */ }
    return { status: res.status, headers: res.headers, body };
  };
  const postJson = (p, data) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const readLog = () => {
    const file = path.join(dataDir, 'notifications.log');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const jobsNow = async () => (await api('/api/jobs')).body.jobs;

  try {
    // 等待服务就绪
    const health = await waitFor(async () => {
      const r = await api('/api/health');
      return r.status === 200 && r.body.ok ? r.body : null;
    }, { desc: '服务健康检查' });
    eq(health.app, 'attendance-assistant');
    eq(health.platform, process.platform);
    eq(Number(health.version.split('.')[0]), Number(APP_VERSION.split('.')[0]));

    // 静态资源托管
    const indexRes = await fetch(`${base}/`);
    eq(indexRes.status, 200);
    ok((indexRes.headers.get('content-type') || '').includes('text/html'));
    const html = await indexRes.text();
    ok(html.includes('考勤统计助手') && html.includes('js/app.js'));
    ok((indexRes.headers.get('cache-control') || '').includes('no-cache'));

    const jsRes = await fetch(`${base}/js/calc.js`);
    eq(jsRes.status, 200);
    ok((jsRes.headers.get('content-type') || '').includes('javascript'));

    const gzRes = await fetch(`${base}/vendor/tesseract/lang/chi_sim.traineddata.gz`);
    eq(gzRes.status, 200);
    eq(gzRes.headers.get('content-type'), 'application/octet-stream');
    ok(Number(gzRes.headers.get('content-length')) > 1000, '语言包应完整返回');

    // 单页应用回退：未知的非资源路径返回 index.html，未知资源返回 404
    const spa = await fetch(`${base}/some/unknown/route`);
    eq(spa.status, 200);
    ok((await spa.text()).includes('考勤统计助手'));
    eq((await fetch(`${base}/js/nope.js`)).status, 404);
    eq((await fetch(`${base}/.env`)).status, 400);

    // 路径穿越与项目内部文件均不可访问（只托管前端公开目录）
    for (const evil of ['/..%2fpackage.json', '/%2e%2e/package.json', '/js/..%2f..%2fpackage.json', '/..%5cpackage.json', '/package.json', '/server/local-service.mjs', '/tests/run.mjs', '/scripts/generate-icons.py', '/sw%2e%2e/package.json']) {
      const res = await fetch(base + evil);
      const text = await res.text();
      ok(!text.includes('"private": true') && !text.includes('"scripts"') && !text.includes('createServer') && !text.includes('#!/usr/bin/env node'),
        `不得泄露项目内部文件：${evil}（status ${res.status}）`);
      ok(res.status === 404 || res.status === 400 || text.includes('考勤统计助手'), `越权路径应被拒绝：${evil}（status ${res.status}）`);
    }
    // 桌面启动器应可下载（设置页「下载 Windows / macOS 启动器」按钮指向同源文件）
    for (const [lp, needle] of [['/launchers/windows/AttendanceAssistant.bat', 'local-service.mjs'], ['/launchers/macos/AttendanceAssistant.command', 'local-service.mjs']]) {
      const lr = await fetch(base + lp);
      eq(lr.status, 200);
      ok((await lr.text()).includes(needle), `启动器可下载：${lp}`);
    }
    // 公开文档截图仍可访问
    const shotRes = await fetch(`${base}/docs/screenshots/10-tools.png`);
    eq(shotRes.status, 200);
    ok((shotRes.headers.get('content-type') || '').startsWith('image/png'));

    // 未知 API 返回 JSON 404
    const nf = await api('/api/unknown');
    eq(nf.status, 404);
    eq(nf.body, { ok: false, error: 'not found' });

    // CORS：允许本机来源与 GitHub Pages，拒绝其他来源
    const pre = await api('/api/jobs/sync', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    eq(pre.status, 204);
    eq(pre.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    eq(pre.headers.get('access-control-allow-private-network'), 'true');
    const gh = await api('/api/health', { headers: { Origin: 'https://stellar1024.github.io' } });
    eq(gh.headers.get('access-control-allow-origin'), 'https://stellar1024.github.io');
    const fileOrigin = await api('/api/health', { headers: { Origin: 'null' } });
    eq(fileOrigin.headers.get('access-control-allow-origin'), 'null');
    const evil = await api('/api/health', { headers: { Origin: 'https://evil.example' } });
    eq(evil.headers.get('access-control-allow-origin'), null);

    // 同步参数校验与清洗
    eq((await postJson('/api/jobs/sync', { nope: true })).status, 400);
    const badJson = await fetch(`${base}/api/jobs/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    eq(badJson.status, 400);

    const weeklyTime = (() => {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    })();
    // 躲开分钟末尾，保证每周任务在当前分钟内可被调度到
    while (new Date().getSeconds() > 50) await sleep(300);
    const syncRes = await postJson('/api/jobs/sync', {
      jobs: [
        { id: 'reminder:a', kind: 'weekly', time: weeklyTime, days: [1, 2, 3, 4, 5, 6, 7], title: '午休结束', body: '该回去上班了' },
        { id: 'bad-time', kind: 'weekly', time: '25:99', days: [1], title: 'x', body: '' },
        { id: 'bad-days', kind: 'weekly', time: '09:00', days: [], title: 'x', body: '' },
        { id: 'bad-kind', kind: 'once', dueAt: 'not-a-date', title: 'x', body: '' },
        { id: 'dup', kind: 'weekly', time: '22:15', days: [1, 1, 2, 9], title: '去重', body: 'b' },
        { id: 'dup', kind: 'weekly', time: '23:15', days: [3], title: '重复 id 应忽略', body: 'b' },
      ],
    });
    eq(syncRes.status, 200);
    eq(syncRes.body.ok, true);
    eq(syncRes.body.count, 2);
    let jobs = await jobsNow();
    eq(jobs.map((j) => j.id), ['reminder:a', 'dup']);
    eq(jobs[1], { id: 'dup', kind: 'weekly', time: '22:15', days: [1, 2], title: '去重', body: 'b' });
    ok(jobs[0].days.length === 7);
    // 持久化到磁盘
    eq(JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs.json'), 'utf8')).length, 2);

    // 每周任务到点触发，且同一分钟只触发一次
    await waitFor(() => readLog().some((e) => e.jobId === 'reminder:a'), { desc: '每周提醒触发' });
    let entry = readLog().find((e) => e.jobId === 'reminder:a');
    eq(entry.title, '午休结束');
    eq(entry.body, '该回去上班了');
    eq(entry.kind, 'weekly');
    await sleep(1300);
    eq(readLog().filter((e) => e.jobId === 'reminder:a').length, 1);

    // 一次性任务：到点触发并自动清理
    const due = new Date(Date.now() + 1200).toISOString();
    eq((await postJson('/api/jobs/sync', {
      jobs: [{ id: 'timer:countdown', kind: 'once', dueAt: due, title: '倒计时结束', body: '「泡茶」到时间了。' }],
    })).body.count, 1);
    jobs = await jobsNow();
    eq(jobs.length, 1);
    eq(jobs[0].kind, 'once');
    eq(jobs[0].dueAt, due);
    ok(!readLog().some((e) => e.jobId === 'timer:countdown'));
    await waitFor(() => readLog().some((e) => e.jobId === 'timer:countdown'), { desc: '一次性计时任务触发' });
    entry = readLog().find((e) => e.jobId === 'timer:countdown');
    eq(entry.title, '倒计时结束');
    ok(entry.body.includes('泡茶'));
    eq(entry.kind, 'once');
    await waitFor(async () => (await jobsNow()).length === 0, { desc: '一次性任务清理' });
    await sleep(1100);
    eq(readLog().filter((e) => e.jobId === 'timer:countdown').length, 1, '一次性任务不应重复通知');
    const fired = JSON.parse(fs.readFileSync(path.join(dataDir, 'fired.json'), 'utf8'));
    ok(fired['once:timer:countdown'] === `${due}|once`);

    // 到点瞬间被客户端移除的任务：服务补发一次（模拟页面开着时计时器结束并同步空列表）
    const due2 = new Date().toISOString();
    await postJson('/api/jobs/sync', {
      jobs: [{ id: 'timer:countdown', kind: 'once', dueAt: due2, title: '倒计时结束', body: '「写周报」到时间了。' }],
    });
    await postJson('/api/jobs/sync', { jobs: [] });
    await waitFor(() => readLog().filter((e) => e.jobId === 'timer:countdown').length === 2, { desc: '补发被移除的到期任务' });
    entry = readLog().filter((e) => e.jobId === 'timer:countdown')[1];
    ok(entry.body.includes('写周报'));
    eq(entry.relayed, true);
    await sleep(1100);
    eq(readLog().filter((e) => e.jobId === 'timer:countdown').length, 2, '补发通知不重复');
    // 未到期的任务被移除则不应补发
    const due3 = new Date(Date.now() + 60000).toISOString();
    await postJson('/api/jobs/sync', {
      jobs: [{ id: 'timer:countdown', kind: 'once', dueAt: due3, title: '倒计时结束', body: '未到期' }],
    });
    await postJson('/api/jobs/sync', { jobs: [] });
    await sleep(1200);
    eq(readLog().filter((e) => e.jobId === 'timer:countdown').length, 2, '未到期任务移除后不补发');

    // 测试通知接口
    const notifyRes = await postJson('/api/notify', { title: '测试通知', body: '来自单元测试' });
    eq(notifyRes.status, 200);
    eq(notifyRes.body.ok, true);
    ok('platform' in notifyRes.body);
    entry = readLog().find((e) => e.jobId === 'test');
    eq(entry.title, '测试通知');
    eq(entry.body, '来自单元测试');

    // 系统锁屏接口：禁用系统锁屏时明确返回 ok:false，交由前端页面锁屏兜底
    const lockRes = await postJson('/api/lock', {});
    eq(lockRes.status, 200);
    eq(lockRes.body.ok, false);
    eq(lockRes.body.platform, process.platform);
    ok(typeof lockRes.body.error === 'string' && lockRes.body.error.length > 0);
    eq((await fetch(`${base}/api/lock`, { method: 'OPTIONS' })).status, 204);

    // 数据目录持久化：重启服务后任务与触发记录仍在
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    const child2 = spawn(process.execPath, [path.join(ROOT, 'server', 'local-service.mjs'), '--port', String(port), '--no-open'], {
      env: { ...process.env, AA_NO_OPEN: '1', AA_NO_SYSTEM_NOTIFY: '1', AA_DATA_DIR: dataDir },
      stdio: 'ignore',
    });
    try {
      await waitFor(async () => (await api('/api/health')).body.ok, { desc: '重启后服务就绪' });
      // 重启后触发记录仍有效，同一每周任务在同一分钟不会重复触发
      eq((await jobsNow()).length, 0);
    } finally {
      child2.kill();
      await new Promise((resolve) => child2.once('exit', resolve));
    }
  } finally {
    if (child.exitCode === null) child.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/*                         桌面打包：浅色高清图标与按系统适配名称                 */
/* -------------------------------------------------------------------------- */
test('桌面安装包：浅色高清图标资源齐全且脚本按系统选择名称与图标', () => {
  const iconDir = path.join(ROOT, 'icons');
  for (const name of ['desktop-light-1024.png', 'desktop-light-512.png', 'desktop-light.icns', 'desktop-light.ico']) {
    const p = path.join(iconDir, name);
    ok(fs.existsSync(p), `缺少桌面图标 ${name}`);
    ok(fs.statSync(p).size > 2000, `${name} 体积过小`);
  }
  /* 1024 PNG 尺寸校验（PNG IHDR 宽高在偏移 16..24） */
  const png = fs.readFileSync(path.join(iconDir, 'desktop-light-1024.png'));
  ok(png.slice(1, 4).toString('ascii') === 'PNG', 'desktop-light-1024.png 为 PNG 格式');
  eq([png.readUInt32BE(16), png.readUInt32BE(20)], [1024, 1024], '桌面浅色图标分辨率为 1024×1024');
  /* ICNS 含 1024（Retina 512@2x）尺寸块 ic10 */
  const icns = fs.readFileSync(path.join(iconDir, 'desktop-light.icns'));
  ok(icns.slice(0, 4).toString('ascii') === 'icns', 'desktop-light.icns 为 ICNS 格式');
  ok(icns.includes(Buffer.from('ic10')), 'desktop-light.icns 含 1024 尺寸块（Retina 清晰）');
  /* 打包脚本：macOS 中文应用名 + 各平台浅色图标 */
  const sh = fs.readFileSync(path.join(ROOT, 'scripts', 'package-desktop.sh'), 'utf8');
  ok(sh.includes('desktop-light.icns') && sh.includes('desktop-light.ico'), '打包脚本使用浅色系桌面图标');
  ok(sh.includes('APP_NAME="考勤统计助手"') && sh.includes('APP_NAME="AttendanceAssistant"'), '打包脚本按系统适配应用名（macOS 中文 / Windows ASCII）');
  ok(sh.includes('--name "$APP_NAME"'), '打包脚本将适配后的应用名传给 pake');
});

/* -------------------------------------------------------------------------- */
/*                                   执行                                      */
/* -------------------------------------------------------------------------- */
let passed = 0;
const failures = [];
for (const t of TESTS) {
  if (t.section) {
    console.log(`\n${t.section}`);
    continue;
  }
  try {
    await t.fn();
    passed += 1;
    console.log(`  ✓ ${t.name}`);
  } catch (err) {
    failures.push({ name: t.name, err });
    console.log(`  ✗ ${t.name}`);
    console.log(`    ${String(err && err.message ? err.message : err).split('\n').join('\n    ')}`);
  }
}

console.log(`\n===== 单元测试：${passed} 项通过，${failures.length} 项失败 =====`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f.name}`);
  process.exit(1);
}

/**
 * 演示数据生成器：按当前日期动态生成一整年贴近真实节奏的记录，便于快速体验完整功能。
 * 仅当用户主动点击「载入演示数据」时才会写入。
 */
import { createEngine, todayStr, addDays, minutesToTime } from './calc.js';
import { clone, normalizeSettings } from './defaults.js';
import { getLocale } from './i18n.js';

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick(seed, n) {
  return (seed >>> 8) % n;
}

export function createDemoData(baseSettings, now = new Date()) {
  const today = todayStr(now);
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const curYear = todayDate.getFullYear();
  const curMonth = todayDate.getMonth();
  const startYear = curMonth === 0 ? curYear - 1 : curYear;
  const startDate = `${startYear}-01-01`;
  const locale = baseSettings?.locale || getLocale() || 'zh';

  const settings = normalizeSettings(clone(baseSettings || {}));
  settings.profile = { name: locale === 'en' ? 'Alex' : '知夏' };
  settings.onboarded = true;
  /* 演示记录按 09:00–18:00、午休 12:00–13:00（无第二休息）的典型作息生成，避免与用户自定义作息错位 */
  settings.work = {
    ...settings.work,
    start: '09:00', end: '18:00', flexEnd: '09:30',
    breakEnabled: true, breakStart: '12:00', breakEnd: '13:00',
    break2Enabled: false, break2Start: '18:00', break2End: '18:30',
  };
  settings.trackingStartDate = startDate;
  settings.lastBackupAt = new Date(now.getTime() - 3 * 86400000).toISOString();
  settings.periods = [
    {
      id: 'demo-summer',
      name: locale === 'en' ? 'Summer hours' : '夏季作息',
      start: `${curYear}-07-01`,
      end: `${curYear}-08-31`,
      dailyMinutes: 450,
    },
  ];
  // 演示数据不改动用户的节假日配置；若为空则保留默认
  const engine = createEngine(settings);

  const notes = locale === 'en'
    ? ['Client visit', 'Release night — stayed a bit later', 'Wrapped up early for a personal errand', 'Covered for a teammate']
    : ['外出拜访客户', '版本发布，晚走了一会儿', '家里有事，提前处理', '帮同事顶班'];
  const noteFullLeave = locale === 'en' ? 'Rest and recovery' : '身体不适，休息一天';
  const notePmLeave = locale === 'en' ? 'Personal errand in the afternoon' : '下午办理个人事务';
  const noteAmLeave = locale === 'en' ? 'Morning errand' : '上午外出办事';

  const records = [];
  let cur = startDate;
  let guard = 0;
  while (cur <= today && guard < 800) {
    guard += 1;
    const meta = engine.getDayMeta(cur);
    const [y, m] = cur.split('-').map(Number);
    const month = m - 1;
    const day = Number(cur.slice(8, 10));
    const h = hashStr(cur);
    const isCurrentMonth = y === curYear && month === curMonth;
    const isToday = cur === today;
    const isPrevMonth = (month === (curMonth + 11) % 12) && (y === curYear || (curMonth === 0 && y === curYear - 1));

    if (meta.scheduled) {
      // ---- 今天：保留为「在岗中」，方便体验下班打卡；太晚则自动补一个合理的下班时间 ----
      if (isToday) {
        if (now.getHours() >= 21 || now.getHours() < 8) {
          records.push({
            date: cur, type: 'auto', clockIn: '09:02', clockOut: now.getHours() >= 8 ? '19:06' : '', breakStart: '', breakEnd: '',
            leaveType: 'personal', leaveMode: 'full', leaveSegments: [], note: '', source: 'demo', ocrConfidence: null,
            createdAt: now.toISOString(), updatedAt: now.toISOString(),
          });
        } else {
          records.push({
            date: cur, type: 'auto', clockIn: '09:02', clockOut: '', breakStart: '', breakEnd: '',
            leaveType: 'personal', leaveMode: 'full', leaveSegments: [], note: '', source: 'demo', ocrConfidence: null,
            createdAt: now.toISOString(), updatedAt: now.toISOString(),
          });
        }
        cur = addDays(cur, 1);
        continue;
      }

      // ---- 请假：当月 15 日病假、22 日下午事假（仅在已过去时生成）；其他月份少量年假 / 调休 ----
      if (isCurrentMonth && day === 15) {
        records.push({
          date: cur, type: 'leave', clockIn: '', clockOut: '', breakStart: '', breakEnd: '',
          leaveType: 'sick', leaveMode: 'full', leaveSegments: [], note: noteFullLeave,
          source: 'demo', ocrConfidence: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
        });
        cur = addDays(cur, 1);
        continue;
      }
      if (isCurrentMonth && day === 22) {
        records.push({
          date: cur, type: 'leave', clockIn: '09:00', clockOut: '18:00', breakStart: '', breakEnd: '',
          leaveType: 'personal', leaveMode: 'pm', leaveSegments: [{ start: '13:00', end: '18:00' }], note: notePmLeave,
          source: 'demo', ocrConfidence: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
        });
        cur = addDays(cur, 1);
        continue;
      }
      if (!isCurrentMonth && !isToday) {
        if (day === 18 && month % 2 === 0) {
          records.push({
            date: cur, type: 'leave', clockIn: '', clockOut: '', breakStart: '', breakEnd: '',
            leaveType: 'annual', leaveMode: 'full', leaveSegments: [], note: locale === 'en' ? 'Annual leave' : '年假出行',
            source: 'demo', ocrConfidence: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
          });
          cur = addDays(cur, 1);
          continue;
        }
        if (day === 25 && month % 3 === 1) {
          records.push({
            date: cur, type: 'leave', clockIn: '', clockOut: '', breakStart: '', breakEnd: '',
            leaveType: 'comp', leaveMode: 'full', leaveSegments: [], note: locale === 'en' ? 'Time off in lieu' : '调休一天',
            source: 'demo', ocrConfidence: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
          });
          cur = addDays(cur, 1);
          continue;
        }
        // 偶发缺勤（非当月），用于展示异常统计
        if (day === 9 && month % 4 === 2 && hashStr(`a${cur}`) % 3 === 0) {
          cur = addDays(cur, 1);
          continue;
        }
      }

      // ---- 正常出勤 + 迟到 / 弹性短时 / 早退 / 加班 的自然分布 ----
      const p1 = pick(h, 100);
      let inMin;
      if (p1 < 7) inMin = 9 * 60 + 33 + pick(h >> 4, 14); // 迟到
      else if (p1 < 22) inMin = 9 * 60 + 12 + pick(h >> 4, 13); // 弹性到岗（可能工时不足）
      else inMin = 8 * 60 + 46 + pick(h >> 4, 16); // 08:46–09:01

      let outMin;
      const p2 = pick(hashStr(`out${cur}`), 100);
      if (p2 < 62) outMin = 18 * 60 + 1 + pick(h >> 6, 28); // 18:01–18:28，通常未满加班起算阈值
      else if (p2 < 80) outMin = 18 * 60 + 35 + pick(h >> 6, 25); // 18:35–18:59，小幅加班
      else if (p2 < 92) outMin = 19 * 60 + 5 + pick(h >> 6, 45); // 19:05–19:49，项目加班
      else if (p2 < 97) outMin = 18 * 60 + 30 + pick(h >> 6, 5); // 阈值附近
      else outMin = 17 * 60 + 25 + pick(h >> 7, 24); // 极少数早退

      // 上个月 24 日：只有上班打卡，用于展示「缺卡」
      let clockOut = minutesToTime(outMin);
      let note = '';
      if (isPrevMonth && day === 24) {
        clockOut = '';
        note = locale === 'en' ? 'Forgot to clock out' : '下班忘打卡';
      } else if (p2 >= 97) {
        note = notes[2];
      } else if (p2 >= 86 && p2 < 92) {
        note = notes[pick(hashStr(`n${cur}`), notes.length)];
      } else if (p1 < 7) {
        note = locale === 'en' ? 'Traffic delay' : '早高峰堵车';
      }

      records.push({
        date: cur, type: 'auto', clockIn: minutesToTime(inMin), clockOut, breakStart: '', breakEnd: '',
        leaveType: 'personal', leaveMode: 'full', leaveSegments: [], note,
        source: 'demo', ocrConfidence: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
      });
    }
    cur = addDays(cur, 1);
  }

  return { settings, records };
}

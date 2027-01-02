/** 统计分析：ECharts 工时趋势、状态占比、出勤洞察与请假构成 */
import { icon } from '../icons.js';
import {
  t, fmtDate, fmtDuration, fmtSigned, fmtMinutesToClock, leaveTypeLabel, fmtDateRangeShort, fmtHourValue,
} from '../i18n.js';
import {
  todayStr, monthRange, yearRange, addMonths, daysInMonth, STATUS_GROUP_META, LEAVE_TYPES, timeToMinutes,
} from '../calc.js';
import { escapeHtml, renderEmpty, debounce } from '../ui.js';

const LEAVE_COLORS = {
  annual: '#2E9B76', comp: '#4B7FE8', personal: '#E59A2F', sick: '#D95A4E',
  marriage: '#C77BB8', bereavement: '#7A8496', prenatal: '#58A9C2', nursing: '#8EAE5B',
  miscarriage: '#B083C9', paternity: '#4E9BB8', parental: '#D28744', other: '#8A7CE0',
};

function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function fmtLeaveDays(n) {
  const v = Number(n) || 0;
  const rounded = Math.round(v * 100) / 100;
  return String(rounded);
}

export function renderAnalytics(ctx) {
  const now = ctx.now();
  const today = todayStr(now);
  const curMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const ui = ctx.ui;
  if (!ui.analytics) ui.analytics = { mode: 'month', month: curMonth, year: now.getFullYear() };
  const a = ui.analytics;
  if (!['month', 'year'].includes(a.mode)) a.mode = 'month';
  if (!/^\d{4}-\d{2}$/.test(a.month)) a.month = curMonth;
  if (!Number.isFinite(Number(a.year))) a.year = now.getFullYear();
  a.year = Number(a.year);

  const engine = ctx.engine;
  const isMonth = a.mode === 'month';
  const [year, monthNum] = a.month.split('-').map(Number);
  const monthIndex = monthNum - 1;
  const range = isMonth ? monthRange(year, monthIndex) : yearRange(a.year);
  const summary = engine.summarizePeriod(range.start, range.end, ctx.records, today);
  const isCurrentPeriod = isMonth ? a.month === curMonth : a.year === now.getFullYear();
  const periodLabel = isMonth ? fmtDate(`${a.month}-01`, 'monthYear') : String(a.year);
  /* 计入统计的日期：今天及以前，或演示数据的示例日期（完整年度示例可能落在未来月份） */
  const isActiveDay = (d) => Boolean(d) && (d.date <= today || d.source === 'demo');

  const hasData = summary.days.some((d) => d.tracked && isActiveDay(d));
  const totalDays = summary.workdayStatusBase;
  const groups = Object.keys(STATUS_GROUP_META).filter((k) => (summary.statusCounts[k] || 0) > 0);

  /* ------------------------------ KPI ------------------------------ */
  const kpis = [
    { label: 'analytics.total', value: fmtDuration(summary.counted), sub: t('analytics.totalSub', { e: fmtDuration(summary.expected) }), ic: 'clock', tone: 'green' },
    { label: 'analytics.avg', value: fmtDuration(summary.avgDaily), sub: t('analytics.avgSub', { n: summary.attendanceDays }), ic: 'chart', tone: 'blue' },
    { label: 'analytics.overtime', value: fmtDuration(summary.overtime), sub: t('analytics.overtimeSub', { n: summary.overtimeDays }), ic: 'bolt', tone: 'amber' },
    { label: 'analytics.abnormal', value: `${summary.abnormalDays}<span class="kpi-unit">${t('common.days')}</span>`, sub: t('analytics.abnormalSub', { late: summary.lateDays, early: summary.earlyDays, absent: summary.absentDays }), ic: 'alert', tone: summary.abnormalDays ? 'red' : 'gray' },
    { label: 'analytics.attendance', value: `${summary.attendanceDays}<span class="kpi-unit">${t('common.days')}</span>`, sub: t('analytics.attendanceSub', { n: summary.workdaysElapsed }), ic: 'calendar', tone: 'blue' },
    { label: 'analytics.leave', value: `${fmtLeaveDays(summary.leaveDays)}<span class="kpi-unit">${t('common.days')}</span>`, sub: t('analytics.leaveSub', { n: summary.leaveRecords }), ic: 'leaf', tone: 'violet' },
  ];
  const kpiHtml = `<div class="ana-kpis">${kpis.map((k) => `
    <div class="card ana-kpi">
      <span class="kpi-ic tone-${k.tone}">${icon(k.ic, 18)}</span>
      <div class="ana-kpi-text">
        <div class="kpi-label">${t(k.label)}</div>
        <div class="kpi-value">${k.value}</div>
        <div class="kpi-sub">${escapeHtml(k.sub)}</div>
      </div>
    </div>`).join('')}</div>`;

  /* ------------------------------ 状态占比 ------------------------------ */
  const donutColors = groups.map((g) => cssVar(`--chart-${g}`, STATUS_GROUP_META[g].color));
  const donutLegend = groups.map((g, i) => {
    const n = summary.statusCounts[g];
    const pct = totalDays ? Math.round((n / totalDays) * 100) : 0;
    return `<div class="donut-legend-item">
      <span class="donut-dot" style="background:${donutColors[i]}"></span>
      <span class="donut-legend-name">${escapeHtml(t(STATUS_GROUP_META[g].key))}</span>
      <span class="donut-legend-val">${n}<span class="donut-legend-pct">${pct}%</span></span>
    </div>`;
  }).join('');

  /* ------------------------------ 洞察 ------------------------------ */
  const settledWithOut = summary.days.filter((d) => d.settled && isActiveDay(d) && d.clockOut && timeToMinutes(d.clockOut) !== null);
  let latestDay = null;
  for (const d of settledWithOut) {
    const m = timeToMinutes(d.clockOut);
    if (!latestDay || m > latestDay.m) latestDay = { date: d.date, m };
  }
  const insights = [
    { label: t('analytics.avgIn'), value: summary.avgIn !== null ? fmtMinutesToClock(summary.avgIn) : '—', sub: '', ic: 'sunrise', tone: 'amber' },
    { label: t('analytics.avgOut'), value: summary.avgOut !== null ? fmtMinutesToClock(summary.avgOut) : '—', sub: '', ic: 'sunset', tone: 'violet' },
    { label: t('analytics.latestOut'), value: latestDay ? fmtMinutesToClock(latestDay.m) : '—', sub: latestDay ? fmtDate(latestDay.date, 'monthDay') : '', ic: 'moon', tone: 'blue' },
    { label: t('analytics.longestDay'), value: summary.longestDay ? fmtDuration(summary.longestDay.worked) : '—', sub: summary.longestDay ? fmtDate(summary.longestDay.date, 'monthDay') : '', ic: 'clock', tone: 'green' },
  ];
  const insightsHtml = insights.map((it) => `
    <div class="insight-item">
      <span class="insight-ic tone-${it.tone}">${icon(it.ic, 18)}</span>
      <div class="insight-text">
        <span class="insight-label">${it.label}</span>
        <span class="insight-val">${escapeHtml(it.value)}</span>
        ${it.sub ? `<span class="insight-sub">${escapeHtml(it.sub)}</span>` : ''}
      </div>
    </div>`).join('');

  /* ------------------------------ 请假构成 ------------------------------ */
  const leaveRows = LEAVE_TYPES.map((lt) => ({ lt, mins: summary.leaveByType[lt] || 0 })).filter((r) => r.mins > 0);
  const maxLeave = Math.max(1, ...leaveRows.map((r) => r.mins));
  const leaveMixHtml = leaveRows.length
    ? leaveRows.map((r) => `
      <div class="leave-row">
        <div class="leave-row-head">
          <span class="leave-name"><i style="background:${LEAVE_COLORS[r.lt]}"></i>${escapeHtml(leaveTypeLabel(r.lt))}</span>
          <span class="leave-val">${fmtDuration(r.mins)}</span>
        </div>
        <div class="leave-bar"><i style="width:${Math.max(4, Math.round((r.mins / maxLeave) * 100))}%;background:${LEAVE_COLORS[r.lt]}"></i></div>
      </div>`).join('')
    : `<div class="mini-empty">${icon('leaf', 20)}<span>${t('analytics.leaveEmpty')}</span></div>`;

  ctx.container.innerHTML = `
    <div class="view view-analytics">
      <div class="page-lead">
        <p class="page-sub">${t('analytics.subtitle')}</p>
        <div class="page-actions ana-actions">
          <div class="seg">
            <button type="button" class="seg-btn ${isMonth ? 'active' : ''}" data-mode="month">${t('analytics.month')}</button>
            <button type="button" class="seg-btn ${!isMonth ? 'active' : ''}" data-mode="year">${t('analytics.year')}</button>
          </div>
          <div class="month-nav">
            <button type="button" class="icon-btn" data-nav="-1" aria-label="${t(isMonth ? 'cal.prev' : 'common.back')}">${icon('chevronLeft', 18)}</button>
            <span class="month-main ana-period">${escapeHtml(periodLabel)}</span>
            <button type="button" class="icon-btn" data-nav="1" aria-label="${t(isMonth ? 'cal.next' : 'common.next')}">${icon('chevronRight', 18)}</button>
            ${!isCurrentPeriod ? `<button type="button" class="btn btn-ghost btn-sm" data-now>${t('cal.backToday')}</button>` : ''}
          </div>
        </div>
      </div>

      ${kpiHtml}

      <div class="card chart-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">${t('analytics.trend')}</h2>
            <p class="card-sub">${t('analytics.trendSub')}</p>
          </div>
          <div class="chart-legend">
            <span><i class="lg-bar"></i>${t('analytics.seriesCounted')}</span>
            <span><i class="lg-line"></i>${t('analytics.seriesExpected')}</span>
          </div>
        </div>
        <div class="chart-body">
          ${hasData ? `<div id="chart-trend" class="chart chart-trend"></div>` : `<div class="chart-empty">${icon('chart', 26)}<span>${t('analytics.emptyTrend')}</span></div>`}
        </div>
      </div>

      <div class="ana-row ana-row-2">
        <div class="card donut-card">
          <div class="card-head">
            <div>
              <h2 class="card-title">${t('analytics.breakdown')}</h2>
              <p class="card-sub">${t('analytics.breakdownSub')}</p>
            </div>
          </div>
          ${hasData && groups.length ? `
            <div class="donut-layout">
              <div class="donut-wrap">
                <div id="chart-donut" class="chart chart-donut"></div>
                <div class="donut-center">
                  <b>${totalDays}</b>
                  <span>${t('analytics.breakdownCenter')} · ${t('common.days')}</span>
                </div>
              </div>
              <div class="donut-legend">${donutLegend}</div>
            </div>`
            : `<div class="chart-empty">${icon('chart', 26)}<span>${t('analytics.breakdownEmpty')}</span></div>`}
        </div>

        <div class="card leave-card">
          <div class="card-head">
            <div>
              <h2 class="card-title">${t('analytics.leaveMix')}</h2>
              <p class="card-sub">${t('analytics.leaveMixSub')}</p>
            </div>
          </div>
          <div class="leave-mix">${leaveMixHtml}</div>
        </div>
      </div>

      <div class="card insights-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">${t('analytics.insights')}</h2>
            <p class="card-sub">${t('analytics.insightsSub')}</p>
          </div>
        </div>
        <div class="insights-grid">${insightsHtml}</div>
      </div>

      <div class="ana-foot">
        <span>${icon('info', 14)} ${t(isMonth ? 'analytics.monthNote' : 'analytics.yearNote')}</span>
        <button type="button" class="text-btn" data-act="rules">${icon('help', 15)} ${t('analytics.rulesBtn')}</button>
      </div>
    </div>`;

  /* ------------------------------ ECharts ------------------------------ */
  const charts = [];
  let resizeHandler = null;
  const echartsLib = globalThis.echarts;

  if (hasData && echartsLib) {
    const ink = cssVar('--ink', '#1D1D1F');
    const ink2 = cssVar('--ink-2', '#5E5E63');
    const ink3 = cssVar('--ink-3', '#8E8E93');
    const line = cssVar('--line', 'rgba(0,0,0,.08)');
    const card = cssVar('--card', '#FFFFFF');
    const accent = cssVar('--accent', '#176B57');
    const blue = cssVar('--blue', '#3B72E8');
    const fontFamily = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const baseTooltip = {
      trigger: 'axis',
      backgroundColor: card,
      borderColor: line,
      borderWidth: 1,
      padding: [10, 12],
      textStyle: { color: ink, fontSize: 12, fontFamily },
      extraCssText: 'border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.14);',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(128,128,128,.08)' } },
    };

    /* 趋势图数据：按月 / 按年 */
    let categories = [];
    let countedData = [];
    let expectedData = [];
    let modeMeta = [];
    if (isMonth) {
      const nDays = daysInMonth(year, monthIndex);
      for (let d = 1; d <= nDays; d += 1) {
        const dateStr = `${a.month}-${String(d).padStart(2, '0')}`;
        const day = summary.days[d - 1];
        categories.push(String(d));
        countedData.push(day && day.tracked && isActiveDay(day) && day.settled ? Number((day.counted / 60).toFixed(2)) : 0);
        expectedData.push(day && day.tracked && isActiveDay(day) ? Number((day.expected / 60).toFixed(2)) : null);
      }
    } else {
      for (let m = 0; m < 12; m += 1) {
        categories.push(fmtDate(`${a.year}-${String(m + 1).padStart(2, '0')}-01`, 'monthShort'));
        const days = summary.days.filter((d) => Number(d.date.slice(5, 7)) === m + 1);
        const settledDays = days.filter((d) => d.tracked && isActiveDay(d) && d.settled);
        const elapsedDays = days.filter((d) => d.tracked && isActiveDay(d));
        countedData.push(Number((settledDays.reduce((s, d) => s + d.counted, 0) / 60).toFixed(2)));
        expectedData.push(elapsedDays.length ? Number((elapsedDays.reduce((s, d) => s + d.expected, 0) / 60).toFixed(2)) : null);
      }
    }

    const trendEl = document.getElementById('chart-trend');
    if (trendEl) {
      const trendChart = echartsLib.init(trendEl, null, { renderer: 'canvas' });
      const yMax = Math.max(8, Math.ceil(Math.max(...countedData, ...expectedData.filter((v) => v !== null), 0) * 1.18));
      trendChart.setOption({
        animationDuration: 600,
        animationEasing: 'cubicOut',
        textStyle: { fontFamily, color: ink2 },
        grid: { left: 8, right: 14, top: 18, bottom: 6, containLabel: true },
        tooltip: {
          ...baseTooltip,
          formatter(params) {
            const idx = params?.[0]?.dataIndex ?? 0;
            if (isMonth) {
              const day = summary.days[idx];
              if (!day) return '';
              const rows = [
                ['dot-green', t('editor.counted'), day.tracked && day.settled ? fmtDuration(day.counted) : '—'],
                ['dot-line', t('editor.expected'), day.tracked && isActiveDay(day) ? fmtDuration(day.expected) : '—'],
                ['dot-blue', t('analytics.seriesActual'), isActiveDay(day) ? fmtDuration(day.worked) : '—'],
                ['dot-amber', t('editor.overtime'), fmtDuration(day.overtime)],
                ['dot-violet', t('editor.balance'), day.settled ? fmtSigned(day.balance) : '—'],
              ];
              return `<div class="chart-tip"><div class="chart-tip-title">${escapeHtml(fmtDate(day.date, 'long'))} · ${escapeHtml(t(`status.${day.status}`))}</div>${rows.map(([c, k, v]) => `<div class="chart-tip-row"><span><i class="tip-dot ${c}"></i>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`).join('')}</div>`;
            }
            const m = idx;
            const monthNumStr = String(m + 1).padStart(2, '0');
            return `<div class="chart-tip"><div class="chart-tip-title">${escapeHtml(fmtDate(`${a.year}-${monthNumStr}-01`, 'monthYear'))}</div>
              <div class="chart-tip-row"><span><i class="tip-dot dot-green"></i>${escapeHtml(t('analytics.seriesCounted'))}</span><b>${escapeHtml(countedData[m] ? fmtHourValue(countedData[m]) : '—')}</b></div>
              <div class="chart-tip-row"><span><i class="tip-dot dot-line"></i>${escapeHtml(t('analytics.seriesExpected'))}</span><b>${escapeHtml(expectedData[m] !== null ? fmtHourValue(expectedData[m]) : '—')}</b></div>
            </div>`;
          },
        },
        xAxis: {
          type: 'category', data: categories, boundaryGap: true,
          axisLine: { lineStyle: { color: line } }, axisTick: { show: false },
          axisLabel: { color: ink3, fontSize: 11, margin: 12, interval: isMonth ? 2 : 0, hideOverlap: true },
        },
        yAxis: {
          type: 'value', min: 0, max: yMax, interval: Math.max(1, Math.ceil(yMax / 5)),
          axisLabel: { color: ink3, fontSize: 11, formatter: (v) => fmtHourValue(v, 1) },
          splitLine: { lineStyle: { color: line, type: 'dashed' } },
        },
        series: [
          {
            name: t('analytics.seriesCounted'), type: 'bar', data: countedData, barMaxWidth: isMonth ? 18 : 30,
            itemStyle: { color: accent, borderRadius: [5, 5, 2, 2], opacity: 0.92 },
            emphasis: { itemStyle: { opacity: 1 } },
          },
          {
            name: t('analytics.seriesExpected'), type: 'line', data: expectedData, smooth: 0.25, symbol: 'circle', symbolSize: 5,
            showSymbol: false, connectNulls: false,
            lineStyle: { color: ink3, width: 1.6, type: 'dashed' },
            itemStyle: { color: ink3, borderColor: card, borderWidth: 1.5 },
          },
        ],
      });
      charts.push(trendChart);
    }

    const donutEl = document.getElementById('chart-donut');
    if (donutEl && groups.length) {
      const donutChart = echartsLib.init(donutEl, null, { renderer: 'canvas' });
      donutChart.setOption({
        animationDuration: 600,
        color: donutColors,
        tooltip: {
          trigger: 'item',
          backgroundColor: card, borderColor: line, borderWidth: 1, padding: [8, 12],
          textStyle: { color: ink, fontSize: 12, fontFamily },
          extraCssText: 'border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.14);',
          formatter: (p) => {
            const g = groups[p.dataIndex];
            return `${escapeHtml(t(STATUS_GROUP_META[g].key))} · <b>${summary.statusCounts[g]} ${t('common.days')}</b> (${p.percent}%)`;
          },
        },
        series: [{
          type: 'pie', radius: ['66%', '90%'], center: ['50%', '50%'], avoidLabelOverlap: false,
          itemStyle: { borderColor: card, borderWidth: 3, borderRadius: 5 },
          label: { show: false }, labelLine: { show: false }, emphasis: { scale: true, scaleSize: 4 },
          data: groups.map((g) => ({ value: summary.statusCounts[g], name: t(STATUS_GROUP_META[g].key) })),
        }],
      });
      charts.push(donutChart);
    }
  }

  resizeHandler = debounce(() => charts.forEach((c) => { try { c.resize(); } catch { /* ignore */ } }), 150);
  window.addEventListener('resize', resizeHandler);

  /* ------------------------------ 交互 ------------------------------ */
  ctx.container.onclick = (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.mode) {
      a.mode = btn.dataset.mode;
      const want = `#/analytics/${a.mode}`;
      if (location.hash !== want) {
        try { history.replaceState(null, '', want); } catch { /* ignore */ }
      }
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.nav) {
      const dir = Number(btn.dataset.nav);
      if (isMonth) {
        const p = addMonths(year, monthIndex, dir);
        a.month = `${p.year}-${String(p.month + 1).padStart(2, '0')}`;
      } else {
        a.year += dir;
      }
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.hasAttribute('data-now')) {
      if (isMonth) a.month = curMonth; else a.year = now.getFullYear();
      ctx.refresh({ keepScroll: true });
      return;
    }
    if (btn.dataset.act === 'rules') ctx.openCalcSheet();
  };

  return () => {
    window.removeEventListener('resize', resizeHandler);
    charts.forEach((c) => { try { c.dispose(); } catch { /* ignore */ } });
    ctx.container.onclick = null;
  };
}

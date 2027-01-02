/**
 * 关于页 —— 品牌、特性、版本升级记录、意见反馈、计算口径入口与开源仓库。
 * 原左下角「关于」弹窗抽取为独立路由页面（#/about），入口位于侧栏「设置」下方。
 */
import { icon, brandMark } from '../icons.js';
import { t } from '../i18n.js';
import { escapeHtml } from '../ui.js';
import { APP_VERSION, REPO_URL } from '../defaults.js';
import {
  detectInstallPlatform, getInstallState, onInstallStateChange,
  triggerInstall, copyShareLink, shareableUrl,
} from '../install.js';

const FEATURES = {
  zh: [
    { icon: 'scan', title: '截图识别', desc: '浏览器本地 OCR 识别打卡截图，自动提取日期与上下班时间；同一天分两行的记录自动合并为一行，识别结果可逐条修正或一键核对无误，截图不外传' },
    { icon: 'import', title: '表格导入', desc: '支持 CSV / Excel 考勤表与逐条打卡流水，列映射自动识别并记忆；日期时间同列、上下班同列都能解析，导入前可预览并一键核对' },
    { icon: 'shieldCheck', title: '规则化考勤与对账', desc: '迟到、早退、加班、请假全自动判定，支持弹性到岗、双段休息与分时段标准；加班按工作日 / 休息日 / 法定节假日三档配置是否计入总工时与计薪倍率（义务加班 0 倍）。「对账」页签逐日列出缺卡、迟到、早退、工时不足、请假冲突等待办，逐条确认后一键生成带校验码的月度工时单' },
    { icon: 'chart', title: '统计与月度工时单', desc: '工时趋势、状态分布、请假构成、异常天数多维呈现，日历与表格双视图切换；月度工时单可打印或一键导出 PDF（导出前先确认），文件名自带姓名、月份与生成时间，电子印章自然盖于数据之上' },
    { icon: 'timer', title: '效率工具', desc: '番茄钟、倒计时与上下班提醒常驻运行，侧栏与工具页共享计时状态、一键切换；侧栏快捷操作支持拖拽排序，配合桌面安装包可送达系统通知，收工前还能一键锁屏保护隐私' },
    { icon: 'monitor', title: '桌面端与安装', desc: '可一键安装为 PWA 离线使用，也提供 macOS / Windows 桌面安装包（浅色高清图标、应用名随系统适配），双击即用' },
    { icon: 'database', title: '数据安全', desc: '数据只保存在本机浏览器（IndexedDB），支持 JSON 备份导出、本地自动快照与误操作回滚，换设备迁移也从容' },
    { icon: 'cloudOff', title: '离线可用', desc: 'PWA 安装后离线可用，无需账号、无上传、无跟踪，断网也能打卡补录、导入表格与查看统计' },
  ],
  en: [
    { icon: 'scan', title: 'Screenshot OCR', desc: 'On-device OCR reads punch screenshots, extracts dates and clock times, merges same-day rows split across two lines, and lets you fix rows one by one or mark them all verified at once — images never leave your browser.' },
    { icon: 'import', title: 'Table import', desc: 'CSV / Excel timesheets and punch logs with auto-detected, remembered column mapping; single-column in/out times and combined date-time cells parse cleanly, with preview and one-click verification before import.' },
    { icon: 'shieldCheck', title: 'Rule-based attendance & reconcile', desc: 'Late arrivals, early leaves, overtime and leave are detected automatically, with flexible hours, dual breaks and period standards. Overtime is configurable per workday / rest day / holiday — whether it counts in totals and its pay rate (0x for voluntary overtime). The Reconcile tab lists missing punches, late arrivals, early leaves, short hours and leave clashes day by day; confirm them to generate a checksummed monthly timesheet.' },
    { icon: 'chart', title: 'Analytics & timesheet', desc: 'Hours trends, status mix, leave breakdown and irregular days across calendar and table views. The monthly timesheet prints or exports straight to PDF (with a confirmation first), with name, month and timestamp in the filename and an electronic seal stamped naturally over the data.' },
    { icon: 'timer', title: 'Focus tools', desc: 'Pomodoro, countdown and clock-in/out reminders keep running, shared between sidebar and Tools with one-click switching; sidebar quick actions can be drag-reordered. The desktop app delivers system notifications, and one-click lock protects your screen.' },
    { icon: 'monitor', title: 'Desktop & install', desc: 'Install as an offline-ready PWA, or grab the macOS / Windows desktop installers (light high-res icon, system-adapted app name) — double-click to run.' },
    { icon: 'database', title: 'Data safety', desc: 'Everything stays in your local browser (IndexedDB), with JSON backup export, automatic snapshots and rollback so mistakes are always recoverable.' },
    { icon: 'cloudOff', title: 'Works offline', desc: 'An installable PWA that works fully offline — no account, no upload, no tracking. Punch, backfill, import and analyze even without a connection.' },
  ],
};

const HELP = {
  zh: [
    { q: '数据保存在哪里？会上传吗？', a: '所有考勤数据只保存在本机浏览器（IndexedDB），无需账号、不会上传；可在「设置 → 数据与备份」导出 JSON 备份。' },
    { q: '如何批量导入考勤表？', a: '侧栏「快捷操作 → 表格导入」或考勤页的「表格导入」按钮，支持 CSV / Excel；上下班时间写在同一列（如 09:00-18:00）也能自动识别，预览确认无误后点「一键核对无误」再提交即可。' },
    { q: '截图识别不准确怎么办？', a: '识别结果可在确认页逐条修正，也可以直接手动补录、或编辑任意一天的记录，右侧计算明细会实时更新；同一天上下班分两行显示的截图会自动合并成一行，确认页还能「一键核对无误」批量确认。' },
    { q: '加班怎么算？义务加班、周末双倍、节假日三倍在哪里设置？', a: '在「设置 → 考勤规则 → 加班口径」：工作日 / 休息日 / 法定节假日三档各自可设是否计入总工时与计薪倍率（0 = 义务加班不计薪，1 / 1.5 / 2 / 3 倍可选）。工作日加班默认开启义务加班（计入总工时、0 倍计薪），月度工时单会同步展示计薪工时。' },
    { q: '月度工时单怎么导出 PDF？电子印章是什么？', a: '进入月度工时单点「存为 PDF」，确认后直接生成并下载文件，不经过系统打印对话框，生成过程不会闪动页面；文件名默认包含姓名、月份与生成时间（如 月度工时单-张三-2026-12-20261231-1435.pdf）。电子印章以半透明方式盖在工时单数据上，仅作本地生成的标记，不涉及任何联网签名。考勤记录页与侧栏快捷操作都提供「导出工时单」入口；从「对账」页处理完异常后一键生成的工时单还会附带「对账摘要」（核对状态、数据校验码、处理记录）。' },
    { q: '提醒通知 / 一键锁屏怎么用？', a: '在「设置 → 通知服务」下载桌面启动器并保持运行，或直接使用桌面安装包（已内置提醒调度）：提醒会由系统通知送达，一键锁屏还能直接锁定电脑屏幕；侧栏快捷操作保留一键锁屏入口。' },
    { q: '换设备或重装浏览器后数据会丢吗？', a: '数据只保存在本机，会的。请先在「数据与备份」导出 JSON，再到新设备导入；误操作也可以用自动快照回滚。' },
    { q: '如何安装到手机或电脑？发给别人怎么用？', a: '本页「安装到设备」卡片：Chrome / Edge 可一键安装，iPhone 用 Safari「分享 → 添加到主屏幕」；直接把链接发给同事也能即开即用，macOS / Windows 桌面安装包可在 GitHub Releases 下载。' },
  ],
  en: [
    { q: 'Where is my data stored? Is it uploaded?', a: 'Everything stays in your browser (IndexedDB) — no account, no upload. Export a JSON backup anytime in Settings → Data & backup.' },
    { q: 'How do I import attendance in bulk?', a: 'Use "Table import" in the sidebar quick actions or on the Attendance page (CSV / Excel). Clock-in and clock-out times in a single column (e.g. 09:00-18:00) are recognized too; review the preview, hit "Mark all as verified", then submit.' },
    { q: 'What if OCR recognition is inaccurate?', a: 'Fix any row on the review screen, or just add/edit a record manually — the calculation panel updates in real time. Same-day in/out rows split across two lines merge into one automatically, and "Mark all as verified" confirms them in bulk.' },
    { q: 'How is overtime calculated? Where do I set unpaid overtime, 2x weekends and 3x holidays?', a: 'Go to Settings → Work rules → Overtime policy: workday / rest day / public holiday each has its own "count in total hours" switch and pay rate (0 = voluntary overtime, unpaid; 1 / 1.5 / 2 / 3x available). Workday overtime defaults to voluntary mode (counted, 0x); paid hours are shown on the monthly timesheet.' },
    { q: 'How do I export the monthly timesheet as PDF? What is the electronic seal?', a: 'Open the monthly timesheet and click "Save as PDF" — confirm, and the PDF is generated and downloaded directly without the system print dialog, with no page flicker during generation. The filename includes name, month and timestamp (e.g. Timesheet-Alex-2026-12-20261231-1435.pdf). The semi-transparent seal is stamped over the timesheet data and simply marks a locally generated document; it is not a network signature. Both the Attendance page and the sidebar quick actions offer an "Export timesheet" entry; a timesheet generated from the Reconcile tab also carries a Reconciliation summary (status, data checksum and resolution log).' },
    { q: 'How do reminders and one-click lock work?', a: 'Download the desktop launcher in Settings → Notification service and keep it running, or use the desktop installer (reminder scheduling built in): reminders arrive as system notifications, and one-click lock can lock your computer screen. The sidebar quick actions keep the one-click lock button.' },
    { q: 'Will I lose data when switching devices or reinstalling?', a: 'Data is local, so yes — export a JSON backup in Data & backup first, then import it on the new device. Automatic snapshots also let you roll back mistakes.' },
    { q: 'How do I install it on my phone or computer? How do I share it?', a: 'Use the "Install to device" card on this page: one-click install in Chrome / Edge, or Safari "Share → Add to Home Screen" on iPhone. Just send the link to colleagues — it works instantly in the browser; macOS / Windows desktop installers are on GitHub Releases.' },
  ],
};

/* 安装到设备：按平台给出步骤（UA 判定见 js/install.js detectInstallPlatform） */
const INSTALL = {
  zh: {
    desktop: {
      title: '电脑（Chrome / Edge）',
      steps: ['用 Chrome 或 Edge 打开本应用', '点击下方「一键安装」，或地址栏右侧的安装图标', '安装后从桌面或开始菜单启动，离线也能用'],
    },
    ios: {
      title: 'iPhone / iPad（Safari）',
      steps: ['用 Safari 打开本应用', '点击底部「分享」按钮', '选择「添加到主屏幕」即可'],
    },
    android: {
      title: '安卓手机（Chrome）',
      steps: ['用 Chrome 打开本应用', '打开菜单选择「添加到主屏幕」或「安装应用」', '确认后从主屏幕图标启动'],
    },
    shareDesc: '把链接直接发给同事就能即开即用，无需注册、无需安装。',
    desktopNote: 'macOS / Windows 安装包双击即用、离线运行；macOS 首次打开请右键 → 打开。',
  },
  en: {
    desktop: {
      title: 'Desktop (Chrome / Edge)',
      steps: ['Open this app in Chrome or Edge', 'Click "Install" below, or the install icon in the address bar', 'Launch it from your desktop or Start menu — works offline'],
    },
    ios: {
      title: 'iPhone / iPad (Safari)',
      steps: ['Open this app in Safari', 'Tap the Share button', 'Choose "Add to Home Screen"'],
    },
    android: {
      title: 'Android (Chrome)',
      steps: ['Open this app in Chrome', 'Menu → "Add to Home screen" or "Install app"', 'Launch it from the home screen icon'],
    },
    shareDesc: 'Just send the link to colleagues — it works instantly in the browser, no account needed.',
    desktopNote: 'macOS / Windows installers run offline with a double-click; on macOS right-click → Open the first time.',
  },
};

const CHANGELOG = {
  zh: [
    { v: '1.21.6', date: '2027-01', items: ['「本月对账」空态补齐「识别截图」入口并作为主按钮：与考勤记录页、首页卡片保持一致，可直接打开截图识别弹窗写入打卡记录，与导入表格、补录记录、前往考勤记录并列', '同步更新中英文文案、单元测试与端到端回归'] },
    { v: '1.21.5', date: '2027-01', items: ['演示数据范围改为「上一年 + 当年」两个完整自然年（共 24 个月）：2027 年初载入也能看到 2027 全年各月示例，跨年对比更完整；演示记录的示例日期在首页、日历、统计、对账与工时单中按已记录结算，非演示的未来日期仍按未到来处理', '载入演示数据时明确显示月份范围：设置页卡片提前显示「演示范围：2026年1月—2027年12月，共 24 个月」，确认框写明将载入的起止月份与月数，载入完成提示重复同一范围（从引导页载入同样提示）', '同步更新中英文文案、单元测试与端到端回归'] },
    { v: '1.21.4', date: '2027-01', items: ['顶栏新增侧栏折叠按钮：桌面端一键把侧栏收成 68px 图标栏，导航与快捷操作图标居中并保留悬停提示，运行中的计时由右下角胶囊继续显示；折叠状态随设置保存，刷新后保持，移动端仍使用抽屉导航', '「本月对账」页面紧凑化：KPI、异常卡片、逐日明细与右栏进度 / 规则面板的间距、行高、内边距和字号整体收紧，桌面与手机端同屏可看到更多异常与日期', '补齐手机端编辑考勤点按时间输入框的自动回归（含编辑已有记录与输入框右侧时钟区域）：触摸轻触只弹出唯一的自绘「时 / 分」浮层，不叠加原生时间对话框；桌面端点击同样只保留自绘浮层'] },
    { v: '1.21.3', date: '2027-01', items: ['修复安卓平板 / 手机上编辑考勤等时间输入框同时弹出「原生时间对话框」与自绘「时 / 分」浮层的双弹层问题：触摸点按在 touchend 直接接管并取消默认行为，不再派发触发原生选择器的 click；桌面端点击输入框（含右侧时钟图标）同样只保留自绘浮层', '时间输入框触摸滑动经过时不再误弹选择浮层（仅轻触生效）；全站时间选择器统一生效，含编辑考勤、截图识别、表格导入、考勤规则、提醒时间与引导页', '同类问题排查：日期输入框与下拉选择均只使用原生控件，未叠加自绘弹层，不存在其他双弹层场景'] },
    { v: '1.21.2', date: '2027-01', items: ['设置页吸顶标签栏重做：新增整宽遮罩条，滚动时卡片与文字不再从标签胶囊两侧及顶栏与标签栏之间透出；手机端顶栏高度变量同步为 56px，吸附无缝隙', '英文界面整体排查：演示数据的分时段名称（夏季作息 → Summer hours）、演示备注与演示姓名按当前界面语言显示；关于页英文更新记录中的残留中文已清理', '「导入考勤表」「导入备份」等导入入口图标改为朝下箭头落入托盘（与导出 / 下载方向一致），拖拽区、侧栏快捷操作与首页 / 考勤 / 对账入口同步'] },
    { v: '1.21.1', date: '2027-01', items: ['修复侧栏快捷操作在窄屏 / 矮视口显示不全：手机抽屉侧栏保持单列，标签单行不再被挤成竖排；桌面矮视口两列网格收紧内边距与拖拽手柄，运行中的倒计时 / 番茄钟按钮跨两列完整显示标签与实时时间', '快捷操作空间不足时以省略号截断并保留完整悬停提示；计时按钮悬停提示显示「倒计时 / 番茄钟 · 开始 / 暂停 / 继续」', '月度工时单电子印章重做：朱红印泥仿公章（双环 + 标准五角星 + 宋体弧形单位名 + 横排章名 + 数据指纹防伪编号），加入印泥浓淡渐变、缺墨颗粒与边缘毛糙纹理；网页、打印与存为 PDF 效果一致，中英文界面同步'] },
    { v: '1.21.0', date: '2027-01', items: ['新增「本月对账」页签：逐日核对当月考勤，自动发现缺卡 / 迟到 / 早退 / 工时不足 / 全天请假与打卡冲突 / 休息日打卡，并逐条解释规则依据', '异常处理闭环：确认保留、补记下班 / 上班、修改记录或以请假 / 打卡为准；确认结果与记录绑定，记录被修改后自动恢复待核对', '一键生成月度工时单：生成前汇总应出勤、已计入、请假、加班与核对进度；仍有未处理异常时可存为「草稿 · 含未处理异常」并在工时单标注', '工时单新增「对账摘要」：核对状态、数据校验码、已处理 / 待处理数量、数据来源统计与最近处理记录；从对账进入时返回按钮回到对账页', '设置新增对账数据（确认、生成记录与处理日志），随备份 / 快照一起迁移；中英文界面与手机端适配'] },
    { v: '1.20.2', date: '2027-01', items: ['国际化补全：英文界面中的全角标点（冒号 / 逗号 / 括号）全部按语言切换，设置通知状态、编辑弹窗、截图识别提示与月度工时单备注不再出现中文标点', '文档元信息随语言同步：页面描述、iOS 主屏名称与 PWA manifest（名称 / 简介 / 语言）均提供中英双语', '英文日历徽章适配：节假日与调休改用短名（New Year / Makeup 等），手机窄格改为圆点标记，不再截断成半个单词', '快捷链接双语编辑：英文界面修改内置链接只更新英文名、保留中文名（中文界面同理），新建链接保持单一名称', '报表小修：PDF 创建者元信息跟随界面语言，姓名为空时的默认文件名按语言显示（用户 / user）'] },
    { v: '1.20.1', date: '2027-01', items: ['下午请假早退误判修复：上午坐满至午休开始（12:00）离岗不再判早退，推荐下班时间改为午休开始（请假前）', '综合轮班早退基准修正：两段休息都在班次内时，正常下班参照点计入全部休息（8:00–20:00 两段各 1h → 20:00），早退分钟数不再少算'] },
    { v: '1.20.0', date: '2027-01', items: ['工时口径修正：工作日早于上班时间到岗不计入工时（从上班时间起算），晚于下班时间全部计入，跨午夜自动按次日累计', '第二休息时段只在正常班次内扣除，下班后的加班时间不再被午休 / 第二休息时段吃掉', '场景模板修正：标准双休第二休息移至下班后；弹性到岗 / 九点弹性下班 18:30、十点弹性下班 19:30；综合轮班双段休息补齐 2 小时；旧模板配置自动迁移', '加班起算阈值只管「是否计为加班 / 计薪」：未达阈值的在岗零头仍计入总工时，不再从工时里扣除', '时间校验放宽：下班早于上班按跨天处理，编辑、导入与截图识别同步支持'] },
    { v: '1.19.0', date: '2026-12', items: ['快捷链接与侧栏快捷操作均支持拖拽排序：拖动左侧 / 右侧手柄即可调整顺序，顺序即改即存并同步到侧栏快捷入口', '快捷操作新增「导出工时单」入口，考勤记录页同步增加「导出工时单」按钮，一键直达月度工时单', '设置页标签栏吸顶固定：页面滚动到底部时标签仍停留在顶部，可随时切换', '关于页版本升级记录改为纵向时间轴：左侧竖线与节点串联各版本，版本脉络更清晰', '月度工时单：电子印章放大为半透明盖印（自然盖在数据上、局部裁切不显突兀）；点击「存为 PDF」先弹出确认框，导出改用离屏克隆渲染，页面不再收缩闪动；状态列固定不换行', '倒计时 / 番茄钟在侧栏来回切换一次点击即可生效（无需先暂停再恢复）', '请假时段自定义时，自绘时间选择浮层与时间输入框等宽'] },
    { v: '1.18.0', date: '2026-12', items: ['加班口径：工作日加班开关默认开启（计入总工时、义务加班 0 倍计薪），旧版本保存的设置升级后自动开启一次', '场景模板新增 4 套：早八晚五半（午休 1.5h）、九点弹性（9:30 前不算迟到）、朝九晚六半、十点弹性（10:30 前不算迟到）', '月度工时单：新增电子印章；「存为 PDF」一步生成并直接下载，不再经过打印对话框；文件名默认带姓名、月份与生成时间', '主题只保留浅色 / 深色两档，移除「跟随系统」（桌面端 WebView 与手机端表现不一致）', '桌面安装包：改用浅色系高清图标（1024 逐尺寸重绘），应用名称按系统适配（macOS 显示中文名，Windows 保留英文名）', '侧栏快捷操作移除「上下班提醒」入口（工具页仍保留提醒卡片）', '编辑考勤弹窗固定宽度：自动 / 工作日 / 休息日 / 请假四种日期类型宽度一致，时间选择浮层完整显示', '关于页版本升级记录拆分为独立页面；产品特性与使用帮助整体补充至最新功能'] },
    { v: '1.17.0', date: '2026-12', items: ['桌面安装包文件名带上版本号（如 AttendanceAssistant-1.17.0-macOS-universal.dmg），下载时一眼识别', '考勤规则默认启用第二个休息时段，并默认启用「休息结束后上班计入加班」', '工作日加班默认开启义务加班（计入总工时、不计薪）', '截图识别：同一天分两行的上下班时间（日期与时刻同列）合并为一行，既有上班也有下班', '截图识别与表格导入新增「一键核对无误」批量确认；识别结果滚动时顶部操作栏吸顶常驻', '时间录入改为「时 / 分」下拉浮层直接选点，桌面打包版本无需键入数字即可填时间'] },
    { v: '1.16.0', date: '2026-12', items: ['表格导入：原始数据预览的日期 / 时间显示为可读格式，不再呈现 Excel 序列号数字', '表格导入：同日两行、日期与时刻合并一列（含 Excel 日期时间单元格）的打卡流水可正确识别并按最早 / 最晚配对', '桌面安装包：图标逐尺寸精绘更清晰（含 Retina 1024），应用名称跟随界面语言切换', '桌面安装包内置系统通知与提醒调度（无需再安装本机服务），设置页通知服务展示「已集成」状态', '通知服务页移除底部名称 / 版本 / GitHub 入口；快捷操作按钮风格统一；节假日调休列表手机端改为整页滚动不再卡住', '关于页安装卡两子卡片提示补齐且单行展示；全量排查界面国际化（含辅助功能标签）'] },
    { v: '1.15.0', date: '2026-12', items: ['新增「安装到设备」：Chrome / Edge 一键安装为应用，iPhone / 安卓给出添加到主屏幕步骤，安装后离线可用', '一键复制分享链接，发给同事即开即用；提供 macOS / Windows 桌面安装包下载（GitHub Releases，Pake 打包，双击即用）', '使用帮助补充安装与分享说明'] },
    { v: '1.14.0', date: '2026-12', items: ['加班口径按「工作日 / 休息日 / 法定节假日」三档独立配置：各自决定是否计入总工时，并可设计薪倍率（义务 0 / 1 / 1.5 / 2 / 3 倍）', '义务加班记时长不计薪（0 倍）；周末双倍、节假日 3 倍等口径直接配置，「周末不计总工时」一键切换', '新增「计薪工时」= 正常在岗 + 加班 × 倍率，工时单汇总与计算明细同步展示', '滚动定位预留顶栏高度，锚点跳转不再把内容藏到顶栏下'] },
    { v: '1.13.0', date: '2026-12', items: ['侧栏「倒计时 / 番茄钟」点击即开始，按钮原位变身实时倒计时，再点暂停 / 继续，无需进入工具页', '侧栏只展示最近启动的计时器；多个计时可并存运行，工具页与侧栏共享同一状态', '手机 / 窄屏新增浮动计时胶囊，收起侧栏也能看到实时倒计时，点按暂停 / 继续'] },
    { v: '1.12.0', date: '2026-12', items: ['表格导入支持打卡流水：每行一个「日期+时刻」时间戳（如 2026/12/01 08:02）也能导入，同日多行自动配对为上班 / 下班，日期取自时间戳，无需独立日期列', '序号 / 行号等小整数列不再被误判为日期或时间列，导入解析更准确', '侧栏快捷操作新增倒计时、番茄钟、上下班提醒，一键跳转工具页定位对应卡片', '产品副标题在侧栏完整显示不再截断'] },
    { v: '1.11.0', date: '2026-12', items: ['请假类型扩至 12 种：新增育儿假、婚假、丧事假、产检假、哺乳假、流产假、陪产假', '工时小数显示支持 1 / 2 / 3 位精度设置（默认 3 位，末尾 0 自动省略）', '工时单「打印」与「存为 PDF」拆分为两个独立按钮；返回按钮按来源显示「返回首页 / 返回设置」', '英文编辑弹窗日期类型不再溢出，弹窗宽度自适应完整显示', '应用 Logo 增至 9 款（沙漏）；品牌预览补充用途说明', '工具页卡片布局规整；月度工时单手机端汇总不再重叠；产品副标题更新为「从截图识别到月度工时单，一站式本地考勤」'] },
    { v: '1.10.0', date: '2026-12', items: ['侧栏快捷操作新增一键锁屏；计算口径入口移至「设置 → 考勤规则」顶部', '表格导入兼容「本月考勤」标题行与上下班同列（含括号注记）的表格，列映射自动识别', '工时显示新增小数小时开关（8.5 小时），对全部统计与明细生效', '应用 Logo 改为柔和低对比度配色；日期类型选择器固定单行，弹窗宽度自适应', '关于页产品特性说明扩写；补录记录等英文文案修正'] },
    { v: '1.9.0', date: '2026-12', items: ['日期类型分段控件中英文自适应换行，编辑弹窗标题带日期', '关于页新增「使用帮助」，意见反馈与 GitHub 仓库移入首卡', '桌面启动器改为自包含 zip 包，解压后直接运行；界面语言卡片移至外观首位', '表格导入支持单列上下班打卡时间（如 09:00-18:00）'] },
    { v: '1.8.0', date: '2026-12', items: ['首页快捷按钮移至 hero 卡片左下角，按钮化样式更清晰', '侧栏快捷操作样式优化并新增表格导入入口', '关于页两列等高底部齐平，版本记录双列排布', '版本号展示在左上角应用名称后'] },
    { v: '1.7.1', date: '2026-12', items: ['首页改为左右两列独立流，hero 保持紧凑自然高度', '本月日历上提紧贴 hero（12px 间距），整体布局上移', '即将放假卡片压缩紧凑，两列底部齐平'] },
    { v: '1.7.0', date: '2026-12', items: ['首页布局重构：hero 与本月概览等高、顶部底部对齐', 'hero 与本月日历间距收紧，消除中间空洞', '右下卡组与本月日历底部齐平，无突出卡片'] },
    { v: '1.6.0', date: '2026-12', items: ['页签改名「考勤」，首页快捷入口新增表格导入', '关于页双栏布局消除右侧空白', '首页本月日历上移，与顶部卡片更紧凑'] },
    { v: '1.5.0', date: '2026-12', items: ['考勤记录还原为独立页签（日历 / 表格双视图）', '表格导入独立为单独入口，不再混入截图识别', '界面语言独立成卡片，关于页与首页布局更紧凑'] },
    { v: '1.4.0', date: '2026-12', items: ['考勤记录并入首页，侧栏精简为 5 个页签', '关于页新增特性、版本记录与意见反馈', '主体色跨页面联动完善'] },
    { v: '1.3.0', date: '2026-12', items: ['关于页迁入侧栏', '主体色 6 组预置配色、侧栏 3 种风格', '粒子连线降密度'] },
    { v: '1.2.0', date: '2026-12', items: ['新手场景模板（标准 / 弹性 / 轮班 / 小时工）', '本地自动快照与备份中心'] },
    { v: '1.1.0', date: '2026-12', items: ['月度工时单报表（打印 / 存 PDF）', 'Excel / CSV 考勤表导入'] },
    { v: '1.0.0', date: '2026-11', items: ['首个版本：打卡、OCR 识别、规则化考勤、统计与效率工具'] },
  ],
  en: [
    { v: '1.21.6', date: 'Jan 2027', items: ['The empty state on Reconcile now includes a Scan screenshot primary button, matching the Records page and dashboard card: it opens the screenshot recognition dialog directly (alongside Import table, Add record and Go to records)', 'Synced Chinese / English copy, unit tests and E2E regression'] },
    { v: '1.21.5', date: 'Jan 2027', items: ['Demo data now spans two full calendar years (last year + current year, 24 months), so loading it in early 2027 also fills every month of 2027 and year-over-year comparison is complete; demo-dated sample entries are treated as recorded across the dashboard, calendar, analytics, reconcile and timesheet, while non-demo future dates remain upcoming', 'Loading demo data now states its month range up front: the Settings card shows the range (January 2026 – December 2027, 24 months), the confirmation dialog names the start and end months and month count, and the success toast repeats the same range (also when loaded from onboarding)', 'Synced Chinese / English copy, unit tests and E2E regression'] },
    { v: '1.21.4', date: 'Jan 2027', items: ['Added a sidebar collapse button in the top bar: on desktop it shrinks the sidebar to a 68px icon rail with centered navigation and quick-action icons plus hover labels, while a running timer stays visible in the floating pill; the collapsed state is saved in settings and survives reloads, and mobile keeps the drawer', 'Compacted the Reconcile page: tighter spacing, line heights, padding and type across KPIs, issue cards, day rows and the progress / rules rail on both desktop and mobile, so more issues and dates fit on screen', 'Added automated regression coverage for tapping time fields in the mobile record editor (editing existing records and the clock area on the right): a touch tap opens only the custom hour / minute panel with no native time dialog stacked on top; desktop clicks likewise keep just the custom panel'] },
    { v: '1.21.3', date: 'Jan 2027', items: ['Fixed double pickers on time inputs (record editor and elsewhere) on Android tablets / phones: a touch tap is now handled at touchend with the default cancelled, so the native time dialog is never launched and only the custom hour / minute panel opens; on desktop, clicking the field or its clock icon also keeps just the custom panel', 'Time inputs no longer open the picker when a touch scroll passes over them — only a tap does; applies to every time picker in the app, including the record editor, OCR review, table import, work rules, reminder time and onboarding', 'Audit of similar cases: date inputs and dropdowns rely only on their native controls with no custom overlay on top, so no other double-popup path exists'] },
    { v: '1.21.2', date: 'Jan 2027', items: ['Reworked the sticky settings tab bar: a full-width masking bar now hides scrolling cards and text, so nothing shows through beside the tab pill or between the top bar and the tabs; the mobile top-bar height token is synced to 56px so the bar sticks without a gap', 'Full English UI sweep: the demo date-range name now shows as Summer hours, demo notes and the demo profile name now follow the active language; leftover Chinese in the English changelog was removed', 'Import entries (Import timesheet, Import backup) now use a downward arrow-into-tray icon consistent with export / download, across drop zones, sidebar quick actions and the dashboard / records / reconcile entries'] },
    { v: '1.21.1', date: 'Jan 2027', items: ['Fixed sidebar quick actions being cut off on narrow / short viewports: the mobile drawer stays single-column so labels no longer wrap into vertical text; short desktop viewports keep the two-column grid with tighter padding and drag handle, and a running Countdown / Pomodoro button spans both columns to show its label and live time in full', 'Quick action labels truncate with an ellipsis when space is tight and keep full tooltips; timer buttons show "Countdown / Pomodoro · Start / Pause / Resume" on hover', 'Redesigned electronic seal on the monthly timesheet: a vermilion ink stamp with double ring, five-pointed star, serif arc title, horizontal stamp text and a data-fingerprint serial, plus ink shading, missing-ink grain and slightly rough edges; consistent across screen, print and Save as PDF in both languages'] },
    { v: '1.21.0', date: 'Jan 2027', items: ['New "Reconcile" tab: check the month day by day — missing punches, late arrivals, early leaves, short hours, full-day leave clashing with punches and rest-day punches are surfaced automatically with the rule behind each one', 'End-to-end exception handling: confirm as-is, add the missing clock-out / clock-in, edit the record, or choose leave vs. punch; confirmations are tied to the record, so editing it reopens the item automatically', 'One-click monthly timesheet: review expected, counted, leave, overtime and review progress before generating; open exceptions can still be saved as "Draft · open exceptions" and are labelled on the timesheet', 'Timesheet gains a "Reconciliation" section: status, data checksum, resolved / open counts, source breakdown and recent resolutions; the back button returns to Reconcile when opened from there', 'Reconciliation data (confirmations, generation records, resolution log) is stored in settings and travels with backups and snapshots; full English UI and mobile support'] },
    { v: '1.20.2', date: 'Jan 2027', items: ['Localization pass: full-width Chinese punctuation (colons, commas, brackets) in the English UI now follows the active language across notification status, record editor, OCR toasts and timesheet notes', 'Document metadata now follows the language: page description, iOS home-screen name and the PWA manifest (name / description / lang) ship in both Chinese and English', 'Calendar badges adapted for English: holidays and makeup workdays use short labels (New Year, Makeup, …) and collapse to dots on narrow phone cells instead of being cut mid-word', 'Bilingual quick-link editing: editing a built-in link in English updates only its English name and keeps the Chinese one intact (and vice versa); new links stay single-name', 'Report tweaks: PDF creator metadata follows the UI language and the empty-name filename fallback is localized'] },
    { v: '1.20.1', date: 'Jan 2027', items: ['Afternoon-leave early flag fixed: leaving at the lunch break start (12:00) after completing the morning no longer counts as leaving early; recommended clock-out moves to the lunch start (before leave)', 'Shift-template early reference fixed: when both breaks fall inside the shift, the normal end reference accounts for all breaks (8:00–20:00 with two 1h breaks → 20:00), so early minutes are no longer undercounted'] },
    { v: '1.20.0', date: 'Jan 2027', items: ['Work-hour rules fixed: arriving before the shift start no longer counts (hours start at the scheduled start); staying late always counts, including across midnight (counted next-day)', 'Second break is deducted only inside the normal shift — overtime after clock-out is no longer eaten by lunch or the second break', 'Scene templates fixed: Standard moves the second break after clock-out; Flexible / 9am flex end at 18:30, 10am flex at 19:30; Shift gets a full 2h of breaks; old template settings migrate automatically', 'Overtime threshold now only decides whether extra time counts as overtime and how it is paid — extra minutes below the threshold still count toward total hours', 'Time validation relaxed: clock-out earlier than clock-in is treated as next-day across editing, import and OCR'] },
    { v: '1.19.0', date: 'Dec 2026', items: ['Quick links and sidebar quick actions can now be drag-reordered — grab the handle, drop, and the new order is saved and synced to the sidebar', 'New "Export timesheet" entry in sidebar quick actions and on the Attendance page, jumping straight to the monthly timesheet', 'Settings tab bar is now sticky: it stays pinned at the top while scrolling so you can switch tabs anytime', 'About page changelog redesigned as a vertical timeline with a rail and nodes linking each release', 'Monthly timesheet: larger semi-transparent electronic seal stamped naturally over the data (partially clipped for a realistic look); "Save as PDF" now asks for confirmation first, renders off-screen so the page no longer flickers, and the status column no longer wraps', 'Sidebar Countdown / Pomodoro switch with a single click instead of needing two', 'Custom leave segments: the time picker panel now matches the width of its time input'] },
    { v: '1.18.0', date: 'Dec 2026', items: ['Overtime policy: workday overtime is now enabled by default (counted in total hours, voluntary 0x pay); settings saved by older versions switch on once on upgrade', 'Four new scene templates: Early 8–5:30 (1.5h lunch), 9am flex (not late before 9:30), 9 to 6:30, and 10am flex (not late before 10:30)', 'Monthly timesheet: new electronic seal; "Save as PDF" now generates and downloads the PDF directly without the print dialog, with name, month and timestamp in the filename', 'Theme now offers light / dark only — "Follow system" removed because desktop WebViews and phones behaved inconsistently', 'Desktop installers: light high-resolution icon (redrawn per size incl. 1024 Retina) and system-adapted app name (Chinese on macOS, ASCII on Windows)', 'Removed the clock-in/out reminders entry from sidebar quick actions (the reminders card stays in Tools)', 'Record editor dialog now uses a fixed width for all day types (auto / work / rest / leave) so the time picker panel always fits', 'About page changelog moved to its own page; features and help content expanded to cover the latest tools'] },
    { v: '1.17.0', date: 'Dec 2026', items: ['Desktop installers now include the version in the filename (e.g. AttendanceAssistant-1.17.0-macOS-universal.dmg) — easy to tell downloads apart', 'Work rules enable the second break window by default, together with "work after the break counts as overtime"', 'Workday overtime defaults to unpaid/voluntary mode (counted in total hours, no pay)', 'Screenshot OCR: same-day clock-in/clock-out split across two rows (date and time in one column) now merge into a single row with both times', 'Screenshot OCR and table import gain a one-click "Mark all as verified" batch action; the top toolbar stays pinned while scrolling long result lists', 'Time entry now uses an hour/minute dropdown panel — pick times by tapping instead of typing digits, including in the desktop app'] },
    { v: '1.16.0', date: 'Dec 2026', items: ['Table import: raw data preview now shows readable dates/times instead of Excel serial numbers', 'Table import: punch-log rows with date+time in one column (including Excel datetime cells) are detected and paired earliest/latest per day', 'Desktop installers: sharper icons rendered per size (incl. Retina 1024); app name follows the interface language', 'Desktop app ships with built-in system notifications and reminder scheduling (no separate local service); Settings → Notification shows the integrated status', 'Notification page no longer shows the footer name/version/GitHub link; quick-action buttons unified; holiday/makeup list scrolls with the page on mobile instead of trapping gestures', 'Install card sub-cards show both hints on one line; full i18n sweep including accessibility labels'] },
    { v: '1.15.0', date: 'Dec 2026', items: ['New "Install to device": one-click install in Chrome / Edge, step-by-step Add-to-Home-Screen guidance for iPhone / Android; installed app works offline', 'One-click copy share link — send it to colleagues and it just works; macOS / Windows desktop installers available on GitHub Releases (packaged with Pake, double-click to run)', 'Help & FAQ now covers installing and sharing'] },
    { v: '1.14.0', date: 'Dec 2026', items: ['Overtime policy split into three tiers (workday / rest day / holiday): each decides whether overtime counts toward total hours and its pay rate (unpaid 0x / 1x / 1.5x / 2x / 3x)', 'Voluntary overtime records hours without pay (0x); double-pay weekends and 3x holidays are one config away, and "weekend not counted in totals" is a single switch', 'New "Paid hours" = regular on-clock hours + overtime x rate, shown in timesheet totals and the calculation breakdown', 'Scroll targeting now reserves the topbar height so anchors never hide content under it'] },
    { v: '1.13.0', date: 'Dec 2026', items: ['Sidebar "Countdown / Pomodoro" start on click — the button morphs into a live countdown with tap-to-pause/resume, no need to open Tools', 'Sidebar shows only the most recently started timer; multiple timers can run side by side, Tools page and sidebar stay in sync', 'New floating timer pill on mobile / narrow screens — live countdown stays visible with the sidebar collapsed; tap to pause/resume'] },
    { v: '1.12.0', date: 'Dec 2026', items: ['Table import now accepts punch logs: one "date + time" stamp per row (e.g. 2026/12/01 08:02); same-day rows pair into clock-in / clock-out automatically, dates read from the stamps — no separate date column needed', 'Sequence / row-number columns are no longer misread as date or time columns', 'Countdown, Pomodoro & clock reminders added to sidebar quick actions — one click jumps to the matching tool card', 'Product tagline now displays in full in the sidebar instead of being truncated'] },
    { v: '1.11.0', date: 'Dec 2026', items: ['12 leave types now supported: parental, marriage, bereavement, prenatal, nursing, miscarriage & paternity leave added', 'Decimal-hours display gains 1 / 2 / 3 digit precision (default 3, trailing zeros trimmed)', 'Timesheet "Print" and "Save as PDF" split into independent actions; back button reads "Back to home / Back to settings" by origin', 'English editor dialog day-type no longer overflows; dialog width adapts to fit all labels', 'App logo presets grown to 9 (hourglass); brand-preview block now explains its purpose', 'Tools page cards tidied; mobile timesheet sums no longer overlap; tagline updated to "From screenshots to monthly timesheets, local-first attendance"'] },
    { v: '1.10.0', date: 'Dec 2026', items: ['One-click lock added to sidebar quick actions; calculation-rules entry moved to the top of Settings → Work rules', 'Table import now handles title rows (e.g. "Monthly attendance") and single-column in/out punch times with annotations', 'New decimal-hours display toggle (8.5h) applied across all stats and breakdowns', 'App logo switched to a soft low-contrast palette; day-type control stays on one row with adaptive dialog width', 'Expanded About feature descriptions; fixed English copy for backfill and other labels'] },
    { v: '1.9.0', date: 'Dec 2026', items: ['Day-type segmented control adapts to both locales (short labels + wrapping); editor dialog title now shows the date', 'New Help & FAQ card on About; feedback & GitHub links moved into the hero card', 'Desktop launchers ship as self-contained zips — unzip and run; language card moved to the top of Appearance', 'Table import supports clock-in/out times in one column (e.g. 09:00-18:00)'] },
    { v: '1.8.0', date: 'Dec 2026', items: ['Home quick actions moved to the hero card bottom-left as button pills', 'Sidebar quick actions restyled with a new table-import entry', 'About page columns equal-height and bottom-flush; changelog in two columns', 'App version shown next to the name in the top-left brand'] },
    { v: '1.7.1', date: 'Dec 2026', items: ['Home switched to two independent columns; hero keeps its compact natural height', 'Calendar pulled up flush under the hero (12px gap); layout shifted upward', 'Holiday card compacted; both columns flush at the bottom'] },
    { v: '1.7.0', date: 'Dec 2026', items: ['Home layout rebuilt: hero and monthly overview equal-height, aligned top & bottom', 'Hero-to-calendar gap tightened, mid-page void removed', 'Bottom-right cards flush with the calendar bottom; no protruding cards'] },
    { v: '1.6.0', date: 'Dec 2026', items: ['Tab renamed to "Attendance"; table import added to Home quick actions', 'About page two-column layout fills the width', 'Home calendar moved up for a tighter layout'] },
    { v: '1.5.0', date: 'Dec 2026', items: ['Records restored as its own tab (calendar / table views)', 'Table import as a standalone entry, separate from OCR', 'Language card standalone; tighter About & Home layouts'] },
    { v: '1.4.0', date: 'Dec 2026', items: ['Records merged into Home; 5-tab sidebar', 'About page: features, changelog & feedback', 'Accent color applied across pages'] },
    { v: '1.3.0', date: 'Dec 2026', items: ['About page moved into the sidebar', '6 accent presets & 3 sidebar styles', 'Sparser particle links'] },
    { v: '1.2.0', date: 'Dec 2026', items: ['Onboarding scene templates (4)', 'Local snapshots & backup center'] },
    { v: '1.1.0', date: 'Dec 2026', items: ['Monthly timesheet report (print / PDF)', 'Excel / CSV attendance import'] },
    { v: '1.0.0', date: 'Nov 2026', items: ['First release: punch clock, OCR, rule-based attendance, analytics & focus tools'] },
  ],
};

export function renderAbout(ctx) {
  /* 版本升级记录独立成页（#/about/changelog），关于页只展示最近 3 个版本 */
  if (ctx.route && ctx.route.sub === 'changelog') return renderChangelogPage(ctx);

  const view = ctx.container;
  const s = ctx.settings;
  const locale = ctx.locale === 'en' ? 'en' : 'zh';
  const logoHtml = brandMark(88, {
    logo: s.logo,
    logoPreset: s.logoPreset,
    rounded: 24,
  });

  const featuresHtml = FEATURES[locale].map((f) => `
    <div class="feature-card">
      <span class="feature-ic">${icon(f.icon, 18)}</span>
      <div class="feature-text">
        <div class="feature-title">${escapeHtml(f.title)}</div>
        <div class="feature-desc">${escapeHtml(f.desc)}</div>
      </div>
    </div>`).join('');

  // 最近版本：纵向时间轴（竖线 + 节点串联），完整记录见独立页
  const recentVersions = CHANGELOG[locale].slice(0, 3);
  const changelogHtml = recentVersions.map((c) => `
    <div class="changelog-item">
      <span class="changelog-node" aria-hidden="true"></span>
      <div class="changelog-head">
        <span class="changelog-version">v${escapeHtml(c.v)}</span>
        <span class="changelog-date">${escapeHtml(c.date)}</span>
      </div>
      <ul class="changelog-list">${c.items.map((it) => `<li>${escapeHtml(it)}</li>`).join('')}</ul>
    </div>`).join('');

  const issuesUrl = `${REPO_URL}/issues`;
  const releasesUrl = `${REPO_URL}/releases`;

  /* 安装到设备：按平台展示步骤与一键安装按钮 */
  const platform = detectInstallPlatform(typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const step = INSTALL[locale][platform] || INSTALL[locale].desktop;
  const shareDesc = INSTALL[locale].shareDesc;
  const desktopNote = INSTALL[locale].desktopNote;
  const installState = getInstallState();
  const installActionInner = (st) => {
    const action = st.installed
      ? `<span class="about-chip">${icon('check', 14)} ${escapeHtml(t('about.installDone'))}</span>`
      : st.canPrompt
        ? `<button type="button" class="btn btn-primary" data-act="install-pwa">${icon('download', 15)} ${escapeHtml(t('about.installBtn'))}</button>`
        : '';
    /* 提示与右侧卡一致放在按钮行下方，占满整列宽度保证单行 */
    const hint = (!st.installed && !st.canPrompt)
      ? `<p class="field-hint">${icon('info', 13)} ${escapeHtml(t('about.installUnsupported'))}</p>`
      : '';
    return `<div class="install-actions">${action}</div>${hint}`;
  };

  const installHtml = `
      <section class="card about-card">
        <div class="about-sec-head">
          <h2 class="sc-title">${escapeHtml(t('about.installTitle'))}</h2>
          <p class="sc-sub">${escapeHtml(t('about.installSub'))}</p>
        </div>
        <div class="install-grid">
          <div class="install-col">
            <div class="install-col-title">${icon(platform === 'desktop' ? 'monitor' : 'smartphone', 15)} ${escapeHtml(step.title)}</div>
            <ol class="install-steps">${step.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>
            <div data-install-action>${installActionInner(installState)}</div>
          </div>
          <div class="install-col">
            <div class="install-col-title">${icon('link', 15)} ${escapeHtml(t('about.shareTitle'))}</div>
            <p class="install-share-desc">${escapeHtml(shareDesc)}</p>
            <div class="install-actions">
              <button type="button" class="btn btn-soft" data-act="copy-link">${icon('copy', 15)} ${escapeHtml(t('about.copyLink'))}</button>
              <a class="btn btn-soft" href="${escapeHtml(releasesUrl)}" target="_blank" rel="noopener noreferrer">${icon('download', 15)} ${escapeHtml(t('about.desktopBtn'))}</a>
            </div>
            <p class="field-hint">${icon('info', 13)} ${escapeHtml(desktopNote)}</p>
          </div>
        </div>
      </section>`;

  view.innerHTML = `
    <div class="view view-about">
      <section class="card about-card about-hero-card">
        <div class="about-hero">
          <span class="about-mark about-mark-lg">${logoHtml}</span>
          <div class="about-hero-text">
            <div class="about-name about-name-lg">${escapeHtml(t('app.name'))}</div>
            <div class="about-tag">${escapeHtml(t('about.lead'))}</div>
            <div class="about-version">${escapeHtml(t('app.version', { v: APP_VERSION }))}</div>
          </div>
          <div class="about-hero-side">
            <p class="about-desc">${escapeHtml(t('about.desc'))}</p>
            <div class="about-note">${icon('shieldCheck', 16)}<span>${escapeHtml(t('about.privacy'))}</span></div>
            <div class="about-meta">
              <span class="about-chip">${escapeHtml(t('about.license'))}</span>
            </div>
            <div class="about-actions about-hero-actions">
              <a class="btn btn-primary" href="${issuesUrl}" target="_blank" rel="noopener noreferrer">${icon('send', 15)} ${escapeHtml(t('about.feedbackBtn'))}</a>
              <a class="btn btn-soft" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">${icon('link', 15)} ${escapeHtml(t('about.repo'))}</a>
            </div>
          </div>
        </div>
      </section>

      <div class="about-row">
        <section class="card about-card">
          <div class="about-sec-head">
            <h2 class="sc-title">${escapeHtml(t('about.featuresTitle'))}</h2>
            <p class="sc-sub">${escapeHtml(t('about.featuresSub'))}</p>
          </div>
          <div class="feature-grid">${featuresHtml}</div>
        </section>

        <section class="card about-card">
          <div class="about-sec-head">
            <h2 class="sc-title">${escapeHtml(t('about.helpTitle'))}</h2>
            <p class="sc-sub">${escapeHtml(t('about.helpSub'))}</p>
          </div>
          <div class="help-list">
            ${HELP[locale].map((h) => `
            <div class="help-item">
              <div class="help-q">${icon('help', 14)}<span>${escapeHtml(h.q)}</span></div>
              <div class="help-a">${escapeHtml(h.a)}</div>
            </div>`).join('')}
          </div>
        </section>
      </div>

      ${installHtml}

      <section class="card about-card">
        <div class="about-sec-head">
          <h2 class="sc-title">${escapeHtml(t('about.changelogTitle'))}</h2>
          <p class="sc-sub">${escapeHtml(t('about.changelogSub'))}</p>
        </div>
        <div class="changelog">${changelogHtml}</div>
        <div class="changelog-more">
          <a class="btn btn-soft btn-sm" href="#/about/changelog">${icon('list', 15)} ${escapeHtml(t('about.changelogViewAll', { n: CHANGELOG[locale].length }))}</a>
        </div>
      </section>
    </div>`;

  /* 安装 / 分享交互：一键安装、复制链接；安装状态变化时原位刷新按钮区 */
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'install-pwa') {
      btn.disabled = true;
      const res = await triggerInstall();
      btn.disabled = false;
      if (!res.ok && res.reason !== 'dismissed') ctx.toast(t('about.installUnsupported'), 'info');
    } else if (act === 'copy-link') {
      const ok = await copyShareLink(shareableUrl());
      ctx.toast(ok ? t('about.linkCopied') : t('about.copyFailed'), ok ? 'success' : 'error');
    }
  };

  const offInstall = onInstallStateChange((st) => {
    const box = view.querySelector('[data-install-action]');
    if (!box) return;
    box.innerHTML = installActionInner(st);
  });

  return () => {
    offInstall();
    view.onclick = null;
  };
}

/** 完整版本升级记录页（#/about/changelog）：单列时间线，可回关于页或去 GitHub Releases */
function renderChangelogPage(ctx) {
  const view = ctx.container;
  const locale = ctx.locale === 'en' ? 'en' : 'zh';
  const list = CHANGELOG[locale];
  const releasesUrl = `${REPO_URL}/releases`;
  const itemsHtml = list.map((c) => `
    <div class="changelog-item">
      <span class="changelog-node" aria-hidden="true"></span>
      <div class="changelog-head">
        <span class="changelog-version">v${escapeHtml(c.v)}</span>
        <span class="changelog-date">${escapeHtml(c.date)}</span>
      </div>
      <ul class="changelog-list">${c.items.map((it) => `<li>${escapeHtml(it)}</li>`).join('')}</ul>
    </div>`).join('');

  view.innerHTML = `
    <div class="view view-changelog">
      <div class="changelog-toolbar">
        <a class="btn btn-ghost btn-sm" href="#/about">${icon('chevronLeft', 15)} ${escapeHtml(t('about.changelogBack'))}</a>
        <span class="flex-spacer"></span>
        <a class="btn btn-soft btn-sm" href="${escapeHtml(releasesUrl)}" target="_blank" rel="noopener noreferrer">${icon('download', 15)} ${escapeHtml(t('about.changelogReleases'))}</a>
      </div>
      <section class="card about-card">
        <div class="about-sec-head">
          <h2 class="sc-title">${escapeHtml(t('about.changelogTitle'))}</h2>
          <p class="sc-sub">${escapeHtml(t('about.changelogPageSub', { n: list.length, v: APP_VERSION }))}</p>
        </div>
        <div class="changelog changelog-full">${itemsHtml}</div>
      </section>
    </div>`;
  view.onclick = null;
  return () => { view.onclick = null; };
}

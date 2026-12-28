# 考勤统计助手

> 把打卡截图变成可信的工时数据，让每一分钟算得清、漏不掉。

一款**本地优先**的个人考勤工作台：纯前端 PWA + 零依赖本机提醒服务。没有账号、没有服务器、没有埋点——打卡记录、规则设置与截图识别全部发生在你自己的设备上。为仍然需要手动统计工时的职场人准备。

- 在线试用（GitHub Pages）：<https://stellar1024.github.io/attendance-assistant/>
- 源码仓库：<https://github.com/stellar1024/attendance-assistant>
- 许可协议：[MIT-NC](#许可协议mit-nc)（MIT + 非商业限制）

![工作台 · 浅色主题](docs/screenshots/02-dashboard-light.png)

## 为什么是它

| 常见痛点 | 这里的做法 |
| --- | --- |
| 打卡 App 只给流水，不算「差多少」 | 按你的上下班、弹性、休息、请假规则逐日算出实际工时、应出勤、差额、加班与推荐下班时间 |
| 打卡截图要一条条抄 | 拖入 / 多选 / 粘贴截图，在浏览器本地用 Tesseract.js 批量 OCR，低置信度自动标黄、缺日期禁止写入 |
| 在线工具要登录、要上传 | 纯前端 + IndexedDB，断网可用；本机服务只监听 `127.0.0.1`，不向外发送任何数据 |
| 计时结束、下班提醒总被页面切走 | 本机服务到点直接触发系统通知（Windows Toast / macOS 通知中心），页面关掉也不会丢 |
| 规则像黑盒，数字对不上 | 8 条计算口径写死并公开，每条记录都能展开逐步明细；改规则、改记录立即重算 |

## 功能一览

**双通道录入**

- 手动填写上下班、休息时段、备注；一键上下班打卡；补录任意日期。
- 拖拽 / 多选 / 粘贴打卡截图，本地 OCR 批量识别日期与上下班时间；逐张可校正字段、查看原始识别文本与置信度。
- 写入前给出三条保护：低置信度或缺少日期标记为「待核对」且禁止提交；已有记录的日期提示冲突（默认跳过，可切换为覆盖）；人工补全日期后自动解除待核对。
- 请假支持年假、调休、事假、病假、其他；支持全天、上午、下午与自定义时段；也支持强制休息日 / 工作日。

**规则化考勤**

- 配置上下班时间、弹性截止、午休开关与时段、标准工时、发薪日与顺延规则、加班起算阈值、加班是否计入总量、每周工作日。
- 可按日期范围设置不同工时标准（例如暑期 7 小时）；内置 2025–2027 年中国法定节假日与调休工作日，可自由增删。
- 自动判定：正常、迟到、早退、迟到且早退、工时不足、缺卡、缺勤、加班、请假、休息、法定节假日、进行中、未到日期。
- 统计起始日之前无记录的日期不计缺勤，避免刚上手就满屏「缺勤」。

**多视图工作台**

- **工作台**：今日打卡与实时进度环、推荐下班与剩余时间、本月概览（计入工时 / 结余 / 出勤天数 / 加班）、本月日历（按状态着色）、发薪倒计时、即将到来的假期与调休、快捷链接（默认含企业微信、飞书、钉钉、个税）。
- **考勤记录**：日历 / 表格双视图，月份切换、全部 / 异常 / 请假 / 加班 / 正常筛选；表格支持排序、备注与计算明细。
- **统计分析**：ECharts 月度与年度视图；总工时、日均工时、加班时长、异常天数、出勤天数、请假 / 调休；工时趋势（柱状 + 应出勤虚线）、状态占比环形图、出勤洞察、请假构成。
- **效率工具**：番茄钟（25 / 5 / 15，自动循环与专注计数）、倒计时（快捷 5 / 10 / 15 / 30 分钟）、上下班提醒、一键锁屏隐私遮罩。
- **设置**：考勤规则、外观与品牌（浅色 / 深色 / 跟随系统、中英双语、自定义 Logo）、快捷链接、数据与备份、通知服务。

**数据与隐私**

- IndexedDB 本地存储；Service Worker 预缓存全部外壳与依赖，离线可用。
- JSON 备份导出（含设置与记录）与恢复（合并 / 覆盖）、CSV 导出（UTF-8 BOM，19 列，含判定文本）、清空记录、恢复出厂设置、一键载入演示数据、申请持久化存储。
- 无账号、无遥测、无第三方请求；OCR 语言包与 ECharts 均随项目本地托管。

**体验**

- 克制、清晰的 Apple 风界面：统一的圆角、层次与留白；浅色 / 深色两套语义化设计令牌。
- 中英双语（界面文案完全对称）、响应式布局（桌面侧栏 / 移动端抽屉）、键盘可达（跳转链接、弹窗焦点圈定、Esc 关闭）、`prefers-reduced-motion` 降级。
- PWA：可安装到桌面 / 主屏幕，带应用图标、启动画面与离线回退。

## 快速开始

### 方式一：本机服务（推荐）

需要 [Node.js](https://nodejs.org/) 18 或更高版本，**无需 `npm install`**（零依赖）。

```bash
node server/local-service.mjs          # 启动并自动打开浏览器 http://127.0.0.1:47821
# 或
npm start
# 只启动不打开浏览器
npm run serve
```

服务同时做三件事：托管这个纯前端应用、准点触发系统通知、在页面打开时提供本机 API。已在运行时会直接打开现有页面而不会报错。

常用参数：`--port 47821`、`--no-open`、`--data-dir <目录>`；等价环境变量 `AA_PORT`、`AA_NO_OPEN=1`、`AA_DATA_DIR`、`AA_NO_SYSTEM_NOTIFY=1`（只写日志不弹系统通知，便于测试）。

### 方式二：桌面启动器

仓库附带了简单的启动脚本，适合把项目目录放在固定位置后日常使用（例如 `D:\apps\attendance-assistant` 或 `~/apps/attendance-assistant`）。

**Windows**

- 双击 `launchers\windows\AttendanceAssistant.bat`（需要已安装 Node 18+）。
- 想要桌面图标：右键 `launchers\windows\CreateDesktopShortcut.ps1` →「使用 PowerShell 运行」，会在桌面创建「考勤统计助手」快捷方式，最小化启动、使用应用图标。

**macOS**

```bash
chmod +x launchers/macos/AttendanceAssistant.command   # 首次需要
open launchers/macos/AttendanceAssistant.command       # 或双击
```

首次启动若被系统拦截，请在「系统设置 → 隐私与安全性」中允许，或右键选择「打开」。

> 启动器只负责拉起本机服务；浏览器页面由服务自动打开。开机自启可把上述脚本（或快捷方式）加入系统的启动项。本机服务不会自动请求开机启动权限。

### 方式三：直接打开 / 作为 PWA 使用

- **在线**：访问 <https://stellar1024.github.io/attendance-assistant/>。此时没有本机服务，计时与提醒退化为页面内浏览器通知（页面需保持打开）；首次访问后会缓存全部资源，可离线使用。
- **本地静态**：直接用浏览器打开 `index.html` 也能完整使用（同样退化为浏览器通知）。建议通过本机服务访问，以便支持 Service Worker 离线与系统通知。
- **安装为应用**：在 Chrome / Edge 地址栏点击「安装」，或 Safari「添加到程序坞 / 主屏幕」。

## 计算口径（8 条）

所有数字都由下面 8 条规则直接算出，界面内「计算口径与关于」弹窗与本文件保持一致。

1. **标准工时**：分时段工时标准优先于默认标准；周末与法定节假日为 0，调休工作日按正常工作日计算。
2. **实际工时**：实际工时 = 下班 − 上班 − 休息时段 − 与请假重叠的时段。同一分钟最多扣一次，按分钟计算。
3. **应出勤**：应出勤 = 标准工时 − 当日请假分钟数（仅工作日扣减）。全天请假等于标准工时，上午、下午与自定义时段按实际覆盖时长计算（午休不计入请假）。
4. **加班**：工作日加班 = max(0, 实际工时 − 应出勤)，且需达到「加班起算阈值」（默认 30 分钟）才计入加班；休息日与法定节假日的全部实际工时都算加班。
5. **计入总量与差额**：「加班计入总量」开启时，计入工时 = 实际工时；关闭时，工作日计入 = min(实际工时, 应出勤)，休息日计入 = 0。差额 = 计入工时 − 应出勤。
6. **迟到**：上班打卡晚于弹性截止即迟到。弹性截止前的到岗不计迟到，但需要坐满标准工时，推荐下班会相应顺延。若请假覆盖弹性截止，则顺延至请假（含紧邻午休）结束。
7. **早退**：下班打卡早于正常下班参照点即早退。参照点 = min(设定下班时间, 上班时间 + 标准工时 + 休息时长)。若请假覆盖参照点，则提前至请假开始时刻。
8. **结算与推荐下班**：只把过去日期和今天已完成打卡（或全天请假）的日期计入结余，避免白天误报欠工时。推荐下班 = 从上班打卡起，跳过休息与请假，累计完成应出勤的最早时刻，且不早于当日正常下班参照点。

这些规则都能在「设置 → 考勤规则」里调整；口径固定、结果可复现，没有隐藏系数。

## 截图识别（本地 OCR）是怎么工作的

1. 浏览器内用 Canvas 对待识别图片做预处理（缩放、灰度、对比度、浅色反色等），再交给 **Tesseract.js 6** 识别。Worker、WASM 核心与 `eng` / `chi_sim` 语言包都在 `vendor/tesseract/`，**不访问任何外部 CDN**。
2. `js/ocr-parser.js` 把识别文本解析为 `日期 / 上班 / 下班`，并分清「明确标注」与「按先后顺序推断」。支持 `2026-12-26`、`2026年12月26日`、`2026/12/26`、`20261226`、`12月24日` 等写法，以及 `09:04`、`9点4分`、`18时12分` 等时间写法。
3. 综合 Tesseract 置信度与解析完整度给出三级结论：
   - **可直接写入（高）**：日期有效且不晚于今天、上下班明确、OCR 置信度 ≥ 80。
   - **建议核对（中）**：缺少下班时间、时间由位置推断、OCR 置信度 62–79。
   - **必须核对（低）**：缺少日期 / 缺上班时间 / 日期晚于今天 / 下班不晚于上班 / OCR 置信度 < 62。低置信度记录默认标黄并禁用提交，人工确认或补全后解除。
4. 提交时按策略处理与已有记录的冲突：**跳过**（默认，只写入不冲突的记录，全部冲突时不可提交）或**覆盖**（用 OCR 结果替换已有记录，来源标记为 `ocr`）。提交后自动切到表格视图并定位当月，方便逐条核对。

想自己试一遍？仓库自带了测试样本与生成脚本：

```bash
python3 tests/make-ocr-fixtures.py   # 生成 5 张合成打卡截图到 tests/fixtures/
```

真实浏览器内的识别流程见 `tests/e2e.py` 第 4 节（4 张截图批量识别、覆盖策略、缺日期待核对）。

## 本机提醒服务

`server/local-service.mjs` 是一个零依赖的 Node 脚本，只监听 `127.0.0.1`（默认端口 `47821`）。

| 能力 | 说明 |
| --- | --- |
| 静态托管 | 托管前端所需的 `index.html`、`sw.js`、`css/`、`js/`、`vendor/`、`icons/`、`docs/`；其他项目文件（`server/`、`tests/`、`package.json` 等）不对外提供，并拒绝路径穿越与隐藏文件 |
| 提醒调度 | 每秒检查一次任务：`weekly`（本地时间 `HH:mm` + 星期几，同一分钟只触发一次）与 `once`（到点触发并自动清理，超过 15 分钟的过期任务静默丢弃） |
| 系统通知 | Windows：PowerShell + WinRT `ToastNotificationManager`；macOS：`osascript display notification`；Linux：`notify-send`（可选） |
| 补发机制 | 页面开着时，计时器可能先于服务轮询结束并同步掉任务；服务会补发「刚刚到期却被移除」的一次性任务，并用 `fired.json` 去重，避免漏通知或重复通知 |
| 离线兜底 | 页面检测不到服务时，退化为页面内的浏览器通知与页内提示音；页面顶栏与工具页会明确显示当前是「本机服务运行中」还是「未连接」 |
| 数据目录 | Windows `%APPDATA%\attendance-assistant`；macOS `~/Library/Application Support/attendance-assistant`；Linux `$XDG_CONFIG_HOME/attendance-assistant` 或 `~/.config/attendance-assistant`。内含 `jobs.json`（当前任务）、`fired.json`（触发去重记录）、`notifications.log`（JSONL 通知日志） |

**HTTP API**（全部返回 JSON；仅对本机来源、`file://`（`Origin: null`）与 `https://*.github.io` 回显 CORS 头）

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/health` | `{ app, ok, platform, version, port, now }`，前端据此判断服务是否在线 |
| `GET /api/jobs` | 当前任务列表 |
| `POST /api/jobs/sync` | 用前端计算好的完整任务列表替换服务端任务（提醒 + 进行中的番茄钟 / 倒计时）。非法任务会被丢弃，重复 `id` 只保留第一条 |
| `POST /api/notify` | 发送一条测试通知（写入日志，`jobId: "test"`） |

前端与服务的联动在 `js/notify.js` 与 `js/app.js` 中：页面启动即检查服务，之后每 15 秒同步一次任务；页面本身由本机服务托管时（任意端口）自动与同源服务通信；从 GitHub Pages 或 `file://` 打开时默认连接 `http://127.0.0.1:47821`，可在设置里修改。

## 目录结构

```text
attendance-assistant/
├── index.html                  # 应用外壳（静态骨架 + 图标占位 + i18n 标记）
├── manifest.webmanifest        # PWA 清单
├── sw.js                       # Service Worker：预缓存、缓存优先、离线回退
├── css/
│   ├── base.css                # 设计令牌、基础组件、壳层、弹窗、锁屏
│   └── views.css               # 五个视图与组件的样式、响应式
├── js/
│   ├── app.js                  # 主控：路由/壳层/主题/语言/服务轮询/计时/提醒/锁屏/引导/备份
│   ├── calc.js                 # 纯函数计算引擎（8 条口径、汇总、发薪日、节假日分组）
│   ├── ocr-parser.js           # OCR 文本 → 日期/上下班时间 + 置信度分级（纯函数）
│   ├── ocr.js / ocr-modal.js   # Tesseract 封装、图像预处理、批量识别弹窗
│   ├── record-editor.js        # 记录编辑弹窗（打卡、请假时段、计算明细）
│   ├── runtime.js              # 番茄钟 / 倒计时状态机与本地持久化
│   ├── notify.js               # 本机服务检测、任务构建与同步、浏览器通知兜底
│   ├── db.js                   # IndexedDB 封装、备份载荷与校验
│   ├── defaults.js             # 默认设置、自定义 Logo / 链接、归一化
│   ├── holidays-data.js        # 内置 2025–2027 节假日与调休（holiday-cn）
│   ├── demo.js                 # 演示数据生成（覆盖一年、含分时段标准）
│   ├── i18n.js / icons.js / ui.js
│   └── views/                  # dashboard / records / analytics / tools / settings
├── vendor/                     # 本地化的 ECharts 5.6 与 Tesseract.js 6（含语言包）
├── icons/                      # PWA 图标（192/512/maskable/apple-touch/favicon.ico）与 icon.svg
├── scripts/generate-icons.py   # 用 Pillow 重新生成全部图标
├── server/local-service.mjs    # 零依赖本机服务：静态托管 + 调度 + 系统通知 + API
├── launchers/
│   ├── windows/                # AttendanceAssistant.bat、CreateDesktopShortcut.ps1
│   └── macos/                  # AttendanceAssistant.command
├── tests/
│   ├── run.mjs                 # 单元测试（node tests/run.mjs / npm test）
│   ├── e2e.py                  # 端到端验收（Playwright + Chromium）
│   ├── make-ocr-fixtures.py    # 生成 OCR 测试样本
│   └── fixtures/               # 5 张合成打卡截图
└── docs/screenshots/           # 界面截图（由端到端测试生成）
```

## 数据、备份与迁移

- **存储位置**：浏览器 IndexedDB 数据库 `attendance-assistant`（`records` 以日期为主键，`settings` 存一份应用设置），运行时计时器另存于 `localStorage`（`aa_runtime_v1`）。
- **JSON 备份**：`{ app: "attendance-assistant", schema: 1, appVersion, exportedAt, settings, records }`。恢复时先展示备份摘要（记录数、时间范围、是否含设置），再选择**合并**（保留当前设置，用备份补齐 / 覆盖同日期记录）或**覆盖**（整体替换）。缺少字段的旧备份会经过 `normalizeSettings` 与记录清洗后导入。
- **CSV 导出**：UTF-8 BOM + CRLF，19 列——日期、星期、日期类型、日历类型、上班、下班、休息(分钟)、实际工时(分钟)、应出勤(分钟)、计入工时(分钟)、差额(分钟)、加班(分钟)、迟到(分钟)、早退(分钟)、请假类型、请假(分钟)、判定、备注、来源；可导出某一年或全部。
- **清空 / 恢复出厂**：清空记录保留全部规则与设置；恢复出厂重置设置并清空记录（不再弹出首次引导）。导出后会记录「上次备份时间」，超过 14 天未备份时工作台会给出温和提醒。
- **迁移到另一台设备**：导出 JSON → 在新设备导入（覆盖）即可。

> 浏览器存储属于「本机数据」：清理站点数据、使用隐私模式或更换浏览器配置都会导致数据不可见。请定期导出 JSON 备份；可在设置中申请持久化存储以降低被自动清理的风险。

## 测试

```bash
npm test                  # 单元测试：44 项（零依赖，约 7 秒，含真实启动本机服务验证调度与安全）
python3 tests/e2e.py      # 端到端验收：110 项（Playwright + Chromium，约 80 秒）
python3 tests/e2e.py --no-shots               # 不重新生成截图
python3 tests/e2e.py --url http://127.0.0.1:47821/   # 对已启动的服务运行
```

- **单元测试** `tests/run.mjs`：时间 / 日期工具；计算引擎 20 余个场景（标准日、迟到、弹性、早退、加班阈值与计入总量、全天 / 半天 / 自定义请假、休息时段覆盖、周末 / 法定节假日 / 调休、分时段标准、未结算 / 未来 / 缺勤 / 缺卡 / 时间倒置、统计起始日、区间汇总、发薪日顺延、节假日分组、日历网格）；OCR 解析与置信度分级；设置归一化、备份校验；番茄钟 / 倒计时状态机与持久化；本机服务的健康检查、任务同步、每周与一次性调度、补发去重、CORS、路径穿越与内部文件保护、静态资源。
- **端到端验收** `tests/e2e.py`：自动用临时端口与临时数据目录启动服务，覆盖首次引导、打卡、编辑与计算明细、补录与请假、真实 Tesseract OCR（4 张样本 + 覆盖策略 + 待核对）、表格筛选、统计图表浅 / 深色、番茄钟 / 倒计时 / 提醒 / 锁屏与本机服务通知日志联动、设置各标签页、JSON 备份 / 恢复、CSV 校验、清空 / 演示 / 恢复出厂、中英切换、离线刷新（Service Worker）、移动端 390×844 各页无横向溢出且控制台零错误；同时把截图写入 `docs/screenshots/`。
- 端到端测试依赖 Python 3、`playwright`（含 Chromium）与 Node 18+；单元测试只需要 Node 18+。

## 文档截图

| | |
| --- | --- |
| ![首次引导](docs/screenshots/01-onboarding.png) | ![深色工作台](docs/screenshots/03-dashboard-dark.png) |
| 首次引导（三步完成初始规则） | 工作台 · 深色主题 |
| ![记录编辑与计算明细](docs/screenshots/04-record-editor.png) | ![OCR 核对](docs/screenshots/05-ocr-review.png) |
| 记录编辑与逐步计算明细 | 批量 OCR 结果核对（置信度、冲突与待核对） |
| ![记录日历](docs/screenshots/06-records-calendar.png) | ![记录表格](docs/screenshots/07-records-table.png) |
| 考勤记录 · 日历视图 | 考勤记录 · 表格视图 |
| ![统计分析](docs/screenshots/08-analytics-light.png) | ![效率工具](docs/screenshots/10-tools.png) |
| 统计分析（ECharts 趋势与状态占比） | 效率工具（番茄钟 / 倒计时 / 提醒 / 锁屏） |
| ![设置](docs/screenshots/11-settings-rules.png) | ![锁屏](docs/screenshots/14-lock-screen.png) |
| 设置 · 考勤规则与节假日 | 一键锁屏 |
| ![移动端工作台](docs/screenshots/20-mobile-dashboard.png) | ![移动端工具](docs/screenshots/23-mobile-tools.png) |
| 移动端工作台 | 移动端效率工具 |
| ![英文工作台](docs/screenshots/24-english-dashboard.png) | ![数据与备份](docs/screenshots/13-settings-data.png) |
| 英文界面 | 设置 · 数据与备份 |

更多截图（深色统计、年度视图、外观与语言、演示数据表格、移动端抽屉 / 表格 / 统计 / 设置、英文设置）见 [`docs/screenshots/`](docs/screenshots/)。

## 已知限制与设计取舍

- **不替你做决定**：应用不读取任何考勤系统接口，所有数据来自你的手动录入或截图识别；识别结果始终可编辑，低置信度必须人工确认。
- **不做云同步**：多设备之间通过 JSON 备份迁移；这是隐私优先的直接结果。
- **系统通知取决于运行环境**：Windows Toast 依赖系统通知权限（专注助手 / 勿扰模式开启时可能被静音或折叠），macOS 通知依赖「脚本编辑器 / osascript」的通知权限；Linux 需要安装 `notify-send`。通知失败只写日志，不影响应用本身。设置页提供「发送测试通知」用于自检。
- **OCR 精度**：对清晰的中文打卡截图（日期、上下班时间、标签）效果良好；深色模式截图会自动预处理，但严重模糊、倾斜或特殊字体的截图可能只识别出部分字段——这类结果会被标为待核对，不会静默写入。
- **半天请假口径**：上午请假按 09:00–12:00（3 小时）扣减，下午请假按 13:00–18:00（5 小时）扣减，午休不计入请假；推荐下班不会早于请假结束。这是固定的透明口径，可在计算明细里核对。
- **PWA 安装与离线**：Service Worker 只在 `https` 或 `localhost / 127.0.0.1` 生效；`file://` 直接打开时不注册 Service Worker，但除离线缓存外的全部功能仍可用。
- **浏览器兼容**：面向近两年的 Chrome / Edge / Safari / Firefox；不支持 IE。数据只存在于当前浏览器，不同浏览器之间互不可见。

## 许可协议（MIT-NC）

本项目采用 **MIT License + 非商业限制（MIT-NC）**：

- 你可以自由使用、复制、修改、合并、发布与分发本项目，包括用于个人学习、个人考勤管理与非营利用途；
- **不得将本项目或其衍生作品用于任何商业目的**（包括但不限于对外收费、商业产品集成、企业内部商业部署、提供付费托管或咨询服务），除非事先取得作者的书面许可；
- 保留版权声明与许可声明，软件按「原样」提供，不附带任何明示或暗示的担保。

完整条款见 [`LICENSE`](LICENSE)。

## 致谢与数据来源

- 节假日与调休数据：[NateScarlet/holiday-cn](https://github.com/NateScarlet/holiday-cn)（整理自国务院办公厅通知），已内置于 `js/holidays-data.js`，可在应用内增删。
- [Tesseract.js](https://github.com/naptha/tesseract.js)（Apache-2.0）与 [ECharts](https://echarts.apache.org/)（Apache-2.0）按各自许可随项目分发于 `vendor/`。
- 图标由 `scripts/generate-icons.py` 绘制，字体与界面未打包任何第三方视觉资源。

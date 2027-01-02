/** 线性图标集（24×24，圆角描边，风格接近 SF Symbols / Lucide） */
const P = {
  dashboard: '<rect x="3" y="3" width="7.5" height="8.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="5" rx="2"/><rect x="13.5" y="11" width="7.5" height="10" rx="2"/><rect x="3" y="14.5" width="7.5" height="6.5" rx="2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3.5"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  timer: '<circle cx="12" cy="13" r="8.5"/><path d="M12 9v4.2l2.8 1.8M9 2h6M12 2v2.5"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.7 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.7a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.3 9c.22.63.8 1.03 1.47 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.97z"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/>',
  moon: '<path d="M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a.6.6 0 0 0-.8-.7A9.4 9.4 0 1 0 21.2 15a.6.6 0 0 0-.7-.8z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.7 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.7-3.8-9S9.4 5.6 12 3z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  camera: '<path d="M4 8.5h3l1.3-2h7.4l1.3 2h3A1.5 1.5 0 0 1 21.5 10v8A2 2 0 0 1 19.5 20h-15A2 2 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5z"/><circle cx="12" cy="14" r="3.4"/>',
  upload: '<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5M4 16.5V19a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2.5"/>',
  /* 导入：箭头朝下落入托盘，与「导出 / 下载」朝同一方向，语义为把文件收进应用 */
  import: '<path d="M12 4v11.5M7.3 10.8 12 15.5l4.7-4.7M4 16.5V19a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2.5"/>',
  download: '<path d="M12 4v12M7.5 11.5 12 16l4.5-4.5M4 17v2a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2"/>',
  shield: '<path d="M12 2.8 4.5 5.7v5.6c0 4.6 3.1 8.2 7.5 9.9 4.4-1.7 7.5-5.3 7.5-9.9V5.7L12 2.8z"/><path d="m8.8 12 2.2 2.2 4.3-4.4"/>',
  shieldCheck: '<path d="M12 2.8 4.5 5.7v5.6c0 4.6 3.1 8.2 7.5 9.9 4.4-1.7 7.5-5.3 7.5-9.9V5.7L12 2.8z"/><path d="m8.6 12.1 2.3 2.3 4.5-4.6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.2 2"/>',
  /* 侧栏折叠：左侧导航面板 + 向左箭头（收起方向），折叠后由 CSS 镜像为展开箭头 */
  panelLeft: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16M15.5 9.5 13 12l2.5 2.5"/>',
  chevronLeft: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
  chevronRight: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
  chevronDown: '<path d="m5.5 9.5 6.5 6.5 6.5-6.5"/>',
  chevronUp: '<path d="m5.5 14.5 6.5-6.5 6.5 6.5"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  trash: '<path d="M4 7h16M9 7V4.8A1.3 1.3 0 0 1 10.3 3.5h3.4A1.3 1.3 0 0 1 15 4.8V7M6.5 7l.9 12.1a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v5.5M14 11v5.5"/>',
  edit: '<path d="M4 20h4.2L19.5 8.7a2 2 0 0 0 0-2.8l-1.4-1.4a2 2 0 0 0-2.8 0L4 15.8V20z"/><path d="m13.8 6 4.2 4.2"/>',
  alert: '<path d="M12 3.3 2.7 19.2a1.2 1.2 0 0 0 1 1.8h16.6a1.2 1.2 0 0 0 1-1.8L12 3.3z"/><path d="M12 9.5v4.8M12 17.4h.01"/>',
  alertTriangle: '<path d="M12 3.3 2.7 19.2a1.2 1.2 0 0 0 1 1.8h16.6a1.2 1.2 0 0 0 1-1.8L12 3.3z"/><path d="M12 9.5v4.8M12 17.4h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6h.01"/>',
  bolt: '<path d="M13.2 2.5 4.8 13.4h6l-1 8.1 8.4-11h-6l1-8z"/>',
  lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10M12 14.2v2.3"/>',
  bell: '<path d="M18 8.6a6 6 0 1 0-12 0c0 6-2.5 7.4-2.5 7.4h17S18 14.6 18 8.6z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
  play: '<path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11.4-7.2a.8.8 0 0 0 0-1.4L8.7 4.1a.8.8 0 0 0-1.2.7z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
  rotate: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.4"/><path d="M3.5 3.8v4.6h4.6"/>',
  coffee: '<path d="M4 8.5h13v6.2a4.3 4.3 0 0 1-4.3 4.3H8.3A4.3 4.3 0 0 1 4 14.7V8.5zM17 10h1.5a2.7 2.7 0 0 1 0 5.4H17M7 3.5v2.2M11 3.5v2.2"/>',
  link: '<path d="M10 13.5a4.2 4.2 0 0 0 5.9 0l3-3a4.2 4.2 0 0 0-5.9-5.9l-1.2 1.2"/><path d="M14 10.5a4.2 4.2 0 0 0-5.9 0l-3 3a4.2 4.2 0 0 0 5.9 5.9l1.2-1.2"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-10z"/><path d="M4 8h16M15.5 13.5h2.2"/>',
  flag: '<path d="M5 21V4M5 4.5c4.5-2.5 8.5 2.5 14 0v9c-5.5 2.5-9.5-2.5-14 0"/>',
  file: '<path d="M6 3.5h7.5L19 9v10a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1-1.5z"/><path d="M13.5 3.5V9H19M8.5 13h7M8.5 16.5h5"/>',
  printer: '<path d="M7 8V4h10v4M7 17H5.5A1.5 1.5 0 0 1 4 15.5v-5A1.5 1.5 0 0 1 5.5 9h13a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H17"/><rect x="7" y="14" width="10" height="6.5" rx="1.2"/>',
  cloudOff: '<path d="M3 3l18 18M8.3 5.6A6 6 0 0 1 18 9.5a4.5 4.5 0 0 1 2.7 7.4M17.5 19H6.8A4.8 4.8 0 0 1 5.6 9.5"/>',
  monitor: '<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  smartphone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  arrowUp: '<path d="M12 19V5M6.5 10.5 12 5l5.5 5.5"/>',
  arrowDown: '<path d="M12 5v14M6.5 13.5 12 19l5.5-5.5"/>',
  arrowUpRight: '<path d="M7 17 17 7M8.5 7H17v8.5"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M7 12h10"/>',
  sparkles: '<path d="m12 3 1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7L12 3zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15zM5 15l.7 1.8 1.8.7-1.8.7L5 20l-.7-1.8-1.8-.7 1.8-.7L5 15z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 13.5V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V8a1.5 1.5 0 0 1 1.5-1.5H10"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.7"/><path d="m3.5 17 5.2-4.8 4 3.6 3.2-2.8 4.6 4"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.5 3.3M6.2 7.3A16.7 16.7 0 0 0 2.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.1-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  volume: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18"/>',
  list: '<path d="M8.5 6.5H21M8.5 12H21M8.5 17.5H21M3.5 6.5h.01M3.5 12h.01M3.5 17.5h.01"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1l2.6 2.5"/><path d="M20.5 3.8v4.6h-4.6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.2a2.8 2.8 0 1 1 4.5 2.3c-1.1.8-1.8 1.4-1.8 2.5M12 17.3h.01"/>',
  key: '<circle cx="8" cy="15.5" r="4"/><path d="m11 12.5 8.5-8.5M16.5 7l3 3M14 9.5l2 2"/>',
  database: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6M4 11.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  hardDrive: '<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M2.5 13h19M17 16.5h.01M14 16.5h.01"/>',
  wifi: '<path d="M2.5 8.8a14 14 0 0 1 19 0M5.8 12.3a9.2 9.2 0 0 1 12.4 0M9 15.7a4.5 4.5 0 0 1 6 0"/><circle cx="12" cy="19.2" r=".8" fill="currentColor" stroke="none"/>',
  wifiOff: '<path d="M3 3l18 18M8.5 9.5a9.2 9.2 0 0 1 9.7 2.8M5.8 12.3c1-1 2.2-1.7 3.5-2.1M9 15.7a4.5 4.5 0 0 1 6 0"/><circle cx="12" cy="19.2" r=".8" fill="currentColor" stroke="none"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.2 2.8 2.8 5.3-5.5"/>',
  xCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  send: '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-8-8-4L21 3z"/>',
  sunrise: '<path d="M3 19h18M6.5 15.5a5.5 5.5 0 0 1 11 0M12 3v4M5 7l2 2M19 7l-2 2M2 12h2M20 12h2"/>',
  sunset: '<path d="M3 19h18M6.5 15.5a5.5 5.5 0 0 1 11 0M12 8V3M5 11 7 9M19 11l-2-2M2 13h2M20 13h2"/>',
  power: '<path d="M12 3v8M6.3 6.8a8 8 0 1 0 11.4 0"/>',
  leaf: '<path d="M20 4C10 4 4 8.5 4 15.5c0 1.6.4 3 1 4.2C6.5 14 10 10.5 15 9c-4.2 2.2-7.4 5.7-9 11 11.5 1.5 15-6.5 14-16z"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  grip: '<circle cx="9" cy="6" r="1.35" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.35" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.35" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.35" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.35" fill="currentColor" stroke="none"/>',
};

export function icon(name, size = 20, strokeWidth = 1.75, className = '') {
  const body = P[name] || P.info;
  return `<svg class="ico ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/**
 * 内置 Logo 标识组：同一套深松石 / 奶油 / 琥珀配色，覆盖时钟、日历、进度、日出、
 * 公文包、叶片、罗盘、层叠与沙漏九种语义。默认第一项「经典时钟」保持原有外观。
 */
/* 低对比度柔和配色：浅色底 + 中间调描边，与各主题色不冲突 */
export const LOGO_PRESETS = [
  {
    id: 'classic',
    nameKey: 'logo.classic',
    bg: '#E9F0EB',
    body: `
      <circle cx="32" cy="33" r="17.5" stroke="#6F9083" stroke-width="4"/>
      <path d="M32 22.5V33l7.2 4.4" stroke="#6F9083" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="45.5" cy="18.5" r="4.5" fill="#B9D489"/>
      <path d="M12.5 50.5h39" stroke="#6F9083" stroke-width="3" stroke-linecap="round" opacity=".32"/>`,
  },
  {
    id: 'calendar',
    nameKey: 'logo.calendar',
    bg: '#E7F0EE',
    body: `
      <rect x="14" y="17" width="36" height="34" rx="8" stroke="#6B9089" stroke-width="4"/>
      <path d="M14 27h36M23 12v9M41 12v9" stroke="#6B9089" stroke-width="4" stroke-linecap="round"/>
      <path d="m23.5 39 6 6L41 33.5" stroke="#A8CFC4" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    id: 'ring',
    nameKey: 'logo.ring',
    bg: '#E9EEF3',
    body: `
      <circle cx="32" cy="32" r="18" stroke="#71879C" stroke-width="4" opacity=".35"/>
      <path d="M32 14a18 18 0 1 1-15.6 27" stroke="#71879C" stroke-width="4.5" stroke-linecap="round"/>
      <circle cx="32" cy="32" r="4.5" fill="#A5BCD2"/>`,
  },
  {
    id: 'sunrise',
    nameKey: 'logo.sunrise',
    bg: '#EEF0E6',
    body: `
      <path d="M8 44h48" stroke="#8C9570" stroke-width="4" stroke-linecap="round" opacity=".4"/>
      <path d="M17 44a15 15 0 0 1 30 0" stroke="#8C9570" stroke-width="4" stroke-linecap="round"/>
      <path d="M32 12v8M14 22l5.5 5.5M50 22l-5.5 5.5" stroke="#C2CC93" stroke-width="4" stroke-linecap="round"/>
      <path d="M23 50h18" stroke="#8C9570" stroke-width="3" stroke-linecap="round" opacity=".32"/>`,
  },
  {
    id: 'briefcase',
    nameKey: 'logo.briefcase',
    bg: '#EAEEF3',
    body: `
      <rect x="11" y="21" width="42" height="29" rx="8" stroke="#77889D" stroke-width="4"/>
      <path d="M24 21v-5a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v5M11 34h42" stroke="#77889D" stroke-width="4" stroke-linecap="round"/>
      <circle cx="32" cy="34" r="5.5" fill="#AABDD0"/>
      <path d="M32 31v3l2 1.4" stroke="#77889D" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  {
    id: 'leaf',
    nameKey: 'logo.leaf',
    bg: '#E8F0EA',
    body: `
      <path d="M50 13C30 13 15 22 15 37c0 7.5 5 12.5 12.5 12.5C41.5 49.5 50 35 50 13z" stroke="#729079" stroke-width="4" stroke-linejoin="round"/>
      <path d="M18 48c8-8 16-14 26-18" stroke="#B2CE8E" stroke-width="4" stroke-linecap="round"/>`,
  },
  {
    id: 'compass',
    nameKey: 'logo.compass',
    bg: '#EDEDF3',
    body: `
      <circle cx="32" cy="32" r="19" stroke="#7E82A0" stroke-width="4"/>
      <path d="m40 24-5 11-11 5 5-11 11-5z" fill="#B2B5D2"/>
      <circle cx="32" cy="32" r="2.6" fill="#7E82A0"/>`,
  },
  {
    id: 'stack',
    nameKey: 'logo.stack',
    bg: '#F0ECF3',
    body: `
      <rect x="15" y="13" width="34" height="12" rx="4" stroke="#8E82A0" stroke-width="4" opacity=".55"/>
      <rect x="15" y="26" width="34" height="12" rx="4" stroke="#8E82A0" stroke-width="4" opacity=".8"/>
      <rect x="15" y="39" width="34" height="12" rx="4" stroke="#C1B4D3" stroke-width="4"/>`,
  },
  {
    id: 'hourglass',
    nameKey: 'logo.hourglass',
    bg: '#F1EEE4',
    body: `
      <path d="M20 13h24M20 51h24" stroke="#8E8770" stroke-width="4" stroke-linecap="round" opacity=".55"/>
      <path d="M23 13c0 10 7 14 9 19-2 5-9 9-9 19M41 13c0 10-7 14-9 19 2 5 9 9 9 19" stroke="#8E8770" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M28.5 42h7" stroke="#CFC49A" stroke-width="4" stroke-linecap="round"/>`,
  },
];

export const LOGO_PRESET_IDS = LOGO_PRESETS.map((p) => p.id);

export function getLogoPreset(id) {
  return LOGO_PRESETS.find((p) => p.id === id) || LOGO_PRESETS[0];
}

/** 单个标识的 SVG 内部内容（64×64），供 brandMark 与 favicon 复用 */
export function logoPresetSvg(id, rounded = 18) {
  const p = getLogoPreset(id);
  return `<rect width="64" height="64" rx="${rounded}" fill="${p.bg}"/>${p.body}`;
}

export function logoPresetDataUrl(id = 'classic', rounded = 18) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${logoPresetSvg(id, rounded)}</svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

/** 品牌标识：自定义图片优先，其次为内置标识（默认经典时钟） */
export function brandMark(size = 36, opts = {}) {
  const rounded = opts.rounded === false ? 0 : size * 0.28;
  const custom = opts.logo;
  if (custom) {
    return `<span class="brand-mark custom" style="width:${size}px;height:${size}px;border-radius:${rounded}px"><img src="${escapeAttr(custom)}" alt="Logo"/></span>`;
  }
  const presetId = opts.logoPreset || opts.preset || 'classic';
  return `<svg class="brand-mark-svg" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">${logoPresetSvg(presetId, rounded)}</svg>`;
}

function escapeAttr(v) {
  return String(v || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** 浏览器标签图标地址：自定义图片优先，其次为当前内置标识 */
export function brandFavicon(logo, logoPreset) {
  if (logo) return logo;
  if (!logoPreset || logoPreset === 'classic') return BRAND_FAVICON;
  return logoPresetDataUrl(logoPreset, 18);
}

/** 默认 Logo（经典时钟）内联 SVG 数据 */
export const BRAND_FAVICON = logoPresetDataUrl('classic', 18);

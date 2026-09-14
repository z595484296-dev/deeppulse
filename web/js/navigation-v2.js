/* DeepPulse v2 navigation shell: four task spaces over the existing page modules. */

export const PRIMARY_SECTIONS = Object.freeze([
  { id: 'today', label: '今日', page: 'overview', route: 'today' },
  { id: 'market', label: '市场', page: 'emotion', route: 'market/emotion' },
  { id: 'focus', label: '关注', page: 'watch', route: 'focus' },
  { id: 'research', label: '研究', page: 'strategy', route: 'research' },
]);

export const VIEW_ROUTES = Object.freeze({
  overview: 'today',
  emotion: 'market/emotion',
  ladder: 'market/structure',
  market: 'market/quote',
  watch: 'focus',
  strategy: 'research',
  datasrc: 'settings/data',
  epaper: 'settings/display',
  about: 'settings/about',
});

export const VIEW_SECTIONS = Object.freeze({
  overview: 'today',
  emotion: 'market',
  ladder: 'market',
  market: 'market',
  watch: 'focus',
  strategy: 'research',
  datasrc: 'settings',
  epaper: 'settings',
  about: 'settings',
});

export const SECTION_LABELS = Object.freeze({
  today: '今日', market: '市场', focus: '关注', research: '研究', settings: '设置',
});

export const VIEW_LABELS = Object.freeze({
  overview: '今日', emotion: '情绪周期', ladder: '赚钱结构', market: '个股详情',
  watch: '关注', strategy: '研究', datasrc: '数据与 AI', epaper: '显示设备', about: '关于深脉',
});

const ROUTE_TO_VIEW = Object.freeze({
  today: 'overview',
  'market/emotion': 'emotion',
  'market/structure': 'ladder',
  'market/quote': 'market',
  focus: 'watch',
  research: 'strategy',
  'settings/data': 'datasrc',
  'settings/display': 'epaper',
  'settings/about': 'about',
});

const LEGACY_VIEWS = new Set(Object.keys(VIEW_ROUTES));

export function parseRoute(value) {
  const raw = String(value || '').trim().replace(/^#/, '').replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!raw) return { page: 'overview', section: 'today', route: 'today', legacy: false };
  if (ROUTE_TO_VIEW[raw]) {
    const page = ROUTE_TO_VIEW[raw];
    return { page, section: VIEW_SECTIONS[page], route: VIEW_ROUTES[page], legacy: false };
  }
  if (LEGACY_VIEWS.has(raw)) {
    return { page: raw, section: VIEW_SECTIONS[raw], route: VIEW_ROUTES[raw], legacy: true };
  }
  return { page: 'overview', section: 'today', route: 'today', legacy: false };
}

export function routeForView(page) {
  return VIEW_ROUTES[page] || VIEW_ROUTES.overview;
}

export function sectionForView(page) {
  return VIEW_SECTIONS[page] || 'today';
}

export function titleForView(page) {
  const section = sectionForView(page);
  const sectionLabel = SECTION_LABELS[section];
  const viewLabel = VIEW_LABELS[page] || sectionLabel;
  return sectionLabel === viewLabel ? sectionLabel : `${sectionLabel} · ${viewLabel}`;
}

export function contextItemsForView(page) {
  const section = sectionForView(page);
  if (section === 'market') return [
    { page: 'emotion', label: '情绪周期' },
    { page: 'ladder', label: '赚钱结构' },
    { page: 'market', label: '个股详情' },
  ];
  if (section === 'settings') return [
    { page: 'datasrc', label: '数据与 AI' },
    { action: 'services', label: '主动服务' },
    { action: 'notifications', label: '通知' },
    { page: 'epaper', label: '显示设备' },
    { page: 'about', label: '关于与诊断' },
  ];
  return [];
}

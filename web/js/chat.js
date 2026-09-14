/* ============================================================
   深脉 DeepPulse — 鲸小财 · 全局智能中枢
   AI 金融助手：本地智能大脑（意图识别 + 真实数据问答 + 全局调度）
   配置 DeepSeek API Key（data/config.json）后自动升级为云端大脑。
   ============================================================ */

import { api } from './api.js?v=2.5.14';
import { applyServerAlerts, applyServerWatchlist, loadWatch, persistChatHistory, syncProfile, state, bus } from './store.js?v=2.5.14';
import {
  classifyMessageFreshness, historyForCurrentMarket, marketSensitiveQuestion, marketSnapshotFromState,
} from './chat-freshness.js?v=2.5.14';
import { esc, fmtPct, fmtPrice, fmtBig, pctClass, fmtSeal, toast, PHASE_COLORS } from './util.js?v=2.5.14';
import { EMBEDDED, askDeepSeek } from './bridge.js?v=2.5.14';

export const BOT_NAME = '鲸小财';
const HISTORY_KEY = 'dp_chat_v1';
const RESEARCH_CONTEXT_KEY = 'dp_chat_research_context_v1';

/* ============================================================
   纯函数部分：意图识别与实体解析（可被 Node 单测）
   ============================================================ */

const INDEX_MAP = [
  ['上证指数', '000001'], ['大盘', '000001'], ['沪指', '000001'],
  ['深证成指', '399001'], ['深成指', '399001'],
  ['创业板指', '399006'], ['创业板', '399006'],
  ['科创50', '000688'], ['北证50', '899050'],
];

const PAGE_MAP = [
  ['今日', 'overview'], ['总览', 'overview'], ['首页', 'overview'], ['市场', 'emotion'], ['情绪', 'emotion'], ['周期', 'emotion'],
  ['行情', 'market'], ['梯队', 'ladder'], ['涨停', 'ladder'],
  ['关注', 'watch'], ['自选', 'watch'], ['研究结果', 'strategy'], ['研究', 'strategy'], ['策略', 'strategy'], ['显示设备', 'epaper'], ['墨水屏', 'epaper'], ['硬件', 'epaper'], ['设置', 'datasrc'],
  ['数据源', 'datasrc'], ['数据', 'datasrc'], ['关于', 'about'],
];

export function extractCode(text) {
  const m = text.match(/(\d{6})/);
  return m ? m[1] : null;
}

export function matchIndex(text) {
  for (const [kw, code] of INDEX_MAP) {
    if (text.includes(kw)) return { code, name: kw === '大盘' || kw === '沪指' ? '上证指数' : kw };
  }
  return null;
}

export function matchPage(text) {
  for (const [kw, page] of PAGE_MAP) {
    if (text.includes(kw)) return page;
  }
  return null;
}

const NAME_STOPWORDS = [
  '帮我', '帮我看看', '帮我看下', '帮我查', '看看', '看下', '查一下', '查查', '查',
  '打开', '去', '切换到', '前往', '进入', '请问', '问下', '我想', '想了解', '了解',
  '怎么样', '如何', '行情', '价格', '走势', '分析', '什么', '多少', '现在',
  '今天', '今日', '目前', '有没有', '能不能', '能买', '该买', '值得',
  '贵不贵', '涨了', '跌了', '涨停', '连板', 'k线', 'K线', 'macd', 'MACD', '技术面',
  '加自选', '加入自选', '关注', '收藏', '删自选', '删除自选', '移除自选', '取消关注',
  '情绪', '周期', '温度', '阶段', '仓位', '建议', '风险', '资金', '主力',
  '题材', '主线', '热点', '板块', '赛道', '方向', '风口', '龙头', '梯队', '炸板',
  '龙虎榜', '游资', '上榜', '净买', '榜单', '涨停池', '跌停池', '炸板池',
  '宽度', '涨跌', '家数', '榜', '页面', '页', '界面', '市场', '盘面',
  '。', '，', '？', '?', '!', '！', ' ', '、', '的', '了', '呢', '吗', '啊', '呀',
];

function cleanName(text) {
  let t = text;
  for (const w of NAME_STOPWORDS) t = t.replaceAll(w, '');
  // 保留 2-6 个连续汉字
  const m = t.match(/[\u4e00-\u9fa5]{2,6}/);
  return m ? m[0] : '';
}

/** 从文本解析股票：优先6位代码，其次指数别名，再试名称搜索 */
export async function resolveStock(text) {
  const code = extractCode(text);
  if (code) {
    try { const q = await api.quote(code); return { code, name: q.name || code }; }
    catch { return { code, name: code }; }
  }
  const ix = matchIndex(text);
  if (ix) return ix;
  const cand = cleanName(text);
  if (cand) {
    try {
      const hits = await api.search(cand);
      if (hits && hits.length) {
        const hit = hits.find(h => h.name.includes(cand)) || hits[0];
        return { code: hit.code, name: hit.name };
      }
    } catch { /* 继续 */ }
  }
  return null;
}

/** 意图分类（实体优先，其次规则） */
const STOCK_KW = /怎么样|行情|价格|走势|多少|现价|k\s*线|macd|帮我|看看|看下|查一下|查查|涨停了|跌停了|涨了|跌了|提醒|通知|盯住|能不能|该不该|值得|贵不贵|加自选|加入自选|删.*自选|移除自选|取消关注|关注一下|收藏|席位|谁在买/i;

export function classify(text) {
  const t = text.trim();
  const code = extractCode(t);
  const idxKw = matchIndex(t);
  const cand = cleanName(t);
  const hasStockKw = STOCK_KW.test(t);
  const hasStockish = !!(code || idxKw || (cand && hasStockKw));
  const pageKw = matchPage(t);

  // 页面调度：需页面关键词 + 调度动词（避免“涨停梯队如何”被误判为跳页）
  if (pageKw && !hasStockish && /打开|去|切换到|前往|进入|跳转|帮我打开/.test(t)) {
    return { intent: 'nav', page: pageKw };
  }
  // 明确任务入口优先于个股实体，避免“发起研究 601138”被误判成普通行情查询。
  const serviceExplanation = /解释|为什么|怎么回事|受.{0,2}影响|异常|故障|当前状态/.test(t)
    && !/开启|关闭|暂停|恢复|删除|修改/.test(t);
  if (serviceExplanation) {
    const family = [
      [/AI\s*值班|AI\s*值守/i, 'ai_duty'],
      [/研究值守|值守/, 'research_watch'], [/主动日程/, 'routine'],
      [/事件雷达/, 'event'], [/条件提醒|价格提醒/, 'conditions'],
    ].find(([pattern]) => pattern.test(t));
    if (family) return { intent: 'service_inventory', serviceGroup: family[1] };
  }
  if (!/管理|设置|修改|开启|关闭|暂停|删除/.test(t)
      && (/(你现在|目前|当前).{0,10}(替我|帮我)?.{0,10}(做什么|盯什么|运行什么)/.test(t)
        || /^有哪些主动服务[？?]?$/.test(t)
        || /我.{0,4}(开了|有).{0,8}(哪些|什么).{0,5}(服务|值守|提醒)/.test(t)
        || /哪些.{0,5}(服务|提醒|值守).{0,8}(运行|开启|工作)/.test(t)
        || /服务清单|主动服务状态|值守情况|下一次什么时候/.test(t))) {
    return { intent: 'service_inventory' };
  }
  if (/(暂停|恢复|继续|重新开启).{0,20}(研究值守|值守)|(?:研究值守|值守).{0,20}(暂停|恢复|继续|重新开启)/.test(t)) {
    return { intent: 'service_object_control' };
  }
  if (/提醒中心|通知中心|有哪些提醒|查看提醒/.test(t)) return { intent: 'open_attention' };
  if (/(提醒我|通知我|帮我盯|盯住).{0,12}(?:上破|下破|涨到|跌到|涨至|跌至|高于|低于|达到|到)|(?:上破|下破|涨到|跌到|涨至|跌至|高于|低于|达到|到).{0,16}(?:提醒我|通知我|帮我盯|盯住)/.test(t)) {
    return { intent: 'price_alert_create' };
  }
  if (/(未来|接下来|后续|以后).{0,16}(交易日|工作日|每天|每日|收盘后).{0,24}(变化|告诉我|提醒|再看|跟进)/.test(t)
      || /(有|出现).{0,6}(实质|重大|材料)?变化.{0,8}(告诉我|提醒我|通知我)/.test(t)) {
    return { intent: 'research_watch' };
  }
  if (/(跟踪|监测|守望|持续研究|帮我研究|研究一下|验证)/.test(t)
      && /(交易日|工作日|到期|变化|提醒|回购|公告|财报|半年报|量价|走势|研究)/.test(t)) {
    return { intent: 'research_watch' };
  }
  if (/(新建|发起|创建|开始).{0,4}研究|研究.{0,4}(新建|发起|创建)/.test(t)) return { intent: 'research_new' };
  if (/打开复盘|进入复盘|查看复盘|写复盘|复盘记录|复盘日记/.test(t)) return { intent: 'research_review' };
  if (/高级设置|查看依据|模型细节|引擎调教/.test(t)) return { intent: 'research_advanced' };
  if (/(今天|暂时|先).{0,5}(别|不要|停止).{0,4}(提醒|推送|打扰)/.test(t)
      && !/(主动服务|主动日程|日程|盘前|盘中|盘后|收盘|复盘)/.test(t)) {
    return { intent: 'routine_control_clarify' };
  }
  if (/(暂停|停止|恢复|继续|重新开启).{0,10}主动服务|主动服务.{0,10}(暂停|停止|恢复|继续|重新开启)/.test(t)
      && !/(主动日程|盘前|盘中|盘后|收盘|复盘)/.test(t)) {
    return { intent: 'service_scope_clarify' };
  }
  if (/(跳过|略过|这次不做|暂停|恢复|继续|重新开启).{0,16}(主动服务|主动日程|日程|盘前|盘中|盘后|收盘|复盘)|(?:主动服务|主动日程|日程|盘前|盘中|盘后|收盘|复盘).{0,16}(跳过|略过|这次不做|暂停|恢复|继续|重新开启)|(?:今天|暂时|先).{0,12}(?:主动服务|主动日程|日程|盘前|盘中|盘后|收盘|复盘).{0,8}(?:先别|别|不要|暂停|停止)|^立即恢复$/.test(t)) {
    return { intent: 'routine_control' };
  }
  if (/(盘前|盘中|盘后|收盘后|免打扰|勿扰|安静时段|重要变化).{0,18}(提醒|推送|服务|复盘|打扰)|(?:提醒|推送|服务).{0,18}(盘前|盘中|盘后|收盘后|免打扰|勿扰|安静时段|重要变化)/.test(t)) {
    return { intent: 'service_configure' };
  }
  if (/主动服务|服务管理|管理服务|主动提醒设置/.test(t)) return { intent: 'service_center' };
  if (/连接.{0,8}deepseek|管理.{0,6}(api|模型)|ai.{0,4}(连接|设置)/i.test(t)) return { intent: 'ai_provider' };
  if (/产品诊断|运行诊断|系统诊断|检查数据健康|数据质量/.test(t)) return { intent: 'diagnostics' };
  // 个股相关
  if (hasStockish) {
    if (/k\s*线|走势图|技术面|macd|均线/i.test(t)) return { intent: 'stock_kline' };
    if (/席位|谁在买|游资.*买|买入席/.test(t)) return { intent: 'dragon_seats' };
    if (/加自选|加入自选|关注一下|收藏/.test(t) && !/取消|删|移除/.test(t)) return { intent: 'watch_add' };
    if (/删.*自选|移除自选|取消关注|自选.*(删|移除|去掉)/.test(t)) return { intent: 'watch_remove' };
    return { intent: 'stock_quote' };
  }

  const rules = [
    [/^(你好|您好|hi|hello|嗨|哈喽|在吗|早|早上好|中午好|下午好|晚上好)/i, 'greet'],
    [/你是谁|你叫什么|介绍一下你|认识一下|鲸小财是什么|蚂小财是什么|你是ai|你是AI/, 'intro'],
    [/帮助|能做什么|会什么|怎么用|什么功能|功能列表|指令|菜单|使用说明|你能/, 'help'],
    [/谢谢|感谢|辛苦|多谢|thx|thanks/, 'thanks'],
    [/再见|拜拜|晚安|回头见|下次聊|bye|退出|离开/, 'bye'],
    [/亏了|亏钱|亏麻|赔了|被套|套牢|割肉|大面|绿了|心态崩|难受|跌麻|扛不住|止损/, 'comfort'],
    [/赚了|吃肉|涨停了|红盘|翻倍|发财/, 'cheer'],
    [/加自选|加入自选|关注一下|收藏/, 'watch_add'],
    [/删.*自选|移除自选|取消关注|自选.*(删|移除|去掉)/, 'watch_remove'],
    [/自选|我的股票|持仓|关注的|自选股|watchlist/, 'watch_show'],
    [/日记|复盘模板/, 'journal'],
    [/炸板率|打板溢价|连板晋级|晋级率/, 'emotion'],
    [/涨停|连板|梯队|龙头|打板|接力|高度板|炸板|空间板/, 'ladder'],
    [/情绪|温度|周期|阶段|冰点|发酵|高潮|退潮|修复|亢奋|复盘|盘面怎么样|市场怎么样|今天怎么样|市场如何/, 'emotion'],
    [/涨跌家数|市场宽度|多少家涨|多少家跌|普涨|普跌|宽度/, 'breadth'],
    [/资金|主力|北向|流入|流出/, 'flow'],
    [/风险|危险|预警|要跑吗|减仓|防守/, 'risk'],
    [/建议|仓位|该买|该卖|买什么|卖什么|怎么操作|策略|操作建议|布局/, 'advice'],
    [/涨幅榜|涨得最多|领涨|涨停榜/, 'rank'],
    [/龙虎榜|游资|上榜/, 'dragon'],
    [/题材|板块|主线|热点|赛道|方向|风口/, 'sector'],
    [/记录.*快照|快照|存档|保存.*情绪/, 'record'],
  ];
  for (const [re, intent] of rules) {
    if (re.test(t)) return { intent };
  }
  return { intent: 'fallback' };
}

/* ============================================================
   数据问答（本地大脑，全部基于真实数据）
   ============================================================ */

async function getEmotion() {
  const em = await api.emotion();
  if (!em || !em.engine) throw new Error('情绪数据暂不可用');
  return em;
}

async function emotionSummary(em) {
  const en = em.engine, raw = en.raw || {}, adv = en.advice || {};
  const dyn = en.dynamics || {}, trans = en.transition || {};
  const c = PHASE_COLORS[en.color] || '#e9eef8';
  const lines = [];
  lines.push(`今天的市场体温是 <b style="color:${c}">${en.temp}°</b>，处于 <b>${en.phase}</b>${en.phase === '发酵期' ? ' 🔥' : ''}。`);
  lines.push(`涨停 <b>${raw.zt ?? '--'}</b> 家 · 跌停 <b>${raw.dt ?? '--'}</b> 家 · 炸板率 <b>${raw.zb_rate != null ? (raw.zb_rate * 100).toFixed(0) + '%' : '--'}</b> · 最高 <b>${raw.height ?? '--'}</b> 连板`);
  lines.push(`昨日涨停指数 <b>${raw.zt_idx_pct != null ? fmtPct(raw.zt_idx_pct) : '--'}</b> · 昨日连板指数 <b>${raw.lb_idx_pct != null ? fmtPct(raw.lb_idx_pct) : '--'}</b>`);
  lines.push(`涨跌 <b>${raw.up ?? '--'} : ${raw.down ?? '--'}</b> · 主力净流入 <b class="${(raw.flow_yi ?? 0) >= 0 ? 'up' : 'down'}">${raw.flow_yi != null ? fmtBig(raw.flow_yi * 1e8) : '--'}</b>`);
  lines.push(`方向 <b>${dyn.arrow || '·'} ${dyn.direction || '待积累'}</b>${dyn.delta1 == null ? '' : `（Δ1 ${dyn.delta1 > 0 ? '+' : ''}${dyn.delta1}°）`} · 数据覆盖 <b>${en.coverage ?? 0}%</b> · 数据质量分 <b>${en.confidence ?? 0}</b>`);
  lines.push(`状态倾向（未校准）：升阶 ${trans.upgrade ?? '--'} · 维持 ${trans.stay ?? '--'} · 降阶 ${trans.downgrade ?? '--'}`);
  lines.push(`📌 风险暴露参考区间：<b>${adv.position || '--'}</b>，${adv.style || '--'}。`);
  if (en.risks && en.risks.length) lines.push(`⚠️ 风险：${en.risks[0]}`);
  return lines.join('<br>');
}

async function answerEmotion() {
  const em = await getEmotion();
  const html = await emotionSummary(em);
  return { html, actions: [{ type: 'nav', page: 'emotion' }], chipText: '打开情绪周期页' };
}

async function answerAdvice() {
  const em = await getEmotion();
  const en = em.engine, adv = en.advice || {};
  const html = [
    `当前阶段 <b>${en.phase}</b>，研究框架如下：`,
    `💰 风险暴露参考区间 <b>${adv.position}</b> — ${adv.style}`,
    `📊 数据覆盖 ${en.coverage ?? 0}% · 数据质量分 ${en.confidence ?? 0}${adv.actionable ? '' : '（区间参考已暂停）'}`,
    `📋 ${adv.plan || ''}`,
    `💡 主线打法：${adv.zhuXian || '跟随涨停题材热度榜的主线'}。`,
  ].join('<br>');
  return { html, actions: [{ type: 'nav', page: 'strategy' }], chipText: '打开研究页' };
}

async function answerRisk() {
  const em = await getEmotion();
  const en = em.engine;
  const risks = en.risks || [];
  const flags = (en.flags || []).filter(f => f.type === 'warn');
  const html = (risks.length
    ? `⚠️ 当前风险扫描：<br>· ${risks.join('<br>· ')}`
    : '✅ 当前没有明显风险信号。盘中重点跟踪<b>炸板率</b>与<b>昨日涨停指数</b>的变化。')
    + (flags.length ? `<br><br>信号提醒：<br>· ${flags.map(f => f.text).join('<br>· ')}` : '');
  return { html, actions: [{ type: 'nav', page: 'overview' }], chipText: '回总览看详情' };
}

async function answerLadder() {
  const res = await api.ladder('ZT');
  const pool = res.pool || [];
  if (!pool.length) return { html: '今天涨停池还是空的，市场可能处于冰点 ❄️。' };
  const heights = pool.map(it => it.lbc || 1);
  const maxH = Math.max(...heights);
  const tops = pool.filter(it => (it.lbc || 1) === maxH).slice(0, 3);
  const lbCount = heights.filter(h => h >= 2).length;
  const agg = {};
  pool.forEach(it => { const k = it.hybk || '其他'; agg[k] = (agg[k] || 0) + 1; });
  const sectors = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const lines = [];
  lines.push(`今日涨停 <b>${pool.length}</b> 家，最高 <b>${maxH} 连板</b>${tops.length ? `：${tops.map(t => `<b>${esc(t.name)}</b>${t.zbc ? '（炸过' + t.zbc + '次）' : ''}`).join('、')}` : ''}。`);
  lines.push(`连板 <b>${lbCount}</b> 家，梯队${lbCount >= 10 ? '厚实，集团作战' : lbCount >= 3 ? '成型' : '单薄，接力需谨慎'}。`);
  if (sectors.length) lines.push(`主线题材：${sectors.map(([k, v]) => `<b>${esc(k)}</b>×${v}`).join(' · ')}`);
  const em = await getEmotion().catch(() => null);
  if (em) lines.push(`配合当前情绪（${em.engine.temp}° ${em.engine.phase}），${em.engine.advice.style}。`);
  return { html: lines.join('<br>'), actions: [{ type: 'nav', page: 'ladder' }], chipText: '打开涨停梯队' };
}

async function answerStock(text) {
  const stk = await resolveStock(text);
  if (!stk) return { html: '没听清你想看哪只股票 🤔 可以试试：<b>“帮我看看贵州茅台”</b> 或直接输入代码 <b>600519</b>。' };
  const [q, em, k] = await Promise.all([
    api.quote(stk.code).catch(() => null),
    api.emotion().catch(() => null),
    api.kline(stk.code, 101, 1, 60).catch(() => null),
  ]);
  if (!q) return { html: `${esc(stk.name)} 的行情暂时取不到（可能代码有误或上游限流），稍后再试。` };
  const cls = pctClass(q.pct);
  const color = cls === 'up' ? 'var(--up)' : cls === 'down' ? 'var(--down)' : 'var(--text)';
  const lines = [];
  lines.push(`<b>${esc(q.name)}</b> <span style="color:var(--text-3)">${esc(q.code)}</span>`);
  lines.push(`现价 <b style="color:${color};font-size:16px">${fmtPrice(q.price)}</b> <b style="color:${color}">${fmtPct(q.pct)}</b>${q.chg ? `（${q.chg > 0 ? '+' : ''}${q.chg}）` : ''}`);
  lines.push(`今开 ${fmtPrice(q.open)} · 最高 ${fmtPrice(q.high)} · 最低 ${fmtPrice(q.low)} · 换手 ${q.turnover ?? '--'}% · 量比 ${q.vol_ratio || '--'}`);
  // 情绪标签
  let tags = [];
  if (em && em.pools) {
    const zt = em.pools.ZT.pool.find(it => it.code === stk.code);
    const dt = em.pools.DT.pool.find(it => it.code === stk.code);
    const zb = em.pools.ZB.pool.find(it => it.code === stk.code);
    if (zt) tags.push(zt.lbc >= 2 ? `${zt.lbc}连板 🔥` : '涨停');
    if (dt) tags.push('跌停 ❄️');
    if (zb) tags.push('炸板');
  }
  if (tags.length) lines.push(`情绪标签：${tags.map(t => `<b>${t}</b>`).join(' · ')}`);
  // 技术位
  if (k && k.rows && k.rows.length >= 21) {
    const closes = k.rows.map(r => r.close);
    const ma20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;
    const ma60 = closes.length >= 60 ? closes.slice(-60).reduce((a, b) => a + b, 0) / 60 : null;
    const c20 = q.price / ma20 - 1;
    const p5 = closes.length >= 6 ? (closes[closes.length - 1] / closes[closes.length - 6] - 1) * 100 : null;
    lines.push(`MA20 ${c20 >= 0 ? '上方' : '下方'} <b>${Math.abs(c20 * 100).toFixed(1)}%</b>${ma60 ? ` · MA60 ${q.price >= ma60 ? '上方' : '下方'}` : ''}${p5 != null ? ` · 近5日 <b class="${p5 >= 0 ? 'up' : 'down'}">${fmtPct(p5)}</b>` : ''}`);
  }
  lines.push(`PE ${q.pe > 0 ? q.pe.toFixed(1) : '亏损'} · PB ${q.pb > 0 ? q.pb.toFixed(1) : '--'} · 市值 ${fmtBig(q.mktcap)}`);
  return { html: lines.join('<br>'), actions: [{ type: 'quote', code: stk.code, name: q.name }], chipText: '打开K线图' };
}

async function answerBreadth() {
  const em = await getEmotion();
  const b = em.breadth || {}, raw = em.engine.raw || {};
  const html = [
    `今日市场宽度：上涨 <b class="up">${b.up ?? '--'}</b> 家 / 下跌 <b class="down">${b.down ?? '--'}</b> 家 / 平盘 ${b.flat ?? '--'} 家。`,
    `涨停 <b>${raw.zt ?? '--'}</b> 家、跌停 <b>${raw.dt ?? '--'}</b> 家。`,
    `情绪温度 ${em.engine.temp}°（${em.engine.phase}）。`,
  ].join('<br>');
  return { html, actions: [{ type: 'nav', page: 'emotion' }], chipText: '看情绪周期' };
}

async function answerFlow() {
  const em = await getEmotion();
  const flows = em.flows || {};
  const raw = em.engine.raw || {};
  if (!flows.sh || !flows.sz) return { html: '资金数据暂时取不到，稍后再试。' };
  const last = flows.sh[flows.sh.length - 1];
  const recent = flows.sh.slice(-5).map(r => r.main);
  const trend = recent.length > 1 ? (recent[recent.length - 1] - recent[0]) / 1e8 : 0;
  const html = [
    `今日两市主力净流入 <b class="${raw.flow_yi >= 0 ? 'up' : 'down'}">${fmtBig(raw.flow_yi * 1e8)}</b>（沪 ${fmtBig(flows.sh[flows.sh.length - 1].main)} / 深 ${fmtBig(flows.sz[flows.sz.length - 1].main)}）。`,
    `近5日资金趋势：${trend >= 0 ? '净流入扩大' : '净流出扩大'}约 <b>${fmtBig(trend * 1e8)}</b>。`,
    `大资金${raw.flow_yi >= 0 ? '进场，情绪有支撑' : '撤退，短期需防守'}。`,
  ].join('<br>');
  return { html, actions: [{ type: 'nav', page: 'overview' }], chipText: '回总览看资金图' };
}

async function answerRank() {
  const rank = await api.rank('up');
  const top = rank.slice(0, 5);
  const html = '今日涨幅榜前五：<br>' + top.map((r, i) =>
    `${i + 1}. <b>${esc(r.name)}</b> <span class="up">${fmtPct(r.pct)}</span> <span style="color:var(--text-3)">换手${r.turnover ?? '--'}%</span>`).join('<br>');
  return { html, actions: [{ type: 'nav', page: 'overview' }], chipText: '看完整榜单' };
}

async function answerDragon() {
  const d = await api.dragon();
  if (!d || !d.list || !d.list.length) return { html: '今天没有龙虎榜数据（休市日显示最近交易日）。' };
  const s = d.stats || {};
  const top = d.list.slice(0, 5);
  const html = [
    `今日龙虎榜 <b>${s.count}</b> 家上榜，总净买 <b class="${(s.total_net ?? 0) >= 0 ? 'up' : 'down'}">${(s.total_net ?? 0) > 0 ? '+' : ''}${s.total_net ?? '--'} 亿</b>。`,
    `净买前列：${top.map((t, i) => `${i + 1}. <b>${esc(t.name)}</b> <span class="${t.net >= 0 ? 'up' : 'down'}">${t.net > 0 ? '+' : ''}${t.net}亿</span>`).join('　')}`,
    `💡 游资动向是情绪周期的风向标：净买集中说明资金有共识，散乱则多是试错。`,
  ].join('<br>');
  return { html, actions: [{ type: 'nav', page: 'ladder' }], chipText: '打开龙虎榜' };
}

async function answerSector() {
  const [sectors, ladder] = await Promise.all([api.sectors().catch(() => []), api.ladder('ZT').catch(() => null)]);
  const lines = [];
  if (sectors.length) lines.push('领涨行业：' + sectors.slice(0, 4).map(s => `<b>${esc(s.name)}</b> <span class="${s.pct >= 0 ? 'up' : 'down'}">${fmtPct(s.pct)}</span>`).join(' · '));
  if (ladder && ladder.pool && ladder.pool.length) {
    const agg = {};
    ladder.pool.forEach(it => { const k = it.hybk || '其他'; agg[k] = (agg[k] || 0) + 1; });
    const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 3);
    lines.push('涨停主线：' + top.map(([k, v]) => `<b>${esc(k)}</b>×${v}`).join(' · '));
  }
  lines.push('💡 主线是市场用真金白银投票出来的，跟随而非发明。');
  return { html: lines.join('<br>'), actions: [{ type: 'nav', page: 'ladder' }], chipText: '去梯队看题材' };
}

async function answerWatchShow() {
  const list = loadWatch();
  if (!list.length) return { html: '你的自选还是空的。对我说<b>“加自选 贵州茅台”</b>，我来帮你盯盘 👀。', actions: [{ type: 'nav', page: 'watch' }], chipText: '打开自选页' };
  const quotes = await Promise.all(list.slice(0, 8).map(async w => {
    try { const q = await api.quote(w.code); return { w, q }; } catch { return null; }
  }));
  const lines = [`你自选了 <b>${list.length}</b> 只：`];
  quotes.forEach(({ w, q }) => {
    if (!q) { lines.push(`· <b>${esc(w.name || w.code)}</b> <span style="color:var(--text-3)">行情暂不可用</span>`); return; }
    const cls = pctClass(q.pct);
    lines.push(`· <b>${esc(q.name)}</b> ${fmtPrice(q.price)} <b class="${cls}">${fmtPct(q.pct)}</b>${w.note ? ` <span style="color:var(--text-3)">「${esc(w.note.slice(0, 14))}」</span>` : ''}`);
  });
  return { html: lines.join('<br>'), actions: [{ type: 'nav', page: 'watch' }], chipText: '打开自选页' };
}

async function answerWatchAdd(text) {
  const stk = await resolveStock(text);
  if (!stk) return { html: '要加哪只？试试：<b>“加自选 600519”</b> 或 <b>“加自选 贵州茅台”</b>。' };
  return {
    html: `我理解你想把 <b>${esc(stk.name)}</b>（${stk.code}）加入自选。我已准备好行动单，确认前不会改动你的工作台。`,
    actions: [{ type: 'watch_add', code: stk.code, name: stk.name }],
  };
}

async function answerWatchRemove(text) {
  const stk = await resolveStock(text);
  if (!stk) return { html: '要移除哪只？说说代码或名字。' };
  return {
    html: `我理解你想把 <b>${esc(stk.name)}</b>（${stk.code}）移出自选。先请核对下面的行动单。`,
    actions: [{ type: 'watch_remove', code: stk.code, name: stk.name }],
  };
}

async function answerPriceAlertCreate(text) {
  if (/(自动|帮我|替我).{0,6}(买|卖|下单|委托)|(?:买入|卖出|下单|委托).{0,8}(提醒|通知)/.test(text)) {
    return { html: '我不能创建买卖、委托或自动交易动作。你可以把需求改成纯观察条件，例如：<b>“工业富联上破 68.5 元提醒我”</b>。' };
  }
  if (/%|百分之/.test(text)) {
    return { html: '百分比提醒需要明确基准价，目前我不会猜。请直接告诉我绝对价格，例如：<b>“工业富联下破 58 元提醒我”</b>。' };
  }
  const up = /上破|突破|涨到|涨至|高于|不低于/.test(text);
  const down = /下破|跌破|跌到|跌至|低于|不高于/.test(text);
  if (up === down) {
    return { html: '方向还不明确。请说明是<b>上破</b>还是<b>下破</b>，例如：“工业富联上破 68.5 元提醒我”。我不会根据现价替你猜方向。' };
  }
  const withoutCode = text.replace(/\b\d{6}\b/g, ' ');
  const numbers = [...withoutCode.matchAll(/(?:^|[^\d.])(\d+(?:\.\d+)?)(?![\d.])/g)]
    .map(match => Number(match[1])).filter(value => Number.isFinite(value) && value > 0);
  const price = numbers.at(-1);
  if (!Number.isFinite(price)) {
    return { html: '还缺目标价。请像这样说：<b>“工业富联上破 68.5 元提醒我”</b>。' };
  }
  const stk = await resolveStock(text);
  if (!stk) return { html: '我还不能唯一确认是哪只股票。请补充六位代码和方向，例如：<b>“601138 上破 68.5 元提醒我”</b>。' };
  return {
    html: `我会先生成一张价格提醒行动单：<b>${esc(stk.name)}</b>（${stk.code}）${up ? '上破' : '下破'} <b>${price}</b> 元。确认前不会保存、开启监控或执行交易。`,
    actions: [{ type: 'price_alert_create', code: stk.code, name: stk.name, dir: up ? 'up' : 'down', price }],
  };
}

async function answerRecord() {
  return {
    html: '📝 我已准备“记录当前情绪快照”行动单。它会在确认后重新核对数据日，且同一数据日不会重复写入。',
    actions: [{ type: 'record' }],
  };
}

async function answerStockKline(text) {
  const stk = await resolveStock(text);
  if (!stk) return { html: '想看谁的K线？输入代码或名称，比如 <b>“宁德时代 K线”</b>。' };
  return { html: `已为你调出 <b>${esc(stk.name)}</b> 的K线（MA + MACD + 成交量）📈，在行情页慢慢看。`, actions: [{ type: 'quote', code: stk.code, name: stk.name }], chipText: '打开行情页' };
}

async function answerDragonSeats(text) {
  const stk = await resolveStock(text);
  if (!stk) return { html: '想知道谁的席位？说说代码或名称，比如 <b>“网宿科技的席位”</b>。' };
  try {
    const res = await api.dragonSeats(stk.code);
    const buy = res.buy || [];
    if (!buy.length) return { html: `<b>${esc(stk.name)}</b> 今日没有龙虎榜席位数据。` };
    const top = buy.slice(0, 3);
    const html = [
      `<b>${esc(stk.name)}</b> 龙虎榜买入席位：`,
      top.map((s, i) => `${i + 1}. <b>${esc(s.dept)}</b> 买入 <b class="up">${s.buy}亿</b>${s.net ? `（净 <b class="${s.net >= 0 ? 'up' : 'down'}">${s.net > 0 ? '+' : ''}${s.net}亿</b>）` : ''}${s.win3 != null ? ` · 3日胜率 ${s.win3.toFixed(1)}%` : ''}`).join('<br>'),
      '💡 席位胜率是游资质量的照妖镜：高胜率席位聚集 = 强共识。',
    ].join('<br>');
    return { html, actions: [{ type: 'nav', page: 'ladder' }], chipText: '打开龙虎榜' };
  } catch (e) {
    return { html: '席位数据取不到（' + esc(e.message) + '），稍后再试。' };
  }
}

async function answerComfort() {
  const em = await getEmotion().catch(() => null);
  const lines = [];
  lines.push('抱抱你 🤗 账户绿的时候最考验的不是技术，是纪律。');
  lines.push('记住三件事：<b>周期提供背景</b>、<b>模型风险暴露由温度×方向×数据质量共同约束</b>、<b>冰点后的修复仍需溢价与广度确认</b>。');
  if (em) {
    lines.push(`此刻市场温度 <b>${em.engine.temp}°</b>（${em.engine.phase}），模型给出的风险暴露参考区间为 <b>${em.engine.advice.position}</b>。`);
    lines.push('要不要去「研究 > 复盘」写一篇日记？把今天记下来，比独自难受有用。');
  }
  return { html: lines.join('<br>'), actions: [{ type: 'nav', page: 'strategy' }], chipText: '写复盘日记' };
}

async function answerCheer() {
  const lines = [];
  lines.push('🎉 恭喜吃肉！情绪高潮期最珍贵的操作是<b>兑现</b>——把利润装进口袋的才是利润。');
  lines.push('可以参考今天的风险清单，去弱留强，别让煮熟的鸭子飞了。');
  return { html: lines.join('<br>'), actions: [{ type: 'nav', page: 'overview' }], chipText: '看风险清单' };
}

async function answerResearchWatch(text) {
  const result = await api.previewResearchIntent(text);
  if (!result?.ready) {
    return { html: esc(result?.clarification || '还缺一个关键信息，请补充研究对象和期限。'), actions: [] };
  }
  const assumptions = (result.assumptions || []).map(row => `· ${esc(row)}`).join('<br>');
  const watchNote = result.continuousRequested
    ? '你提到了变化提醒，但<b>持续守望仍保持关闭</b>；创建流程后需要再单独预览和确认。'
    : '持续守望、AI 值班和外部通知都不会自动开启。';
  return {
    html: `我已把这句话整理成一份<b>可编辑研究预览</b>，尚未创建、运行或读取外部来源。<br>${watchNote}${assumptions ? `<br>${assumptions}` : ''}`,
    actions: [{
      type: 'research_draft_preview', draft: result.draft,
      previewId: result.preview?.previewId, continuousRequested: result.continuousRequested === true,
    }],
  };
}

function serviceInventoryTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function serviceInventoryCard(value) {
  const summary = value?.summary || {};
  const groups = Array.isArray(value?.groups) ? value.groups : [];
  const issues = groups.filter(group => ['blocked', 'degraded'].includes(group.status));
  const nextGroup = groups.filter(group => group.nextAt)
    .sort((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt))[0];
  const lead = issues[0] || nextGroup || groups.find(group => Number(group.activeCount || 0) > 0);
  const leadLine = lead ? `<div class="whale-service-lead" data-state="${esc(lead.status || 'off')}">
    <span>${issues.length ? '先处理' : nextGroup ? '下一项' : '当前状态'}</span>
    <b>${esc(lead.label || '主动服务')}</b>
    <em>${esc(lead.health?.reason || lead.summary || lead.statusLabel || '')}</em>
    ${lead.nextAt ? `<time>${esc(serviceInventoryTime(lead.nextAt))}</time>` : ''}
  </div>` : '<div class="whale-service-empty">还没有持续运行的服务。</div>';
  const nextLine = issues.length && nextGroup && nextGroup !== lead
    ? `<div class="whale-service-next"><span>下一项</span><b>${esc(nextGroup.label || '主动服务')}</b><time>${esc(serviceInventoryTime(nextGroup.nextAt))}</time></div>` : '';
  const rows = groups.map(group => {
    const items = (group.items || []).filter(item => item.authorization !== 'off').slice(0, 3);
    const hiddenCount = Math.max(0, Number(group.totalItems || group.items?.length || 0) - items.length);
    const itemRows = items.length ? `<ul class="whale-service-items">${items.map(item => {
      const allowed = Array.isArray(item.allowedActions) ? item.allowedActions : [];
      const operation = item.directMutationAllowed && allowed.includes('pause') ? 'pause'
        : item.directMutationAllowed && allowed.includes('resume') ? 'resume' : '';
      const control = operation ? `<button type="button" class="btn sm whale-service-control"
        data-service-object-ref="${esc(item.objectRef || '')}" data-service-operation="${esc(operation)}"
        data-service-label="${esc(item.label || '这项研究')}"
        aria-label="${operation === 'pause' ? '暂停' : '恢复'}“${esc(item.label || '这项研究')}”值守">${operation === 'pause' ? '暂停这项值守' : '恢复这项值守'}</button>` : '';
      return `<li>
      <b>${esc(item.label || '服务')}</b><span>${esc(item.runtimeLabel || item.health?.label || '')}</span>
      <small>${esc(item.condition || item.question || item.nextAction || '')}${item.nextAt ? ` · ${esc(serviceInventoryTime(item.nextAt))}` : ''}</small>
      ${control}
    </li>`;
    }).join('')}</ul>` : '';
    return `<li class="whale-service-group" data-state="${esc(group.status || 'off')}">
      <div><b>${esc(group.label || '服务')}</b><span>${esc(group.statusLabel || '')}</span></div>
      <p>${esc(group.summary || '')}${group.nextAt ? ` · 下一次 ${esc(serviceInventoryTime(group.nextAt))}` : ''}</p>${itemRows}${hiddenCount ? `<small class="whale-service-more">另有 ${hiddenCount} 项，请打开对应页面查看</small>` : ''}
    </li>`;
  }).join('');
  const delivery = value?.delivery || {};
  const mode = ({ balanced: '平衡提醒', high_only: '仅重要变化', center_only: '仅提醒中心' })[delivery.mode] || '平衡提醒';
  const deliveryText = `${mode} · Windows ${delivery.desktop ? '已开启' : '未开启'} · 墨水屏 ${delivery.epaper ? '已开启' : '未开启'}`;
  const asOf = serviceInventoryTime(value?.asOf);
  const runningCount = Number(summary.activeCount || 0);
  const authorizedCount = Number(summary.authorizedCount || 0);
  return `<section class="whale-service-card" aria-label="你的主动服务">
    <div class="whale-service-head"><h3>你的主动服务</h3><span>${runningCount} 项运行中${authorizedCount !== runningCount ? ` · ${authorizedCount} 项已授权` : ''}${Number(summary.attentionCount || 0) ? ` · ${Number(summary.attentionCount)} 组需处理` : ''}</span></div>
    ${leadLine}${nextLine}
    <details class="whale-service-details"><summary>查看全部 ${groups.length} 类</summary><ul>${rows}</ul></details>
    <footer><span>${esc(deliveryText)}</span><small>${asOf ? `核对于 ${esc(asOf)} · ` : ''}只读查询，不包含交易</small></footer>
  </section>`;
}

function serviceStatusExplanation(inventory, groupId) {
  const group = (inventory?.groups || []).find(row => row.id === groupId);
  if (!group) return serviceInventoryCard(inventory);
  const items = (group.items || []).slice(0, 5);
  const issues = ['blocked', 'degraded'].includes(group.status);
  const explanation = group.health?.reason || (issues ? '请查看下方具体项目的状态。'
    : group.status === 'paused' ? '服务已按你的安排暂停。'
    : Number(group.activeCount || 0) ? '服务正在按已有安排运行。'
    : '当前没有正在运行的这一类服务；历史错误不会作为当前故障提醒。');
  return `<section class="whale-service-card" aria-label="服务状态解释">
    <div class="whale-service-head"><h3>${esc(group.label)} · ${esc(group.statusLabel)}</h3></div>
    <p>${esc(group.summary || '')}</p><p>${esc(explanation)}</p>
    ${items.length ? `<ul class="whale-service-items">${items.map(item => `<li>
      <b>${esc(item.label || '研究')}</b><span>${esc(item.runtimeLabel || item.health?.label || '')}</span>
      ${item.health?.reason ? `<small>${esc(item.health.reason)}</small>` : ''}
      <small>下一步：${esc(item.nextAction || '查看这项服务的详细记录')}</small>
    </li>`).join('')}</ul>` : ''}
    <footer><small>核对于 ${esc(serviceInventoryTime(inventory.asOf))} · 来自本机服务记录</small></footer>
  </section>`;
}

async function answerServiceInventory(serviceGroup) {
  const inventory = await api.serviceInventory();
  const pending = Number(inventory?.delivery?.pendingAttention || 0);
  return {
    html: serviceGroup ? serviceStatusExplanation(inventory, serviceGroup) : serviceInventoryCard(inventory),
    actions: [
      { type: 'open_view', view: 'services', manual: true },
      { type: 'open_view', view: 'attention', manual: true, label: pending ? `查看提醒（${pending}）` : '查看提醒' },
    ],
  };
}

async function answerServiceObjectControl(text) {
  const inventory = await api.serviceInventory();
  const operation = /恢复|继续|重新开启/.test(text) ? 'resume' : 'pause';
  const group = (inventory?.groups || []).find(row => row.id === 'research_watch');
  const candidates = (group?.items || []).filter(item => item.directMutationAllowed
    && (item.allowedActions || []).includes(operation));
  const named = candidates.filter(item => item.label && String(text).includes(item.label));
  const matches = named.length ? named : candidates.length === 1 ? candidates : [];
  if (matches.length === 1) {
    const target = matches[0];
    return {
      html: `我找到了“${esc(target.label || '这项研究')}”研究值守。先为你生成一张待确认行动单；确认前不会修改状态。`,
      actions: [{ type: 'service_object_control', objectRef: target.objectRef, operation }],
    };
  }
  const verb = operation === 'pause' ? '暂停' : '恢复';
  return {
    html: `${matches.length > 1 || candidates.length > 1
      ? `有多项研究值守可以${verb}，我不会替你默认选择。请在下面点选具体对象。`
      : `当前没有可直接${verb}的研究值守；需要重新授权或已到期的项目不会被强行恢复。`}${serviceInventoryCard(inventory)}`,
    actions: [{ type: 'open_view', view: 'services', manual: true, label: '查看主动服务' }],
  };
}

function resultFollowupWatchOptions(text) {
  const match = String(text || '').match(/(?:未来|接下来|后续)?\s*(\d{1,2})\s*个?\s*(交易日|工作日|天|日)/);
  const requested = Math.max(1, Math.min(20, Number(match?.[1]) || 5));
  const businessDays = !match || /交易日|工作日/.test(match[2] || '');
  const expires = new Date();
  let remaining = requested;
  while (remaining > 0) {
    expires.setDate(expires.getDate() + 1);
    if (!businessDays || (expires.getDay() !== 0 && expires.getDay() !== 6)) remaining -= 1;
  }
  const y = expires.getFullYear();
  const m = String(expires.getMonth() + 1).padStart(2, '0');
  const d = String(expires.getDate()).padStart(2, '0');
  return {
    frequency: /每天|每日|工作日/.test(text) && !/收盘/.test(text) ? 'daily' : 'close',
    delivery: /桌面|系统通知|墨水屏|已授权终端/.test(text) ? 'digest' : 'center_only',
    expiresAt: `${y}-${m}-${d}T23:59:00+08:00`,
  };
}

async function answerResultFollowupWatch(text, context) {
  if (!context?.contextRef) {
    return { html: '请先打开一份具体的研究结果，我才能把后续跟进准确绑定到原流程。', actions: [{ type: 'nav', page: 'strategy' }] };
  }
  const quantity = String(text || '').match(/(\d{1,2})\s*个?\s*(?:交易日|工作日|天|日)/)?.[1] || '5';
  return {
    html: `我会把后续跟进绑定到<b>${esc(context.title || '这次研究')}</b>，继续观察 ${esc(quantity)} 个工作日，只重读原流程已经确认的来源，不新建第二条研究。`,
    actions: [{
      type: 'research_watch_preview', contextRef: context.contextRef,
      options: resultFollowupWatchOptions(text),
    }],
  };
}

const HELP_HTML = [
  '我是 <b>鲸小财</b>，深脉的全局智能中枢。你只需告诉我目标，不必先知道功能在哪；当前上下文和大脑模式会显示在命令台顶部。',
  '💬 <b>问数据</b>：今天市场怎么样 / 赚钱结构如何 / 主力资金流向 / 题材主线是什么',
  '📈 <b>看个股</b>：帮我看看贵州茅台 / 600519 走势 / 宁德时代 K线',
  '🎯 <b>做研究</b>：当前数据质量 / 有什么风险 / 打开研究结果 / 写复盘',
  '🕹️ <b>调度全局</b>：打开提醒中心 / 发起研究 / 写复盘 / 暂停主动日程到明早 / 跳过下一次复盘 / 管理主动服务；写操作会先给你行动单，确认后才执行。',
  '🛟 网络异常或 API 不可用时，我会自动切换到内置本地智脑兜底，保证随时在线。',
].join('<br>');

const INTRO_HTML = [
  '我是 <b>鲸小财</b>，深脉工作台的全局智能中枢。配置 DeepSeek 后使用云端分析，未配置时使用本地规则；当前模式会显示在命令台顶部。',
  '我会结合你正在看的页面与对象，读取<b>市场</b>、<b>关注</b>和<b>研究</b>，再通过受控动作帮你完成任务。',
  '想试试吗？对我说：<b>“今天情绪怎么样”</b> 或 <b>“帮我看看贵州茅台”</b>。',
].join('<br>');

const GREET_FALLBACK = '你好，我是<b>鲸小财</b> 🐋。告诉我你想完成什么，我会结合当前页面和数据，帮你查看、定位或生成一份待确认的行动计划。';

let _greeted = false;

/** 首次打开时只说明能力边界；行情与研究结论由用户主动询问。 */
export function ensureGreeting() {
  if (_greeted || chatStore.messages.length) return;
  _greeted = true;
  chatStore.push('bot', GREET_FALLBACK, [], true);
}

/* ============================================================
   动作执行（全局调度）
   ============================================================ */

export function runAction(a) {
  if (!a) return;
  try {
    switch (a.type) {
      case 'nav':
        document.dispatchEvent(new CustomEvent('nav', { detail: { page: a.page } }));
        break;
      case 'quote': {
        document.dispatchEvent(new CustomEvent('nav', { detail: { page: 'market' } }));
        setTimeout(() => document.dispatchEvent(new CustomEvent('open-quote', {
          detail: { code: a.code, name: a.name || a.code },
        })), 80);
        break;
      }
      case 'refresh':
        document.dispatchEvent(new CustomEvent('refresh-all'));
        toast('鲸小财：正在刷新全部数据…');
        break;
      case 'open_view':
        document.dispatchEvent(new CustomEvent('whale-view-open', {
          detail: { view: a.view, returnFocus: document.activeElement },
        }));
        break;
      case 'research_draft_preview':
        document.dispatchEvent(new CustomEvent('whale-view-open', { detail: { view: 'research_new' } }));
        setTimeout(() => document.dispatchEvent(new CustomEvent('research-intent-preview', {
          detail: { draft: a.draft, preview: a.preview, continuousRequested: a.continuousRequested === true },
        })), 80);
        break;
      default:
        break;
    }
  } catch (e) { /* 动作失败不影响对话 */ }
}

/* ============================================================
   对话主入口
   ============================================================ */

export async function answer(text) {
  const { intent, serviceGroup } = classify(text);
  try {
    switch (intent) {
      case 'greet': return { html: GREET_FALLBACK, actions: [] };
      case 'intro': return { html: INTRO_HTML, actions: [] };
      case 'help': return { html: HELP_HTML, actions: [] };
      case 'thanks': return { html: '不客气 😊 赚钱了记得回来报喜，亏钱了也欢迎来聊聊。', actions: [] };
      case 'bye': return { html: '再见 👋 交易时间我都在，随时召唤。', actions: [] };
      case 'comfort': return await answerComfort();
      case 'cheer': return await answerCheer();
      case 'emotion': return await answerEmotion();
      case 'advice': return await answerAdvice();
      case 'risk': return await answerRisk();
      case 'ladder': return await answerLadder();
      case 'stock_quote': return await answerStock(text);
      case 'stock_kline': return await answerStockKline(text);
      case 'dragon_seats': return await answerDragonSeats(text);
      case 'breadth': return await answerBreadth();
      case 'flow': return await answerFlow();
      case 'rank': return await answerRank();
      case 'dragon': return await answerDragon();
      case 'sector': return await answerSector();
      case 'watch_show': return await answerWatchShow();
      case 'watch_add': return await answerWatchAdd(text);
      case 'watch_remove': return await answerWatchRemove(text);
      case 'price_alert_create': return await answerPriceAlertCreate(text);
      case 'record': return await answerRecord();
      case 'research_watch': return await answerResearchWatch(text);
      case 'service_inventory': return await answerServiceInventory(serviceGroup);
      case 'service_object_control': return await answerServiceObjectControl(text);
      case 'open_attention': return { html: '我先为你打开提醒中心；读取不会改变提醒状态，只有你主动处置时才会记录。', actions: [{ type: 'open_view', view: 'attention' }] };
      case 'research_new': return { html: '我已进入研究任务并打开新建面板。先写清问题，再预览来源与权限；不会自动运行。', actions: [{ type: 'open_view', view: 'research_new' }] };
      case 'research_review': return { html: '我已带你进入「研究 > 复盘」。AI 可以起草，但保存和最终结论仍由你确认。', actions: [{ type: 'open_view', view: 'research_review' }] };
      case 'research_advanced': return { html: '我已打开研究依据与高级设置。这里用于核对模型解释和数据来源，不会自动改变研究结论。', actions: [{ type: 'open_view', view: 'research_advanced' }] };
      case 'service_configure': return {
        html: '我先把你的安排整理成一张待确认行动单。确认前不会改变服务设置，也不会自动调用 AI、扩大数据来源或执行交易。',
        actions: [{ type: 'service_configure', text }],
      };
      case 'routine_control': {
        if (/^\s*立即恢复\s*$/.test(text) && state.routine?.runtime?.state !== 'paused') {
          return { html: '你想恢复哪项服务？当前盘前、盘中和收盘主动日程并未暂停，我不会猜测或改动其他提醒。', actions: [{ type: 'open_view', view: 'services' }] };
        }
        return {
          html: '我会先生成一张临时日程行动单，写清具体日期、影响范围和不受影响的提醒。确认前不会修改任何状态。',
          actions: [{ type: 'routine_control', text }],
        };
      }
      case 'routine_control_clarify': return {
        html: '“今天别提醒”可能指主动日程，也可能包括价格条件、研究值守和事件雷达。当前我可以安全地只暂停盘前、盘中、收盘日程；如果这是你的意思，请说：<b>暂停主动日程到明早</b>。',
        actions: [{ type: 'open_view', view: 'services' }],
      };
      case 'service_scope_clarify': return {
        html: '“主动服务”包括主动日程、价格条件、研究值守、事件雷达和 AI 值班，我不会把它悄悄缩小成某一项。当前可安全控制的是：<b>“暂停主动日程到明早”</b>；如要管理其他服务，我可以带你逐项选择。',
        actions: [{ type: 'open_view', view: 'services', manual: true, label: '逐项管理主动服务' }],
      };
      case 'service_center': return { html: '我已打开主动服务管理。试运行、持续授权和投递范围仍需你逐项确认。', actions: [{ type: 'open_view', view: 'services' }] };
      case 'ai_provider': return { html: '我已打开 DeepSeek 连接管理。密钥、云端对话和后台研究是三项独立授权。', actions: [{ type: 'open_view', view: 'ai_provider' }] };
      case 'diagnostics': return { html: '我已带你到数据与 AI 中心，可查看来源健康与产品诊断。诊断本身不会修改配置。', actions: [{ type: 'open_view', view: 'diagnostics' }] };
      case 'journal': return { html: '复盘和情绪日记都在「研究 > 复盘」📒。我先带你过去，生成内容后仍由你确认保存。', actions: [{ type: 'nav', page: 'strategy' }], chipText: '打开研究页' };
      case 'nav': {
        const page = matchPage(text);
        if (page) {
          const names = { overview: '今日', emotion: '市场 · 情绪周期', market: '市场 · 个股详情', ladder: '市场 · 赚钱结构', watch: '关注', strategy: '研究', epaper: '设置 · 显示设备', datasrc: '设置 · 数据与 AI', about: '设置 · 关于深脉' };
          return { html: `收到 🫡 已为你打开<b>${names[page]}</b>。`, actions: [{ type: 'nav', page }] };
        }
        return { html: HELP_HTML, actions: [] };
      }
      default:
        return {
          html: '这个问题我还拿不准 🤔 我是金融工作台里的助理，比较擅长：<br>· <b>情绪周期</b>：今天情绪怎么样 / 当前数据质量如何<br>· <b>个股行情</b>：帮我看看贵州茅台<br>· <b>涨停梯队</b>：龙头是谁 / 主线题材是什么<br>· <b>指挥全局</b>：打开涨停梯队 / 加自选茅台',
          actions: [],
        };
    }
  } catch (e) {
    return { html: '取数据时出了点小状况（' + esc(e.message) + '），上游可能正在限流，稍后再试～' };
  }
}

/** 尝试云端大脑（DeepSeek API），未配置时返回 null */
async function tryCloudBrain(history, contextRef = null) {
  try {
    const data = await api.chat(history, contextRef);
    if (data && data.mode === 'llm' && data.reply) return data;
    return null;
  } catch { return null; }
}

/* ============================================================
   聊天状态与视图（首页面板 + 全局抽屉共用同一对话）
   ============================================================ */

export const chatStore = {
  messages: [],   // {role, html, actions?, actionPlans?, safe?, sourceQuestion?, createdAt?, marketSnapshot?}
  typing: false,
  researchContext: null,
  listeners: new Set(),
  _load() {
    try {
      const saved = JSON.parse(localStorage.getItem(HISTORY_KEY));
      this.messages = Array.isArray(saved) ? saved.slice(-60).map(message => ({
        ...message,
        ...(Array.isArray(message?.actionPlans) ? {
          actionPlans: message.actionPlans.map(plan => ({ ...plan, uiBusy: false })),
        } : {}),
      })) : [];
      const context = JSON.parse(localStorage.getItem(RESEARCH_CONTEXT_KEY) || 'null');
      this.researchContext = context && context.contextRef ? context : null;
    } catch { this.messages = []; }
  },
  _save() {
    const messages = this.messages.slice(-60);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(messages)); } catch { /* 忽略 */ }
    persistChatHistory(messages);
  },
  _saveLocal() {
    const messages = this.messages.slice(-60);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(messages)); } catch { /* 忽略 */ }
  },
  push(role, html, actions, safe, sourceQuestion, metadata = {}) {
    const createdAt = Number(metadata.createdAt) || Date.now();
    this.messages.push({
      role, html, actions, safe: !!safe, sourceQuestion, createdAt,
      ...(metadata.marketSnapshot ? { marketSnapshot: metadata.marketSnapshot } : {}),
      ...(Array.isArray(metadata.actionPlans) && metadata.actionPlans.length
        ? { actionPlans: metadata.actionPlans } : {}),
      ...(metadata.contextReceipt ? { contextReceipt: metadata.contextReceipt } : {}),
    });
    this._save();
    this.notify();
  },
  setTyping(v) {
    this.typing = v;
    this.notify();
  },
  listen(fn) {
    this.listeners.add(fn);
    fn();
    return () => this.listeners.delete(fn);
  },
  notify() {
    this.listeners.forEach(fn => { try { fn(); } catch { /* 忽略 */ } });
  },
  clear() {
    this.messages = [];
    this.researchContext = null;
    try { localStorage.removeItem(RESEARCH_CONTEXT_KEY); } catch { /* 忽略 */ }
    this._save();
    this.notify();
  },
  setResearchContext(value) {
    const context = value && value.contextRef ? {
      ...value,
      title: String(value.title || '研究结果').slice(0, 180),
      dataAsOf: String(value.dataAsOf || '').slice(0, 40),
    } : null;
    this.researchContext = context;
    try {
      if (context) localStorage.setItem(RESEARCH_CONTEXT_KEY, JSON.stringify(context));
      else localStorage.removeItem(RESEARCH_CONTEXT_KEY);
    } catch { /* 忽略 */ }
    this.notify();
  },
  reload() {
    this._load();
    this.notify();
  },
  updateActionPlan(planId, next) {
    let changed = false;
    this.messages = this.messages.map(message => {
      if (!Array.isArray(message.actionPlans)) return message;
      let messageChanged = false;
      const actionPlans = message.actionPlans.map(plan => {
        if (!plan || plan.id !== planId) return plan;
        changed = true;
        messageChanged = true;
        return { ...plan, ...(next || {}) };
      });
      return messageChanged ? { ...message, actionPlans } : message;
    });
    if (changed) {
      // 行动状态由服务端 plan/receipt 持久化，本端只更新展示缓存。
      this._saveLocal();
      this.notify();
    }
    return changed;
  },
  visibleActionPlanIds() {
    return [...new Set(this.messages.flatMap(message => Array.isArray(message.actionPlans)
      ? message.actionPlans.map(plan => plan?.id).filter(Boolean) : []))].slice(-50);
  },
  mergeAuthoritativePlans(result) {
    const plans = Array.isArray(result?.plans) ? result.plans : [];
    const unavailable = new Set(Array.isArray(result?.unavailableIds) ? result.unavailableIds : []);
    let changed = false;
    this.messages = this.messages.map(message => {
      if (!Array.isArray(message.actionPlans)) return message;
      let messageChanged = false;
      const actionPlans = message.actionPlans.map(plan => {
        const authoritative = plans.find(row => row?.id === plan?.id);
        if (authoritative) {
          const merged = { ...plan, ...authoritative, uiBusy: false };
          if (JSON.stringify(merged) === JSON.stringify(plan)) return plan;
          messageChanged = true;
          changed = true;
          return merged;
        }
        if (unavailable.has(plan?.id)) {
          if (plan?.status === 'unavailable' && plan?.requiresConfirmation === false) return plan;
          messageChanged = true;
          changed = true;
          return { ...plan, status: 'unavailable', requiresConfirmation: false,
            failure: '这份旧行动单已不在本机记录中，不会自动重做。' };
        }
        return plan;
      });
      return messageChanged ? { ...message, actionPlans } : message;
    });
    if (changed) {
      // 权威回执只校正本端展示。禁止把旧的整份聊天快照回写服务端，
      // 避免覆盖另一端刚新增的对话；跨端真相始终来自 plan/receipt。
      this._saveLocal();
      this.notify();
    }
    return changed;
  },
  updateSafeAction(actionId, next) {
    let changed = false;
    this.messages = this.messages.map(message => {
      if (!Array.isArray(message.actions)) return message;
      let messageChanged = false;
      const actions = message.actions.map(action => {
        if (!action || action.actionId !== actionId) return action;
        changed = true;
        messageChanged = true;
        return { ...action, ...(next || {}) };
      });
      return messageChanged ? { ...message, actions } : message;
    });
    if (changed) {
      // 研究值守等安全动作已有独立服务端回执；这里只同步本端卡片，避免旧聊天整表覆盖。
      this._saveLocal();
      this.notify();
    }
    return changed;
  },
};

chatStore._load();
let actionStatusRequest = null;
let actionStatusGeneration = 0;
let actionPlansReconciling = false;
export function reconcileChatActions() {
  actionStatusGeneration += 1;
  if (actionStatusRequest) return actionStatusRequest;
  actionPlansReconciling = true;
  chatStore.notify();
  actionStatusRequest = (async () => {
    let result = null;
    while (true) {
      const generation = actionStatusGeneration;
      const planIds = chatStore.visibleActionPlanIds();
      if (!planIds.length) return null;
      try {
        result = await api.chatActionStatus(planIds);
        chatStore.mergeAuthoritativePlans(result);
      } catch { result = null; }
      if (generation === actionStatusGeneration) return result;
    }
  })().finally(() => {
    actionStatusRequest = null;
    actionPlansReconciling = false;
    chatStore.notify();
  });
  return actionStatusRequest;
}
document.addEventListener('profile-synced', () => {
  chatStore.reload();
  reconcileChatActions();
});
document.addEventListener('chat-action-reconcile', () => reconcileChatActions());

export function setResearchChatContext(taskResult) {
  chatStore.setResearchContext(taskResult || null);
}

/** 云端/纯文本内容渲染：转义 + 极简 Markdown */
function mdPlain(s) {
  let t = esc(s);
  t = t.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  t = t.replace(/\n/g, '<br>');
  return t;
}

const ANT_SVG = `<svg viewBox="0 0 48 48" style="width:30px;height:30px"><path d="M8 28c5 8 14 11 23 8 7-2 10-8 9-15-4 3-8 3-12 1-5-3-10-2-13 1-2 2-4 4-7 5Zm7-6c-4-7 2-13 8-12 4 0 6 3 6 6" fill="none" stroke="#7cb0ff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="22" cy="17" r="1.7" fill="#7cb0ff"/></svg>`;

function formatAnswerTime(timestamp) {
  const value = Number(timestamp);
  if (!value) return '';
  return new Date(value).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function freshnessMeta(message, currentSnapshot) {
  const freshness = classifyMessageFreshness(message, currentSnapshot);
  const recorded = freshness.recorded || message.marketSnapshot || {};
  const when = formatAnswerTime(message.createdAt || recorded.asOf);
  if (freshness.status === 'unknown') {
    return { stale: true, text: '历史回答 · 旧版本未记录数据时点' };
  }
  if (freshness.status === 'stale') {
    const formerTemp = recorded.temp === null || recorded.temp === undefined || recorded.temp === '' ? null : Number(recorded.temp);
    const former = [recorded.dataDate, Number.isFinite(formerTemp) ? `${formerTemp}°` : '', recorded.phase]
      .filter(Boolean).join(' · ');
    const current = freshness.current || {};
    const currentTemp = current.temp === null || current.temp === undefined || current.temp === '' ? null : Number(current.temp);
    const latest = [current.dataDate, Number.isFinite(currentTemp) ? `${currentTemp}°` : '', current.phase]
      .filter(Boolean).join(' · ');
    return { stale: true, text: `历史回答${former ? ` · 当时 ${former}` : when ? ` · ${when}` : ''}${latest ? `；当前 ${latest}` : ''}` };
  }
  const parts = [when ? `生成于 ${when}` : '', recorded.dataDate ? `数据日 ${recorded.dataDate}` : ''].filter(Boolean);
  return { stale: false, text: parts.join(' · ') };
}

function actionPlanCard(plan) {
  if (!plan || !plan.id) return '';
  const status = String(plan.status || 'pending');
  const statusLabels = {
    pending: '待你确认', executed: '已执行', undone: '已撤销', dismissed: '已取消',
    expired: '已过期', stale: '状态已变化', failed: '执行失败', unknown: '结果待核对',
    unavailable: '记录已归档', no_change: '无需改动', executing: '执行中',
    trial_required: '需要先试运行',
  };
  const receipt = plan.receipt || {};
  const actionType = plan.action?.type || '';
  const busy = plan.uiBusy === true;
  const confirmLabel = actionType === 'price_alert_create' ? '确认创建提醒'
    : actionType === 'price_alert_remove' ? '确认删除提醒'
      : actionType === 'service_object_control' && plan.action?.operation === 'pause' ? '确认暂停值守'
        : actionType === 'service_object_control' && plan.action?.operation === 'resume' ? '确认恢复值守'
      : actionType === 'routine_control' && plan.action?.operation === 'pause_until_morning' ? '确认暂停到明早'
        : actionType === 'routine_control' && plan.action?.operation === 'pause' ? '确认暂停'
        : actionType === 'routine_control' && plan.action?.operation === 'resume' ? '确认恢复'
          : '确认执行';
  const undoLabel = actionType === 'price_alert_create' ? '撤销这条提醒'
    : actionType === 'price_alert_remove' ? '恢复这条提醒'
      : actionType === 'service_object_control' && plan.action?.operation === 'pause' ? '撤销这次暂停'
        : actionType === 'service_object_control' && plan.action?.operation === 'resume' ? '撤销这次恢复'
      : actionType === 'routine_control' && plan.action?.operation === 'pause_until_morning' ? '撤销这次暂停'
        : '撤销上一步';
  const result = receipt.summary
    ? `<div class="chat-plan-receipt" role="status">${esc(receipt.summary)}</div>`
    : plan.failure ? `<div class="chat-plan-receipt error" role="status">${esc(plan.failure)}</div>` : '';
  let buttons = '';
  if (status === 'pending') {
    buttons = actionPlansReconciling || busy
      ? '<button class="btn sm" disabled>正在核对状态…</button>'
      : `<button class="btn primary sm" data-plan-action="confirm" data-plan-id="${esc(plan.id)}">${esc(confirmLabel)}</button>
        <button class="btn sm" data-plan-action="dismiss" data-plan-id="${esc(plan.id)}">取消</button>`;
  } else if (status === 'trial_required' && plan.action?.type === 'service_configure') {
    buttons = `<button class="btn primary sm" data-service-plan-open data-plan-id="${esc(plan.id)}">先试运行</button>
      <button class="btn sm" data-plan-action="dismiss" data-plan-id="${esc(plan.id)}">取消整句安排</button>`;
  } else if (status === 'executed' && plan.reversible && plan.undoUntil
      && Date.parse(plan.undoUntil) > Date.now()) {
    buttons = `<button class="btn sm" data-plan-action="undo" data-plan-id="${esc(plan.id)}">${esc(undoLabel)}</button>`;
  }
  const undoExpired = status === 'executed' && plan.reversible && plan.undoUntil
    && Date.parse(plan.undoUntil) <= Date.now();
  const undoTime = plan.undoUntil && Number.isFinite(Date.parse(plan.undoUntil))
    ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(plan.undoUntil))
    : '';
  const undoContract = undoExpired
    ? '撤销期限已过'
    : status === 'executed' && plan.reversible && undoTime
      ? `可在 ${undoTime} 前撤销`
      : status === 'pending' && plan.reversible
        ? '确认后 30 分钟内可撤销'
        : plan.reversible ? '可撤销' : '不可撤销';
  return `<section class="chat-action-plan ${esc(status)}" data-plan-card="${esc(plan.id)}" tabindex="-1" aria-busy="${busy ? 'true' : 'false'}">
    <div class="chat-plan-head"><b>${esc(plan.title || '工作台行动')}</b><span>${esc(statusLabels[status] || status)}</span></div>
    <div class="chat-plan-detail">${esc(plan.detail || '')}</div>
    <div class="chat-plan-contract">
      <span>${esc(undoContract)}</span><span>不包含交易</span><span>服务端再校验</span>
    </div>${result}<div class="chat-plan-actions">${buttons}</div>
  </section>`;
}

function researchWatchCard(action) {
  if (!action?.preview || !action.actionId) return '';
  const preview = action.preview;
  const target = action.target?.name || action.target?.code || '这项研究';
  if (action.status === 'active') {
    const receipt = action.receipt || {};
    return `<section class="chat-action-plan executed" data-watch-action-card="${esc(action.actionId)}">
      <div class="chat-plan-head"><b>值守已开启</b><span>主动服务</span></div>
      <div class="chat-plan-detail"><b>${esc(target)}</b> · 下次 ${esc(String(receipt.nextCheckAt || '').slice(5, 16).replace('T', ' '))} · 至 ${esc(String(receipt.expiresAt || preview.expiresAt || '').slice(5, 10))}<br>无实质变化时保持安静。</div>
      <div class="chat-plan-contract"><span>${Number(preview.sources?.length || 0)} 个既有来源</span><span>不调用 AI</span><span>不包含交易</span></div>
      <div class="chat-plan-actions"><button class="btn sm" data-watch-open-workflow="${esc(action.workflowId)}">查看这项研究</button></div>
    </section>`;
  }
  const frequency = preview.frequency === 'daily' ? '每个工作日一次' : '每个交易日收盘后';
  const permissions = (preview.permissions || []).map(permission => `<label class="chat-watch-permission"><input type="checkbox" data-watch-permission value="${esc(permission.id)}"><span>${esc(permission.label)}</span></label>`).join('');
  return `<section class="chat-action-plan pending chat-watch-card" data-watch-action-card="${esc(action.actionId)}">
    <div class="chat-plan-head"><b>跟进约定 · ${esc(target)}</b><span>尚未开启</span></div>
    <div class="chat-plan-detail">${esc(frequency)} · 至 ${esc(String(preview.expiresAt || '').slice(5, 10))}<br>沿用已确认的 ${Number(preview.sources?.length || 0)} 个来源；仅有实质变化时提醒，无变化不打扰。</div>
    <div class="chat-plan-contract"><span>不新增来源</span><span>不自动调用 DeepSeek</span><span>不改写结论或交易</span></div>
    <fieldset class="chat-watch-permissions"><legend>核对权限并开启</legend>${permissions}
      <label class="chat-watch-permission final"><input type="checkbox" data-watch-final value="confirm:watch"><span>我确认按以上范围开启值守</span></label>
    </fieldset>
    <div class="chat-plan-actions"><button class="btn primary sm" data-watch-confirm="${esc(action.actionId)}" disabled>确认开启</button><button class="btn sm" data-watch-open-workflow="${esc(action.workflowId)}">修改约定</button></div>
  </section>`;
}

function botBubble(message, currentSnapshot) {
  const { html, actions, actionPlans, safe, sourceQuestion } = message;
  const acts = (actions || []).map(a => {
    if (a.type === 'research_watch_preview') return '';
    let label = '';
    if (a.type === 'nav') {
      const names = { overview: '今日', emotion: '市场 · 情绪周期', market: '市场 · 个股详情', ladder: '市场 · 赚钱结构', watch: '关注', strategy: '研究', epaper: '设置 · 显示设备', datasrc: '设置 · 数据与 AI', about: '设置 · 关于深脉' };
      label = '打开' + (names[a.page] || a.page);
    } else if (a.type === 'quote') label = `看${a.name || a.code}K线`;
    else if (a.type === 'watch_add') label = '加入关注';
    else if (a.type === 'watch_remove') label = '取消关注';
    else if (a.type === 'refresh') label = '刷新数据';
    else if (a.type === 'record') label = '记录快照';
    else if (a.type === 'research_draft_preview') label = '查看研究预览';
    else if (a.type === 'open_view') {
      label = a.label || ({ attention: '打开提醒中心', research_new: '新建研究', research_review: '打开复盘',
        research_advanced: '查看依据', services: '管理主动服务', notifications: '打开通知',
        ai_provider: '管理 AI 连接', data_health: '查看数据健康', display: '打开显示设备',
        diagnostics: '查看诊断' })[a.view] || '打开对应功能';
    }
    if (!label) return '';
    return `<button class="chat-act" data-act='${JSON.stringify(a).replace(/'/g, '&#39;')}'>${esc(label)}</button>`;
  }).join('');
  const body = safe ? html : mdPlain(html);
  // 只转交用户原问题；本地助手回答属于参考材料，不能冒充用户意图。
  const askBtn = EMBEDDED && sourceQuestion
    ? `<button class="chat-act chat-act-ask" data-ask="${esc(String(sourceQuestion).slice(0, 400))}">🧠 让 DeepSeek 深入分析</button>`
    : '';
  const copyBtn = `<button class="chat-act" data-copy="${esc(html.replace(/<[^>]+>/g, ''))}">复制</button>`;
  const freshness = freshnessMeta(message, currentSnapshot);
  const retryBtn = freshness.stale && sourceQuestion
    ? `<button class="chat-act chat-act-refresh" data-regenerate="${esc(String(sourceQuestion).slice(0, 400))}">基于当前数据重新回答</button>`
    : '';
  const meta = freshness.text
    ? `<div class="chat-answer-meta ${freshness.stale ? 'stale' : ''}">${esc(freshness.text)}</div>` : '';
  const taskMeta = message.contextReceipt
    ? `<div class="chat-answer-meta">基于研究运行 ${esc(String(message.contextReceipt.runId || '').slice(-10))} · ${esc(String(message.contextReceipt.dataAsOf || '').slice(0, 16))}</div>` : '';
  const plans = (actionPlans || []).map(actionPlanCard).join('');
  const watchCards = (actions || []).filter(action => action.type === 'research_watch_preview').map(researchWatchCard).join('');
  return `<div class="msg-row bot">
    <div class="bot-avatar">${ANT_SVG.replace('width:30px;height:30px', 'width:26px;height:26px')}</div>
    <div class="chat-bot-content"><div class="bubble">${body}</div>${plans}${watchCards}${taskMeta}${meta}<div class="chat-acts">${acts}${copyBtn}${askBtn}${retryBtn}</div></div>
  </div>`;
}

function userBubble(text) {
  return `<div class="msg-row user"><div class="bubble">${esc(text)}</div></div>`;
}

function typingBubble() {
  return `<div class="msg-row bot">
    <div class="bot-avatar">${ANT_SVG.replace('width:30px;height:30px', 'width:26px;height:26px')}</div>
    <div><div class="bubble typing"><span></span><span></span><span></span></div></div>
  </div>`;
}

export function createChatView(root) {
  const CHIP_SETS = {
    today: ['今天市场怎么样', '打开提醒中心', '下一步研究什么'],
    market: ['为什么 TEMP 变化', '赚钱结构如何', '帮我看看工业富联'],
    focus: ['看看我的关注', '发起一个研究', '打开提醒中心'],
    research: ['发起一个研究', '打开复盘', '查看依据'],
    settings: ['检查数据健康', '管理主动服务', '打开显示设备'],
  };
  let currentSection = document.body.dataset.page === 'watch' ? 'focus' : 'today';
  const taskChips = ['最关键的证据是什么', '还有哪些反证未排除', '下一次应该观察什么'];
  const chipMarkup = () => (chatStore.researchContext ? taskChips : CHIP_SETS[currentSection])
    .map(c => `<button class="chip-btn">${esc(c)}</button>`).join('');
  root.classList.add('chat-view');
  root.innerHTML = `
    <section class="chat-research-context" data-research-context hidden></section>
    <div class="chat-msgs" data-msgs></div>
    <div class="chat-chips" data-chips>
      ${chipMarkup()}
      <button class="chip-btn chip-clear" data-clear title="清空对话">🗑 清空</button>
    </div>
    <div class="chat-input-row">
      <input data-input placeholder="告诉鲸小财你想完成什么…" maxlength="180" autocomplete="off">
      <button class="chat-send" data-send title="发送">➤</button>
    </div>`;

  const msgsEl = root.querySelector('[data-msgs]');
  const inputEl = root.querySelector('[data-input]');
  const sendBtn = root.querySelector('[data-send]');
  const chipsEl = root.querySelector('[data-chips]');
  const contextEl = root.querySelector('[data-research-context]');
  document.addEventListener('deeppulse-context', e => {
    currentSection = CHIP_SETS[e.detail?.section] ? e.detail.section : 'today';
    chipsEl.innerHTML = chipMarkup() + '<button class="chip-btn chip-clear" data-clear title="清空对话">🗑 清空</button>';
  });

  const render = () => {
    const currentSnapshot = marketSnapshotFromState(state);
    const context = chatStore.researchContext;
    contextEl.hidden = !context;
    contextEl.innerHTML = context ? `<div><span>正在追问这次研究</span><b>${esc(context.title || '研究结果')}</b><small>${esc(context.target?.name || context.target?.code || '')}${context.dataAsOf ? ` · ${esc(context.dataAsOf.slice(0, 10))}` : ''}</small></div><button type="button" data-clear-research-context aria-label="退出本次研究追问">×</button>` : '';
    chipsEl.innerHTML = chipMarkup() + '<button class="chip-btn chip-clear" data-clear title="清空对话">🗑 清空</button>';
    msgsEl.innerHTML = chatStore.messages
      .map(m => m.role === 'user' ? userBubble(m.html) : botBubble(m, currentSnapshot)).join('')
      + (chatStore.typing ? typingBubble() : '');
    msgsEl.scrollTop = msgsEl.scrollHeight;
  };
  const unsub = chatStore.listen(render);
  reconcileChatActions();

  async function send(text) {
    const t = text.trim();
    if (!t || chatStore.typing) return;
    chatStore.push('user', t);
    chatStore.setTyping(true);
    const started = Date.now();

    // 云端大脑优先（未配置时后端秒回 local 模式）
    const snapshotAtQuestion = marketSnapshotFromState(state, started);
    const taskContext = chatStore.researchContext;
    const history = historyForCurrentMarket(chatStore.messages.slice(-10), snapshotAtQuestion, started)
      .filter(m => m.role !== 'typing')
      .map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.role === 'user' ? m.html : m.html.replace(/<[^>]+>/g, '') }));
    let result = null;
    const localOnly = ['research_watch', 'service_inventory', 'service_object_control', 'price_alert_create'].includes(classify(t).intent);
    const cloud = localOnly ? null : await tryCloudBrain(history, taskContext?.contextRef || null);
    if (cloud) {
      result = {
        html: cloud.reply, actions: cloud.actions || [], actionPlans: cloud.actionPlans || [],
        rejectedActions: cloud.rejectedActions || [], safe: false,
        contextReceipt: cloud.contextReceipt || null,
      };
    } else {
      const local = taskContext && classify(t).intent === 'research_watch'
        ? await answerResultFollowupWatch(t, taskContext)
        : taskContext && !localOnly ? {
        html: `当前已绑定<b>${esc(taskContext.title || '这次研究结果')}</b>。本地模式不会凭空补写综合判断；你可以先查看保存的事实、缺口和下一步核验，连接 DeepSeek 后再继续追问。`,
        actions: [{ type: 'nav', page: 'strategy' }],
      } : await answer(t);
      const preview = await api.previewChatActions(local.actions || [], 'local').catch(error => ({
        safeActions: (local.actions || []).filter(action => ['nav', 'quote', 'refresh', 'open_view', 'research_draft_preview', 'research_watch_preview'].includes(action.type)),
        actionPlans: [], rejectedActions: [{ reason: error.message || '行动单生成失败' }],
      }));
      result = {
        html: local.html, actions: preview.safeActions || [], actionPlans: preview.actionPlans || [],
        rejectedActions: preview.rejectedActions || [], safe: true,
      };
    }

    if ((result.rejectedActions || []).length && !(result.actionPlans || []).length) {
      result.html += `${result.safe ? '<br>' : '\n'}⚠️ 我没有执行未通过服务端校验的动作，请核对标的后重试。`;
    }

    const wait = Math.max(0, 650 - (Date.now() - started));
    await new Promise(r => setTimeout(r, wait));
    chatStore.setTyping(false);
    chatStore.push('bot', result.html, result.actions || [], result.safe, t, {
      createdAt: Date.now(),
      marketSnapshot: marketSensitiveQuestion(t) ? marketSnapshotFromState(state) : null,
      actionPlans: result.actionPlans || [],
      contextReceipt: result.contextReceipt || null,
    });
    // Only validated, non-persistent UI actions can run automatically.
    (result.actions || []).filter(action => action.manual !== true).forEach(runAction);
  }

  inputEl.addEventListener('keydown', e => { if (e.key === 'Enter') { send(inputEl.value); inputEl.value = ''; } });
  sendBtn.addEventListener('click', () => { send(inputEl.value); inputEl.value = ''; });
  root.querySelector('[data-chips]').addEventListener('click', e => {
    const b = e.target.closest('.chip-btn');
    if (!b) return;
    if (b.dataset.clear !== undefined) {
      chatStore.clear();
      toast('对话已清空');
      return;
    }
    send(b.textContent);
  });
  contextEl.addEventListener('click', e => {
    if (!e.target.closest('[data-clear-research-context]')) return;
    chatStore.setResearchContext(null);
    toast('已退出本次研究追问；研究结果仍保留');
  });
  msgsEl.addEventListener('change', e => {
    const card = e.target.closest('[data-watch-action-card]');
    if (!card) return;
    const required = [...card.querySelectorAll('[data-watch-permission], [data-watch-final]')];
    const confirm = card.querySelector('[data-watch-confirm]');
    if (confirm) confirm.disabled = !required.length || required.some(input => !input.checked);
  });
  msgsEl.addEventListener('click', e => {
    const serviceObjectButton = e.target.closest('[data-service-object-ref]');
    if (serviceObjectButton) {
      const objectRef = serviceObjectButton.dataset.serviceObjectRef || '';
      const operation = serviceObjectButton.dataset.serviceOperation || '';
      const label = serviceObjectButton.dataset.serviceLabel || '这项研究';
      const verb = operation === 'pause' ? '暂停' : '恢复';
      serviceObjectButton.disabled = true;
      serviceObjectButton.textContent = '正在生成行动单…';
      chatStore.push('user', `${verb}“${label}”研究值守`);
      api.previewChatActions([{ type: 'service_object_control', objectRef, operation }], 'local')
        .then(result => {
          const plans = result.actionPlans || [];
          const rejected = result.rejectedActions || [];
          const reason = rejected[0]?.reason;
          chatStore.push('bot', plans.length
            ? `我已核对“${esc(label)}”的当前状态。确认前不会改变服务；行动单只影响这一条研究值守。`
            : `没有生成行动单：${esc(reason || '这项服务当前不能这样操作')} 未修改任何内容。`,
          [], true, '', { createdAt: Date.now(), actionPlans: plans });
          requestAnimationFrame(() => msgsEl.querySelector(`[data-plan-card="${CSS.escape(plans[0]?.id || '')}"]`)?.focus());
        })
        .catch(error => {
          chatStore.push('bot', `行动单生成失败：${esc(error.message || '请稍后重试')} 未修改任何内容。`, [], true);
        });
      return;
    }
    const servicePlanOpen = e.target.closest('[data-service-plan-open]');
    if (servicePlanOpen) {
      const plan = chatStore.messages.flatMap(message => message.actionPlans || [])
        .find(item => item?.id === servicePlanOpen.dataset.planId);
      document.dispatchEvent(new CustomEvent('whale-view-open', { detail: { view: 'services' } }));
      setTimeout(() => document.dispatchEvent(new CustomEvent('service-plan-handoff', {
        detail: { planId: plan?.id },
      })), 80);
      toast('已带入你的完整安排；先查看真实样例，再继续确认剩余设置', 'ok');
      return;
    }
    const watchOpen = e.target.closest('[data-watch-open-workflow]');
    if (watchOpen) {
      document.dispatchEvent(new CustomEvent('nav', { detail: { page: 'strategy' } }));
      setTimeout(() => document.dispatchEvent(new CustomEvent('research-workflow-open', {
        detail: { workflowId: watchOpen.dataset.watchOpenWorkflow },
      })), 80);
      return;
    }
    const watchConfirm = e.target.closest('[data-watch-confirm]');
    if (watchConfirm) {
      const actionId = watchConfirm.dataset.watchConfirm;
      const action = chatStore.messages.flatMap(message => message.actions || [])
        .find(item => item?.actionId === actionId);
      const card = watchConfirm.closest('[data-watch-action-card]');
      if (!action || !card) return;
      const confirmations = [...card.querySelectorAll('[data-watch-permission]:checked')]
        .map(input => input.value);
      if (card.querySelector('[data-watch-final]:checked')) confirmations.push('confirm:watch');
      watchConfirm.disabled = true;
      watchConfirm.textContent = '正在开启…';
      const clientRequestId = globalThis.crypto?.randomUUID?.()
        || `watch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      api.mutateResearchWorkflow('watch_confirm', {
        workflowId: action.workflowId, options: action.options,
        previewId: action.preview.previewId, confirmations,
        contextRef: action.contextRef,
        watchStateFingerprint: action.watchStateFingerprint,
        clientRequestId,
      }).then(result => {
        const watch = result.updated?.watch || {};
        chatStore.updateSafeAction(actionId, {
          status: 'active', receipt: {
            ...(result.receipt || {}), nextCheckAt: watch.nextCheckAt,
            expiresAt: watch.expiresAt, noChange: result.noChange === true,
          },
        });
        if (result.workflows) {
          state.researchWorkflows = result.workflows;
          bus.dispatchEvent(new CustomEvent('research-workflows', { detail: result.workflows }));
        }
        toast(result.noChange ? '这项研究已在值守，不会重复开启' : '值守已开启；无变化时保持安静', 'ok');
      }).catch(error => {
        watchConfirm.disabled = false;
        watchConfirm.textContent = '确认开启';
        toast(error.message || '开启研究值守失败', 'err');
      });
      return;
    }
    const planButton = e.target.closest('[data-plan-action]');
    if (planButton) {
      const action = planButton.dataset.planAction;
      const planId = planButton.dataset.planId;
      chatStore.updateActionPlan(planId, { uiBusy: true });
      api.mutateChatAction(action, planId).then(async result => {
        if (Array.isArray(result.watchlist)) applyServerWatchlist(result.watchlist);
        if (Array.isArray(result.alerts)) applyServerAlerts(result.alerts);
        if (['service_configure', 'routine_control', 'service_object_control'].includes(result.plan?.action?.type)) {
          await syncProfile();
          if (result.plan?.action?.type === 'service_object_control') {
            bus.dispatchEvent(new CustomEvent('research-workflows', { detail: state.researchWorkflows || [] }));
            bus.dispatchEvent(new CustomEvent('service-inventory-refresh'));
          } else {
            state.routine = await api.routineStatus();
            bus.dispatchEvent(new CustomEvent('market-routine', { detail: state.routine }));
          }
        }
        chatStore.updateActionPlan(planId, { ...(result.plan || {}), receipt: result.receipt || null, uiBusy: false });
        const summary = result.receipt && result.receipt.summary;
        toast(summary || (action === 'dismiss' ? '已取消行动单' : '行动单已更新'), 'ok');
        requestAnimationFrame(() => msgsEl.querySelector(`[data-plan-card="${CSS.escape(planId)}"] [data-plan-action="undo"], [data-plan-card="${CSS.escape(planId)}"]`)?.focus());
      }).catch(async error => {
        const reconciled = await reconcileChatActions();
        const actual = (reconciled?.plans || []).find(plan => plan?.id === planId);
        if (actual && !['pending', 'executing'].includes(actual.status)) {
          let alertSyncFailed = false;
          if (['price_alert_create', 'price_alert_remove', 'service_object_control'].includes(actual.action?.type)
            && ['executed', 'undone'].includes(actual.status)) {
            try { await syncProfile(); } catch { alertSyncFailed = true; }
          }
          chatStore.updateActionPlan(planId, { ...actual, uiBusy: false });
          const summary = actual.receipt?.summary || actual.failure || '行动单状态已从本机记录恢复';
          if (alertSyncFailed) toast('操作已完成，当前页面暂未同步；稍后刷新即可恢复。', 'warn');
          else toast(summary, ['executed', 'undone', 'dismissed'].includes(actual.status) ? 'ok' : 'err');
          requestAnimationFrame(() => msgsEl.querySelector(`[data-plan-card="${CSS.escape(planId)}"]`)?.focus());
          return;
        }
        const message = error && error.message ? error.message : '操作失败';
        if (/expired|过期/i.test(message)) chatStore.updateActionPlan(planId, { status: 'expired', failure: '行动单已过期，请重新提出需求。', uiBusy: false });
        else if (/stale|已变化|新变化/i.test(message)) chatStore.updateActionPlan(planId, { status: 'stale', failure: message, uiBusy: false });
        else chatStore.updateActionPlan(planId, { uiBusy: false });
        toast(message, 'err');
        requestAnimationFrame(() => msgsEl.querySelector(`[data-plan-card="${CSS.escape(planId)}"] [data-plan-action="${CSS.escape(action)}"]`)?.focus());
      });
      return;
    }
    const regenerateBtn = e.target.closest('[data-regenerate]');
    if (regenerateBtn) {
      send(regenerateBtn.dataset.regenerate || '');
      return;
    }
    const askBtn = e.target.closest('[data-ask]');
    if (askBtn) {
      const sent = askDeepSeek({
        question: `请继续深入分析这个问题：${askBtn.dataset.ask}`,
        context: { intent: 'continue-deeppulse-question', originalQuestion: askBtn.dataset.ask },
      });
      if (!sent) toast('请在 DeepSeek Harness 中打开深脉后使用', 'err');
      return;
    }
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      navigator.clipboard?.writeText(copyBtn.dataset.copy || '').then(
        () => toast('已复制到剪贴板'),
        () => toast('复制失败', 'err'),
      );
      return;
    }
    const btn = e.target.closest('.chat-act');
    if (btn) {
      try { runAction(JSON.parse(btn.dataset.act)); } catch { /* 忽略 */ }
    }
  });

  const rerenderForMarket = () => render();
  bus.addEventListener('emotion', rerenderForMarket);
  const freshnessTimer = window.setInterval(render, 60_000);

  return { send, destroy: () => {
    unsub();
    bus.removeEventListener('emotion', rerenderForMarket);
    window.clearInterval(freshnessTimer);
  } };
}

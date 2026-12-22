/**
 * AI股票简报 — 单文件 Web 应用（免登录版）
 * 数据：东方财富公开行情接口（浏览器直连）
 * AI：WorkBuddy 云服务免密钥大模型（匿名访问模式）
 * 存储：浏览器 localStorage（自选股/历史报告/推送设置）
 * 推送：企微群机器人 webhook（浏览器直调 qyapi.weixin.qq.com）
 */

/* ============ 全局状态 ============ */
const state = {
  modelId: null,
  models: [],
  watchlist: [],   // [{secid, code, name}]
  reports: [],     // 今日报告
  history: [],     // 历史报告
  overview: null,
  limitStats: null, // 涨跌停统计
  marketMd: '',
  generating: false,
  webhook: null,
}

/* ============ 本地持久化（localStorage，无需登录） ============ */
const LS_KEYS = {
  watchlist: 'stock_brief_watchlist',
  history: 'stock_brief_history',
  webhook: 'stock_brief_webhook',
}

function lsGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch { return fallback }
}

function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch (e) { console.error('本地存储失败', e) }
}

/* ============ 启动 ============ */
async function initApp() {
  showAppView()
  state.watchlist = lsGet(LS_KEYS.watchlist, [])
  state.history = lsGet(LS_KEYS.history, [])
  state.webhook = lsGet(LS_KEYS.webhook, null)
  document.getElementById('webhook-input').value = (state.webhook && state.webhook.url) || ''
  document.getElementById('push-daily-check').checked = !!(state.webhook && state.webhook.daily)
  await Promise.all([loadModels(), refreshMarketOverview(), refreshLimitStats()])
  renderAll()
}

async function loadModels() {
  try {
    state.models = await listModels()
    // 默认选中第一个（或 auto）
    const auto = state.models.find(m => m.id === 'auto')
    state.modelId = (auto || state.models[0] || {}).id || null
    renderModelSelect()
    if (!state.models.length) toast('当前应用未开通可用模型，请在 WorkBuddy 控制台添加')
  } catch (e) {
    console.error('模型列表加载失败', e)
    toast('模型加载失败，请检查网络后刷新')
  }
}

function showAppView() {
  const view = document.getElementById('view-app')
  if (view) view.classList.remove('hidden')
}

/* ============ 自选股管理 ============ */
function persistWatchlist() {
  lsSet(LS_KEYS.watchlist, state.watchlist.map(s => ({ secid: s.secid, code: s.code, name: s.name })))
}

async function addStock() {
  const input = document.getElementById('stock-input')
  const raw = input.value.trim()
  if (!raw) return
  if (state.watchlist.length >= 12) return toast('最多添加 12 只（控制 AI 分析时长）')
  const exist = state.watchlist.find(s => s.code === raw || s.secid === raw)
  if (exist) return toast(`${exist.name} 已在自选`)
  input.value = ''
  setAddLoading(true)
  try {
    const resolved = await resolveCode(raw)
    if (!resolved) return toast('代码识别失败：请输入 6 位 A 股代码')
    state.watchlist.push({ secid: resolved.secid, code: resolved.code, name: resolved.name })
    persistWatchlist()
    renderWatchlist()
    toast(`已添加 ${resolved.name}`)
  } catch (e) {
    console.error(e)
    toast('添加失败：' + (e.message || '未知错误'))
  } finally { setAddLoading(false) }
}

async function removeStock(secid) {
  state.watchlist = state.watchlist.filter(s => s.secid !== secid)
  state.reports = state.reports.filter(r => r.secid !== secid)
  persistWatchlist()
  renderWatchlist()
  renderReports()
}

function setAddLoading(b) {
  document.getElementById('add-stock-btn').textContent = b ? '识别中…' : '＋添加'
  document.getElementById('add-stock-btn').disabled = b
}

/* ============ 大盘概览 ============ */
async function refreshMarketOverview() {
  try {
    state.overview = await fetchMarketOverview()
    renderMarketOverview()
  } catch (e) { console.error('大盘数据失败', e) }
}

/* ============ 涨跌停统计 ============ */
async function refreshLimitStats() {
  try {
    state.limitStats = await fetchLimitStats()
    renderLimitBoard()
  } catch (e) {
    console.error('涨跌停数据失败', e)
    const box = document.getElementById('limit-board')
    if (box) box.innerHTML = ''
  }
}

function renderLimitBoard() {
  const box = document.getElementById('limit-board')
  if (!box) return
  box.innerHTML = state.limitStats ? renderLimitCard(state.limitStats) : ''
}

/** 涨跌停名单展开/收起（事件委托） */
document.addEventListener('click', e => {
  const btn = e.target.closest('.lbs-toggle')
  if (!btn) return
  const key = btn.dataset.toggle
  const list = document.getElementById('lb-list-' + key)
  if (!list) return
  const extras = list.querySelectorAll('.lbs-extra')
  const showing = extras.length && !extras[0].classList.contains('hidden')
  extras.forEach(el => el.classList.toggle('hidden', showing))
  const total = list.children.length
  btn.textContent = showing ? `展开全部 ${total} 只 ▾` : `收起 ▴`
})

/* ============ 生成今日简报 ============ */
async function generateDaily() {
  if (state.generating) return
  if (!state.watchlist.length) return toast('请先添加自选股')
  if (!state.modelId) return toast('模型加载中，请稍候')
  state.generating = true
  setGenerateBtn(true)
  state.reports = []
  state.marketMd = ''
  renderReports()
  renderMarketMd()
  showProgress()
  try {
    // 1. 大盘复盘
    setProgress('正在生成大盘复盘…')
    try {
      const compactOverview = {
        指数: (state.overview.indices || []).map(i => `${i.name} 收${i.close} ${i.chg > 0 ? '+' : ''}${i.chg}%`),
        领涨板块: (state.overview.topSectors || []).map(s => `${s.name} ${s.chg}%`),
        领跌板块: (state.overview.bottomSectors || []).map(s => `${s.name} ${s.chg}%`),
      }
      // 补充涨跌停情绪数据（连板高度是市场情绪的核心指标）
      if (state.limitStats) {
        const ls = state.limitStats
        const maxBoard = ls.ztByLianban.length ? ls.ztByLianban[ls.ztByLianban.length - 1].boards : 0
        compactOverview.涨停跌停 = `涨停${ls.ztCount}家 / 跌停${ls.dtCount}家 / 最高${maxBoard}板`
        compactOverview.连板梯队 = ls.ztByLianban.filter(x => x.boards >= 2).map(x => `${x.boards}板${x.count}家`).join('、') || '无连板'
        compactOverview.涨停板块 = ls.ztSectors.slice(0, 5).map(s => `${s.name}${s.count}家`).join('、')
      }
      state.marketMd = await analyzeMarket(state.modelId, compactOverview)
      if (!state.marketMd) state.marketMd = '## 大盘复盘\n今日复盘生成失败，请稍后重试。'
    } catch (e) {
      console.error('大盘分析失败', e)
      state.marketMd = `## 大盘复盘\nAI 分析暂不可用（${(e && (e.error && e.error.code || e.message)) || '未知错误'}），请稍后重试。`
    }
    renderMarketMd()

    // 2. 逐股分析
    for (let i = 0; i < state.watchlist.length; i++) {
      const s = state.watchlist[i]
      setProgress(`正在分析 ${s.name}（${i + 1}/${state.watchlist.length}）…`)
      try {
        const r = await analyzeOne(s)
        state.reports.push(r)
        renderReports()
        await saveReport(r)
      } catch (e) {
        console.error(e)
        state.reports.push(errorReport(s, e.message))
        renderReports()
      }
    }
    // 3. 推送（若已配置）
    await pushIfConfigured()
    toast('今日简报已生成 ✓')
  } finally {
    state.generating = false
    setGenerateBtn(false)
    hideProgress()
    loadHistory()
  }
}

async function analyzeOne(s) {
  const [{ quote, bars }, news] = await Promise.all([
    fetchStockData(s.secid),
    fetchStockNews(s.secid).catch(() => []),
  ])
  const ind = computeIndicators(bars)
  const valuation = valuationFromQuote(quote)
  // 统一报价视图（东财 f 字段 ÷100，腾讯已是元）
  const qv = quote.source === 'tencent'
    ? {
        price: quote.data.price, chgPct: quote.data.chgPct,
        open: quote.data.open, high: quote.data.high, low: quote.data.low,
        amountE: quote.data.amount != null ? quote.data.amount / 1e8 : null,
        turnover: quote.data.turnover,
      }
    : (() => {
        const q = quote.data
        return {
          price: q.f43 != null ? q.f43 / 100 : null,
          chgPct: q.f170 != null ? q.f170 / 100 : null,
          open: q.f46 != null ? q.f46 / 100 : null,
          high: q.f44 != null ? q.f44 / 100 : null,
          low: q.f45 != null ? q.f45 / 100 : null,
          amountE: q.f48 != null ? q.f48 / 1e8 : null,
          turnover: q.f168 != null ? q.f168 / 100 : null,
        }
      })()
  const indSummary = {
    现价: ind.price,
    MA5: round2(ind.ma5), MA10: round2(ind.ma10), MA20: round2(ind.ma20), MA60: round2(ind.ma60),
    均线多头排列: ind.ma5 > ind.ma10 && ind.ma10 > ind.ma20,
    MACD: ind.macd ? { DIF: round2(ind.macd.dif), DEA: round2(ind.macd.dea), 柱: round2(ind.macd.bar), 金叉: ind.macd.goldenCross } : null,
    RSI14: ind.rsi == null ? null : Math.round(ind.rsi),
    KDJ: ind.kdj ? { K: Math.round(ind.kdj.k), D: Math.round(ind.kdj.d), J: Math.round(ind.kdj.j) } : null,
    布林: ind.boll && ind.boll.mid != null ? { 上轨: round2(ind.boll.upper), 中轨: round2(ind.boll.mid), 下轨: round2(ind.boll.lower) } : null,
    量比5日均量: ind.volRatio == null ? null : +ind.volRatio.toFixed(2),
    近5日涨跌: ind.chg5 == null ? null : +ind.chg5.toFixed(2),
    近20日涨跌: ind.chg20 == null ? null : +ind.chg20.toFixed(2),
    '52周高点': ind.high52w, '52周低点': ind.low52w,
    '现价距52周高点回撤': +(((ind.price - ind.high52w) / ind.high52w) * 100).toFixed(1) + '%',
    K线形态: ind.pattern,
  }
  const newsTitles = news.map(n => `${n.time.slice(5, 10)} ${n.title}`)
  const ai = await analyzeStock(state.modelId, {
    name: s.name, code: s.code, quote: qv, indSummary, valuation, news: newsTitles,
  })
  if (!ai || !ai.verdict) throw new Error('AI 输出解析失败')
  return {
    secid: s.secid, code: s.code, name: s.name,
    verdict: ai.verdict, score: ai.score, summary: ai.summary,
    risk_alerts: ai.risk_alerts || [], catalysts: ai.catalysts || [],
    trade_plan: ai.trade_plan || {},
    price: qv.price, change_pct: qv.chgPct,
    indicators: {
      rsi: ind.rsi, macd_dif: ind.macd ? ind.macd.dif : null, macd_dea: ind.macd ? ind.macd.dea : null,
      macd_golden: ind.macd ? ind.macd.goldenCross : null,
      ma5: ind.ma5, ma20: ind.ma20, vol_ratio: ind.volRatio, pe: valuation.pe, pb: valuation.pb,
    },
    news, quoteView: qv, indSummary,
  }
}

function errorReport(s, msg) {
  return { secid: s.secid, code: s.code, name: s.name, verdict: '观望', score: null,
    summary: '分析失败：' + msg, risk_alerts: [], catalysts: [], trade_plan: {},
    price: null, change_pct: null, indicators: null }
}

function round2(x) { return x == null ? null : +x.toFixed(2) }

/* ============ 报告持久化（localStorage，保留最近 60 条） ============ */
function persistHistory() {
  // 同一股票同一天只保留最新一条
  const byKey = new Map()
  for (const h of state.history) {
    const key = `${h.secid}_${h.report_date}`
    const prev = byKey.get(key)
    if (!prev || (h.created_at_ms || 0) > (prev.created_at_ms || 0)) byKey.set(key, h)
  }
  state.history = [...byKey.values()].sort((a, b) => (b.created_at_ms || 0) - (a.created_at_ms || 0)).slice(0, 60)
  lsSet(LS_KEYS.history, state.history)
}

function saveReport(r) {
  const today = new Date().toLocaleDateString('sv-SE') // YYYY-MM-DD
  const row = {
    id: `${r.secid}_${today}`,
    secid: r.secid, code: r.code, name: r.name,
    verdict: r.verdict, score: r.score, summary: r.summary,
    risk_alerts: r.risk_alerts, catalysts: r.catalysts, trade_plan: r.trade_plan,
    price: r.price, change_pct: r.change_pct, indicators_json: r.indicators,
    report_date: today,
    created_at_ms: Date.now(),
  }
  const exist = state.history.find(h => h.id === row.id)
  if (exist) Object.assign(exist, row)
  else state.history.unshift(row)
  persistHistory()
  renderHistory()
}

function loadHistory() {
  state.history = lsGet(LS_KEYS.history, [])
  renderHistory()
}

function deleteReport(id) {
  state.history = state.history.filter(h => h.id !== id)
  persistHistory()
  renderHistory()
}

/* ============ 企微推送（配置存 localStorage） ============ */
function saveWebhook() {
  const url = document.getElementById('webhook-input').value.trim()
  const daily = document.getElementById('push-daily-check').checked
  if (url && !/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[\w-]{8,}$/.test(url)) {
    return toast('企微机器人地址格式不正确')
  }
  state.webhook = { url, daily }
  lsSet(LS_KEYS.webhook, state.webhook)
  toast('推送设置已保存 ✓')
}

async function pushIfConfigured() {
  if (!state.webhook || !state.webhook.url || !state.reports.length) return
  if (!state.webhook.daily) return
  try {
    await pushToWechat()
    toast('已推送到企微群 ✓')
  } catch (e) {
    toast('推送失败：' + (e.message || ''))
  }
}

/** 组装 markdown 文本并 POST 到企微 webhook */
async function pushToWechat() {
  const lines = []
  const today = new Date().toLocaleDateString('zh-CN')
  lines.push(`**📊 AI股票简报 · ${today}**`)
  if (state.marketMd) {
    lines.push('')
    lines.push(state.marketMd.split('\n').filter(l => !l.startsWith('#')).join('\n').slice(0, 300))
  }
  for (const r of state.reports) {
    const v = r.verdict === '买入' ? '🟥买入' : r.verdict === '卖出' ? '🟩卖出' : '🟨观望'
    lines.push('')
    lines.push(`**${r.name}(${r.code})** ${v} ${r.score != null ? r.score + '分' : ''} 现价¥${fmt(r.price)} ${pct(r.change_pct)}`)
    if (r.summary) lines.push(r.summary)
  }
  lines.push('')
  lines.push('_仅供学习参考，不构成投资建议_')
  const res = await fetch(state.webhook.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgtype: 'markdown', markdown: { content: lines.join('\n').slice(0, 4000) } }),
  })
  const j = await res.json()
  if (j.errcode !== 0) throw new Error(j.errmsg || '企微返回错误')
}

/* ============ 渲染 ============ */
function renderAll() {
  renderWatchlist()
  renderMarketOverview()
  renderReports()
  renderHistory()
}

function renderModelSelect() {
  const sel = document.getElementById('model-select')
  if (!sel || !state.models.length) return
  sel.innerHTML = state.models.map(m => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`).join('')
  if (state.modelId) sel.value = state.modelId
}

function renderWatchlist() {
  const box = document.getElementById('watchlist-items')
  box.innerHTML = state.watchlist.map(s => `
    <span class="wl-chip" data-secid="${esc(s.secid)}">
      ${esc(s.name)} <small>${esc(s.code)}</small>
      <i class="wl-del" data-action="del">✕</i>
    </span>`).join('') || '<span class="wl-empty">暂无自选股，添加后生成简报</span>'
  document.getElementById('wl-count').textContent = state.watchlist.length ? `${state.watchlist.length} 只` : ''
  document.getElementById('generate-btn').disabled = !state.watchlist.length
}

function renderMarketOverview() {
  if (!state.overview) return
  document.getElementById('indices-bar').innerHTML = renderIndicesBar(state.overview.indices)
  const board = document.getElementById('sector-board')
  // 板块数据仅东财提供；无数据时隐藏整块，避免空标题
  const hasSectors = (state.overview.topSectors || []).length + (state.overview.bottomSectors || []).length > 0
  board.innerHTML = hasSectors
    ? renderSectorBoard(state.overview.topSectors, state.overview.bottomSectors)
    : ''
  board.style.display = hasSectors ? '' : 'none'
}

function renderReports() {
  const box = document.getElementById('report-list')
  box.innerHTML = state.reports.map(renderStockCard).join('')
  document.getElementById('report-count').textContent = state.reports.length
    ? `${state.reports.length} 只 · ${state.reports.filter(r => r.verdict === '买入').length}买 / ${state.reports.filter(r => r.verdict === '观望').length}观 / ${state.reports.filter(r => r.verdict === '卖出').length}卖`
    : ''
}

function renderMarketMd() {
  const box = document.getElementById('market-md')
  box.innerHTML = state.marketMd ? renderMarketCard(state.marketMd) : ''
}

function renderHistory() {
  const box = document.getElementById('history-list')
  box.innerHTML = state.history.map(renderHistoryItem).join('') || '<div class="wl-empty">暂无历史报告</div>'
}

function setGenerateBtn(b) {
  const btn = document.getElementById('generate-btn')
  btn.textContent = b ? '⏳ 分析中…' : '⚡ 生成今日简报'
  btn.disabled = b || !state.watchlist.length
}

function showProgress() { document.getElementById('progress-bar').classList.remove('hidden') }
function hideProgress() { document.getElementById('progress-bar').classList.add('hidden') }
function setProgress(t) { document.getElementById('progress-text').textContent = t }

function toast(msg, ms = 2600) {
  const t = document.getElementById('toast')
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(t._timer)
  t._timer = setTimeout(() => t.classList.remove('show'), ms)
}

/* ============ 事件绑定 ============ */
document.addEventListener('DOMContentLoaded', () => {
  // 自选股
  document.getElementById('add-stock-btn').addEventListener('click', addStock)
  document.getElementById('stock-input').addEventListener('keydown', e => { if (e.key === 'Enter') addStock() })
  document.getElementById('watchlist-items').addEventListener('click', e => {
    const del = e.target.closest('[data-action="del"]')
    if (del) removeStock(del.closest('.wl-chip').dataset.secid)
  })
  // 生成
  document.getElementById('generate-btn').addEventListener('click', generateDaily)
  // 模型
  document.getElementById('model-select').addEventListener('change', e => { state.modelId = e.target.value })
  // 历史
  document.getElementById('history-list').addEventListener('click', e => {
    const del = e.target.closest('[data-action="del"]')
    if (del) deleteReport(del.closest('.history-item').dataset.id)
  })
  // 推送
  document.getElementById('webhook-save-btn').addEventListener('click', saveWebhook)
  document.getElementById('webhook-test-btn').addEventListener('click', async () => {
    const url = document.getElementById('webhook-input').value.trim()
    if (!url) return toast('请先填写 webhook 地址')
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msgtype: 'text', text: { content: '✅ AI股票简报 · 推送通道测试成功' } }),
      })
      const j = await res.json()
      if (j.errcode !== 0) throw new Error(j.errmsg)
      toast('测试消息已发送 ✓ 请到企微群查看')
    } catch (e) {
      toast('测试失败：' + (e.message || '网络错误'))
    }
  })
  // Tab
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn))
    document.querySelectorAll('.tab-page').forEach(p => p.classList.toggle('hidden', p.id !== btn.dataset.tab))
  }))
  // 主题
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const html = document.documentElement
    const dark = html.dataset.theme === 'dark'
    html.dataset.theme = dark ? 'light' : 'dark'
    localStorage.setItem('stock-theme', html.dataset.theme)
    document.getElementById('theme-toggle').textContent = dark ? '🌙' : '☀️'
  })
  const savedTheme = localStorage.getItem('stock-theme')
  if (savedTheme === 'dark') {
    document.documentElement.dataset.theme = 'dark'
    document.getElementById('theme-toggle').textContent = '☀️'
  }
  document.getElementById('market-date').textContent = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })

  initApp().catch(e => {
    console.error(e)
    toast('初始化失败：' + (e.message || '未知错误'))
  })
})

/**
 * GitHub Actions 每日简报推送脚本
 * 数据源：东方财富公开行情接口（无需密钥）
 * 推送：企业微信群机器人 webhook
 *
 * 环境变量：
 *   WATCHLIST          逗号分隔的6位A股代码，如 600519,300750,000858
 *   WECHAT_WEBHOOK_URL 企微机器人地址
 *   DRY_RUN            =1 时只打印不推送（调试用）
 */

const DRY_RUN = process.env.DRY_RUN === '1'

import { createRequire as _createRequire } from 'node:module'
const require_module = _createRequire(import.meta.url)

const EM = 'https://push2.eastmoney.com'
const EM_HIS = 'https://push2his.eastmoney.com'

const sleep = ms => new Promise(r => setTimeout(r, ms))

/* 加载 .env.local（本地运行时自动读取，Actions 由 secrets 注入） */
function loadLocalEnv() {
  try {
    const { createRequire } = require_module
    const fs = require_module('node:fs')
    const path = require_module('node:path')
    const file = path.resolve(process.cwd(), '.env.local')
    if (!fs.existsSync(file)) return
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/)
      if (!m) continue
      const [, k, v] = m
      if (process.env[k] === undefined) process.env[k] = v.replace(/^['"]|['"]$/g, '').trim()
    }
    console.log('已加载 .env.local 配置')
  } catch { /* 无配置文件时忽略 */ }
}

/* 运行时取配置（必须在 loadLocalEnv 之后调用） */
const cfg = () => ({
  watchlist: (process.env.WATCHLIST || '').split(',').map(s => s.trim()).filter(Boolean),
  webhook: (process.env.WECHAT_WEBHOOK_URL || '').trim(),
})

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' } })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  const text = await res.text()
  // push2 部分接口返回 JSONP，剥离回调包裹
  const m = text.match(/^[^(]*\(([\s\S]*)\)\s*;?\s*$/)
  return JSON.parse(m ? m[1] : text)
}

function secidOf(code) {
  return /^(6|9|5)/.test(code) ? `1.${code}` : `0.${code}`
}

const fmt = (n, d = 2) => (n == null || n === '-' || isNaN(n) ? '--' : Number(n).toFixed(d))
const pct = n => (n == null || isNaN(n) ? '--' : `${n > 0 ? '+' : ''}${Number(n).toFixed(2)}%`)

/* ---------- 指标计算（与前端 indicators.js 同源简化版） ---------- */

function sma(arr, n) {
  if (arr.length < n) return null
  return arr.slice(-n).reduce((a, b) => a + b, 0) / n
}

function emaSeries(values, n) {
  const k = 2 / (n + 1)
  const out = []
  let prev
  for (const v of values) { prev = prev === undefined ? v : v * k + prev * (1 - k); out.push(prev) }
  return out
}

function computeIndicators(bars) {
  const closes = bars.map(b => b.close)
  const vols = bars.map(b => b.volume)
  const ma5 = sma(closes, 5), ma10 = sma(closes, 10), ma20 = sma(closes, 20), ma60 = sma(closes, 60)
  const e12 = emaSeries(closes, 12), e26 = emaSeries(closes, 26)
  const difS = closes.map((_, i) => e12[i] - e26[i])
  const deaS = emaSeries(difS, 9)
  const dif = difS.at(-1), dea = deaS.at(-1)
  const golden = difS.at(-2) <= deaS.at(-2) && dif > dea
  // RSI14
  let rsi = null
  if (closes.length >= 15) {
    const n = 14
    let g = 0, l = 0
    for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) g += d; else l -= d }
    let ag = g / n, al = l / n
    for (let i = n + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1]
      ag = (ag * (n - 1) + Math.max(d, 0)) / n
      al = (al * (n - 1) + Math.max(-d, 0)) / n
    }
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al)
  }
  const volAvg5 = sma(vols, 5)
  const volRatio = volAvg5 ? vols.at(-1) / volAvg5 : null
  return { ma5, ma10, ma20, ma60, dif, dea, macdBar: (dif - dea) * 2, golden, rsi, volRatio }
}

/* ---------- 规则引擎：无 AI 时的决策（Actions 环境无云服务） ---------- */

function ruleVerdict(price, ind, chgPct) {
  let score = 50
  const notes = []
  if (ind.ma5 != null && ind.ma20 != null) {
    if (ind.ma5 > ind.ma20) { score += 8; notes.push('MA5站上MA20，短均多头') } else { score -= 8; notes.push('MA5位于MA20下方') }
  }
  if (ind.ma10 != null && ind.ma20 != null && ind.ma10 > ind.ma20) { score += 4; notes.push('均线多头排列') }
  if (ind.golden) { score += 12; notes.push('MACD金叉') } else if (ind.dif > ind.dea) { score += 4; notes.push('MACD多头') } else { score -= 6; notes.push('MACD空头') }
  if (ind.rsi != null) {
    if (ind.rsi > 70) { score -= 14; notes.push(`RSI14=${ind.rsi.toFixed(0)}超买`) }
    else if (ind.rsi < 30) { score += 10; notes.push(`RSI14=${ind.rsi.toFixed(0)}超卖`) }
    else notes.push(`RSI14=${ind.rsi.toFixed(0)}中性`)
  }
  if (ind.volRatio != null) {
    if (ind.volRatio > 1.8) { score += chgPct > 0 ? 8 : -10; notes.push(`量比${ind.volRatio.toFixed(1)}${chgPct > 0 ? '放量上攻' : '放量下跌'}`) }
    else if (ind.volRatio < 0.7) { notes.push('缩量整理') }
  }
  if (ind.ma60 != null) {
    if (price > ind.ma60) { score += 6; notes.push('站上60日线') } else { score -= 6; notes.push('位于60日线下方') }
  }
  score = Math.max(0, Math.min(100, Math.round(score)))
  const verdict = score >= 65 ? '买入' : score >= 40 ? '观望' : '卖出'
  return { verdict, score, notes }
}

function buildTradePlan(price, ind, verdict) {
  const support = [ind.ma20, ind.ma60, ind.ma10].filter(v => v != null && v < price).sort((a, b) => b - a)[0]
  const lower = support ? support * 0.99 : price * 0.95
  const idealBuy = `${(price * 0.97).toFixed(2)}-${(price * 1.0).toFixed(2)}`
  const stopLoss = verdict === '买入' ? lower.toFixed(2) : (price * 0.94).toFixed(2)
  const target = (price * (verdict === '买入' ? 1.12 : 1.06)).toFixed(2)
  return `理想买入 ${idealBuy}｜止损 ${stopLoss}｜目标 ${target}`
}

/* ---------- 主流程 ---------- */

async function fetchMarketOverview() {
  const idx = await getJson(`${EM}/api/qt/ulist.np/get?fltt=2&secids=1.000001,0.399001,0.399006&fields=f2,f3,f4,f12,f14,f104,f105,f106`)
  const indices = (idx.data?.diff || []).map(d => ({
    name: d.f14, close: d.f2, chg: d.f3, up: d.f104, down: d.f105,
  }))
  const sec = await getJson(`${EM}/api/qt/clist/get?pn=1&pz=100&po=1&np=1&fltt=2&fid=f3&fs=m:90+t:2&fields=f3,f12,f14`)
  const secs = (sec.data?.diff || []).filter(s => s.f3 !== '-')
  return { indices, top: secs.slice(0, 5), bottom: secs.slice(-5).reverse() }
}

async function analyzeStock(code) {
  const secid = secidOf(code)
  const [quote, kline] = await Promise.all([
    getJson(`${EM}/api/qt/stock/get?secid=${secid}&fields=f43,f57,f58,f60,f107,f162,f168,f170`),
    getJson(`${EM_HIS}/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&end=20500101&lmt=150`),
  ])
  if (!quote?.data?.f58) throw new Error(`行情获取失败 ${code}`)
  const q = quote.data
  const bars = (kline?.data?.klines || []).map(l => {
    const [date, open, close, high, low, volume] = l.split(',')
    return { date, open: +open, close: +close, high: +high, low: +low, volume: +volume }
  })
  if (!bars.length) throw new Error(`K线为空 ${code}`)
  const ind = computeIndicators(bars)
  const price = q.f43 / 100
  const chgPct = q.f170 != null ? q.f170 / 100 : null
  const { verdict, score, notes } = ruleVerdict(price, ind, chgPct || 0)
  return {
    code, name: q.f58, price, chgPct,
    pe: q.f162 != null && q.f162 !== '-' ? q.f162 / 100 : null,
    turnover: q.f168 != null ? q.f168 / 100 : null,
    verdict, score, notes, ind,
    plan: buildTradePlan(price, ind, verdict),
  }
}

/* ---------- 涨跌停统计 ---------- */

const EM_ZT = 'https://push2ex.eastmoney.com'
const EM_ZT_UT = '7eea3edcaed734bea9cbfc24409ed989'

function todayCompact() {
  const d = new Date(Date.now() + 8 * 3600e3)
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
}

async function fetchLimitStats() {
  const date = todayCompact()
  const [zt, dt] = await Promise.all([
    getJson(`${EM_ZT}/getTopicZTPool/api?ut=${EM_ZT_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=300&sort=fbt:asc&date=${date}`).catch(() => null),
    getJson(`${EM_ZT}/getTopicDTPool/api?ut=${EM_ZT_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=300&sort=fund:asc&date=${date}`).catch(() => null),
  ])
  const ztPool = (zt && zt.data && zt.data.pool) || []
  const dtPool = (dt && dt.data && dt.data.pool) || []
  if (!ztPool.length && !dtPool.length) return null

  const byBoards = pool => {
    const m = {}
    for (const s of pool) { const n = s.lbc || 1; m[n] = (m[n] || 0) + 1 }
    return Object.entries(m).map(([b, c]) => `${b}板${c}家`).join('、')
  }
  const bySector = pool => {
    const m = {}
    for (const s of pool) { const k = s.hybk || '其他'; m[k] = (m[k] || 0) + 1 }
    return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, c]) => `${k}${c}家`).join('、')
  }
  const top = [...ztPool].sort((a, b) => (b.lbc || 1) - (a.lbc || 1)).slice(0, 5)
    .map(s => `${s.n}(${s.lbc || 1}板·${s.hybk || '--'})`).join('、')

  return {
    ztCount: zt && zt.data ? zt.data.tc : ztPool.length,
    dtCount: dt && dt.data ? dt.data.tc : dtPool.length,
    maxBoard: ztPool.length ? Math.max(...ztPool.map(s => s.lbc || 1)) : 0,
    ztBoards: byBoards(ztPool), dtBoards: byBoards(dtPool),
    ztSectors: bySector(ztPool), dtSectors: bySector(dtPool),
    top,
  }
}

function buildMarkdown(results, overview, limits) {
  const L = []
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
  L.push(`**📊 AI股票简报 · ${today}**`)
  // 大盘
  L.push('')
  L.push('**今日盘面**')
  for (const i of overview.indices) {
    L.push(`> ${i.name} ${fmt(i.close)} ${pct(i.chg)}（涨${i.up} 跌${i.down}）`)
  }
  L.push(`> 领涨：${overview.top.map(s => `${s.f14} ${pct(s.f3)}`).join('、')}`)
  L.push(`> 领跌：${overview.bottom.map(s => `${s.f14} ${pct(s.f3)}`).join('、')}`)

  // 涨跌停
  if (limits) {
    L.push('')
    L.push(`**涨跌停情绪**`)
    L.push(`> 涨停 ${limits.ztCount} 家 ｜ 跌停 ${limits.dtCount} 家 ｜ 最高 ${limits.maxBoard} 板`)
    if (limits.ztBoards) L.push(`> 涨停梯队：${limits.ztBoards}`)
    if (limits.ztSectors) L.push(`> 涨停板块：${limits.ztSectors}`)
    if (limits.top) L.push(`> 连板龙头：${limits.top}`)
    if (limits.dtBoards) L.push(`> 跌停梯队：${limits.dtBoards}`)
    if (limits.dtSectors) L.push(`> 跌停板块：${limits.dtSectors}`)
  }

  // 个股
  for (const r of results) {
    const tag = r.verdict === '买入' ? '🟥买入' : r.verdict === '卖出' ? '🟩卖出' : '🟨观望'
    L.push('')
    L.push(`**${r.name}(${r.code})** ${tag} ${r.score}分`)
    L.push(`> 现价 ¥${fmt(r.price)} ${pct(r.chgPct)} ｜ 换手 ${r.turnover != null ? fmt(r.turnover, 1) + '%' : '--'} ｜ PE ${r.pe != null ? fmt(r.pe, 1) : '--'}`)
    if (r.notes.length) L.push(`> ${r.notes.join('；')}`)
    L.push(`> ${r.plan}`)
  }
  L.push('')
  L.push('_规则引擎版简报 · 仅供学习参考，不构成投资建议_')
  return L.join('\n').slice(0, 4000)
}

async function pushWechat(markdown, webhook) {
  if (DRY_RUN) { console.log('[DRY_RUN] 跳过推送'); return }
  if (!webhook) throw new Error('缺少 WECHAT_WEBHOOK_URL（请填写 .env.local 或在 GitHub Secrets 配置）')
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgtype: 'markdown', markdown: { content: markdown } }),
  })
  const j = await res.json()
  if (j.errcode !== 0) throw new Error(`企微推送失败: ${j.errmsg}(${j.errcode})`)
}

async function main() {
  loadLocalEnv()
  const { watchlist, webhook } = cfg()
  if (!watchlist.length) throw new Error('缺少 WATCHLIST 配置（请在 .env.local 填写自选股代码）')
  console.log(`自选股: ${watchlist.join(', ')}`)
  const overview = await fetchMarketOverview()
  console.log('大盘数据已获取')
  const limits = await fetchLimitStats()
  console.log(limits ? `涨跌停：涨停 ${limits.ztCount} / 跌停 ${limits.dtCount} / 最高 ${limits.maxBoard} 板` : '涨跌停数据不可用')
  const results = []
  for (const code of watchlist) {
    try {
      console.log(`分析 ${code}…`)
      results.push(await analyzeStock(code))
    } catch (e) {
      console.error(`  ✗ ${code}: ${e.message}`)
      results.push({ code, name: code, verdict: '观望', score: null, notes: ['数据获取失败'], plan: '--', price: null, chgPct: null, pe: null, turnover: null, ind: null })
    }
    await sleep(400) // 限速保护
  }
  const md = buildMarkdown(results, overview, limits)
  console.log('\n===== 简报内容 =====\n' + md + '\n====================\n')
  await pushWechat(md, webhook)
  console.log('✅ 完成')
}

main().catch(e => { console.error('❌', e.message); process.exit(1) })

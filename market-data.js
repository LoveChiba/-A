/**
 * 行情数据层 — 多源容灾
 * 主源：东方财富 push2（字段丰富，支持板块/K线/新闻）
 * 备源：腾讯 qt.gtimg.cn（行情）+ web.ifzq.gtimg.cn（日K），均返回 ACAO:* 可直连
 * 所有价格单位：元；涨跌幅单位：%
 *
 * 东财接口在部分网络环境下会被限制（ERR_EMPTY_RESPONSE），故每个方法都做降级。
 */

const EM_PUSH = 'https://push2.eastmoney.com'
const EM_PUSH_HIS = 'https://push2his.eastmoney.com'
const EM_NEWS = 'https://np-listapi.eastmoney.com'
const TX_QUOTE = 'https://qt.gtimg.cn/q='

/** 腾讯行情代码转换：1.600519 → sh600519，0.000001 → sz000001 */
function txSymbol(secid) {
  const [market, code] = String(secid).split('.')
  return (market === '1' ? 'sh' : 'sz') + code
}

/** 腾讯行情解析（字段位置固定，指数与个股结构一致） */
function parseTxQuote(raw) {
  const m = String(raw).match(/="([^"]*)"/)
  if (!m || !m[1]) return null
  const f = m[1].split('~')
  if (f.length < 35) return null
  const price = +f[3], prevClose = +f[4]
  const chg = prevClose ? ((price - prevClose) / prevClose) * 100 : null
  return {
    name: f[1], code: f[2], price, prevClose, open: +f[5],
    chgPct: chg, high: +f[33], low: +f[34],
    volume: +f[6], amount: +f[37],
    turnover: f[38] ? +f[38] : null, pe: f[39] ? +f[39] : null,
    pb: f[46] ? +f[46] : null,
    high52w: f[41] ? +f[41] : null, low52w: f[42] ? +f[42] : null,
  }
}

/* ============ 大盘概览 ============ */

/** 上证/深证/创业板 指数 + 板块概览（东财优先，腾讯兜底） */
async function fetchMarketOverview() {
  let indices = []
  let topSectors = []
  let bottomSectors = []

  // —— 指数：东财（含涨跌家数）——
  try {
    const idxRes = await fetchJsonp(EM_PUSH + '/api/qt/ulist.np/get', {
      fltt: 2, secids: '1.000001,0.399001,0.399006',
      fields: 'f2,f3,f4,f12,f14,f104,f105,f106',
    })
    if (idxRes && idxRes.data && idxRes.data.diff) {
      indices = idxRes.data.diff.map(d => ({
        code: d.f12, name: d.f14, close: d.f2, chg: d.f3,
        up: d.f104, down: d.f105, flat: d.f106,
      }))
    }
  } catch { /* 落到腾讯 */ }

  // —— 指数：腾讯兜底（无涨跌家数）——
  if (!indices.length) {
    const res = await fetchText(TX_QUOTE + 'sh000001,sz399001,sz399006')
    if (res) {
      const names = ['上证指数', '深证成指', '创业板指']
      const codes = ['000001', '399001', '399006']
      indices = res.split(';').map(parseTxQuote).filter(Boolean).map((q, i) => ({
        code: codes[i], name: names[i] || q.name,
        close: q.price, chg: q.chgPct, up: null, down: null, flat: null,
      }))
    }
  }
  if (!indices.length) throw new Error('指数数据获取失败（东财与腾讯均不可达）')

  // —— 板块：仅东财支持，失败则跳过 ——
  try {
    const secRes = await fetchJsonp(EM_PUSH + '/api/qt/clist/get', {
      pn: 1, pz: 100, po: 1, np: 1, fltt: 2, fid: 'f3', fs: 'm:90 t:2',
      fields: 'f3,f12,f14,f104,f128,f140',
    })
    const secs = ((secRes && secRes.data && secRes.data.diff) || []).map(d => ({
      name: d.f14, chg: d.f3, up: d.f104, down: d.f105,
    })).filter(s => s.chg !== '-' && s.chg != null)
    topSectors = secs.slice(0, 5)
    bottomSectors = secs.slice(-5).reverse()
  } catch { /* 板块为可选数据 */ }

  const totalUp = indices.reduce((a, b) => a + (b.up || 0), 0)
  const totalDown = indices.reduce((a, b) => a + (b.down || 0), 0)
  return { indices, topSectors, bottomSectors, totalUp, totalDown }
}

/* ============ 个股数据 ============ */

/** 个股实时 + K线（约150日）→ { quote, bars } */
async function fetchStockData(secid) {
  // —— 实时报价：东财优先 ——
  let quote = null
  try {
    const q = await fetchJsonp(EM_PUSH + '/api/qt/stock/get', {
      secid, fields: 'f43,f44,f45,f46,f47,f48,f57,f58,f60,f107,f162,f167,f168,f169,f170,f171,f110,f111',
    })
    if (q && q.data && q.data.f57 !== undefined && q.data.f43) quote = { source: 'eastmoney', data: q.data }
  } catch { /* 落到腾讯 */ }

  if (!quote) {
    const raw = await fetchText(TX_QUOTE + txSymbol(secid))
    const q = raw ? parseTxQuote(raw) : null
    if (!q || !q.price) throw new Error('行情获取失败: ' + secid)
    quote = { source: 'tencent', data: q }
  }

  // —— K线：东财优先，新浪兜底 ——
  let bars = []
  try {
    const kline = await fetchJsonp(EM_PUSH_HIS + '/api/qt/stock/kline/get', {
      secid, fields1: 'f1,f2,f3,f4,f5,f6',
      fields2: 'f51,f52,f53,f54,f55,f56,f57,f58',
      klt: 101, fqt: 1, end: '20500101', lmt: 150,
    })
    bars = ((kline && kline.data && kline.data.klines) || []).map(line => {
      const [date, open, close, high, low, volume, amount, turnover] = line.split(',')
      return { date, open: +open, close: +close, high: +high, low: +low, volume: +volume, amount: +amount, turnover: +turnover }
    })
  } catch { /* 落到新浪 */ }

  if (!bars.length) bars = await fetchTxKline(secid)
  if (!bars.length) throw new Error('K线获取失败: ' + secid)

  return { quote, bars }
}

/** 腾讯日K（前复权，东财不可达时的兜底；接口返回 ACAO:* 可直连） */
async function fetchTxKline(secid) {
  const symbol = txSymbol(secid)
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,150,qfq`
  const res = await fetchJson(url, {})
  if (!res || res.code !== 0 || !res.data) return []
  const node = res.data[symbol]
  if (!node) return []
  const rows = node.qfqday || node.day || []
  // [日期, 开, 收, 高, 低, 成交量(手)]
  return rows.map(r => ({
    date: r[0], open: +r[1], close: +r[2], high: +r[3], low: +r[4],
    volume: (+r[5] || 0) * 100, amount: 0, turnover: 0,
  }))
}

/** 个股新闻（仅东财支持，失败返回空数组） */
async function fetchStockNews(secid) {
  try {
    const res = await fetchJson(EM_NEWS + '/comm/web/getListInfo', {
      cfh: 1, client: 'web', mTypeAndCode: secid, type: 1, pageSize: 5, pageIndex: 1,
    })
    if (!res || res.code !== 1 || !res.data || !res.data.list) return []
    return res.data.list.map(n => ({ time: n.Art_ShowTime, title: n.Art_Title, url: n.Art_Url }))
  } catch { return [] }
}

/** 通过六位代码识别股票，返回 {secid, code, name} 或 null */
async function resolveCode(raw) {
  const code = String(raw).trim()
  if (!/^\d{6}$/.test(code)) return null
  const secid = code.startsWith('6') ? '1.' + code : '0.' + code
  // 东财优先
  try {
    const res = await fetchJsonp(EM_PUSH + '/api/qt/stock/get', { secid, fields: 'f57,f58,f107' })
    if (res && res.data && res.data.f58) return { secid, code, name: res.data.f58 }
  } catch { /* 落到腾讯 */ }
  // 腾讯兜底
  const tx = await fetchText(TX_QUOTE + txSymbol(secid))
  const q = tx ? parseTxQuote(tx) : null
  if (q && q.name) return { secid, code, name: q.name }
  return null
}

/* ============ 工具函数 ============ */

/** 东财 push2 接口：优先 fetch+CORS，失败回退 JSONP */
async function fetchJsonp(base, params) {
  const usp = new URLSearchParams({ ...params, cb: 'jQuery_callback' })
  const url = base + '?' + usp.toString()
  try {
    const res = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(8000) })
    if (res.ok) {
      const text = await res.text()
      const m = text.match(/^[^(]*\(([\s\S]*)\)\s*;?\s*$/)
      return JSON.parse(m ? m[1] : text)
    }
  } catch { /* 落到 JSONP */ }
  const cb = 'emcb' + Math.random().toString(36).slice(2, 10)
  const usp2 = new URLSearchParams({ ...params, cb })
  return jsonpFetch(base + '?' + usp2.toString(), cb)
}

function jsonpFetch(url, cb) {
  return new Promise(resolve => {
    const script = document.createElement('script')
    window[cb] = data => { resolve(data); cleanup() }
    script.src = url
    script.onerror = () => { resolve(null); cleanup() }
    function cleanup() { delete window[cb]; script.remove() }
    document.head.appendChild(script)
    setTimeout(() => { if (window[cb]) { resolve(null); cleanup() } }, 10000)
  })
}

/** 腾讯行情文本接口（GBK 编码，arraybuffer + TextDecoder 解码） */
async function fetchText(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const buf = await res.arrayBuffer()
    try {
      const decoded = new TextDecoder('gbk').decode(buf)
      if (decoded && !decoded.includes('\ufffd')) return decoded
    } catch { /* 浏览器不支持 gbk */ }
    return new TextDecoder('utf-8').decode(buf)
  } catch { return null }
}

/** 普通跨域 JSON */
async function fetchJson(url, params) {
  const usp = new URLSearchParams(params || {})
  const qs = usp.toString()
  const full = qs ? url + (url.includes('?') ? '&' : '?') + qs : url
  try {
    const res = await fetch(full, { mode: 'cors', signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    return await res.json()
  } catch { return null }
}

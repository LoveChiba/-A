/**
 * 技术指标层 — 纯函数计算 MA / EMA / MACD / RSI / KDJ / 布林 / 量能 / 位置
 * 输入 bars: [{date, open, close, high, low, volume, amount, turnover}], 按时间正序
 */

function sma(arr, n) {
  if (arr.length < n) return null
  const s = arr.slice(-n).reduce((a, b) => a + b, 0)
  return s / n
}

function emaSeries(values, n) {
  const k = 2 / (n + 1)
  const out = []
  let prev
  for (const v of values) {
    prev = prev === undefined ? v : v * k + prev * (1 - k)
    out.push(prev)
  }
  return out
}

function computeIndicators(bars) {
  const closes = bars.map(b => b.close)
  const highs = bars.map(b => b.high)
  const lows = bars.map(b => b.low)
  const volumes = bars.map(b => b.volume)
  const last = bars[bars.length - 1]
  const prev = bars[bars.length - 2] || last

  // 均线
  const ma5 = sma(closes, 5), ma10 = sma(closes, 10), ma20 = sma(closes, 20), ma60 = sma(closes, 60)
  const ma5_prev = sma(closes.slice(0, -1), 5)
  const ma20_prev = sma(closes.slice(0, -1), 20)

  // MACD (12,26,9)
  const ema12 = emaSeries(closes, 12)
  const ema26 = emaSeries(closes, 26)
  const difSeries = closes.map((_, i) => ema12[i] - ema26[i])
  const deaSeries = emaSeries(difSeries, 9)
  const dif = difSeries[difSeries.length - 1]
  const dea = deaSeries[deaSeries.length - 1]
  const macd = (dif - dea) * 2
  const difPrev = difSeries[difSeries.length - 2]
  const deaPrev = deaSeries[deaSeries.length - 2]

  // RSI (14, Wilder)
  const rsi = rsiWilder(closes, 14)

  // KDJ (9,3,3)
  const kdj = kdjCalc(highs, lows, closes)

  // 布林 (20, 2)
  const mid = sma(closes, 20)
  const std20 = closes.length >= 20 ? Math.sqrt(
    closes.slice(-20).reduce((a, c) => a + (c - mid) ** 2, 0) / 20) : null
  const bollUpper = mid === null ? null : mid + 2 * std20
  const bollLower = mid === null ? null : mid - 2 * std20

  // 量能：今日量 / 5日均量
  const volAvg5 = sma(volumes, 5)
  const volRatio = volAvg5 ? volumes[volumes.length - 1] / volAvg5 : null

  // 52周高低（约 250 交易日）
  const last250 = bars.slice(-250)
  const high52w = Math.max(...last250.map(b => b.high))
  const low52w = Math.min(...last250.map(b => b.low))

  // 近期涨跌幅
  const chg5 = pctChange(closes, 5)
  const chg20 = pctChange(closes, 20)
  const chg60 = pctChange(closes, 60)

  // K线形态粗判
  const pattern = detectPattern(bars)

  return {
    price: last.close, prevClose: prev.close,
    ma5, ma10, ma20, ma60, ma5_prev, ma20_prev,
    macd: { dif, dea, bar: macd, goldenCross: difPrev <= deaPrev && dif > dea },
    rsi, kdj,
    boll: { mid, upper: bollUpper, lower: bollLower },
    volRatio, high52w, low52w,
    chg5, chg20, chg60, pattern,
  }
}

function rsiWilder(closes, n) {
  if (closes.length < n + 1) return null
  let gain = 0, loss = 0
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1]
    if (d > 0) gain += d; else loss -= d
  }
  let avgGain = gain / n, avgLoss = loss / n
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1]
    avgGain = (avgGain * (n - 1) + Math.max(d, 0)) / n
    avgLoss = (avgLoss * (n - 1) + Math.max(-d, 0)) / n
  }
  if (avgLoss === 0) return 100
  return 100 - 100 / (1 + avgGain / avgLoss)
}

function kdjCalc(highs, lows, closes) {
  const n = 9
  if (closes.length < n) return null
  let k = 50, d = 50
  for (let i = n - 1; i < closes.length; i++) {
    const hh = Math.max(...highs.slice(i - n + 1, i + 1))
    const ll = Math.min(...lows.slice(i - n + 1, i + 1))
    const rsv = hh === ll ? 50 : (closes[i] - ll) / (hh - ll) * 100
    k = k * 2 / 3 + rsv / 3
    d = d * 2 / 3 + k / 3
  }
  return { k, d, j: 3 * k - 2 * d }
}

function pctChange(closes, n) {
  if (closes.length <= n) return null
  const a = closes[closes.length - 1], b = closes[closes.length - 1 - n]
  return b === 0 ? null : (a - b) / b * 100
}

/** 简单K线形态识别（近期） */
function detectPattern(bars) {
  const s = bars.slice(-3)
  const [a, b, c] = s
  if (!a || !b || !c) return []
  const out = []
  // 长阳 / 长阴（实体 > 4%）
  if (c.close > c.open && (c.close - c.open) / c.open > 0.04) out.push('放量长阳(如成立)')
  if (c.close < c.open && (c.open - c.close) / c.open > 0.04) out.push('长阴线')
  // 十字星
  if (Math.abs(c.close - c.open) / c.close < 0.004 && (c.high - c.low) / c.close > 0.015) out.push('十字星')
  // 吞没形态
  if (b.close < b.open && c.close > c.open && c.close > b.open && c.open < b.close) out.push('阳包阴')
  if (b.close > b.open && c.close < c.open && c.close < b.open && c.open > b.close) out.push('阴包阳')
  return out
}

/** 估值数据（兼容东财 f 字段与腾讯解析结果） */
function valuationFromQuote(quote) {
  if (!quote) return { pe: null, pb: null }
  if (quote.source === 'tencent') {
    return { pe: quote.data.pe || null, pb: quote.data.pb || null }
  }
  const q = quote.data || {}
  const pe = q.f162 != null && q.f162 !== '-' ? q.f162 / 100 : null
  const pb = q.f167 != null && q.f167 !== '-' ? q.f167 / 100 : null
  return { pe, pb }
}

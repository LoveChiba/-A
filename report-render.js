/**
 * 渲染层 — 红黄绿决策仪表盘 + 历史报告
 */

const fmt = (n, d = 2) => n == null || n === '-' || isNaN(n) ? '--' : Number(n).toFixed(d)
const pct = n => n == null || isNaN(n) ? '--' : (n > 0 ? '+' : '') + Number(n).toFixed(2) + '%'
const cls = n => n == null || isNaN(n) ? '' : (n > 0 ? 'up' : n < 0 ? 'down' : '')
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const VERDICT_META = {
  '买入': { cls: 'buy', icon: '▲' },
  '观望': { cls: 'hold', icon: '■' },
  '卖出': { cls: 'sell', icon: '▼' },
}

/** 单股决策卡片（红黄绿仪表盘） */
function renderStockCard(r) {
  const v = VERDICT_META[r.verdict] || VERDICT_META['观望']
  const score = r.score == null ? '--' : r.score
  const scoreColor = score >= 70 ? 'var(--buy)' : score >= 40 ? 'var(--hold)' : 'var(--sell)'
  const tp = r.trade_plan || {}
  const risks = (r.risk_alerts || []).map(x => `<li>${esc(x)}</li>`).join('') || '<li>暂无</li>'
  const cats = (r.catalysts || []).map(x => `<li>${esc(x)}</li>`).join('') || '<li>暂无</li>'
  return `
  <div class="card stock-card" data-secid="${esc(r.secid)}">
    <div class="card-head">
      <div>
        <span class="stock-name">${esc(r.name)}</span>
        <span class="stock-code">${esc(r.code)}</span>
        <span class="verdict-badge ${v.cls}">${v.icon} ${esc(r.verdict || '观望')}</span>
      </div>
      <div class="price-block ${cls(r.change_pct)}">
        <span class="price">¥${fmt(r.price)}</span>
        <span class="chg">${pct(r.change_pct)}</span>
      </div>
    </div>
    <div class="score-row">
      <div class="score-gauge">
        <svg viewBox="0 0 120 66" width="120" height="66">
          <path d="M 14 60 A 46 46 0 0 1 106 60" fill="none" stroke="var(--border)" stroke-width="10" stroke-linecap="round"/>
          <path d="M 14 60 A 46 46 0 0 1 106 60" fill="none" stroke="${scoreColor}" stroke-width="10" stroke-linecap="round"
                stroke-dasharray="${(score / 100 * 142).toFixed(1)} 999"/>
          <text x="60" y="52" text-anchor="middle" font-size="22" font-weight="700" fill="${scoreColor}">${score}</text>
        </svg>
      </div>
      <div class="summary">${esc(r.summary || '')}</div>
    </div>
    <div class="risk-cat-grid">
      <div class="risk-box"><h4>⚠️ 风险警报</h4><ul>${risks}</ul></div>
      <div class="cat-box"><h4>✦ 利好催化</h4><ul>${cats}</ul></div>
    </div>
    ${tp.ideal_buy || tp.stop_loss || tp.target ? `
    <div class="trade-plan">
      <h4>🎯 狙击点位</h4>
      <div class="tp-grid">
        <div><label>理想买入</label><b>${esc(tp.ideal_buy || '--')}</b></div>
        <div><label>止损防线</label><b class="sell-text">${esc(tp.stop_loss || '--')}</b></div>
        <div><label>目标止盈</label><b class="buy-text">${esc(tp.target || '--')}</b></div>
        <div><label>仓位提示</label><b>${esc(tp.position_hint || '--')}</b></div>
      </div>
    </div>` : ''}
    <div class="card-foot">指标快照：${indSummaryText(r.indicators)}</div>
  </div>`
}

/** 指标快照一行文本（存库的 indicators_json 直接可读化） */
function indSummaryText(ind) {
  if (!ind) return '暂无'
  const parts = []
  if (ind.rsi != null) parts.push('RSI14 ' + fmt(ind.rsi, 0))
  if (ind.macd_dif != null && ind.macd_dea != null) parts.push('MACD ' + (ind.macd_golden ? '金叉' : (ind.macd_dif > ind.macd_dea ? '多头' : '空头')))
  if (ind.ma5 != null && ind.ma20 != null) parts.push('MA5' + (ind.ma5 >= ind.ma20 ? '≥' : '<') + 'MA20')
  if (ind.vol_ratio != null) parts.push('量比5日 ' + fmt(ind.vol_ratio))
  if (ind.pe != null) parts.push('PE-TTM ' + fmt(ind.pe, 1))
  return parts.join(' · ') || '暂无'
}

/** 大盘复盘卡 */
function renderMarketCard(md) {
  return `<div class="card market-card"><div class="md-body">${renderSimpleMd(md)}</div></div>`
}

/** 指数条（今日盘面） */
function renderIndicesBar(indices) {
  return `<div class="indices-bar">` + indices.map(i => `
    <div class="idx-item ${cls(i.chg)}">
      <span class="idx-name">${esc(i.name)}</span>
      <span class="idx-close">${fmt(i.close)}</span>
      <span class="idx-chg">${pct(i.chg)}</span>
    </div>`).join('') + `</div>`
}

/** 板块红绿榜 */
function renderSectorBoard(top, bottom) {
  const row = s => `<div class="sector-row ${cls(s.chg)}"><span>${esc(s.name)}</span><span class="sector-chg">${pct(s.chg)}</span></div>`
  return `
  <div class="sector-board">
    <div class="sector-col"><h4 class="up-text">🔴 领涨板块</h4>${top.map(row).join('')}</div>
    <div class="sector-col"><h4 class="down-text">🟢 领跌板块</h4>${bottom.map(row).join('')}</div>
  </div>`
}

/** 历史报告列表项 */
function renderHistoryItem(r) {
  const v = VERDICT_META[r.verdict] || VERDICT_META['观望']
  return `<div class="history-item" data-id="${r.id}">
    <span class="h-date">${esc(String(r.report_date).slice(5))}</span>
    <span class="h-name">${esc(r.name)} <small>${esc(r.code)}</small></span>
    <span class="verdict-badge sm ${v.cls}">${esc(r.verdict || '')}</span>
    <span class="h-score">${r.score == null ? '--' : r.score}分</span>
    <span class="h-chg ${cls(r.change_pct)}">${pct(r.change_pct)}</span>
    <button class="icon-btn" data-action="del" title="删除">✕</button>
  </div>`
}

/** 极简 markdown 渲染（标题/加粗/列表/换行） */
function renderSimpleMd(md) {
  let h = esc(md || '')
  h = h.replace(/^### (.+)$/gm, '<h4>$1</h4>')
  h = h.replace(/^## (.+)$/gm, '<h3>$1</h3>')
  h = h.replace(/^# (.+)$/gm, '<h2>$1</h2>')
  h = h.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  h = h.replace(/^[-*] (.+)$/gm, '<li>$1</li>')
  h = h.replace(/\n\n+/g, '</p><p>')
  h = h.replace(/\n/g, '<br>')
  return `<p>${h}</p>`
}

/* ============ 涨跌停全景 ============ */

/** 涨停/跌停总览数字 */
function renderLimitSummary(s) {
  return `
  <div class="limit-hero">
    <div class="lh-block up-block">
      <div class="lh-count">${s.ztCount}</div>
      <div class="lh-label">涨停家数</div>
    </div>
    <div class="lh-divider"></div>
    <div class="lh-block down-block">
      <div class="lh-count">${s.dtCount}</div>
      <div class="lh-label">跌停家数</div>
    </div>
    <div class="lh-divider"></div>
    <div class="lh-block">
      <div class="lh-count">${s.ztByLianban.filter(x => x.boards >= 2).reduce((a, b) => a + b.count, 0)}</div>
      <div class="lh-label">连板数</div>
    </div>
    <div class="lh-divider"></div>
    <div class="lh-block">
      <div class="lh-count">${s.ztByLianban.length ? s.ztByLianban[s.ztByLianban.length - 1].boards : 0}</div>
      <div class="lh-label">最高板</div>
    </div>
  </div>`
}

/** 连板梯队（N板 → 家数） */
function renderLianbanDist(byLianban, kind) {
  if (!byLianban.length) return '<div class="wl-empty">无数据</div>'
  const max = Math.max(...byLianban.map(x => x.count))
  return `<div class="lianban-bars">` + byLianban.map(x => `
    <div class="lb-row">
      <span class="lb-label">${x.boards}板</span>
      <span class="lb-track">
        <span class="lb-fill ${kind}" style="width:${Math.max(6, x.count / max * 100)}%"></span>
      </span>
      <span class="lb-count">${x.count}家</span>
    </div>`).join('') + `</div>`
}

/** 板块分布（涨停/跌停按行业聚合） */
function renderSectorDist(sectors, kind) {
  if (!sectors.length) return '<div class="wl-empty">无数据</div>'
  const max = Math.max(...sectors.map(x => x.count))
  return `<div class="sector-dist">` + sectors.map(s => `
    <div class="sd-row" title="${esc(s.name)}（${s.count}家）">
      <span class="sd-name">${esc(s.name)}</span>
      <span class="sd-track"><span class="lb-fill ${kind}" style="width:${Math.max(8, s.count / max * 100)}%"></span></span>
      <span class="sd-count">${s.count}</span>
    </div>`).join('') + `</div>`
}

/** 连板梯队个股明细（完整名单，超过 8 只折叠） */
function renderLianbanStocks(list, kind, key) {
  if (!list.length) return '<div class="wl-empty">无数据</div>'
  const COLLAPSE = 8
  const needFold = list.length > COLLAPSE
  const items = list.map((s, i) => `
    <div class="lbs-item${needFold && i >= COLLAPSE ? ' lbs-extra hidden' : ''}" title="${esc(s.name)}（${esc(s.code)}）· ${esc(s.sector)}${s.firstTime && s.firstTime !== '--' ? ' · 首封 ' + s.firstTime : ''}">
      <span class="lbs-badge ${kind}">${s.boards}板</span>
      <span class="lbs-name">${esc(s.name)}</span>
      <small class="lbs-code">${esc(s.code)}</small>
      <span class="lbs-sector" title="${esc(s.sector)}">${esc(s.sector)}</span>
      ${s.firstTime && s.firstTime !== '--' ? `<span class="lbs-time">${s.firstTime}</span>` : ''}
    </div>`).join('')
  const btn = needFold
    ? `<button class="lbs-toggle" data-toggle="${key}">展开全部 ${list.length} 只 ▾</button>`
    : ''
  return `<div class="lb-stocks" id="lb-list-${key}">${items}</div>${btn}`
}

/** 完整涨跌停统计卡 */
function renderLimitCard(s) {
  return `
  <div class="limit-card">
    ${renderLimitSummary(s)}
    <div class="limit-grid">
      <div class="limit-col">
        <h4 class="up-text">🔴 涨停连板梯队</h4>
        ${renderLianbanDist(s.ztByLianban, 'up-fill')}
      </div>
      <div class="limit-col">
        <h4 class="down-text">🟢 跌停连板梯队</h4>
        ${renderLianbanDist(s.dtByLianban, 'down-fill')}
      </div>
    </div>
    <div class="limit-grid">
      <div class="limit-col">
        <h4 class="up-text">🔴 涨停板块分布</h4>
        ${renderSectorDist(s.ztSectors, 'up-fill')}
      </div>
      <div class="limit-col">
        <h4 class="down-text">🟢 跌停板块分布</h4>
        ${renderSectorDist(s.dtSectors, 'down-fill')}
      </div>
    </div>
    <div class="limit-grid">
      <div class="limit-col">
        <h4 class="up-text">🔴 涨停全名单（${s.ztTop.length}）</h4>
        ${renderLianbanStocks(s.ztTop, 'up', 'zt')}
      </div>
      <div class="limit-col">
        <h4 class="down-text">🟢 跌停全名单（${s.dtTop.length}）</h4>
        ${renderLianbanStocks(s.dtTop, 'down', 'dt')}
      </div>
    </div>
  </div>`
}

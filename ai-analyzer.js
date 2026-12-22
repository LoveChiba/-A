/**
 * AI 分析层 — 通过 WorkBuddy 云服务免密钥调用大模型
 * stream:true 收集完整回复 → 解析 JSON 决策简报
 */

/** 当前应用可用的模型列表（一次性加载，UI 选择用） */
async function listModels() {
  const models = await cloud.llm.models.list()
  return (models || []).filter(m => m.disabled !== true)
}

/** 对话补全（流式收集全文） */
async function chatComplete(modelId, system, user, { temperature = 0.7, onDelta } = {}) {
  let answer = ''
  for await (const chunk of cloud.llm.chat.completions.create({
    model: modelId,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    stream: true,
    stream_options: { include_usage: true },
    temperature,
  })) {
    const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta
    if (delta && delta.content) {
      answer += delta.content
      if (onDelta) onDelta(delta.content)
    }
  }
  return answer
}

/** 单只股票 AI 决策分析（输入行情+指标+新闻，输出结构化 JSON） */
async function analyzeStock(modelId, ctx) {
  const system = [
    '你是一名严谨的A股证券分析师。基于给定的行情数据、技术指标和新闻标题，输出投资决策简报。',
    '你必须只输出一个 JSON 对象，不要任何其他文字、不要 markdown 代码块标记。',
    'JSON 字段定义：',
    '"verdict": "买入" | "观望" | "卖出"（技术面+估值综合判断，保守优先，有分歧时选观望）',
    '"score": 0-100 整数（综合评分，越高越看多）',
    '"summary": 120字以内的核心逻辑（趋势、资金、情绪、基本面各一句话以内）',
    '"risk_alerts": 数组，2-4条风险警报（利空、背离、高位放量滞涨等）',
    '"catalysts": 数组，2-4条产业催化/利好（来自新闻与板块联动）',
    '"trade_plan": {"ideal_buy": "价格或区间，如 1480-1510", "stop_loss": "止损位", "target": "止盈目标位", "position_hint": "仓位建议一句话"}',
    '所有价格必须基于当前价与均线/布林位置合理推算，给出具体数字。',
    '数据仅供参考，不代表投资建议——你不需要在输出中写这句话。',
  ].join('\n')

  const user = JSON.stringify({
    股票: ctx.name + '(' + ctx.code + ')',
    今日行情: {
      现价: ctx.quote.price, 涨跌幅: ctx.quote.chgPct + '%',
      今开: ctx.quote.open, 最高: ctx.quote.high, 最低: ctx.quote.low,
      成交额_亿: ctx.quote.amountE, 换手率: ctx.quote.turnover + '%',
    },
    技术指标: ctx.indSummary,
    估值: ctx.valuation,
    近期新闻: ctx.news,
  }, null, 2)

  const raw = await chatComplete(modelId, system, user, { temperature: 0.5 })
  return parseJsonLoose(raw)
}

/** 大盘复盘分析（输出 markdown 文本） */
async function analyzeMarket(modelId, overview) {
  const system = [
    '你是专业的A股大盘策略分析师。基于当日指数、板块与涨跌停数据，写一段大盘复盘。',
    '直接输出 markdown 文本（不要 JSON、不要代码块），结构：',
    '## 大盘复盘\n一段总述（指数表现、市场宽度、情绪冷暖）',
    '## 涨跌停与连板\n用涨跌停家数、最高连板高度、连板梯队、涨停板块分布，判断市场情绪强度（是打板氛围还是退潮期）',
    '## 板块脉络\n领涨领跌板块点评两三句',
    '## 明日关注\n两三句操作建议（谨慎措辞）',
    '全文控制在400字内。连板高度是短线情绪最核心的指标，务必点明。',
  ].join('\n')
  const raw = await chatComplete(modelId, system, JSON.stringify(overview, null, 2), { temperature: 0.6 })
  return raw.trim()
}

/** 宽松 JSON 解析（剥离 ```json 包裹、找首尾花括号） */
function parseJsonLoose(text) {
  if (!text) return null
  let t = text.trim()
  t = t.replace(/```json\s*/i, '').replace(/```\s*$/, '').trim()
  const s = t.indexOf('{')
  const e = t.lastIndexOf('}')
  if (s === -1 || e === -1 || e <= s) return null
  try { return JSON.parse(t.slice(s, e + 1)) } catch { return null }
}

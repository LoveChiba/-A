# AI股票简报 📈

参考开源项目 [daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis) 的思路自建：
收盘后自动抓取自选股行情 → 计算技术指标 → AI 生成**红黄绿决策简报** → 推送到企业微信群。

与原版不同：**全程零成本**——行情走东方财富免费公开接口，AI 走 WorkBuddy 云服务免密钥大模型，数据存云端数据库，无需买服务器、无需 API Key。

## 功能

- 📊 **今日盘面**：三大指数、全市场涨跌家数、领涨领跌板块
- 🚦 **决策仪表盘**：每只自选股给出 买入/观望/卖出 + 综合评分仪表盘
- ⚠️ **风险警报 & 利好催化**：结合技术面与实时新闻
- 🎯 **狙击点位**：理想买入区间 / 止损防线 / 目标止盈 / 仓位提示
- 📝 **大盘复盘**：AI 撰写的当日盘面点评与明日关注
- 🕐 **历史报告**：按日归档，本地保存，随时回看
- 📤 **企微推送**：配置群机器人 Webhook，一键同步简报到群
- 🚀 **免登录**：打开即用，自选股与报告存在本浏览器
- 🌗 深浅双主题，移动端适配

## 两种使用方式

### 方式一：Web 应用（免登录，功能完整）

打开即用——添加自选股 → 点「生成今日简报」，AI 逐股分析并生成仪表盘。
自选股和历史报告保存在本浏览器（localStorage），换设备不会同步。

### 方式二：定时推送（全自动，无 AI）

**A. 本机定时（推荐，最简单）**

在项目根目录创建 `.env.local`（模板见 `.env.local.example`）：

```ini
WATCHLIST=600519,300750,000858
WECHAT_WEBHOOK_URL=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx
```

WorkBuddy 自动化已配置：**每个交易日 15:05**（收盘后 5 分钟）自动运行 `node scripts/push-daily.mjs`
并推送企微群，同时汇报当日简报结论。

**B. GitHub Actions 定时**

把本仓库推到 GitHub 后，在仓库 **Settings → Secrets and variables → Actions** 添加：

| Secret | 说明 | 示例 |
|---|---|---|
| `WATCHLIST` | 逗号分隔的6位A股代码 | `600519,300750,000858` |
| `WECHAT_WEBHOOK_URL` | 企微群机器人地址 | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx` |

每个交易日北京时间 15:05 自动运行（规则引擎版：均线/MACD/RSI/量能评分 + 点位计算），
法定节假日可在 Actions 里手动跳过。也支持在 Actions 页面手动触发。

**企微机器人创建**：群聊 → 右键 → 添加群机器人 → 复制 Webhook 地址。

**手动执行**：`DRY_RUN=1 node scripts/push-daily.mjs`（只打印不推送，调试用）

## 技术架构

```
浏览器（免登录直接使用）
 ├─ 行情：东方财富 push2（主源，支持板块/新闻）
 │        → 腾讯 qt.gtimg.cn（报价兜底）
 │        → 腾讯 web.ifzq.gtimg.cn（日K兜底）
 │   三源自动容灾：任一接口不可达时无缝切换，均免密钥
 ├─ AI：WorkBuddy 云服务 LLM（免密钥，匿名访问，流式输出）
 ├─ 存储：浏览器 localStorage（自选股 / 历史报告 / 推送设置）
 └─ 推送：qyapi.weixin.qq.com webhook
Actions
 └─ node scripts/push-daily.mjs（无 AI 规则引擎版）
```

| 文件 | 职责 |
|---|---|
| `index.html` | 页面入口（今日简报 / 历史 / 设置） |
| `app.js` | 状态管理、业务流程、localStorage 持久化 |
| `market-data.js` | 多源行情层（东财+腾讯容灾） |
| `indicators.js` | 技术指标（MA/MACD/RSI/KDJ/布林/量能/形态） |
| `ai-analyzer.js` | 大模型调用与结构化输出解析 |
| `report-render.js` | 决策卡片/仪表盘/板块榜渲染 |
| `scripts/push-daily.mjs` | Actions 定时推送脚本 |
| `.github/workflows/daily-brief.yml` | 定时任务定义（交易日 15:05） |

## 免责声明

本项目仅供学习与投研参考，**不构成任何投资建议**。股市有风险，投资需谨慎。

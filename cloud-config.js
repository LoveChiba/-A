/**
 * AI股票简报 — 云服务初始化（唯一 cloud 实例）
 * endpoint / publishableKey 来自 publicConfig，勿硬编码其他来源
 */
const cloud = WorkBuddyCloud.createWorkBuddyCloud({
  endpoint: 'https://ai-stock-brief.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_Zh0QZ2Ofxve3Gu63cUmWf5_qAF17qdq7eowIhAwEZGi7La63riBmy5f',
})

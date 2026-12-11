// 客户端与服务端 RPC 共用的数据形状。
// 这里独立声明，避免 client bundle 反向依赖宿主包。

/** webhook 配置状态（服务端只回掩码，不回完整 URL）。 */
export interface WebhookStatus {
  configured: boolean;
  masked: string;
  updatedAt: number;
  lastTrigger: TriggerRecord | null;
}

/** 最近一次触发结果。 */
export interface TriggerRecord {
  at: number;
  ok: boolean;
  message: string;
}

/** claim rpc 的返回（宿主 toast message 字段）。 */
export interface ClaimResult {
  message?: string;
}

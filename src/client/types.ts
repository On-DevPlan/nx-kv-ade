// 客户端与服务端 RPC 共用的数据形状。
// 这里独立声明，避免 client bundle 反向依赖宿主包。

/** webhook 配置状态（服务端只回掩码，不回完整 URL）。 */
export interface WebhookStatus {
  configured: boolean;
  masked: string;
  updatedAt: number;
  lastTrigger: TriggerRecord | null;
  /** 触发历史（新→旧）。 */
  triggers: TriggerRecord[];
}

/** 最近一次触发结果。 */
export interface TriggerRecord {
  /** 流水表行号（列表 key 用它，别用数组下标）。 */
  id?: number;
  at: number;
  ok: boolean;
  message: string;
}

/** claim rpc 的返回（宿主 toast message 字段）。 */
export interface ClaimResult {
  message?: string;
}

/** pending 预览里的一个任务（设置页只显示编号 / 标题 / 是否可领）。 */
export interface PreviewTask {
  id: number;
  title: string;
  round: number;
  ready: boolean;
}

/** pending 预览里的一个目录。 */
export interface PreviewGroup {
  cwd: string;
  label: string;
  global: boolean;
  ready: number;
  blocked: number;
  tasks: PreviewTask[];
}

/** 正在跑的任务（预览里单独列，提醒别忘 done）。 */
export interface PreviewClaimed {
  topic: string;
  cwd: string;
  id: number;
  title: string;
  claimedAt: string;
  claimedByName: string;
}

/** preview rpc 的返回：触发时会拿到哪些 cwd / 任务，以及随消息发的提示词正文。 */
export interface PendingPreview {
  ok: boolean;
  error: string;
  baseUrl: string;
  fetchedAt: number;
  total: number;
  claimedTotal: number;
  groups: PreviewGroup[];
  claimed: PreviewClaimed[];
  /** 发给 ADE 的提示词正文（逐字进 webhook 消息体） */
  prompt: string;
}

/** 一条自带提示词（服务端从包根的 md 读出来）。 */
export interface PromptItem {
  /** 稳定 id（列表 key 用它）。 */
  id: string;
  /** 展示名（复制成功的提示语里也用它）。 */
  title: string;
  /** 来源文件名（包根下）。 */
  file: string;
  /** 正文；读不到时是空串。 */
  text: string;
  /** 读不到时的人话原因；正常是空串。 */
  error: string;
}

/** listPrompts rpc 的返回。 */
export interface PromptList {
  ok: boolean;
  /** 整体层面的原因；正常是空串。 */
  error: string;
  prompts: PromptItem[];
}

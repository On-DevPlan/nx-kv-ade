// 插件 server 半侧的类型。
//
// 宿主契约里的「工具区动作」（toolbar）尚未发布到 npm 版 SDK，
// 这里按契约原样声明一份，避免因为类型缺失就改契约。
// 运行时以对象形状为准：宿主只读 id / label / description / icon / scopes / rpc。
import type { NxkvPlugin, PluginContext } from 'nx-kv/plugin-sdk';

/** 宿主工具区里的一颗按钮。 */
export interface PluginToolbarAction {
  /** 局部 id（宿主用 `<pluginId>:<localId>` 作为唯一键）。 */
  id: string;
  label: string;
  description?: string;
  /** 宿主图标集里的图标名；空 = 纯文字。 */
  icon?: string;
  /** 出现在哪些工具区：topic = dir/group 主题页，task = 任务编辑页。 */
  scopes: Array<'topic' | 'task'>;
  /** 点击后宿主调用插件的哪个 rpc 方法（无参调用）。 */
  rpc: string;
}

/**
 * 本插件的插件对象（在 SDK 契约上加一个 toolbar 生命周期点）。
 *
 * entries / buildDraft 保持必填：npm 上已发布的 SDK（0.76.0）的 definePlugin
 * 无条件要求这两个方法，缺一个就直接抛错——插件不占 pretask 槽位，
 * 所以照 nx-kv-db 的做法给一对空实现。
 */
export interface AdePlugin extends NxkvPlugin {
  toolbar?(ctx: PluginContext): Promise<PluginToolbarAction[]> | PluginToolbarAction[];
}

/** 触发一次 webhook 时可注入的依赖（测试用桩，不影响宿主运行）。 */
export interface PluginDeps {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  /**
   * 提示词 md 所在目录（默认按插件安装目录推导）。
   * 测试用：指向一个空目录就能验证「读不到 md」这条路径。
   */
  promptsRoot?: string;
}

/** fetch 的最小形状（只用到 POST / GET + 响应状态 + 响应体）。 */
export interface FetchResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  text?: () => Promise<string>;
  /** GET pending 用；缺省时退回读 text 再 JSON.parse。 */
  json?: () => Promise<unknown>;
}

export type FetchLike = (input: string, init?: FetchInit) => Promise<FetchResponse>;

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** webhook 配置状态（回给设置页；不含完整 URL）。 */
export interface WebhookStatus {
  /** 是否已配置 webhook URL。 */
  configured: boolean;
  /** URL 末尾几位的掩码（前端只显示这个）。 */
  masked: string;
  /** 最近一次保存的时间（毫秒；0 = 没保存过）。 */
  updatedAt: number;
  /** 最近一次触发结果（没有则 null）。 */
  lastTrigger: TriggerRecord | null;
  /** 触发历史（新→旧；设置页要列出来）。 */
  triggers: TriggerRecord[];
}

/** 最近一次触发的结果。 */
export interface TriggerRecord {
  /** 流水表行号（读出来才有；写入时还没有）。 */
  id?: number;
  at: number;
  ok: boolean;
  message: string;
}

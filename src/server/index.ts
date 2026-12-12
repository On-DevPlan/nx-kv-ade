// nx-kv-ade 服务端：工具区「领取任务」按钮 + 设置页 RPC。
//
// 插件只做一件事：把「点一下」翻译成一次对 Orca webhook 的 POST，
// 让 Orca 里的 bot 醒来去领 nx-kv 队列里的任务。
// webhook URL 是密钥：只写进插件自有表，回给前端时只给末尾几位。
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext } from 'nx-kv/plugin-sdk';
import {
  CLAIM_OK_MESSAGE,
  NO_URL_MESSAGE,
  maskUrl,
  normalizeWebhookUrl,
  triggerWebhook,
} from './claim.js';
import {
  clearWebhook as clearWebhookRow,
  migrateStorage as migrateStorageTable,
  readTriggers,
  readWebhook,
  writeTrigger,
  writeWebhook,
} from './storage.js';
import type { AdePlugin, PluginDeps, PluginToolbarAction, TriggerRecord, WebhookStatus } from './types.js';

export const PLUGIN_ID = 'ade';
export const PLUGIN_VERSION = '0.3.0';
export const STORAGE_VERSION = 2;

/** 工具区动作：宿主把它放进「更多」菜单，点击时调 rpc 'claim'。 */
export const TOOLBAR_ACTIONS: PluginToolbarAction[] = [
  {
    id: 'claim',
    label: '领取任务',
    description: '唤醒 Orca 里的 bot，扫描 nx-kv 队列并派 worker 去领取任务',
    icon: 'task',
    scopes: ['topic', 'task'],
    rpc: 'claim',
  },
];

function errText(e: unknown): string {
  return String((e as Error)?.message || e || '未知错误');
}

/** 当前 webhook 状态（不含完整 URL）。 */
function statusOf(ctx: PluginContext): WebhookStatus {
  const { url, updatedAt } = readWebhook(ctx.storage);
  const triggers = readTriggers(ctx.storage);
  return {
    configured: !!url,
    masked: url ? maskUrl(url) : '',
    updatedAt,
    lastTrigger: triggers[0] ?? null,
    triggers,
  };
}

/**
 * 触发一次领取：读 URL → POST webhook → 记录结果。
 * 失败也记录（设置页要显示最近一次失败），然后把原文案抛给宿主 toast。
 */
async function runClaim(ctx: PluginContext, deps: PluginDeps): Promise<{ message: string }> {
  const { url } = readWebhook(ctx.storage);
  if (!url) throw new Error(NO_URL_MESSAGE);

  const at = deps.now ? deps.now() : Date.now();
  try {
    // 工具区按钮的 ctx 带 cwd 与被点任务号；设置页发送按钮的 ctx 没有，保持原 payload。
    const res = await triggerWebhook(url, deps, { cwd: ctx?.cwd, taskId: ctx?.location?.taskId });
    const record: TriggerRecord = { at, ok: true, message: `HTTP ${res.status}` };
    writeTrigger(ctx.storage, record);
    return { message: CLAIM_OK_MESSAGE };
  } catch (e) {
    const message = errText(e);
    const record: TriggerRecord = { at, ok: false, message };
    writeTrigger(ctx.storage, record);
    throw new Error(message);
  }
}

/**
 * 造插件对象。
 *
 * deps 只为测试注入（fetch 桩 / 超时 / 时钟），宿主加载时用默认导出的那份。
 */
export function createAdePlugin(deps: PluginDeps = {}): AdePlugin {
  const plugin: AdePlugin = {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    api: '^1',
    name: 'ADE 领取',
    description: '工具区「领取任务」按钮：一键唤醒 Orca 里的 bot 去领 nx-kv 队列里的任务。',
    icon: 'task',
    order: 50,
    defaultEnabled: true,
    storageVersion: STORAGE_VERSION,
    migrateStorage: migrateStorageTable,

    // 空实现：插件不占 pretask 槽位，但已发布的 SDK 的 definePlugin 无条件要求这两个方法。
    entries() {
      return [];
    },

    async buildDraft() {
      throw new Error('ADE 领取插件通过工具区按钮与设置页工作，不生成任务草稿');
    },

    // 工具区动作：宿主把它放进「更多」菜单，点击时调 rpc 'claim'。
    toolbar(_ctx: PluginContext): PluginToolbarAction[] {
      return TOOLBAR_ACTIONS.map((action) => ({ ...action }));
    },

    rpc: {
      /** 读 webhook 状态（设置页用）。 */
      async getWebhook(ctx) {
        return statusOf(ctx);
      },

      /** 保存 webhook URL（设置页用）。 */
      async setWebhook(ctx, raw) {
        const params = paramsOf(raw);
        const url = normalizeWebhookUrl(params.url);
        writeWebhook(ctx.storage, url);
        return statusOf(ctx);
      },

      /** 清掉 webhook（设置页用）。 */
      async clearWebhook(ctx) {
        clearWebhookRow(ctx.storage);
        return statusOf(ctx);
      },

      /** 触发领取：宿主工具区按钮与设置页「发送」走同一条路。 */
      async claim(ctx) {
        return runClaim(ctx, deps);
      },
    },
  };
  return definePlugin(plugin) as AdePlugin;
}

export default createAdePlugin();

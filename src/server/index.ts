// nx-kv-ade 服务端：工具区「领取任务」按钮 + 设置页 RPC。
//
// 插件干两件事：
// 1. 把「点一下」翻译成一次对 Orca webhook 的 POST，
//    让 Orca 里的 bot 醒来去领 nx-kv 队列里的任务。触发前先取一份 localtask pending，
//    把「要领取哪些 cwd / 哪些任务」和给 bot 的提示词逐字塞进消息体——bot 不用再扫一遍队列。
// 2. 吐出一组自带提示词（初始化提示词等），设置页上点「复制」就能交给另一台主机上的 bot。
//
// webhook URL 是密钥：只写进插件自有表，回给前端时只给末尾几位。
import { dirname } from 'node:path';
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext } from 'nx-kv/plugin-sdk';
import {
  CLAIM_OK_MESSAGE,
  NO_URL_MESSAGE,
  maskUrl,
  normalizeWebhookUrl,
  triggerWebhook,
} from './claim.js';
import { buildClaimPayload, loadPendingSnapshot } from './pending.js';
import { listPrompts } from './prompts.js';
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
export const PLUGIN_VERSION = '0.5.1';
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

/** 宿主数据目录：插件库与 panels.json 同级（~/.nx-kv）；NX_KV_HOME 优先。 */
function appDirOf(ctx: PluginContext): string {
  const env = String(process.env.NX_KV_HOME || '').trim();
  if (env) return env;
  const path = String(ctx.storage?.path || '');
  return path ? dirname(path) : process.cwd();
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
 * 取一份 pending 预览（设置页用）：能领到哪些 cwd / 任务 + 触发时会发的 SOP。
 * 取不到不抛错——设置页要能显示「宿主没起来」，而不是白屏。
 */
async function previewOf(ctx: PluginContext, deps: PluginDeps) {
  const r = await loadPendingSnapshot(appDirOf(ctx), deps);
  return {
    ok: r.ok,
    error: r.error,
    baseUrl: r.snapshot?.baseUrl || '',
    fetchedAt: r.snapshot?.fetchedAt || 0,
    groups: r.snapshot?.groups || [],
    prompt: r.snapshot?.prompt || '',
    total: r.snapshot?.view.total || 0,
    claimedTotal: r.snapshot?.view.claimedTotal || 0,
    claimed: r.snapshot?.view.claimed || [],
  };
}

/**
 * 触发一次领取：读 URL → 取 pending → POST webhook → 记录结果。
 * 取 pending 失败不阻断触发（webhook 仍发，消息体里写明原因）——
 * Orca 侧的 bot 自己会再扫一遍队列，这里的数据是「省一次扫描」的增强而不是前提。
 * 失败也记录（设置页要显示最近一次失败），然后把原文案抛给宿主 toast。
 */
async function runClaim(ctx: PluginContext, deps: PluginDeps): Promise<{ message: string }> {
  const { url } = readWebhook(ctx.storage);
  if (!url) throw new Error(NO_URL_MESSAGE);

  const at = deps.now ? deps.now() : Date.now();
  const pending = await loadPendingSnapshot(appDirOf(ctx), deps);
  const payload = buildClaimPayload(pending.snapshot, pending.error, at);
  try {
    const res = await triggerWebhook(url, deps, payload);
    const note = pending.ok ? '' : `（pending 取数失败：${pending.error}）`;
    const record: TriggerRecord = {
      at,
      ok: true,
      message: `HTTP ${res.status} · ${String(payload.message)}${note}`,
    };
    writeTrigger(ctx.storage, record);
    return {
      message: pending.ok
        ? `已唤醒 bot：${String(payload.message)}（消息体已带提示词）`
        : `${CLAIM_OK_MESSAGE}（pending 取数失败：${pending.error}）`,
    };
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
    description:
      '工具区「领取任务」按钮：一键唤醒 Orca 里的 bot 去领 nx-kv 队列里的任务，消息体带上待领取清单与提示词；' +
      '设置页还自带一组可复制的提示词（初始化提示词），交给另一台主机上的 bot 就能装好整套。',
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

      /** 取 pending 预览：设置页展示「触发时能拿到哪些 cwd 与任务」。 */
      async preview(ctx) {
        return previewOf(ctx, deps);
      },

      /**
       * 列出插件自带的提示词（设置页「复制」按钮用）。
       *
       * 正文从包根的 md 文件**运行期读**，不是编译期烤进 bundle——
       * 改 md 不用重新 build。读不到时返回人话原因，不抛异常（设置页不能白屏）。
       */
      async listPrompts() {
        return listPrompts(deps);
      },
    },
  };
  return definePlugin(plugin) as AdePlugin;
}

export default createAdePlugin();

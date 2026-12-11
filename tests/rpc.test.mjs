// 插件 RPC 测试：未配置 URL 报错、2xx 成功、非 2xx 失败并留痕、toolbar 声明。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdePlugin, TOOLBAR_ACTIONS } from '../src/server/index.ts';

/** 内存版 PluginDb：只实现本插件用到的三条 SQL。 */
function fakeDb() {
  const rows = new Map();
  return {
    path: ':memory:',
    exec() {},
    all(sql, params = []) {
      if (/SELECT value FROM kvade_settings/.test(sql)) {
        const row = rows.get(String(params[0]));
        return row ? [{ value: row.value }] : [];
      }
      return [];
    },
    run(sql, params = []) {
      if (/INSERT INTO kvade_settings/i.test(sql)) {
        rows.set(String(params[0]), { value: String(params[1]), updated_at: Number(params[2]) });
        return { changes: 1 };
      }
      if (/DELETE FROM kvade_settings/i.test(sql)) {
        rows.delete(String(params[0]));
        return { changes: 1 };
      }
      return { changes: 0 };
    },
  };
}

function fakeCtx() {
  return {
    storage: fakeDb(),
    storageVersion: 1,
    log() {},
    legacy: { take: async () => null },
  };
}

const URL_OK = 'https://orca.example.com/hooks/abc123';

function pluginWith(fetchImpl) {
  return createAdePlugin({ fetchImpl, now: () => 1_700_000_000_000 });
}

describe('toolbar 声明', () => {
  test('声明「领取任务」动作，scope 覆盖 topic 与 task', () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const actions = plugin.toolbar?.({});
    assert.deepEqual(actions, TOOLBAR_ACTIONS);
    assert.equal(actions[0].id, 'claim');
    assert.equal(actions[0].label, '领取任务');
    assert.equal(actions[0].rpc, 'claim');
    assert.deepEqual(actions[0].scopes, ['topic', 'task']);
    assert.equal(actions[0].icon, 'task');
  });
});

describe('claim rpc', () => {
  test('没配 webhook URL 时报明确的错', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    await assert.rejects(() => plugin.rpc.claim(ctx, {}), /还没配置 webhook URL/);
  });

  test('配好 URL 且返回 2xx 时成功，并回一句人话', async () => {
    const calls = [];
    const plugin = pluginWith(async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, statusText: 'OK', text: async () => 'ok' };
    });
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    const res = await plugin.rpc.claim(ctx, {});
    assert.equal(res.message, '已唤醒 bot：bot 会扫描队列并派 worker 领取任务');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, URL_OK);

    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.configured, true);
    assert.equal(status.masked, '••••••abc123');
    assert.ok(status.updatedAt > 0);
    assert.equal(status.lastTrigger.ok, true);
  });

  test('返回非 2xx 时失败，信息里带状态码，并留一次失败记录', async () => {
    const plugin = pluginWith(async () => ({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      text: async () => 'boom',
    }));
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await assert.rejects(() => plugin.rpc.claim(ctx, {}), /返回 500/);

    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.lastTrigger.ok, false);
    assert.match(status.lastTrigger.message, /500/);
  });

  test('setWebhook 拒绝非法 URL', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    await assert.rejects(() => plugin.rpc.setWebhook(ctx, { url: 'ftp://x/y' }), /只支持 http/);
    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.configured, false);
  });

  test('clearWebhook 后回到未配置状态', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    const status = await plugin.rpc.clearWebhook(ctx);
    assert.equal(status.configured, false);
    assert.equal(status.masked, '');
  });
});

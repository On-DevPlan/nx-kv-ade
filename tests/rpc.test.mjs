// 插件 RPC 测试：未配置 URL 报错、2xx 成功、非 2xx 失败并留痕、toolbar 声明。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdePlugin, TOOLBAR_ACTIONS } from '../src/server/index.ts';

/** 内存版 PluginDb：实现本插件用到的两类表（settings / triggers）。 */
function fakeDb() {
  const rows = new Map();
  const triggers = [];
  return {
    path: ':memory:',
    /** 塞一条 kvade_settings 记录（迁移测试用）。 */
    seedSetting(key, value) {
      rows.set(String(key), { value: String(value), updated_at: 0 });
    },
    exec() {},
    all(sql, params = []) {
      if (/SELECT value FROM kvade_settings/.test(sql)) {
        const row = rows.get(String(params[0]));
        return row ? [{ value: row.value }] : [];
      }
      if (/SELECT id, at, ok, message FROM kvade_triggers/.test(sql)) {
        // 存储层按 at DESC, id DESC 排；这里按写入顺序倒着给。
        return triggers
          .map((t, i) => ({ id: i + 1, at: t.at, ok: t.ok, message: t.message, i }))
          .sort((a, b) => (a.at === b.at ? b.i - a.i : b.at - a.at))
          .map(({ id, at, ok, message }) => ({ id, at, ok, message }));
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
      if (/INSERT INTO kvade_triggers/i.test(sql)) {
        triggers.push({ at: Number(params[0]), ok: Number(params[1]), message: String(params[2]) });
        return { changes: 1 };
      }
      if (/DELETE FROM kvade_triggers/i.test(sql)) {
        // 保留最近 50 条（存储层的裁剪规则）。
        while (triggers.length > 50) triggers.shift();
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

  test('工具区按钮 ctx 带 cwd 与 location.taskId 时，请求体里也带上', async () => {
    const calls = [];
    const plugin = pluginWith(async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, text: async () => 'ok' };
    });
    const ctx = { ...fakeCtx(), cwd: 'D:/work/demo', location: { dirKey: 'demo', taskId: '42' } };
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      action: 'claim',
      source: 'nx-kv-ade',
      cwd: 'D:/work/demo',
      taskId: '42',
    });
  });

  test('ctx 没有 cwd / taskId（设置页发送按钮）时，请求体保持只有 action / source', async () => {
    const calls = [];
    const plugin = pluginWith(async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, text: async () => 'ok' };
    });
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});
    assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'claim', source: 'nx-kv-ade' });
  });

  test('ctx 的 location 只有 taskId 没有 cwd 时，只补 taskId 字段', async () => {
    const calls = [];
    const plugin = pluginWith(async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, text: async () => 'ok' };
    });
    const ctx = { ...fakeCtx(), location: { taskId: '7' } };
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      action: 'claim',
      source: 'nx-kv-ade',
      taskId: '7',
    });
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

  test('触发历史按时间倒序列出：成功与失败都留痕', async () => {
    let call = 0;
    const plugin = pluginWith(async () => {
      call += 1;
      if (call === 1) return { ok: true, status: 200, text: async () => 'ok' };
      return { ok: false, status: 500, statusText: 'Internal Server Error', text: async () => 'boom' };
    });
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});
    await assert.rejects(() => plugin.rpc.claim(ctx, {}), /返回 500/);

    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.triggers.length, 2);
    assert.equal(status.triggers[0].ok, false, '最近一次在前');
    assert.match(status.triggers[0].message, /500/);
    assert.equal(status.triggers[1].ok, true);
    assert.equal(status.lastTrigger.at, status.triggers[0].at, 'lastTrigger 就是历史第一条');
  });

  test('没触发过时历史是空的', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    const status = await plugin.rpc.getWebhook(ctx);
    assert.deepEqual(status.triggers, []);
    assert.equal(status.lastTrigger, null);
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

describe('存储迁移', () => {
  test('v1 的 last_trigger 搬进 v2 的触发流水表', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    ctx.storage.seedSetting(
      'last_trigger',
      JSON.stringify({ at: 1_700_000_000_000, ok: true, message: 'HTTP 200' }),
    );
    const to = plugin.migrateStorage(ctx.storage, 1);
    assert.equal(to, 2);

    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.triggers.length, 1, '老触发记录不该丢');
    assert.equal(status.triggers[0].at, 1_700_000_000_000);
    assert.equal(status.triggers[0].ok, true);
    assert.equal(status.lastTrigger.message, 'HTTP 200');
  });

  test('版本已是 2 但旧键还在时也补搬（不丢老记录）', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    ctx.storage.seedSetting(
      'last_trigger',
      JSON.stringify({ at: 1_700_000_000_000, ok: true, message: 'HTTP 200' }),
    );
    plugin.migrateStorage(ctx.storage, 2);
    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.triggers.length, 1, '宿主已记 v2 也该把旧键补搬');
  });

  test('迁移是幂等的：重复迁移不产生重复条目', async () => {
    const plugin = pluginWith(async () => ({ ok: true, status: 200 }));
    const ctx = fakeCtx();
    ctx.storage.seedSetting(
      'last_trigger',
      JSON.stringify({ at: 1_700_000_000_000, ok: true, message: 'HTTP 200' }),
    );
    plugin.migrateStorage(ctx.storage, 1);
    plugin.migrateStorage(ctx.storage, 2);
    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.triggers.length, 1, '同一条老记录不该被搬两次');
  });
});

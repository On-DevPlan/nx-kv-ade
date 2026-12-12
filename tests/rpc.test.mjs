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

/**
 * 两路 fetch 桩：GET pending 走 pendingBody（宿主响应），POST webhook 走 webhookResult。
 * 调用记录分开存，便于断言「消息体里带没带 pending 数据」。
 */
function routedFetch({ pendingBody = null, pendingStatus = 200, webhook = { ok: true, status: 200 } } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (String(init?.method || 'GET').toUpperCase() === 'GET') {
      const text = typeof pendingBody === 'string' ? pendingBody : JSON.stringify(pendingBody ?? {});
      return {
        ok: pendingStatus >= 200 && pendingStatus < 300,
        status: pendingStatus,
        text: async () => text,
        json: async () => JSON.parse(text),
      };
    }
    return { ...webhook, statusText: webhook.statusText, text: async () => 'ok' };
  };
  return { calls, fetchImpl };
}

/** 一份最小的 pending 响应（两条可领 + 一条正在跑）。 */
function pendingBody() {
  return {
    ok: true,
    data: {
      total: 2,
      tasks: [
        { topic: 'p1', topicKey: 'k1', cwd: 'D:\\work\\p1', global: false, id: 7, rowId: 70, title: '甲', round: 1, ready: true, createdAt: '2026-12-12 10:00:00' },
        { topic: 'p2', topicKey: 'k2', cwd: 'D:\\work\\p2', global: false, id: 9, rowId: 90, title: '乙', round: 1, ready: true, createdAt: '2026-12-12 10:01:00' },
      ],
      claimedTotal: 1,
      claimed: [
        { topic: 'p1', topicKey: 'k1', cwd: 'D:\\work\\p1', global: false, id: 6, rowId: 60, title: '丙', round: 1, claimedAt: '2026-12-12 09:00:00', claimedBy: 'k1', claimedByName: 'p1' },
      ],
    },
  };
}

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

  test('配好 URL 且返回 2xx 时成功，消息体带上 pending 数据与提示词', async () => {
    const { calls, fetchImpl } = routedFetch({ pendingBody: pendingBody() });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    const res = await plugin.rpc.claim(ctx, {});

    assert.match(res.message, /可领 2 条/);
    assert.match(res.message, /正在跑 1 条/);
    const post = calls.find((c) => c.init?.method === 'POST');
    assert.ok(post, '发了 webhook POST');
    const body = JSON.parse(post.init.body);
    assert.equal(body.action, 'claim');
    assert.equal(body.source, 'nx-kv-ade');
    assert.equal(body.pending.total, 2);
    assert.equal(body.pending.tasks.length, 2);
    assert.equal(body.pending.claimedTotal, 1);
    assert.deepEqual(body.cwds.map((g) => g.cwd).sort(), ['D:\\work\\p1', 'D:\\work\\p2']);
    assert.match(body.prompt, /待领取：2 个目录 \/ 2 条可领/);
    assert.match(body.prompt, /localtask get --cwd/);

    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.configured, true);
    assert.equal(status.masked, '••••••abc123');
    assert.ok(status.updatedAt > 0);
    assert.equal(status.lastTrigger.ok, true);
    assert.match(status.lastTrigger.message, /可领 2 条/);
  });

  test('正在跑的任务只是提醒：提示词里不出现让 bot 去 done 的指令', async () => {
    const { calls, fetchImpl } = routedFetch({ pendingBody: pendingBody() });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});

    const post = calls.find((c) => c.init?.method === 'POST');
    const body = JSON.parse(post.init.body);
    // 提醒「别重复领」在，但**不能**指示 bot 去替别人 done 正在跑的任务。
    assert.match(body.prompt, /正在跑：1 条/);
    assert.match(body.prompt, /别重复领/);
    assert.doesNotMatch(body.prompt, /localtask done --cwd/);
  });

  test('取不到 pending 仍触发 webhook，消息体写明原因', async () => {
    const { calls, fetchImpl } = routedFetch({ pendingStatus: 500 });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    const res = await plugin.rpc.claim(ctx, {});

    assert.match(res.message, /pending 取数失败/);
    const post = calls.find((c) => c.init?.method === 'POST');
    const body = JSON.parse(post.init.body);
    assert.equal(body.pending, null);
    assert.deepEqual(body.cwds, []);
    assert.match(body.message, /取不到 localtask pending/);
  });

  test('返回非 2xx 时失败，信息里带状态码，并留一次失败记录', async () => {
    const { fetchImpl } = routedFetch({
      pendingBody: pendingBody(),
      webhook: { ok: false, status: 500, statusText: 'Internal Server Error' },
    });
    const plugin = pluginWith(fetchImpl);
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
    let post = 0;
    const fetchImpl = async (url, init) => {
      if (String(init?.method || 'GET').toUpperCase() === 'GET') {
        return { ok: true, status: 200, json: async () => pendingBody(), text: async () => JSON.stringify(pendingBody()) };
      }
      post += 1;
      if (post === 1) return { ok: true, status: 200, text: async () => 'ok' };
      return { ok: false, status: 500, statusText: 'Internal Server Error', text: async () => 'boom' };
    };
    const plugin = pluginWith(fetchImpl);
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

describe('preview rpc', () => {
  test('按 cwd 分组，并给出随消息发的提示词', async () => {
    const { fetchImpl } = routedFetch({ pendingBody: pendingBody() });
    const plugin = pluginWith(fetchImpl);
    const out = await plugin.rpc.preview(fakeCtx(), {});

    assert.equal(out.ok, true);
    assert.equal(out.total, 2);
    assert.equal(out.claimedTotal, 1);
    assert.deepEqual(out.groups.map((g) => g.cwd).sort(), ['D:\\work\\p1', 'D:\\work\\p2']);
    const p1 = out.groups.find((g) => g.cwd === 'D:\\work\\p1');
    assert.equal(p1.label, 'p1');
    assert.equal(p1.ready, 1);
    assert.match(out.prompt, /localtask get --cwd "D:\\work\\p2"/);
    assert.match(out.prompt, /待领取：2 个目录/);
    assert.match(out.prompt, /正在跑：1 条/);
  });

  test('预览的提示词与触发时发出的逐字一致', async () => {
    const { calls, fetchImpl } = routedFetch({ pendingBody: pendingBody() });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    const preview = await plugin.rpc.preview(ctx, {});
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});

    const post = calls.find((c) => c.init?.method === 'POST');
    const body = JSON.parse(post.init.body);
    assert.equal(body.prompt, preview.prompt);
  });

  test('宿主取不到时返回 ok=false + 原因，不抛错', async () => {
    const { fetchImpl } = routedFetch({ pendingStatus: 503 });
    const plugin = pluginWith(fetchImpl);
    const out = await plugin.rpc.preview(fakeCtx(), {});
    assert.equal(out.ok, false);
    assert.match(out.error, /503|连不上/);
    assert.deepEqual(out.groups, []);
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

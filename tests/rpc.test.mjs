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
      // 宿主给的逐字原文（= `nx-kv localtask pending` 的输出）：插件必须原样转发。
      text: [
        '可领 p1（k1） #7 第1轮 2026-12-12 10:00:00 D:\\work\\p1 · 甲',
        '可领 p2（k2） #9 第1轮 2026-12-12 10:01:00 D:\\work\\p2 · 乙',
        '',
        '正在跑 1 条（先回执再领新的，别忘 localtask done）：',
        '进行中 p1（k1） #6 第1轮 领于 2026-12-12 09:00:00 由 p1 · 丙',
      ].join('\n'),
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
    // Orca 只把 body 的前 4096 字符交给 bot，prompt 必须排在最前面。
    assert.equal(Object.keys(body)[0], 'prompt', 'prompt 是消息体的第一个键');
    assert.equal(Object.keys(body)[1], 'message', 'message 紧随其后');
    // 提示词正文 = 宿主 pending 的逐字原文，后面补一份能跑的 CLI 命令清单。
    assert.ok(body.prompt.startsWith(pendingBody().data.text), '正文就是宿主 pending 的原文');
    assert.match(body.prompt, /localtask show --id/);
    assert.match(body.prompt, /localtask get --cwd/);
    assert.match(body.prompt, /localtask done --id/);
    // 不再自己拼那套结构（拼了就会跟宿主的行格式漂），也不替 bot 规定流程。
    assert.doesNotMatch(body.prompt, /待领取：/);
    assert.doesNotMatch(body.prompt, /做法：/);
    assert.doesNotMatch(body.prompt, /接下来：/);

    const status = await plugin.rpc.getWebhook(ctx);
    assert.equal(status.configured, true);
    assert.equal(status.masked, '••••••abc123');
    assert.ok(status.updatedAt > 0);
    assert.equal(status.lastTrigger.ok, true);
    assert.match(status.lastTrigger.message, /可领 2 条/);
  });

  test('只给状态与命令，不替 bot 决定流程', async () => {
    const { calls, fetchImpl } = routedFetch({ pendingBody: pendingBody() });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});

    const post = calls.find((c) => c.init?.method === 'POST');
    const body = JSON.parse(post.init.body);
    // 状态：宿主原文里带编号、也带「正在跑」那一段。
    assert.match(body.prompt, /可领 p1（k1） #7 第1轮/);
    assert.match(body.prompt, /正在跑 1 条/);
    // 命令清单：可执行的 CLI 命令逐条列出，怎么用是 bot 的判断。
    assert.match(body.prompt, /可用的 nx-kv 命令/);
    assert.match(body.prompt, /nx-kv localtask pending/);
    assert.match(body.prompt, /nx-kv localtask show --id <编号> --cwd "<目录>"/);
    assert.match(body.prompt, /nx-kv localtask get --cwd "<目录>"/);
    assert.match(body.prompt, /nx-kv localtask done --id <编号> --cwd "<目录>" --summary "<总结>"/);
    // 没有「派几个 worker / 先做哪步」这类指派。
    assert.doesNotMatch(body.prompt, /派.{0,4}worker/);
  });

  test('宿主没给 text（老版本）时按行兜底，提示词仍有内容', async () => {
    const body = pendingBody();
    delete body.data.text;
    const { calls, fetchImpl } = routedFetch({ pendingBody: body });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});

    const post = calls.find((c) => c.init?.method === 'POST');
    const prompt = JSON.parse(post.init.body).prompt;
    assert.match(prompt, /可领 p1（k1） #7 第1轮/);
    assert.match(prompt, /localtask show --id/);
  });

  test('清单很长时提示词卡在 4096 字符内，且命令清单完整保留', async () => {
    const body = pendingBody();
    // 造一份超过 Orca 截断线（4096 字符）的宿主原文。
    body.data.text = Array.from({ length: 200 }, (_, i) =>
      `可领 p${i}（k${i}） #${i} 第1轮 2026-12-12 10:00:00 D:\\work\\p${i} · 任务标题${i}`,
    ).join('\n');
    assert.ok(body.data.text.length > 4096);
    const { calls, fetchImpl } = routedFetch({ pendingBody: body });
    const plugin = pluginWith(fetchImpl);
    const ctx = fakeCtx();
    await plugin.rpc.setWebhook(ctx, { url: URL_OK });
    await plugin.rpc.claim(ctx, {});

    const post = calls.find((c) => c.init?.method === 'POST');
    const sent = JSON.parse(post.init.body);
    assert.ok(sent.prompt.length <= 4096, `提示词长度 ${sent.prompt.length} 应不超过 4096`);
    // 命令清单是固定长度，必须在截断后仍完整。
    assert.match(sent.prompt, /nx-kv localtask attachments --id <编号>/);
    assert.match(sent.prompt, /清单过长已截断/);
    // 被截掉的清单正文，bot 可自己再跑一次 pending 拿全量——提示词里要说清这一点。
    assert.match(sent.prompt, /跑 `nx-kv localtask pending` 看全量/);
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
    assert.match(out.prompt, /D:\\work\\p2/, '宿主原文里带着目录');
    assert.match(out.prompt, /localtask get --cwd/);
    assert.match(out.prompt, /正在跑 1 条/);
    assert.ok(out.prompt.startsWith(pendingBody().data.text));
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

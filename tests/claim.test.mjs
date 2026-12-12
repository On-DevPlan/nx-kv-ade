// webhook 触发逻辑测试：URL 校验 / 掩码 / 2xx 成功 / 非 2xx 失败 / 超时 / 点击上下文拼接。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClaimPayload, maskUrl, normalizeWebhookUrl, triggerWebhook } from '../src/server/claim.ts';

const URL_OK = 'https://orca.example.com/hooks/abc123';

function stubFetch(result) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return result;
  };
  return { calls, fetchImpl };
}

describe('normalizeWebhookUrl', () => {
  test('空值报错', () => {
    assert.throws(() => normalizeWebhookUrl(''), /为空/);
    assert.throws(() => normalizeWebhookUrl('   '), /为空/);
  });

  test('非 http(s) 报错', () => {
    assert.throws(() => normalizeWebhookUrl('ftp://orca/x'), /只支持 http/);
    assert.throws(() => normalizeWebhookUrl('not a url'), /不是合法链接/);
  });

  test('去掉首尾空白后接受完整地址', () => {
    assert.equal(normalizeWebhookUrl(`  ${URL_OK}\n`), URL_OK);
  });
});

describe('maskUrl', () => {
  test('只留末尾 6 位', () => {
    assert.equal(maskUrl(URL_OK), '••••••abc123');
  });

  test('空串返回空', () => {
    assert.equal(maskUrl(''), '');
  });
});

describe('buildClaimPayload', () => {
  test('带上下文时拼进 cwd 与 taskId', () => {
    assert.deepEqual(buildClaimPayload({ cwd: 'D:/work/demo', taskId: '42' }), {
      action: 'claim',
      source: 'nx-kv-ade',
      cwd: 'D:/work/demo',
      taskId: '42',
    });
  });

  test('无上下文时保持只有 action / source', () => {
    assert.deepEqual(buildClaimPayload(), { action: 'claim', source: 'nx-kv-ade' });
    assert.deepEqual(buildClaimPayload(undefined), { action: 'claim', source: 'nx-kv-ade' });
    assert.deepEqual(buildClaimPayload({}), { action: 'claim', source: 'nx-kv-ade' });
  });

  test('防御式取值：空白串与非字符串字段不进 payload', () => {
    assert.deepEqual(buildClaimPayload({ cwd: '   ', taskId: '' }), { action: 'claim', source: 'nx-kv-ade' });
    assert.deepEqual(buildClaimPayload({ cwd: 123, taskId: null }), { action: 'claim', source: 'nx-kv-ade' });
    assert.deepEqual(buildClaimPayload({ cwd: 'D:/x', taskId: 7 }), {
      action: 'claim',
      source: 'nx-kv-ade',
      cwd: 'D:/x',
    });
    assert.deepEqual(buildClaimPayload({ cwd: '  D:/x  ', taskId: ' 9 ' }), {
      action: 'claim',
      source: 'nx-kv-ade',
      cwd: 'D:/x',
      taskId: '9',
    });
  });
});

describe('triggerWebhook', () => {
  test('带上下文时请求体含 cwd 与 taskId', async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 200, text: async () => 'ok' });
    await triggerWebhook(URL_OK, { fetchImpl }, { cwd: 'D:/work/demo', taskId: '42' });
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      action: 'claim',
      source: 'nx-kv-ade',
      cwd: 'D:/work/demo',
      taskId: '42',
    });
  });

  test('不带上下文时请求体保持只有 action / source', async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 200, text: async () => 'ok' });
    await triggerWebhook(URL_OK, { fetchImpl });
    assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'claim', source: 'nx-kv-ade' });
  });

  test('2xx 返回状态码与响应体', async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 202, statusText: 'Accepted', text: async () => 'queued' });
    const res = await triggerWebhook(URL_OK, { fetchImpl });
    assert.equal(res.status, 202);
    assert.equal(res.body, 'queued');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, URL_OK);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'claim', source: 'nx-kv-ade' });
  });

  test('非 2xx 抛错且带上状态码', async () => {
    const { fetchImpl } = stubFetch({ ok: false, status: 404, statusText: 'Not Found', text: async () => 'no such hook' });
    await assert.rejects(() => triggerWebhook(URL_OK, { fetchImpl }), /返回 404 Not Found/);
  });

  test('网络错误抛「连不上」', async () => {
    const fetchImpl = async () => {
      throw new Error('ECONNREFUSED');
    };
    await assert.rejects(() => triggerWebhook(URL_OK, { fetchImpl }), /连不上 Orca webhook：ECONNREFUSED/);
  });

  test('超时抛「请求超时」', async () => {
    const fetchImpl = (url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    await assert.rejects(() => triggerWebhook(URL_OK, { fetchImpl, timeoutMs: 20 }), /请求超时/);
  });
});

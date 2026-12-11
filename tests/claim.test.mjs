// webhook 触发逻辑测试：URL 校验 / 掩码 / 2xx 成功 / 非 2xx 失败 / 超时。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { maskUrl, normalizeWebhookUrl, triggerWebhook } from '../src/server/claim.ts';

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

describe('triggerWebhook', () => {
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

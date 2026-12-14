// 插件自带提示词的测试：列表 RPC 的形状、正文非空、读不到 md 时不抛且给出人话原因。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdePlugin, PLUGIN_VERSION } from '../src/server/index.ts';
import { listPrompts, PROMPT_REGISTRY, packageRootOf } from '../src/server/prompts.ts';

function fakeCtx() {
  return {
    storage: { path: ':memory:', exec() {}, all: () => [], run: () => ({ changes: 0 }) },
    storageVersion: 1,
    log() {},
    legacy: { take: async () => null },
  };
}

/** 造一个只含指定文件的临时包根。 */
function tempRoot(files) {
  const dir = mkdtempSync(join(tmpdir(), 'ade-prompts-'));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body, 'utf8');
  }
  return dir;
}

describe('提示词注册表', () => {
  test('至少注册了一条，且每条都有 id / title / file', () => {
    assert.ok(PROMPT_REGISTRY.length >= 1, '注册表不能是空的');
    for (const entry of PROMPT_REGISTRY) {
      assert.ok(entry.id, '每条都要有 id');
      assert.ok(entry.title, '每条都要有 title');
      assert.ok(entry.file, '每条都要有 file');
      assert.match(entry.file, /\.md$/, '提示词正文是 md 文件');
    }
  });

  test('注册表里的 id 不重复', () => {
    const ids = PROMPT_REGISTRY.map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe('listPrompts rpc', () => {
  test('返回至少一条，每条有 id / title / text 且正文非空', async () => {
    const plugin = createAdePlugin();
    const out = await plugin.rpc.listPrompts(fakeCtx(), {});

    assert.ok(out.prompts.length >= 1, '至少要有一条提示词');
    for (const item of out.prompts) {
      assert.ok(item.id, '缺 id');
      assert.ok(item.title, '缺 title');
      assert.equal(typeof item.text, 'string');
      assert.ok(item.text.length > 0, `「${item.title}」的正文不该是空的`);
      assert.equal(item.error, '', '读得到就不该有错误');
    }
  });

  test('正文就是包根里那份 md 的内容（运行期读文件，不是烤进 bundle 的副本）', async () => {
    const dir = tempRoot({ 'init-prompt.md': '# 临时提示词\n\n这一段是测试写进去的。\n' });
    const plugin = createAdePlugin({ promptsRoot: dir });
    const out = await plugin.rpc.listPrompts(fakeCtx(), {});

    const item = out.prompts.find((p) => p.file === 'init-prompt.md');
    assert.ok(item, '列表里应该有 init-prompt.md 这一条');
    assert.match(item.text, /这一段是测试写进去的/);
    assert.equal(out.ok, true);
    assert.equal(out.error, '');
  });

  test('改 md 不用重新编译就能生效（每次调用都重新读文件）', async () => {
    const dir = tempRoot({ 'init-prompt.md': '第一版' });
    const plugin = createAdePlugin({ promptsRoot: dir });

    const first = await plugin.rpc.listPrompts(fakeCtx(), {});
    writeFileSync(join(dir, 'init-prompt.md'), '第二版', 'utf8');
    const second = await plugin.rpc.listPrompts(fakeCtx(), {});

    assert.match(first.prompts[0].text, /第一版/);
    assert.match(second.prompts[0].text, /第二版/);
  });

  test('读不到 md 时不抛异常，且给出可读原因', async () => {
    const dir = tempRoot({}); // 空目录：没有 init-prompt.md
    const plugin = createAdePlugin({ promptsRoot: dir });
    const out = await plugin.rpc.listPrompts(fakeCtx(), {});

    assert.equal(out.ok, false);
    assert.ok(out.error, '要说明为什么读不到');
    assert.match(out.error, /init-prompt\.md/);
    assert.ok(out.prompts.length >= 1, '条目本身还要在（页面上要显示「读不到」）');
    const item = out.prompts.find((p) => p.file === 'init-prompt.md');
    assert.ok(item);
    assert.equal(item.text, '');
    assert.match(item.error, /读不到 init-prompt\.md/);
  });

  test('md 是空文件时也当作读不到（不给出空白正文）', async () => {
    const dir = tempRoot({ 'init-prompt.md': '   \n' });
    const plugin = createAdePlugin({ promptsRoot: dir });
    const out = await plugin.rpc.listPrompts(fakeCtx(), {});

    assert.equal(out.ok, false);
    assert.match(out.error, /空/);
  });

  test('直接调 listPrompts 也是同一套行为（不依赖 rpc 通道）', () => {
    const dir = tempRoot({ 'init-prompt.md': '正文' });
    const out = listPrompts({ promptsRoot: dir });
    assert.equal(out.ok, true);
    assert.equal(out.prompts[0].text, '正文');
  });
});

describe('包根定位', () => {
  test('从模块位置上溯能找回包根（package.json 里 name 是 nx-kv-ade）', () => {
    const root = packageRootOf(import.meta.url);
    assert.ok(root, '应该能定位到包根');
    assert.match(root, /nx-kv-ade$/);
  });
});

describe('版本号', () => {
  test('PLUGIN_VERSION 与 package.json 一致', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(PLUGIN_VERSION, pkg.version);
  });
});

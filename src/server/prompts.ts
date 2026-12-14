// 插件自带的「提示词」：一张可注册的列表 + 运行期从包根读 md。
//
// 为什么不把提示词写成 TS 常量：它是**给人看的可编辑文档**，
// 改它不需要改代码、不需要重新编译——重启（或直接再点一次）就生效。
//
// 为什么不放 client bundle：client 只拿服务端给的文本，不烤副本。
//
// 为什么不写死「初始化提示词」这一个特例：列表来自 PROMPT_REGISTRY，
// 以后加新提示词 = 加一条记录 + 加一个 md 文件，代码路径完全一样。
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginDeps } from './types.js';

/** 一条提示词在注册表里的记录。 */
export interface PromptEntry {
  /** 稳定 id（跨会话不变，前端做 key 用）。 */
  id: string;
  /** 展示名（列表行 / 复制成功的提示语）。 */
  title: string;
  /** 包根下的 md 文件名（相对路径）。 */
  file: string;
}

/** 提示词注册表：加一条提示词 = 加一条记录 + 加一个 md 文件。 */
export const PROMPT_REGISTRY: readonly PromptEntry[] = [
  { id: 'init', title: '初始化提示词', file: 'init-prompt.md' },
];

/** 一条提示词（回给设置页）。 */
export interface PromptItem {
  id: string;
  title: string;
  /** 来源文件名（包根下）。 */
  file: string;
  /** 正文；读不到时是空串。 */
  text: string;
  /** 读不到时的人话原因；正常是空串。 */
  error: string;
}

/** 提示词列表的返回（读失败也不抛：设置页要能显示原因，而不是白屏）。 */
export interface PromptListResult {
  ok: boolean;
  /** 整体层面的原因（定位不到包根、或第一条读失败）；正常是空串。 */
  error: string;
  prompts: PromptItem[];
}

function errText(e: unknown): string {
  return String((e as Error)?.message || e || '未知错误');
}

/** 候选包根：按优先级排，找到第一个存在的就用。 */
export interface PromptRoot {
  /** 包根绝对路径。 */
  dir: string;
  /** 这个路径是怎么来的（给报错信息用）。 */
  source: string;
}

/**
 * 从本模块的位置往上找包根。
 *
 * 产物 `dist/server/index.js` 与源码 `src/server/*.ts` 都恰好在包根下两层，
 * 所以「上溯到带 `package.json` 且 name 是 nx-kv-ade 的目录」在两种场景下都对；
 * 上溯失败再退回「上溯两层」。
 */
export function packageRootOf(moduleUrl: string): string {
  let dir = '';
  try {
    dir = dirname(fileURLToPath(moduleUrl));
  } catch {
    return '';
  }
  const start = dir;
  for (let i = 0; i < 8; i += 1) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const raw = JSON.parse(readFileSync(pkg, 'utf8')) as Record<string, unknown>;
        if (raw?.name === 'nx-kv-ade') return dir;
      } catch {
        /* 读不动就当这一层不是包根，继续往上找 */
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // 兜底：上溯两层（dist/server → 包根 / src/server → 包根）。
  const guess = dirname(dirname(start));
  return guess && guess !== start ? guess : '';
}

/** 候选包根清单：显式注入 → 本模块推导 → NX_KV_HOME → 默认 ~/.nx-kv。 */
export function candidateRoots(deps: PluginDeps = {}): PromptRoot[] {
  const out: PromptRoot[] = [];
  const push = (dir: string, source: string) => {
    const trimmed = String(dir || '').trim();
    if (trimmed && !out.some((r) => r.dir === trimmed)) out.push({ dir: trimmed, source });
  };

  const injected = String(deps.promptsRoot || '').trim();
  if (injected) push(injected, '显式指定');

  const derived = packageRootOf(import.meta.url);
  if (derived) push(derived, '插件安装目录');

  const home = String(process.env.NX_KV_HOME || '').trim();
  if (home) push(join(home, 'plugins', 'node_modules', 'nx-kv-ade'), 'NX_KV_HOME 下的 npm 安装目录');
  try {
    push(join(homedir(), '.nx-kv', 'plugins', 'node_modules', 'nx-kv-ade'), '默认 ~/.nx-kv 下的 npm 安装目录');
  } catch {
    /* 取不到 home 目录就跳过这条候选 */
  }
  return out;
}

/** 选一个真实存在的候选包根；一个都不存在时回落到第一个候选（报错信息更具体）。 */
export function resolvePromptRoot(deps: PluginDeps = {}): PromptRoot {
  const candidates = candidateRoots(deps);
  for (const c of candidates) {
    if (existsSync(c.dir)) return c;
  }
  return candidates[0] ?? { dir: '', source: '未知' };
}

/**
 * 列出所有提示词。
 *
 * 逐条读文件：读不到的那条给出人话原因（text 留空），其余照常返回。
 * 任何一条都不抛异常——设置页要能显示「为什么读不到」，不能白屏。
 */
export function listPrompts(deps: PluginDeps = {}): PromptListResult {
  const root = resolvePromptRoot(deps);
  if (!root.dir) {
    return {
      ok: false,
      error: '定位不到插件安装目录（找不到 init-prompt.md）',
      prompts: PROMPT_REGISTRY.map((entry) => ({
        id: entry.id,
        title: entry.title,
        file: entry.file,
        text: '',
        error: '定位不到插件安装目录',
      })),
    };
  }

  const prompts: PromptItem[] = [];
  let firstError = '';
  for (const entry of PROMPT_REGISTRY) {
    const path = join(root.dir, entry.file);
    try {
      const text = readFileSync(path, 'utf8');
      if (!text.trim()) throw new Error('文件是空的');
      prompts.push({ id: entry.id, title: entry.title, file: entry.file, text, error: '' });
    } catch (e) {
      const reason = `读不到 ${entry.file}（${path}）：${errText(e)}`;
      prompts.push({ id: entry.id, title: entry.title, file: entry.file, text: '', error: reason });
      if (!firstError) firstError = reason;
    }
  }
  return { ok: !firstError, error: firstError, prompts };
}

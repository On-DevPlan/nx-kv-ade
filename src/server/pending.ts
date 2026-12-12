// 从宿主 HTTP 取 `localtask pending`，按 cwd 分组，并拼出发给 bot 的提示词。
//
// 为什么走 HTTP 而不是读库：插件不许读写宿主的 tasks / topics 表（B09 红线）。
// 宿主端口从 `ctx.storage.path` 的同级 panels.json 发现（serve 启动时自己登记），
// 探测不到时回落到默认端口；`NX_KV_ADE_HOST` 可显式覆盖。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FetchLike, FetchResponse, PluginDeps } from './types.js';

/** 默认宿主地址（nx-kv serve 的默认端口）。 */
export const DEFAULT_HOST = 'http://127.0.0.1:7877';

/** 一次最多带多少条待领取进 webhook（正文一长，消息体别失控）。 */
export const PENDING_LIMIT = 50;

export interface PendingTaskRow {
  topic: string;
  topicKey: string;
  cwd: string;
  global: boolean;
  id: number;
  rowId: number;
  title: string;
  round: number;
  ready: boolean;
  createdAt: string;
}

export interface ClaimedTaskRow {
  topic: string;
  topicKey: string;
  cwd: string;
  global: boolean;
  id: number;
  rowId: number;
  title: string;
  round: number;
  claimedAt: string;
  claimedBy: string;
  claimedByName: string;
}

/** `GET /api/localtasks/pending` 的 data。 */
export interface PendingView {
  total: number;
  tasks: PendingTaskRow[];
  claimedTotal: number;
  claimed: ClaimedTaskRow[];
}

/** 一个 cwd 上能领到的活（设置页展示 + webhook 消息共用）。 */
export interface CwdGroup {
  cwd: string;
  /** 展示名：目录尾名；全局池为「（全局池）」 */
  label: string;
  global: boolean;
  /** 该目录可领的条数 */
  ready: number;
  /** 该目录被挡的条数（依赖 / 闸门未满足） */
  blocked: number;
  tasks: Array<{ id: number; title: string; round: number; ready: boolean }>;
}

export interface PendingSnapshot {
  /** 实际命中的宿主地址 */
  baseUrl: string;
  /** 取数时刻（毫秒） */
  fetchedAt: number;
  view: PendingView;
  /** 按 cwd 分组的待领取 */
  groups: CwdGroup[];
  /** 发给 bot 的提示词正文（逐字进 webhook 消息体） */
  prompt: string;
}

export interface PendingResult {
  ok: boolean;
  /** ok=false 时是人话错误；此时 snapshot 为 null */
  error: string;
  snapshot: PendingSnapshot | null;
}

function errText(e: unknown): string {
  return String((e as Error)?.message || e || '未知错误');
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function text(v: unknown): string {
  return String(v ?? '');
}

/** 目录尾名（Windows / POSIX 都认）；空串 = 全局池。 */
export function labelOfCwd(cwd: string): string {
  const trimmed = String(cwd || '').replace(/[\\/]+$/, '');
  if (!trimmed) return '（全局池）';
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || trimmed;
}

/** 把 pending 视图按 cwd 分组：可领的排前面，同组内按编号升序。 */
export function groupByCwd(view: PendingView): CwdGroup[] {
  const map = new Map<string, CwdGroup>();
  for (const t of view.tasks || []) {
    const key = text(t.cwd);
    let g = map.get(key);
    if (!g) {
      g = { cwd: key, label: labelOfCwd(key), global: !key, ready: 0, blocked: 0, tasks: [] };
      map.set(key, g);
    }
    if (t.ready) g.ready += 1;
    else g.blocked += 1;
    g.tasks.push({ id: num(t.id), title: text(t.title), round: num(t.round) || 1, ready: !!t.ready });
  }
  return [...map.values()].sort(
    (a, b) => b.ready - a.ready || b.tasks.length - a.tasks.length || a.cwd.localeCompare(b.cwd),
  );
}

/**
 * 触发时随 webhook 一起发给 bot 的提示词（正文就是这段，逐字发送）。
 *
 * 口径：**正在跑的任务只是提醒**——那些活儿已经有人在干了，提醒的作用是
 * 「别重复领」，**不是**让 bot 去替别人 `localtask done`（那会把别人的活儿
 * 提前收掉）。真正该由 bot 做的只有一件事：去待领取的目录领活，干完自己回填。
 */
export function buildPrompt(view: PendingView, groups: CwdGroup[]): string {
  const claimed = view.claimed || [];
  const readyCount = groups.reduce((n, g) => n + g.ready, 0);
  const lines: string[] = [];

  lines.push(`待领取：${groups.length} 个目录 / ${readyCount} 条可领`);
  if (groups.length) {
    for (const g of groups) {
      const blocked = g.blocked ? `，${g.blocked} 条被闸门挡住` : '';
      lines.push(`- ${g.cwd}（${g.ready} 条可领${blocked}）`);
      lines.push(`  nx-kv localtask get --cwd "${g.cwd}"`);
    }
  } else {
    lines.push('- （没有待领取任务，别空转）');
  }
  lines.push('');

  if (claimed.length) {
    lines.push(`正在跑：${claimed.length} 条`);
    lines.push('（提醒：这些已经有人在跑了，别重复领，也不用替它们 done）');
    for (const t of claimed) {
      lines.push(`- #${t.id} @ ${t.cwd}`);
    }
  } else {
    lines.push('正在跑：0 条');
  }
  lines.push('');

  lines.push('做法：');
  if (groups.length) {
    lines.push('1. 对上面每个目录各跑一次 `nx-kv localtask get --cwd "<目录>"` 领活；领到哪条算哪条。');
  } else {
    lines.push('1. 当前没有可领任务，报告一句就收尾，不要空转。');
  }
  lines.push('2. 领到的任务按交付原文干完，干完立刻 `nx-kv localtask done --id <编号> --summary "<总结>"` 回填，不要把任务留在 claimed。');
  return lines.join('\n');
}

/** 解析 `GET /api/localtasks/pending` 的响应体（{ok,data} 信封）。 */
export function parsePendingResponse(raw: unknown): PendingView {
  const body = raw as Record<string, any>;
  if (!body || typeof body !== 'object') throw new Error('宿主返回的不是 JSON 对象');
  if (!body.ok) throw new Error(String(body.error || '宿主拒绝了请求'));
  const data = body.data;
  if (!data || typeof data !== 'object') throw new Error('宿主返回缺少 data');
  const rows = Array.isArray(data.tasks) ? data.tasks : [];
  const claimed = Array.isArray(data.claimed) ? data.claimed : [];
  return {
    total: num(data.total) || rows.length,
    tasks: rows.map((r: any) => ({
      topic: text(r.topic),
      topicKey: text(r.topicKey),
      cwd: text(r.cwd),
      global: !!r.global,
      id: num(r.id),
      rowId: num(r.rowId),
      title: text(r.title),
      round: num(r.round) || 1,
      ready: !!r.ready,
      createdAt: text(r.createdAt),
    })),
    claimedTotal: num(data.claimedTotal) || claimed.length,
    claimed: claimed.map((r: any) => ({
      topic: text(r.topic),
      topicKey: text(r.topicKey),
      cwd: text(r.cwd),
      global: !!r.global,
      id: num(r.id),
      rowId: num(r.rowId),
      title: text(r.title),
      round: num(r.round) || 1,
      claimedAt: text(r.claimedAt),
      claimedBy: text(r.claimedBy),
      claimedByName: text(r.claimedByName),
    })),
  };
}

function fetchOf(deps: PluginDeps): FetchLike {
  const doFetch = deps.fetchImpl || (globalThis.fetch as unknown as FetchLike | undefined);
  if (typeof doFetch !== 'function') throw new Error('当前 Node 运行时没有 fetch，取不到 localtask pending');
  return doFetch;
}

/** GET 一次 pending 并解析；非 2xx / 网络错误都抛人话。 */
export async function fetchPending(
  baseUrl: string,
  deps: PluginDeps = {},
): Promise<{ view: PendingView; url: string }> {
  const doFetch = fetchOf(deps);
  const url = `${baseUrl.replace(/\/+$/, '')}/api/localtasks/pending?limit=${PENDING_LIMIT}`;
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: FetchResponse;
  try {
    res = await doFetch(url, { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal });
  } catch (e) {
    throw new Error(`连不上宿主 ${baseUrl}：${errText(e)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`宿主返回 ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`);
  let body: unknown = null;
  try {
    body = typeof res.json === 'function' ? await res.json() : JSON.parse(String((await res.text?.()) || ''));
  } catch {
    throw new Error('宿主返回的不是合法 JSON');
  }
  return { view: parsePendingResponse(body), url };
}

/** 候选宿主地址：显式 env → panels.json 登记的端口 → 默认端口。 */
export function candidateHosts(appDirs: string[], env: Record<string, string | undefined> = {}): string[] {
  const out: string[] = [];
  const push = (url: string) => {
    const trimmed = url.trim().replace(/\/+$/, '');
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  if (env.NX_KV_ADE_HOST) push(env.NX_KV_ADE_HOST);
  for (const appDir of appDirs) {
    try {
      const raw = JSON.parse(readFileSync(join(appDir, 'panels.json'), 'utf8'));
      const list = Array.isArray(raw?.panels) ? raw.panels : [];
      for (const p of list) {
        const port = num(p?.port);
        if (port > 0) push(`http://127.0.0.1:${port}`);
      }
    } catch {
      /* 这个目录没有登记文件：换下一个 */
    }
  }
  push(DEFAULT_HOST);
  return out;
}

/**
 * 取一份 pending 快照：逐个候选宿主探测，第一个成功的就用。
 * 全部失败时返回 ok=false + 人话错误，调用方决定是「仍触发但注明原因」还是直接报错。
 */
export async function loadPendingSnapshot(
  appDirs: string | string[],
  deps: PluginDeps = {},
  env: Record<string, string | undefined> = process.env,
): Promise<PendingResult> {
  const hosts = candidateHosts(Array.isArray(appDirs) ? appDirs : [appDirs], env);
  let lastError = '';
  for (const baseUrl of hosts) {
    try {
      const { view } = await fetchPending(baseUrl, deps);
      const groups = groupByCwd(view);
      return {
        ok: true,
        error: '',
        snapshot: {
          baseUrl,
          fetchedAt: deps.now ? deps.now() : Date.now(),
          view,
          groups,
          prompt: buildPrompt(view, groups),
        },
      };
    } catch (e) {
      lastError = errText(e);
    }
  }
  return { ok: false, error: lastError || '没有可用的宿主地址', snapshot: null };
}

/** 触发时发给 webhook 的请求体：待领取清单 + 按 cwd 分组 + 提示词正文。 */
export function buildClaimPayload(
  snapshot: PendingSnapshot | null,
  pendingError: string,
  at: number,
): Record<string, unknown> {
  if (!snapshot) {
    return {
      action: 'claim',
      source: 'nx-kv-ade',
      at,
      pending: null,
      cwds: [],
      prompt: '',
      message: `取不到 localtask pending：${pendingError}`,
    };
  }
  const { view, groups, prompt } = snapshot;
  const readyCount = view.tasks.filter((t) => t.ready).length;
  return {
    action: 'claim',
    source: 'nx-kv-ade',
    at,
    pending: {
      total: view.total,
      tasks: view.tasks,
      claimedTotal: view.claimedTotal,
      claimed: view.claimed,
    },
    cwds: groups.map((g) => ({
      cwd: g.cwd,
      label: g.label,
      global: g.global,
      ready: g.ready,
      blocked: g.blocked,
      tasks: g.tasks,
    })),
    prompt,
    message:
      `可领 ${readyCount} 条 / 共 ${view.total} 条待领取（${groups.length} 个目录），` +
      `正在跑 ${view.claimedTotal} 条`,
  };
}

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

/**
 * Orca 交给 bot 的 webhook 正文上限（字符）。
 *
 * Orca 把 webhook body 序列化后**整段截到这个长度**再放进 fence
 * （`Everything between the markers` 那段就是它），超出部分直接丢弃。
 * 所以提示词既要排在消息体最前面，自己也必须留出 JSON 转义的余量。
 */
export const ORCA_FENCE_MAX = 4096;

/** `pick=body.prompt` 时 Orca 在正文前加的字段名（`body.prompt: `）。 */
export const PICK_PREFIX = 'body.prompt: ';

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
  /** 宿主给的逐字原文（= `nx-kv localtask pending` 的输出）；老宿主没有这字段。 */
  text: string;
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
 * 口径（任务 #261）：**正文就是 `nx-kv localtask pending` 的输出原文**——
 * 宿主给什么就发什么。插件不再自己拼「待领取 / 正在跑 / 做法」那套结构：
 * 拼出来的行格式一旦宿主改了就会漂，而 bot 要的本来就是命令本身的输出。
 *
 * 原文之后只补一份**能跑的 CLI 命令清单**：说清「现在是什么状态」+「有哪些命令可用」，
 * 至于怎么干、派几个 worker、先看哪条——那是 bot 自己的判断，这里不替它决定。
 *
 * 但**光发提示词不够**：Orca 把 webhook body 放在 fence 里标成「information, not
 * instructions」，bot 真正执行的是它自己那张自动化卡片的 prompt。所以这条消息是
 * 「状态 + 命令」的资料，不是指令；要让 bot 照着做，得在 Orca 侧卡片里写明
 * 「以消息体里的 prompt 为准」。README 有对应配置说明。
 */
export function buildPrompt(view: PendingView): string {
  const body = (view.text || '').trim() || fallbackText(view);
  const tail = PROMPT_TAIL.join('\n');
  const full = [body, '', tail].join('\n');
  if (fitsFence(full)) return full;

  // 超预算时先砍清单正文、保留命令清单：命令清单是固定长度且必须完整，
  // 清单被砍掉的部分 bot 可以自己再跑一次 pending 拿全量。
  const note = '…（清单过长已截断；跑 `nx-kv localtask pending` 看全量）';
  const room = budgetFor(tail, note);
  let cut = body.slice(0, Math.max(0, room));
  let prompt = [cut, note, '', tail].join('\n');
  // JSON 转义（Windows 路径里的 `\`）会让字符数变多，二分到真正放得下为止。
  while (cut.length > 0 && !fitsFence(prompt)) {
    cut = cut.slice(0, Math.floor(cut.length * 0.9));
    prompt = [cut, note, '', tail].join('\n');
  }
  return prompt;
}

/**
 * 提示词放进 Orca fence 时是否完整。
 *
 * 两种引用方式都要放得下：
 * - `pick=body.prompt`：fence 里只有 `body.prompt: <JSON 字符串>`；
 * - 整段 body：prompt 是第一个键，序列化后前面只有 `{` 与 `"prompt": `。
 * 按两种里更紧的算（留 64 字符余量给截断标记与外壳）。
 */
function fitsFence(prompt: string): boolean {
  const quoted = JSON.stringify(prompt).length;
  return PICK_PREFIX.length + quoted + 64 <= ORCA_FENCE_MAX;
}

/** 正文还能占多少「原始字符」（按最坏情况估算，最终由 fitsFence 校验）。 */
function budgetFor(tail: string, note: string): number {
  return Math.max(0, ORCA_FENCE_MAX - PICK_PREFIX.length - 64 - tail.length - note.length - 3);
}

/** 原文之后补的命令清单：只说有哪些命令能跑，不规定流程。 */
const PROMPT_TAIL: readonly string[] = [
  '可用的 nx-kv 命令（按需自己判断）：',
  '- nx-kv localtask pending —— 当前状态：可领任务 + 正在跑的任务',
  '- nx-kv localtask show --id <编号> --cwd "<目录>" —— 看一条任务的正文与轮次',
  '- nx-kv localtask get --cwd "<目录>" —— 领一条任务（运行时交付原文 / 上下文 / 附件都在这里）',
  '- nx-kv localtask done --id <编号> --cwd "<目录>" --summary "<总结>" —— 回填完成',
  '- nx-kv localtask attachments --id <编号> —— 任务附件清单',
];

/** 宿主没给 `text`（老版本）时的兜底：按行列任务，不复刻宿主那套行格式。 */
function fallbackText(view: PendingView): string {
  const lines: string[] = [];
  if (!view.tasks.length) lines.push('（没有待领取任务）');
  else {
    for (const t of view.tasks) {
      lines.push(
        `${t.ready ? '可领' : '被挡'} ${t.topic}（${t.topicKey}） #${t.id} 第${t.round}轮 ${t.cwd || '（全局池）'} · ${t.title}`,
      );
    }
  }
  const claimed = view.claimed || [];
  if (claimed.length) {
    lines.push('', `正在跑 ${view.claimedTotal} 条：`);
    for (const t of claimed) lines.push(`#${t.id} @ ${t.cwd}`);
  }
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
    text: text(data.text),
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
          prompt: buildPrompt(view),
        },
      };
    } catch (e) {
      lastError = errText(e);
    }
  }
  return { ok: false, error: lastError || '没有可用的宿主地址', snapshot: null };
}

/**
 * 触发时发给 webhook 的请求体：提示词正文 + 待领取清单 + 按 cwd 分组。
 *
 * **键序有意义**：Orca 只把 body 的前 4096 字符交给 bot（见 ORCA_FENCE_MAX），
 * 所以 `prompt` 必须排在第一个，`message` 紧随其后；`pending` / `cwds`
 * 是给 Orca 侧做结构化处理用的，被截掉也不影响 bot 按提示词干活。
 */
export function buildClaimPayload(
  snapshot: PendingSnapshot | null,
  pendingError: string,
  at: number,
): Record<string, unknown> {
  if (!snapshot) {
    return {
      prompt: '',
      message: `取不到 localtask pending：${pendingError}`,
      action: 'claim',
      source: 'nx-kv-ade',
      at,
      pending: null,
      cwds: [],
    };
  }
  const { view, groups, prompt } = snapshot;
  const readyCount = view.tasks.filter((t) => t.ready).length;
  return {
    prompt,
    message:
      `可领 ${readyCount} 条 / 共 ${view.total} 条待领取（${groups.length} 个目录），` +
      `正在跑 ${view.claimedTotal} 条`,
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
  };
}

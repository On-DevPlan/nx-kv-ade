// 触发 Orca webhook 的纯逻辑：拼请求体、发 POST、把失败翻译成人话。
//
// 这一层不碰存储也不碰宿主上下文，测试直接打桩 fetch 覆盖各种返回。
import type { FetchLike, FetchResponse, PluginDeps } from './types.js';

/** 请求体固定带来源标记，便于 Orca 侧区分是谁点的。 */
export const CLAIM_PAYLOAD = { action: 'claim', source: 'nx-kv-ade' } as const;

/** 可选的点击上下文：宿主工具区按钮把 cwd 与被点任务号送进来（防御式读取，字段可缺）。 */
export interface ClaimContextExtra {
  cwd?: unknown;
  taskId?: unknown;
}

/** webhook 请求体：固定字段加可选的点击上下文。 */
export interface ClaimPayload {
  action: string;
  source: string;
  cwd?: string;
  taskId?: string;
}

/**
 * 拼请求体：固定带 action / source，ctx 里有值才补 cwd / taskId。
 * 上下文字段做防御式取值：非字符串或空白串都当没有，保持原 payload 不变。
 */
export function buildClaimPayload(extra?: ClaimContextExtra): ClaimPayload {
  const payload: ClaimPayload = { ...CLAIM_PAYLOAD };
  const cwd = typeof extra?.cwd === 'string' ? extra.cwd.trim() : '';
  const taskId = typeof extra?.taskId === 'string' ? extra.taskId.trim() : '';
  if (cwd) payload.cwd = cwd;
  if (taskId) payload.taskId = taskId;
  return payload;
}

/** 默认超时：别把宿主的 rpc 请求挂住。 */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** 触发成功时回给宿主的文案（宿主 toast 这段）。 */
export const CLAIM_OK_MESSAGE = '已唤醒 bot：bot 会扫描队列并派 worker 领取任务';

/** 没配 webhook 时的报错文案。 */
export const NO_URL_MESSAGE = '还没配置 webhook URL（到插件设置页粘贴 Orca 自动化卡片的 Copy URL）';

function errText(e: unknown): string {
  return String((e as Error)?.message || e || '未知错误');
}

/** fetch 失败时的细节：undici 只说「fetch failed」，真正的 errno 在 cause 里。 */
function causeText(e: unknown): string {
  const cause = (e as { cause?: unknown })?.cause;
  const code = String((cause as { code?: unknown })?.code || '');
  if (code) return `（${code}）`;
  const msg = String((cause as { message?: unknown })?.message || '');
  return msg ? `（${msg}）` : '';
}

/** 校验并归一化 webhook URL：必须是 http(s) 的完整地址。 */
export function normalizeWebhookUrl(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('webhook URL 为空');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('webhook URL 不是合法链接（应是 http:// 或 https:// 开头的完整地址）');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`webhook URL 只支持 http / https（收到 ${url.protocol}）`);
  }
  return url.toString();
}

/** 回显用的掩码：只留末尾 6 位，其余用圆点盖住。 */
export function maskUrl(raw: unknown): string {
  const text = String(raw ?? '');
  if (!text) return '';
  return `••••••${text.slice(-6)}`;
}

/** 触发结果（非 2xx 已在 triggerWebhook 里抛错，这里只承载成功信息）。 */
export interface TriggerOk {
  status: number;
  body: string;
}

async function readBody(res: FetchResponse): Promise<string> {
  if (typeof res.text !== 'function') return '';
  try {
    return String((await res.text()) || '').trim();
  } catch {
    return '';
  }
}

/**
 * POST 一次 webhook。
 *
 * extra 是宿主送来的点击上下文（cwd / taskId），有值才进请求体；
 * 失败一律抛 Error，错误文案是人话（带状态码 / 超时秒数），
 * 宿主把它 toast 出来；不抛异常就不算失败。
 */
export async function triggerWebhook(
  url: string,
  deps: PluginDeps = {},
  extra?: ClaimContextExtra,
): Promise<TriggerOk> {
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const doFetch = deps.fetchImpl || (globalThis.fetch as unknown as FetchLike | undefined);
  if (typeof doFetch !== 'function') throw new Error('当前 Node 运行时没有 fetch，无法触发 webhook');

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let res: FetchResponse;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildClaimPayload(extra)),
      signal: controller.signal,
    });
  } catch (e) {
    throw timedOut
      ? new Error(`Orca webhook 请求超时（${Math.round(timeoutMs / 1000)} 秒）`)
      : new Error(`连不上 Orca webhook：${errText(e)}${causeText(e)}`);
  } finally {
    clearTimeout(timer);
  }

  const body = await readBody(res);
  if (!res.ok) {
    const tail = body ? `：${body.slice(0, 200)}` : '';
    throw new Error(`Orca webhook 返回 ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${tail}`);
  }
  return { status: res.status, body };
}

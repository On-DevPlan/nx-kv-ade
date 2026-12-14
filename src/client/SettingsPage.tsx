// ADE 插件设置页：自带提示词（复制）+ 配置 Orca webhook URL + 预览待领取 + 发送 + 看触发历史。
//
// URL 是密钥：输入框用普通文本框（不用 password —— 浏览器会乱自动填充且清不掉），
// 页面上其它地方只回显末尾几位。
//
// 提示词正文由 server 侧从包根的 md 运行期读出来（client 不烤副本）；
// 复制走 navigator.clipboard，非安全上下文时降级到 execCommand + 临时 textarea。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { ClaimResult, PendingPreview, PromptItem, PromptList, WebhookStatus } from './types.js';
import { errText, fmtTime } from './utils.js';

/**
 * 写剪贴板：优先 Clipboard API，不可用 / 被拒时降级到 execCommand。
 * 面板可能不是安全上下文（http），那时 navigator.clipboard 是 undefined 或直接抛。
 */
async function writeClipboard(text: string): Promise<boolean> {
  try {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clip && typeof clip.writeText === 'function') {
      await clip.writeText(text);
      return true;
    }
  } catch {
    /* 非安全上下文 / 权限被拒：走降级路径 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return !!ok;
  } catch {
    return false;
  }
}

export default function SettingsPage({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<WebhookStatus | null>(null);
  const [preview, setPreview] = useState<PendingPreview | null>(null);
  const [prompts, setPrompts] = useState<PromptList | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  /**
   * 复制失败的那条提示词 id：只有它才把正文展开出来给用户手动 Ctrl+C。
   * 平时正文完全不显示——设置页不能被 11KB 提示词撑满。
   */
  const [failedPrompt, setFailedPrompt] = useState('');
  /** 失败次数：连续点同一条时靠它让全选 effect 再跑一次（id 没变，React 不会重渲染）。 */
  const [failTick, setFailTick] = useState(0);

  const icon = useCallback(
    (name: string, size = 13) => api.renderIcon?.(name, size) ?? null,
    [api],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await api.rpc<WebhookStatus>('getWebhook');
      setStatus(next);
    } catch (e) {
      setError(errText(e));
    }
  }, [api]);

  /** 取一份 pending 预览（宿主没起来时返回 ok=false，页面照常显示原因）。 */
  const refreshPreview = useCallback(async () => {
    try {
      const next = await api.rpc<PendingPreview>('preview');
      setPreview(next);
    } catch (e) {
      setPreview({
        ok: false,
        error: errText(e),
        baseUrl: '',
        fetchedAt: 0,
        total: 0,
        claimedTotal: 0,
        groups: [],
        claimed: [],
        prompt: '',
      });
    }
  }, [api]);

  /** 取插件自带的提示词列表（读不到时 server 回原因，不抛）。 */
  const refreshPrompts = useCallback(async () => {
    try {
      const next = await api.rpc<PromptList>('listPrompts');
      setPrompts(next);
    } catch (e) {
      setPrompts({ ok: false, error: errText(e), prompts: [] });
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    void refreshPreview();
    void refreshPrompts();
  }, [refresh, refreshPreview, refreshPrompts]);

  const save = async () => {
    const value = url.trim();
    if (!value) {
      setError('先粘贴 Orca 自动化卡片上的 Copy URL');
      return;
    }
    setBusy(true);
    setError('');
    setNote('');
    try {
      const next = await api.rpc<WebhookStatus>('setWebhook', { url: value });
      setStatus(next);
      setUrl('');
      setNote('已保存 webhook URL');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const next = await api.rpc<WebhookStatus>('clearWebhook');
      setStatus(next);
      setUrl('');
      setNote('已清除 webhook URL');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** 发送一次领取请求（就是工具区那颗「领取任务」按钮做的事）。 */
  const send = async () => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const res = await api.rpc<ClaimResult>('claim');
      setNote(res?.message || '已触发');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
      await refresh();
      await refreshPreview();
    }
  };

  /** 重新取一次 pending 预览（宿主队列随时在变）。 */
  const reloadPreview = async () => {
    setError('');
    await refreshPreview();
  };

  /**
   * 复制一条提示词到剪贴板。
   *
   * 成功：只给 note + toast，正文不出现在页面上。
   * 失败：才把那条的正文展开成只读 textarea 并全选，让用户手动 Ctrl+C
   * （Clipboard API 在非安全上下文下会失败）。
   */
  const copyPrompt = async (item: PromptItem) => {
    setError('');
    setNote('');
    setFailedPrompt('');
    if (!item.text) {
      setError(`「${item.title}」没有正文可复制${item.error ? `：${item.error}` : ''}`);
      return;
    }
    const ok = await writeClipboard(item.text);
    if (ok) {
      setNote(`已复制：${item.title}`);
      api.toast?.(`已复制：${item.title}`);
      return;
    }
    // 先切状态把 textarea 渲染出来，全选交给下面的 effect（此时 ref 还没挂上）。
    setFailedPrompt(item.id);
    setFailTick((n) => n + 1);
    setError(`复制失败：已展开「${item.title}」正文，请手动 Ctrl+C`);
    api.toast?.(`复制失败：${item.title}——已展开正文，请手动复制`);
  };

  /** 复制失败展开的正文框（只在失败时存在）。 */
  const promptBox = useRef<HTMLTextAreaElement | null>(null);

  // 展开后立刻全选，用户直接 Ctrl+C 就行。failTick 让连续失败也能再全选一次。
  useEffect(() => {
    if (!failedPrompt) return;
    const box = promptBox.current;
    if (!box) return;
    box.focus();
    box.select();
    box.setSelectionRange(0, box.value.length);
  }, [failedPrompt, failTick]);

  const last = status?.lastTrigger ?? null;
  // 老服务端（插件 server 还没重启）只回 lastTrigger；这时至少把最近一次显示出来。
  const triggers = status?.triggers ?? (last ? [last] : []);

  return (
    <div className="kvade-page">
      <div className="kvade-head">
        <div className="title-block">
          <h2>
            <span className="plug-h2-ico">{icon('task', 18)}</span>ADE 领取
          </h2>
          <p className="kvade-sub">
            在 nx-kv 工具区的「更多」菜单里点「领取任务」，插件会先取一份 localtask pending，
            把「要领取哪些目录」和给 bot 的提示词逐字塞进 webhook 消息，再唤醒 Orca 里的 bot。
          </p>
        </div>
      </div>

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>提示词</b>
          <span className="kvade-muted">复制给另一台 Orca 主机上的 bot，它照着就能装好整套</span>
          <button
            type="button"
            className="kvade-btn kvade-btn-mini"
            onClick={() => void refreshPrompts()}
            disabled={busy}
            title="重新读一遍插件包里的提示词文件"
          >
            {icon('refresh', 12)}
            <span>刷新</span>
          </button>
        </div>

        {prompts && !prompts.ok && prompts.error ? (
          <div className="kvade-error">{prompts.error}</div>
        ) : null}

        {prompts?.prompts.length ? (
          prompts.prompts.map((item) => (
            <div key={item.id} className="kvade-prompt-item">
              <div className="kvade-row kvade-prompt-line">
                <span className="kvade-prompt-title">{item.title}</span>
                <span className="kvade-muted">{item.file}</span>
                <button
                  type="button"
                  className="kvade-btn kvade-btn-mini"
                  onClick={() => void copyPrompt(item)}
                  disabled={busy || !item.text}
                  title={item.text ? '复制这段提示词到剪贴板' : item.error || '没有正文'}
                >
                  {icon('copy', 12)}
                  <span>复制</span>
                </button>
              </div>
              {item.error ? <div className="kvade-error">{item.error}</div> : null}
              {/* 兜底：只有复制失败才把正文展开出来，平时一个字符都不占 */}
              {!item.error && failedPrompt === item.id ? (
                <>
                  <div className="kvade-muted">已展开，可手动 Ctrl+C</div>
                  <textarea
                    className="kvade-prompt kvade-textarea"
                    readOnly
                    spellCheck={false}
                    value={item.text}
                    aria-label={item.title}
                    ref={promptBox}
                  />
                </>
              ) : null}
            </div>
          ))
        ) : (
          <div className="kvade-muted">
            {prompts ? '插件包里没有可用的提示词文件。' : '正在读提示词…'}
          </div>
        )}
      </section>

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>Orca webhook</b>
          <span className="kvade-muted">{status?.configured ? '已存在' : '未配置'}</span>
        </div>

        <div className="kvade-row">
          {/* 普通文本框：password 形态会被浏览器自动填充且清不掉 */}
          <input
            className="kvade-input"
            type="text"
            value={url}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            data-lpignore="true"
            data-1p-ignore="true"
            placeholder="粘贴 Orca 自动化卡片的 Copy URL"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
          />
        </div>

        <div className="kvade-row">
          <button type="button" className="kvade-btn" onClick={() => void save()} disabled={busy}>
            {icon('check', 13)}
            <span>保存</span>
          </button>
          <button
            type="button"
            className="kvade-btn"
            onClick={() => void send()}
            disabled={busy || !status?.configured}
            title={status?.configured ? '按当前 URL 发送一次领取请求' : '先保存 webhook URL'}
          >
            {icon('send', 13)}
            <span>{busy ? '发送中…' : '发送'}</span>
          </button>
          <button
            type="button"
            className="kvade-btn"
            onClick={() => void clear()}
            disabled={busy || !status?.configured}
          >
            {icon('trash', 13)}
            <span>清除</span>
          </button>
        </div>

        <dl className="kvade-meta">
          <dt>当前 URL</dt>
          <dd>{status?.configured ? status.masked : '—'}</dd>
          <dt>保存时间</dt>
          <dd>{status?.updatedAt ? fmtTime(status.updatedAt) : '—'}</dd>
          <dt>最近触发</dt>
          <dd>
            {last
              ? `${fmtTime(last.at)} · ${last.ok ? '成功' : '失败'} · ${last.message}`
              : '还没触发过'}
          </dd>
        </dl>
      </section>

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>要领取的目录</b>
          <span className="kvade-muted">
            {preview?.ok
              ? `${preview.groups.length} 个目录 · ${preview.groups.reduce((n, g) => n + g.ready, 0)} 条可领`
              : '取不到 localtask pending'}
          </span>
          <button
            type="button"
            className="kvade-btn kvade-btn-mini"
            onClick={() => void reloadPreview()}
            disabled={busy}
            title="重新取一次宿主队列"
          >
            {icon('refresh', 12)}
            <span>刷新</span>
          </button>
        </div>

        {preview && !preview.ok ? (
          <div className="kvade-error">取数失败：{preview.error}（宿主 nx-kv serve 起来后点「刷新」）</div>
        ) : null}

        {preview?.ok && preview.groups.length === 0 ? (
          <div className="kvade-muted">当前没有待领取任务，触发后 bot 会空手而归。</div>
        ) : null}

        {preview?.ok && preview.groups.length ? (
          <ul className="kvade-groups">
            {preview.groups.map((g) => (
              <li key={g.cwd || '__global__'} className="kvade-group">
                <div className="kvade-group-head">
                  <span className="kvade-group-name">{g.label}</span>
                  <span className="kvade-muted">{g.cwd || '全局池'}</span>
                  <span className="kvade-group-count">
                    {g.ready} 可领{g.blocked ? ` · ${g.blocked} 被挡` : ''}
                  </span>
                </div>
                <ul className="kvade-group-tasks">
                  {g.tasks.map((t) => (
                    <li key={`${g.cwd}-${t.id}`} className="kvade-group-task">
                      <span className={`kvade-dot ${t.ready ? 'ok' : 'blocked'}`} />
                      <span className="kvade-task-id">#{t.id}</span>
                      <span className="kvade-task-title">{t.title}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : null}

        {preview?.ok && preview.baseUrl ? (
          <div className="kvade-muted">取数来源：{preview.baseUrl}</div>
        ) : null}
      </section>

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>正在跑 {preview?.claimedTotal ?? 0} 条</b>
          <span className="kvade-muted">只是提醒：这些已经有人在跑了，别重复领，也不用替它们 done</span>
        </div>
        {preview?.ok && preview.claimed.length ? (
          <ul className="kvade-group-tasks">
            {preview.claimed.map((t) => (
              <li key={`claimed-${t.cwd}-${t.id}`} className="kvade-group-task">
                <span className="kvade-dot running" />
                <span className="kvade-task-id">#{t.id}</span>
                <span className="kvade-task-title">{t.title}</span>
                <span className="kvade-muted">
                  {t.claimedByName || t.claimedAt || ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="kvade-muted">没有正在跑的任务。</div>
        )}
      </section>

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>发给 ADE 的提示词</b>
          <span className="kvade-muted">触发时逐字进 webhook 消息体</span>
        </div>
        {preview?.ok && preview.prompt ? (
          <pre className="kvade-prompt">{preview.prompt}</pre>
        ) : (
          <div className="kvade-muted">取数成功后才显示。</div>
        )}
      </section>

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>触发记录</b>
          <span className="kvade-muted">{triggers.length} 条</span>
        </div>
        {triggers.length ? (
          <ul className="kvade-triggers">
            {triggers.map((item, index) => (
              <li key={item.id ?? `${item.at}-${index}`} className="kvade-trigger">
                <span className="kvade-trigger-time">{fmtTime(item.at)}</span>
                <span className={`kvade-trigger-state ${item.ok ? 'ok' : 'bad'}`}>
                  {item.ok ? '成功' : '失败'}
                </span>
                <span className="kvade-trigger-msg">{item.message}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="kvade-muted">还没触发过</div>
        )}
      </section>

      {error ? <div className="kvade-error">{error}</div> : null}
      {note ? <div className="kvade-note">{note}</div> : null}

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>怎么拿 webhook URL</b>
        </div>
        <ol className="kvade-steps">
          <li>在 Orca 里打开对应的自动化卡片，点「Copy URL」。</li>
          <li>把链接粘到上面的输入框，点「保存」。</li>
          <li>回到 nx-kv 面板，工具区「更多」菜单里点「领取任务」（或在这里点「发送」）。</li>
        </ol>
      </section>
    </div>
  );
}

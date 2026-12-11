// ADE 插件设置页：配置 Orca webhook URL + 发送 + 看触发历史。
//
// URL 是密钥：输入框用普通文本框（不用 password —— 浏览器会乱自动填充且清不掉），
// 页面上其它地方只回显末尾几位。
import { useCallback, useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { ClaimResult, WebhookStatus } from './types.js';
import { errText, fmtTime } from './utils.js';

export default function SettingsPage({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<WebhookStatus | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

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

  useEffect(() => {
    void refresh();
  }, [refresh]);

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
    }
  };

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
            在 nx-kv 工具区的「更多」菜单里点「领取任务」，插件会打一下 Orca 的 webhook，
            由 Orca 里的 bot 扫描队列并派 worker 去领任务。
          </p>
        </div>
      </div>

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

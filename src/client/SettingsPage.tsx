// ADE 插件设置页：配置 Orca webhook URL + 测试触发 + 看最近一次结果。
//
// URL 是密钥：输入框默认 password 形态，页面上只回显末尾几位。
import { useCallback, useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { ClaimResult, WebhookStatus } from './types.js';
import { errText, fmtTime } from './utils.js';

export default function SettingsPage({ api }: { api: PluginClientApi }) {
  const [status, setStatus] = useState<WebhookStatus | null>(null);
  const [url, setUrl] = useState('');
  const [reveal, setReveal] = useState(false);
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
      setReveal(false);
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
      setReveal(false);
      setNote('已清除 webhook URL');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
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
          <span className="kvade-muted">
            {status?.configured ? '已配置' : '未配置'}
          </span>
        </div>

        <div className="kvade-row">
          <input
            className="kvade-input"
            type={reveal ? 'text' : 'password'}
            value={url}
            spellCheck={false}
            autoComplete="off"
            placeholder="粘贴 Orca 自动化卡片的 Copy URL"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
          />
          <button
            type="button"
            className="kvade-btn"
            title={reveal ? '隐藏 URL' : '显示 URL'}
            aria-pressed={reveal}
            onClick={() => setReveal((v) => !v)}
          >
            {icon(reveal ? 'x' : 'eye', 13)}
            <span>{reveal ? '隐藏' : '显示'}</span>
          </button>
        </div>

        <div className="kvade-row">
          <button type="button" className="kvade-btn" onClick={() => void save()} disabled={busy}>
            {icon('check', 13)}
            <span>保存</span>
          </button>
          <button
            type="button"
            className="kvade-btn"
            onClick={() => void test()}
            disabled={busy || !status?.configured}
            title={status?.configured ? '按当前 URL 触发一次' : '先保存 webhook URL'}
          >
            {icon('send', 13)}
            <span>{busy ? '触发中…' : '测试触发'}</span>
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

      {error ? <div className="kvade-error">{error}</div> : null}
      {note ? <div className="kvade-note">{note}</div> : null}

      <section className="kvade-card">
        <div className="kvade-card-head">
          <b>怎么拿 webhook URL</b>
        </div>
        <ol className="kvade-steps">
          <li>在 Orca 里打开对应的自动化卡片，点「Copy URL」。</li>
          <li>把链接粘到上面的输入框，点「保存」。</li>
          <li>回到 nx-kv 面板，工具区「更多」菜单里点「领取任务」。</li>
        </ol>
      </section>
    </div>
  );
}

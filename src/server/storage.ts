// 插件自有存储：webhook URL 与最近一次触发结果。
//
// 落在宿主的 PluginDb（ctx.storage）里，单独一张 kvade_settings 表；
// 前缀 kvade_ 是为了不和别的插件 / 宿主自己的表撞名。
import type { PluginDb } from 'nx-kv/plugin-sdk';
import type { TriggerRecord, WebhookStatus } from './types.js';

const TABLE = 'kvade_settings';
const KEY_WEBHOOK = 'webhook';
const KEY_TRIGGER = 'last_trigger';

/** 建插件自有表（首次激活时由宿主调用）。 */
export function migrateStorage(db: PluginDb, _fromVersion: number): number {
  db.exec(
    'CREATE TABLE IF NOT EXISTS ' +
      TABLE +
      ' (' +
      'key TEXT PRIMARY KEY, ' +
      'value TEXT NOT NULL, ' +
      'updated_at INTEGER NOT NULL' +
      ')',
  );
  return 1;
}

function readRaw(db: PluginDb, key: string): string {
  try {
    const rows = db.all('SELECT value FROM ' + TABLE + ' WHERE key = ?', [key]);
    const first = rows && rows[0];
    return first ? String(first.value ?? '') : '';
  } catch {
    // 表还没建（插件未激活）时按「没配」处理，不打断宿主。
    return '';
  }
}

function writeRaw(db: PluginDb, key: string, value: string): void {
  db.run(
    'INSERT INTO ' +
      TABLE +
      '(key, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    [key, value, Date.now()],
  );
}

function removeRaw(db: PluginDb, key: string): void {
  db.run('DELETE FROM ' + TABLE + ' WHERE key = ?', [key]);
}

/** 已保存的 webhook（url 为空 = 没配）。 */
export function readWebhook(db: PluginDb): { url: string; updatedAt: number } {
  const raw = readRaw(db, KEY_WEBHOOK);
  if (!raw) return { url: '', updatedAt: 0 };
  try {
    const row = JSON.parse(raw) as { url?: unknown; updatedAt?: unknown };
    return { url: String(row.url ?? ''), updatedAt: Number(row.updatedAt) || 0 };
  } catch {
    return { url: '', updatedAt: 0 };
  }
}

/** 存 webhook（只存，不校验——校验在 claim 侧做）。 */
export function writeWebhook(db: PluginDb, url: string): void {
  writeRaw(db, KEY_WEBHOOK, JSON.stringify({ url, updatedAt: Date.now() }));
}

/** 清掉 webhook。 */
export function clearWebhook(db: PluginDb): void {
  removeRaw(db, KEY_WEBHOOK);
}

/** 最近一次触发结果。 */
export function readTrigger(db: PluginDb): TriggerRecord | null {
  const raw = readRaw(db, KEY_TRIGGER);
  if (!raw) return null;
  try {
    const row = JSON.parse(raw) as { at?: unknown; ok?: unknown; message?: unknown };
    return {
      at: Number(row.at) || 0,
      ok: !!row.ok,
      message: String(row.message ?? ''),
    };
  } catch {
    return null;
  }
}

/** 记一次触发结果（成功失败都记，设置页要显示）。 */
export function writeTrigger(db: PluginDb, record: TriggerRecord): void {
  writeRaw(db, KEY_TRIGGER, JSON.stringify(record));
}

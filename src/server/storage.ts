// 插件自有存储：webhook URL 与每次触发的历史。
//
// 落在宿主的 PluginDb（ctx.storage）里：kvade_settings 存 webhook URL，
// kvade_triggers 存触发流水（一条一行，只留最近若干条）。
// 前缀 kvade_ 是为了不和别的插件 / 宿主自己的表撞名。
import type { PluginDb } from 'nx-kv/plugin-sdk';
import type { TriggerRecord, WebhookStatus } from './types.js';

const TABLE = 'kvade_settings';
const TRIGGERS_TABLE = 'kvade_triggers';
const KEY_WEBHOOK = 'webhook';
/** v1 用的键：最近一次触发。v2 起改为 kvade_triggers 流水表。 */
const KEY_TRIGGER = 'last_trigger';

/** 触发历史最多留多少条（设置页要列出来，但别无限长）。 */
export const TRIGGER_HISTORY_MAX = 50;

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
  db.exec(
    'CREATE TABLE IF NOT EXISTS ' +
      TRIGGERS_TABLE +
      ' (' +
      'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
      'at INTEGER NOT NULL, ' +
      'ok INTEGER NOT NULL, ' +
      'message TEXT NOT NULL' +
      ')',
  );
  migrateLegacyTrigger(db);
  return 2;
}

/**
 * v1 把最近一次触发存在 kvade_settings 的 last_trigger 键里，
 * v2 改成 kvade_triggers 流水表——把那条搬过去，别让老用户丢历史。
 *
 * 每次迁移都跑一遍（不看 fromVersion）：搬完就把旧键删了，
 * 所以是幂等的；已经搬过的库再跑一遍什么也不会发生。
 */
function migrateLegacyTrigger(db: PluginDb): void {
  const raw = readRaw(db, KEY_TRIGGER);
  if (!raw) return;
  try {
    const row = JSON.parse(raw) as { at?: unknown; ok?: unknown; message?: unknown };
    db.run(
      'INSERT INTO ' + TRIGGERS_TABLE + '(at, ok, message) VALUES (?, ?, ?)',
      [Number(row.at) || 0, row.ok ? 1 : 0, String(row.message ?? '')],
    );
    removeRaw(db, KEY_TRIGGER);
  } catch {
    // 老数据格式不对就留着，不打断迁移。
  }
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

/** 触发历史（新→旧）。 */
export function readTriggers(db: PluginDb, limit = TRIGGER_HISTORY_MAX): TriggerRecord[] {
  try {
    const rows = db.all(
      'SELECT id, at, ok, message FROM ' +
        TRIGGERS_TABLE +
        ' ORDER BY at DESC, id DESC LIMIT ' +
        Math.max(1, Number(limit) || TRIGGER_HISTORY_MAX),
    );
    return (rows || []).map((row: Record<string, unknown>) => ({
      id: Number(row.id) || 0,
      at: Number(row.at) || 0,
      ok: Number(row.ok) === 1,
      message: String(row.message ?? ''),
    }));
  } catch {
    return [];
  }
}

/** 记一次触发结果（成功失败都记，设置页要列出来）。 */
export function writeTrigger(db: PluginDb, record: TriggerRecord): void {
  db.run(
    'INSERT INTO ' + TRIGGERS_TABLE + '(at, ok, message) VALUES (?, ?, ?)',
    [record.at, record.ok ? 1 : 0, record.message],
  );
  // 只留最近若干条，别把库撑大。
  db.run(
    'DELETE FROM ' +
      TRIGGERS_TABLE +
      ' WHERE id NOT IN (SELECT id FROM ' +
      TRIGGERS_TABLE +
      ' ORDER BY at DESC, id DESC LIMIT ' +
      TRIGGER_HISTORY_MAX +
      ')',
  );
}

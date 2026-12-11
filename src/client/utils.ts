// 客户端小工具：错误文案、时间格式化。

export function errText(e: unknown): string {
  return String((e as Error)?.message || e || '未知错误');
}

/** 本地时间（毫秒时间戳 → 可读文本）。 */
export function fmtTime(at: number): string {
  const ms = Number(at) || 0;
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

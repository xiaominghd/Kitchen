/**
 * 所有全量状态与 SSE 事件都带服务端时间。页面用这个时间戳拒绝乱序到达的旧响应：
 * 例如页面后台同步先发出 GET，却被一条更晚的 SSE 事件超过，GET 再返回时不能回退新状态。
 */
export function serverTimeMs(value: unknown): number {
  if (typeof value !== 'string' || !value) return Number.NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function isStaleServerTime(latest: number, candidate: number): boolean {
  return Number.isFinite(candidate) && candidate < latest;
}

export function payloadServerTime(payload: unknown): number {
  if (typeof payload !== 'object' || payload === null) return Number.NaN;
  return serverTimeMs((payload as { serverTime?: unknown }).serverTime);
}

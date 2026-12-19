/**
 * LRU + TTL 缓存（数学模型 §10）。
 * 职责：会话/trace/查询缓存；容量与 TTL 双约束。
 * 边界：纯内存；时间由调用方传入（默认 Date.now，可注入）。
 * 失败模式：过期项返回 undefined 并删除；不抛错。
 * 质量属性：PERF-03、REL-05。
 */
export class LruCache<K, V> {
  private map = new Map<K, { value: V; expiresAt: number }>();

  constructor(
    readonly max: number,
    readonly ttlMs = 300_000,
  ) {
    this.max = Math.max(1, max);
  }

  get(key: K, nowMs = Date.now()): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= nowMs) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    entry.expiresAt = nowMs + this.ttlMs;
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, nowMs = Date.now()): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: nowMs + this.ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  delete(key: K): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  size(nowMs = Date.now()): number {
    for (const [key, entry] of this.map) {
      if (entry.expiresAt <= nowMs) this.map.delete(key);
    }
    return this.map.size;
  }
}

// Ten-second head estimates and a bounded guest-side cache. Heads are only a
// transfer optimisation: the full file is still required before decoding.

export const HEAD_BYTES_MIN = 64 * 1024;
export const HEAD_BYTES_MAX = 512 * 1024;
export const HEAD_SECONDS = 10;
const FALLBACK_BYTES_PER_SEC = 128_000 / 8;

/** Approximate bytes in the first ten seconds; container/VBR make this inexact. */
export function estimateHeadBytes({ size, duration } = {}) {
  if (!Number.isSafeInteger(size) || size <= 0) return 0;
  const seconds = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const estimate = seconds ? size * HEAD_SECONDS / duration : HEAD_SECONDS * FALLBACK_BYTES_PER_SEC;
  return Math.min(Math.max(Math.round(estimate), Math.min(HEAD_BYTES_MIN, size)), HEAD_BYTES_MAX, size);
}

/** LRU cache keyed by epoch and track id. Never decodes or plays a head. */
export class HeadCache {
  constructor({ maxBytes = 24 * 1024 * 1024, maxEntries = 100 } = {}) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.entries = new Map();
    this.bytes = 0;
  }
  _key(epoch, trackId) { return `${epoch}:${trackId}`; }
  set(epoch, trackId, value) {
    if (epoch == null || typeof trackId !== 'string' || !value?.bytes) return false;
    const length = value.bytes.byteLength;
    if (!Number.isSafeInteger(length) || length <= 0) return false;
    const key = this._key(epoch, trackId);
    this.delete(epoch, trackId);
    this.entries.set(key, { ...value, epoch, trackId, length });
    this.bytes += length;
    while ((this.bytes > this.maxBytes || this.entries.size > this.maxEntries) && this.entries.size) {
      this.entries.delete(this.entries.keys().next().value);
      this.bytes = [...this.entries.values()].reduce((sum, item) => sum + item.length, 0);
    }
    return true;
  }
  get(epoch, trackId) {
    const key = this._key(epoch, trackId);
    const value = this.entries.get(key);
    if (!value) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }
  has(epoch, trackId) { return this.entries.has(this._key(epoch, trackId)); }
  delete(epoch, trackId) {
    const key = this._key(epoch, trackId);
    const value = this.entries.get(key);
    if (!value) return false;
    this.entries.delete(key);
    this.bytes -= value.length;
    return true;
  }
  clear() { this.entries.clear(); this.bytes = 0; }
}

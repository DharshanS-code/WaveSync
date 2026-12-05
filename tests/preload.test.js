import test from 'node:test';
import assert from 'node:assert/strict';
import { HeadCache, estimateHeadBytes, HEAD_BYTES_MAX } from '../src/preload.js';

test('head estimate is bounded by duration, file size, and the hard cap', () => {
  assert.equal(estimateHeadBytes({ size: 0, duration: 100 }), 0);
  assert.equal(estimateHeadBytes({ size: 10 * 1024, duration: 300 }), 10 * 1024);
  assert.equal(estimateHeadBytes({ size: 4 * 1024 * 1024, duration: 200 }), Math.round(4 * 1024 * 1024 * 10 / 200));
  assert.equal(estimateHeadBytes({ size: 1024 * 1024, duration: 1000 }), 64 * 1024);
  assert.equal(estimateHeadBytes({ size: 32 * 1024 * 1024, duration: 1 }), HEAD_BYTES_MAX);
  assert.equal(estimateHeadBytes({ size: 8 * 1024 * 1024, duration: 0 }), 160_000);
});

test('head cache is LRU bounded and keyed by epoch and track', () => {
  const cache = new HeadCache({ maxBytes: 25, maxEntries: 10 });
  const value = (size) => ({ bytes: new ArrayBuffer(size), size: 1000, duration: 10, mime: 'audio/mpeg' });
  cache.set('e1', 'a', value(10));
  cache.set('e1', 'b', value(10));
  assert.ok(cache.get('e1', 'a'));
  cache.set('e1', 'c', value(10));
  assert.equal(cache.bytes, 20);
  assert.equal(cache.has('e1', 'b'), false);
  assert.equal(cache.has('e1', 'a'), true);
  assert.equal(cache.has('e1', 'c'), true);
  cache.set('e1', 'a', value(5));
  assert.equal(cache.bytes, 15);
  assert.equal(cache.delete('e1', 'a'), true);
  assert.equal(cache.bytes, 10);
  cache.set('e2', 'c', value(5));
  assert.equal(cache.has('e1', 'c'), true);
  assert.equal(cache.has('e2', 'c'), true);
  cache.clear();
  assert.equal(cache.bytes, 0);
  assert.equal(cache.has('e2', 'c'), false);
});

test('head cache rejects empty or malformed entries', () => {
  const cache = new HeadCache();
  assert.equal(cache.set('e1', 'a', { bytes: new ArrayBuffer(0) }), false);
  assert.equal(cache.set(null, 'a', { bytes: new ArrayBuffer(1) }), false);
  assert.equal(cache.set('e1', 5, { bytes: new ArrayBuffer(1) }), false);
  assert.equal(cache.bytes, 0);
});

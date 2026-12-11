import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyPoolManager, KeyStatus, classifyApiError } from '../src/key-pool.js';

test('KeyPoolManager round-robin distributes across healthy keys', () => {
  const pool = new KeyPoolManager([
    { label: 'P1', key: 'AIzaSyTestKey1111' },
    { label: 'P2', key: 'AIzaSyTestKey2222' },
    { label: 'P3', key: 'AIzaSyTestKey3333' },
  ]);

  assert.equal(pool.size, 3);
  assert.equal(pool.acquireKey('m1').label, 'P1');
  assert.equal(pool.acquireKey('m1').label, 'P2');
  assert.equal(pool.acquireKey('m1').label, 'P3');
  assert.equal(pool.acquireKey('m1').label, 'P1');
});

test('KeyPoolManager skips cooldown key and recovers after cooldown expires', () => {
  let now = 10_000;
  const pool = new KeyPoolManager(
    [
      { label: 'P1', key: 'AIzaSyTestKey1111' },
      { label: 'P2', key: 'AIzaSyTestKey2222' },
    ],
    { cooldownSeconds: 60, nowFn: () => now }
  );

  const k1 = pool.acquireKey('primary');
  assert.equal(k1.label, 'P1');

  // Simulate 429 on P1
  const kind = pool.reportError(k1.index, 'primary', { status: 429, message: 'RESOURCE_EXHAUSTED' });
  assert.equal(kind, 'RATE_LIMIT');
  assert.equal(pool.getKeyStatus(k1.index, 'primary'), KeyStatus.COOLDOWN);

  // Next acquisition must return P2
  const k2 = pool.acquireKey('primary');
  assert.equal(k2.label, 'P2');
  const k3 = pool.acquireKey('primary');
  assert.equal(k3.label, 'P2');

  // Advance clock past 60s cooldown
  now += 61_000;
  assert.equal(pool.getKeyStatus(k1.index, 'primary'), KeyStatus.READY);
  const recovered = pool.acquireKey('primary');
  assert.equal(recovered.label, 'P1');
});

test('KeyPoolManager cascades to fallbackModel when all keys are in cooldown on primaryModel', () => {
  const pool = new KeyPoolManager(
    [
      { label: 'P1', key: 'AIzaSyTestKey1111' },
      { label: 'P2', key: 'AIzaSyTestKey2222' },
    ],
    { cooldownSeconds: 60 }
  );

  pool.markCooldown(0, 'gemini-3-flash-live', '429');
  pool.markCooldown(1, 'gemini-3-flash-live', '429');

  const selection = pool.acquireWithCascade(
    'gemini-3-flash-live',
    'gemini-2.5-flash-native-audio-dialog'
  );
  assert.ok(selection);
  assert.equal(selection.model, 'gemini-2.5-flash-native-audio-dialog');
  assert.equal(selection.isFallbackModel, true);
});

test('KeyPoolManager marks invalid API keys permanently and masks keys in snapshot', () => {
  const pool = new KeyPoolManager([
    { label: 'Bad', key: 'AIzaSyBadKeyABCD' },
    { label: 'Good', key: 'AIzaSyGoodKey9876' },
  ]);

  const kind = pool.reportError(0, 'primary', { status: 401, message: 'API key not valid' });
  assert.equal(kind, 'INVALID_KEY');
  assert.equal(pool.getKeyStatus(0, 'primary'), KeyStatus.INVALID);

  const snapshot = pool.getStatusSnapshot('primary');
  assert.equal(snapshot[0].masked, '...ABCD');
  assert.equal(snapshot[0].status, KeyStatus.INVALID);
  assert.equal(snapshot[1].masked, '...9876');
  assert.equal(snapshot[1].status, KeyStatus.READY);
});

test('classifyApiError identifies 429, 503, and 401/403 correctly', () => {
  assert.equal(classifyApiError({ status: 429 }), 'RATE_LIMIT');
  assert.equal(classifyApiError({ status: 503 }), 'TRANSIENT');
  assert.equal(classifyApiError({ message: 'API_KEY_INVALID' }), 'INVALID_KEY');
});

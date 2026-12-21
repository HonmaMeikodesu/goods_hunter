import assert from 'node:assert/strict';
import test from 'node:test';
import { phoneSearchReceipt } from '../phone-search-receipt.ts';
import { createSessionStorage } from '../session-storage.ts';

const time = new Date('2025-03-21T12:34:56Z');

async function receiptFrom(body, headers = {}) {
  const response = Response.json(body, { headers });
  return phoneSearchReceipt('Xianyu', 30, await response.json(), response.headers, time);
}

function memoryStorage() {
  const values = new Map();
  return {
    async getItemAsync(key) { return values.get(key) ?? null; },
    async setItemAsync(key, value) { values.set(key, value); },
    async deleteItemAsync(key) { values.delete(key); },
  };
}

test('phone sync keeps skipped cards separate from task filters and deduplication', async () => {
  const receipt = await receiptFrom({ data: { skipped: 2, found: 19 } });
  assert.equal(receipt.skipped, 2);
  assert.equal(receipt.extracted, 30);
  assert.equal(receipt.found, 19);
  assert.equal((await receiptFrom({ data: { skipped: -1 } })).skipped, undefined);
});

test('phone sync preserves the server count separately from the extracted count', async () => {
  assert.deepEqual(await receiptFrom({ code: '200', data: { found: 19 } }, { 'X-Request-ID': 'sync-86' }), {
    site: 'Xianyu', extracted: 30, found: 19, receivedAt: time.toISOString(), requestId: 'sync-86',
  });
  assert.equal((await receiptFrom({ code: '200', data: { found: 0, requestId: 'sync-0' } })).found, 0);
  assert.equal((await receiptFrom({ code: '200', data: { found: 0, requestId: 'sync-0' } })).requestId, 'sync-0');
});

test('missing or invalid found remains unknown even when the server confirms sync', async () => {
  for (const data of [undefined, null, {}, { found: '30' }, { found: -1 }, { found: 1.5 }]) {
    const receipt = await receiptFrom({ code: '200', data });
    assert.equal(receipt.extracted, 30);
    assert.equal(receipt.found, null);
    assert.equal(receipt.requestId, undefined);
  }
});

test('the latest receipt can be read after reopening the saved session', async () => {
  const storage = memoryStorage();
  const session = { server: 'https://hunter.example.test', token: 'fixture-session' };
  const previous = await receiptFrom({ code: '200', data: { found: 19 } });
  const newest = await receiptFrom({ code: '200' });
  const writer = createSessionStorage(storage);
  await writer.save(session);
  await writer.savePhoneSearchReceipt(session, previous);
  await writer.savePhoneSearchReceipt(session, newest);
  assert.deepEqual(await createSessionStorage(storage).read(), { ...session, phoneSearchReceipt: newest });
});

test('a late response cannot restore an exited session or alter another login', async () => {
  const store = createSessionStorage(memoryStorage());
  const original = { server: 'https://hunter.example.test', token: 'original-session' };
  const next = { server: original.server, token: 'other-session' };
  const otherServer = { server: 'https://another.example.test', token: original.token };
  const receipt = await receiptFrom({ code: '200', data: { found: 0 } });
  await store.save(original);
  await Promise.all([store.savePhoneSearchReceipt(original, receipt), store.save(null)]);
  await store.savePhoneSearchReceipt(original, receipt);
  assert.equal(await store.read(), null);
  await Promise.all([store.save(next), store.savePhoneSearchReceipt(original, receipt)]);
  assert.deepEqual(await store.read(), next);
  await Promise.all([store.save(otherServer), store.savePhoneSearchReceipt(original, receipt)]);
  assert.deepEqual(await store.read(), otherServer);
});

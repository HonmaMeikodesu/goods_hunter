import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyPublishedApk } from '../scripts/verify-published-apk.mjs';

async function fixture(t, { metadata = {}, grant = {}, body = 'test APK fixture', session = 'fixture-session',
  originSuffix = '', downloadResponse = () => new Response(body) } = {}) {
  const origin = 'https://goods.example.test';
  const prefix = `${origin}/api/mobile/updates`;
  const apk = Buffer.from('test APK fixture');
  const sha256 = createHash('sha256').update(apk).digest('hex');
  const release = { version: '0.3.1', versionCode: 31, runtimeVersion: 'a'.repeat(40), bytes: apk.length, sha256, notes: '' };
  const downloadGrantUrl = `${prefix}/apk/${sha256}`;
  const downloadUrl = `${prefix}/apks/${sha256}?signature=fixture`;
  const directory = await mkdtemp(join(tmpdir(), 'published-apk-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'latest.json'), JSON.stringify(release));

  const calls = [];
  const request = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === `${prefix}/latest`) {
      assert.equal(options.headers, undefined);
      return Response.json({ ...release, downloadGrantUrl, ...metadata });
    }
    if (url === downloadGrantUrl) {
      assert.equal(options.headers.Authorization, 'Bearer fixture-session');
      return Response.json({ downloadUrl, expiresAt: Date.now() + 60_000, sha256, bytes: apk.length, ...grant });
    }
    assert.equal(url, downloadUrl);
    assert.equal(options.headers, undefined);
    return downloadResponse(url);
  };
  return { release, calls, verify: () => verifyPublishedApk({ directory, origin: origin + originSuffix, session, request }) };
}

test('verifies the published APK through the same authenticated grant as the app', async t => {
  const { release, verify, calls } = await fixture(t, { originSuffix: '/' });
  const { version, versionCode, bytes, sha256 } = release;
  assert.deepEqual(await verify(), { version, versionCode, bytes, sha256 });
  assert.equal(calls.length, 3);
});

test('rejects a different published release before requesting a download grant', async t => {
  for (const [field, value] of Object.entries({
    version: '0.3.2', versionCode: 32, runtimeVersion: 'b'.repeat(40), bytes: 1, sha256: 'c'.repeat(64),
  })) {
    const { verify, calls } = await fixture(t, { metadata: { [field]: value } });
    await assert.rejects(verify, new RegExp(`${field} differs`));
    assert.equal(calls.length, 1);
  }
});

test('rejects absent authorization and never follows a grant to another origin', async t => {
  const missing = await fixture(t, { session: '' });
  await assert.rejects(missing.verify, /authorized mobile session/);
  assert.deepEqual(missing.calls, []);
  const foreign = await fixture(t, { grant: { downloadUrl: 'https://other.example.test/apk' } });
  await assert.rejects(foreign.verify, /authorize/);
  assert.equal(foreign.calls.length, 2);
});

test('rejects a truncated, oversized or same-length corrupted APK', async t => {
  for (const [body, error] of [
    ['test APK', /length differs/],
    ['test APK fixture!', /length differs/],
    ['Test APK fixture', /SHA-256 differs/],
  ]) {
    const { verify } = await fixture(t, { body });
    await assert.rejects(verify, error);
  }
});

test('cancels error responses and hides the signed URL when the download fails', async t => {
  let cancelled = false;
  const httpError = await fixture(t, {
    downloadResponse: () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 503 }),
  });
  await assert.rejects(httpError.verify, /returned HTTP 503/);
  assert.equal(cancelled, true);

  const failedRequest = await fixture(t, { downloadResponse(url) { throw new Error(`Transport failed: ${url}`); } });
  await assert.rejects(failedRequest.verify, { message: 'Could not reach the published APK download' });
  const failedStream = await fixture(t, {
    downloadResponse: url => new Response(new ReadableStream({ start(stream) { stream.error(new Error(url)); } })),
  });
  await assert.rejects(failedStream.verify, { message: 'Could not read the published APK download' });
});

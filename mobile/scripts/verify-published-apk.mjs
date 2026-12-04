import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { authorizeApk } from '../apk-download.ts';
import { canDownloadApk, parseApkRelease } from '../software-update-core.ts';

export async function verifyPublishedApk({ directory, origin, session, request = fetch }) {
  const service = origin.replace(/\/+$/, '');
  const url = URL.parse(service);
  if (url?.protocol !== 'https:' || url.origin !== service) {
    throw new Error('Set GOODS_HUNTER_MOBILE_ORIGIN to the canonical HTTPS service origin');
  }
  if (!session || session.length > 4096 || /\s/.test(session)) {
    throw new Error('Set GOODS_HUNTER_MOBILE_SESSION to a valid authorized mobile session');
  }

  const expected = await readFile(join(directory, 'latest.json'), 'utf8').then(JSON.parse)
    .catch(() => { throw new Error('Could not read release metadata from latest.json'); });
  if (!expected || typeof expected.runtimeVersion !== 'string' || !/^[a-f0-9]{40,64}$/.test(expected.runtimeVersion)) {
    throw new Error('Invalid local release fingerprint');
  }

  const endpoint = `${service}/api/mobile/updates/latest`;
  const metadata = await request(endpoint, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
    .catch(() => { throw new Error('Could not reach published APK metadata'); });
  if (metadata.status !== 200) {
    void metadata.body?.cancel().catch(() => undefined);
    throw new Error(`Published APK metadata returned HTTP ${metadata.status}`);
  }
  const published = await metadata.json().catch(() => { throw new Error('Published APK metadata is not valid JSON'); });
  const release = parseApkRelease(published);
  if (!canDownloadApk(release) || !release.privateDownload) throw new Error('Published APK has no authenticated download');
  for (const field of ['version', 'versionCode', 'runtimeVersion', 'bytes', 'sha256']) {
    if (published[field] !== expected[field]) throw new Error(`Published APK ${field} differs from latest.json`);
  }

  const download = await authorizeApk(release, service, session, AbortSignal.timeout(30_000), request)
    .catch(() => { throw new Error('Could not authorize the published APK download'); });
  const file = await request(download.downloadUrl, { redirect: 'error', signal: AbortSignal.timeout(10 * 60_000) })
    .catch(() => { throw new Error('Could not reach the published APK download'); });
  if (file.status !== 200) {
    void file.body?.cancel().catch(() => undefined);
    throw new Error(`Published APK download returned HTTP ${file.status}`);
  }
  if (!file.body) throw new Error('Published APK download response has no body');
  const sha256 = createHash('sha256');
  let bytes = 0;
  try {
    for await (const chunk of file.body) {
      bytes += chunk.byteLength;
      if (bytes > release.bytes) break;
      sha256.update(chunk);
    }
  } catch {
    throw new Error('Could not read the published APK download');
  }
  if (bytes !== release.bytes) throw new Error('Published APK length differs from latest.json');
  if (sha256.digest('hex') !== release.sha256) throw new Error('Published APK SHA-256 differs from latest.json');
  return { version: release.version, versionCode: release.versionCode, bytes, sha256: release.sha256 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [directory, ...extra] = process.argv.slice(2);
    if (!directory || extra.length) throw new Error('Usage: node scripts/verify-published-apk.mjs <publication-dir>');
    const result = await verifyPublishedApk({
      directory,
      origin: process.env.GOODS_HUNTER_MOBILE_ORIGIN ?? '',
      session: process.env.GOODS_HUNTER_MOBILE_SESSION,
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

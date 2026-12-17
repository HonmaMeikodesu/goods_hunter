// Only install the official, hash-pinned ARM64 release at native build time.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

const version = 'v26.11.9';
const sha256 = 'edcefc25b9b3195b11e18624c8269a969d6aabc39c6298a9a5ab29de15d46f3b';
module.exports = async function installXray(main) {
  const cache = path.join(main, '../../../.gradle');
  await mkdir(cache, { recursive: true });
  const zip = process.env.GOODS_HUNTER_XRAY_ZIP || path.join(cache, 'xray-' + version + '.zip');
  if (!process.env.GOODS_HUNTER_XRAY_ZIP) {
    execFileSync('curl', ['-fsSL', '--proto', '=https', '--max-time', '120', '-o', zip,
      'https://github.com/XTLS/Xray-core/releases/download/' + version + '/Xray-android-arm64-v8a.zip']);
  }
  if (createHash('sha256').update(await readFile(zip)).digest('hex') !== sha256) throw new Error('Xray archive hash mismatch.');
  const lib = path.join(main, 'jniLibs/arm64-v8a');
  await mkdir(lib, { recursive: true });
  const extract = file => execFileSync('unzip', ['-p', zip, file], { maxBuffer: 64 << 20 });
  await writeFile(path.join(lib, 'libghxray.so'), extract('xray'), { mode: 0o755 });
  await writeFile(path.join(main, 'assets/xray-LICENSE'), extract('LICENSE'));
};

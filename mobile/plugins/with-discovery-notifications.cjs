const { withAndroidManifest, withMainApplication, withDangerousMod } = require('expo/config-plugins');
const { copyFile, mkdir } = require('node:fs/promises');
const path = require('node:path');

module.exports = config => {
  const packageName = 'com.honmameiko.goodshunter';
  if (config.android?.package !== packageName) throw new Error('Discovery notifications require the existing Android package.');
  config = withAndroidManifest(config, mod => {
    const manifest = mod.modResults.manifest;
    manifest['uses-permission'] ??= [];
    for (const name of ['POST_NOTIFICATIONS', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_SPECIAL_USE', 'RECEIVE_BOOT_COMPLETED']) {
      const permission = `android.permission.${name}`;
      if (!manifest['uses-permission'].some(item => item.$['android:name'] === permission)) {
        manifest['uses-permission'].push({ $: { 'android:name': permission } });
      }
    }
    const app = manifest.application[0];
    app.service = (app.service ?? []).filter(item => item.$['android:name'] !== '.DiscoveryNotificationService');
    app.service.push({ $: {
      'android:name': '.DiscoveryNotificationService', 'android:exported': 'false', 'android:foregroundServiceType': 'specialUse',
    }, property: [{ $: {
      'android:name': 'android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE',
      'android:value': 'User-enabled live alerts from their self-hosted marketplace watcher while the app is in the background',
    } }] });
    app.receiver = (app.receiver ?? []).filter(item => item.$['android:name'] !== '.DiscoveryNotificationBootReceiver');
    app.receiver.push({ $: { 'android:name': '.DiscoveryNotificationBootReceiver', 'android:exported': 'false' },
      'intent-filter': [{ action: ['BOOT_COMPLETED', 'MY_PACKAGE_REPLACED'].map(name => ({ $: {
        'android:name': `android.intent.action.${name}`,
      } })) }],
    });
    return mod;
  });
  config = withMainApplication(config, mod => {
    const marker = 'PackageList(this).packages.apply {';
    if (!mod.modResults.contents.includes('add(DiscoveryNotificationPackage())')) {
      if (mod.modResults.contents.split(marker).length !== 2) throw new Error('Discovery notifications: inspect the changed Android template.');
      mod.modResults.contents = mod.modResults.contents.replace(marker, `${marker}\n          add(DiscoveryNotificationPackage())`);
    }
    return mod;
  });
  return withDangerousMod(config, ['android', async mod => {
    const main = path.join(mod.modRequest.platformProjectRoot, 'app/src/main');
    const source = path.join(__dirname, 'discovery-notifications');
    const destination = path.join(main, 'java', ...packageName.split('.'));
    const drawable = path.join(main, 'res/drawable');
    await mkdir(destination, { recursive: true });
    await mkdir(drawable, { recursive: true });
    await copyFile(path.join(source, 'DiscoveryNotifications.kt'), path.join(destination, 'DiscoveryNotifications.kt'));
    await copyFile(path.join(source, 'goods_hunter_alert.xml'), path.join(drawable, 'goods_hunter_alert.xml'));
    return mod;
  }]);
};

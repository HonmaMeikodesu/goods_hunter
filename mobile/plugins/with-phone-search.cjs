const { withAppBuildGradle, withGradleProperties, withAndroidManifest, withMainApplication, withDangerousMod } = require('expo/config-plugins');
const { copyFile, mkdir } = require('node:fs/promises');
const path = require('node:path');

module.exports = config => {
  const packageName = 'com.honmameiko.goodshunter';
  if (config.android?.package !== packageName) throw new Error('Phone search requires the existing Android package.');
  config = withAndroidManifest(config, mod => {
    const app = mod.modResults.manifest.application[0];
    const manifest = mod.modResults.manifest;
    manifest['uses-permission'] ??= [];
    for (const permission of ['android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_DATA_SYNC']) {
      if (!manifest['uses-permission'].some(item => item.$['android:name'] === permission)) {
        manifest['uses-permission'].push({ $: { 'android:name': permission } });
      }
    }
    app.service = (app.service ?? []).filter(item => item.$['android:name'] !== '.PhoneSearchService');
    app.service.push({ $: {
      'android:name': '.PhoneSearchService', 'android:exported': 'false',
      'android:foregroundServiceType': 'dataSync', 'android:stopWithTask': 'true',
    } });
    app.service = app.service.filter(item => item.$['android:name'] !== '.ScheduledSearchService');
    app.service.push({ $: {
      'android:name': '.ScheduledSearchService', 'android:exported': 'false',
      'android:foregroundServiceType': 'dataSync',
    } });
    app.activity ??= [];
    const theme = '@style/GoodsHunterPhoneSearchTheme';
    for (const name of ['.PhoneSearchActivity', '.PhoneSearchCheckActivity', '.ListingActivity']) {
      const current = app.activity.find(activity => activity.$['android:name'] === name);
      if (current) current.$['android:theme'] = theme;
      else app.activity.push({ $: {
        'android:name': name, 'android:exported': 'false', 'android:theme': theme,
      } });
    }
    return mod;
  });
  config = withMainApplication(config, mod => {
    const marker = 'PackageList(this).packages.apply {';
    if (!mod.modResults.contents.includes('add(PhoneSearchPackage())')) {
      if (mod.modResults.contents.split(marker).length !== 2) throw new Error('Phone search: inspect the changed Android template.');
      mod.modResults.contents = mod.modResults.contents.replace(marker, `${marker}\n          add(PhoneSearchPackage())`);
    }
    if (!mod.modResults.contents.includes('MarketProxy.install(this)')) {
      const startup = 'loadReactNative(this)';
      if (mod.modResults.contents.split(startup).length !== 2) throw new Error('Check Android startup template.');
      mod.modResults.contents = mod.modResults.contents.replace(startup, 'MarketProxy.install(this)\n    ' + startup);
    }
    return mod;
  });
  config = withGradleProperties(config, mod => {
    mod.modResults = mod.modResults.filter(p => p.key !== 'expo.useLegacyPackaging');
    mod.modResults.push({ type: 'property', key: 'expo.useLegacyPackaging', value: 'true' });
    return mod;
  });
  config = withAppBuildGradle(config, mod => {
    if (!mod.modResults.contents.includes('androidx.webkit:webkit:')) {
      mod.modResults.contents += '\ndependencies { implementation("androidx.webkit:webkit:1.14.0") }\n' +
        'android.packagingOptions.jniLibs.keepDebugSymbols += ["**/libghxray.so"]\n';
    }
    return mod;
  });
  return withDangerousMod(config, ['android', async mod => {
    const source = path.join(__dirname, 'phone-search');
    const main = path.join(mod.modRequest.platformProjectRoot, 'app/src/main');
    const destination = path.join(main, 'java', ...packageName.split('.'));
    const assets = path.join(main, 'assets');
    await mkdir(destination, { recursive: true });
    await mkdir(assets, { recursive: true });
    for (const name of ['PhoneSearch.kt', 'PhoneSearchCheck.kt', 'PhoneSearchBatch.kt',
      'ScheduledSearch.kt', 'CollectionAlerts.kt', 'ProxySubscription.kt', 'MarketProxy.kt']) {
      await copyFile(path.join(source, name), path.join(destination, name));
    }
    for (const name of ['search-results.js', 'detail-result.js']) {
      await copyFile(path.join(source, name), path.join(assets, name));
    }
    await require('./phone-search/xray.cjs')(main);
    return mod;
  }]);
};

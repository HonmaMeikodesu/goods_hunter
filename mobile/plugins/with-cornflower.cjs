const { AndroidConfig, withAndroidStyles, withDangerousMod } = require('expo/config-plugins');
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { colors, foundations } = require('../design/menma/cornflower.tokens.json');

const colorResource = role => '@color/goods_hunter_' + role.replaceAll('-', '_');
const dimen = value => value.replace('px', 'dp');

function phoneSearchResources(mode) {
  const light = mode === 'light';
  const theme = light ? 'Theme.Material.Light' : 'Theme.Material';
  const scheme = colors.schemes[mode];
  const palette = ['surface', 'surface-container-high', 'on-surface', 'on-surface-variant',
    'primary', 'primary-container', 'on-primary-container'];
  const entries = palette.map(role => `  <color name="${colorResource(role).slice(7)}">${scheme[role]}</color>`).join('\n');
  return `<resources>
${entries}
  <bool name="goods_hunter_light_system_bars">${light}</bool>
  <style name="GoodsHunterPhoneSearchTheme" parent="@android:style/${theme}.NoActionBar">
    <item name="android:windowBackground">${colorResource('surface')}</item>
    <item name="android:colorBackground">${colorResource('surface')}</item>
    <item name="android:colorAccent">${colorResource('primary')}</item>
    <item name="android:textColorPrimary">${colorResource('on-surface')}</item>
    <item name="android:textColorSecondary">${colorResource('on-surface-variant')}</item>
    <item name="android:statusBarColor">${colorResource('surface')}</item>
    <item name="android:navigationBarColor">${colorResource('surface')}</item>
    <item name="android:windowLightStatusBar">@bool/goods_hunter_light_system_bars</item>
    <item name="android:windowLightNavigationBar">@bool/goods_hunter_light_system_bars</item>
    <item name="android:buttonStyle">@style/GoodsHunterPhoneSearchButton</item>
    <item name="android:alertDialogTheme">@style/GoodsHunterPhoneSearchDialog</item>
  </style>
  <style name="GoodsHunterPhoneSearchDialog" parent="@android:style/${theme}.Dialog.Alert">
    <item name="android:colorBackgroundFloating">${colorResource('surface-container-high')}</item>
    <item name="android:colorAccent">${colorResource('primary')}</item>
    <item name="android:textColorPrimary">${colorResource('on-surface')}</item>
    <item name="android:textColorSecondary">${colorResource('on-surface-variant')}</item>
  </style>
</resources>
`;
}

function buttonStateColors(kind) {
  const foreground = kind === 'text';
  const focus = foreground ? 'on-primary-container' : 'primary-container';
  const idle = foreground ? 'on-surface' : 'surface-container-high';
  const disabled = foundations.app.disabled[foreground ? 'content-opacity' : 'container-opacity'];
  return `<selector xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:state_enabled="false" android:alpha="${disabled}" android:color="${colorResource('on-surface')}" />
  <item android:state_focused="true" android:color="${colorResource(focus)}" />
  <item android:state_pressed="true" android:color="${colorResource(focus)}" />
  <item android:color="${colorResource(idle)}" />
</selector>
`;
}

module.exports = config => {
  config = withAndroidStyles(config, mod => {
    const { assignStylesValue, getAppThemeGroup } = AndroidConfig.Styles;
    for (const [name, value] of Object.entries({
      colorAccent: colorResource('primary'),
      'android:colorAccent': colorResource('primary'),
      'android:windowLightStatusBar': '@bool/goods_hunter_light_system_bars',
      'android:windowLightNavigationBar': '@bool/goods_hunter_light_system_bars',
    })) {
      mod.modResults = assignStylesValue(mod.modResults, { add: true, parent: getAppThemeGroup(), name, value });
    }
    const splash = { name: 'Theme.App.SplashScreen' };
    for (const [name, value] of Object.entries({
      'android:windowBackground': '@drawable/goods_hunter_splash',
      'android:windowSplashScreenBackground': '@color/activityBackground',
    })) {
      mod.modResults = assignStylesValue(mod.modResults, { add: true, parent: splash, name, value });
    }
    return mod;
  });
  return withDangerousMod(config, ['android', async mod => {
    const res = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res');
    const files = {
      'values/goods_hunter_cornflower.xml': phoneSearchResources('light'),
      'values-night/goods_hunter_cornflower.xml': phoneSearchResources('dark'),
      'values-night/goods_hunter_activity_background.xml': `<resources>
  <color name="activityBackground">${colors.schemes.dark.surface}</color>
  <color name="colorPrimary">${colors.schemes.dark.primary}</color>
</resources>\n`,
      'values/goods_hunter_cornflower_controls.xml': `<resources>
  <dimen name="goods_hunter_space_12">${dimen(foundations.app.space[12])}</dimen>
  <style name="GoodsHunterPhoneSearchButton" parent="@android:style/Widget.Material.Button">
    <item name="android:minHeight">${dimen(foundations.app.space[48])}</item>
    <item name="android:textAllCaps">false</item>
    <item name="android:backgroundTint">@color/goods_hunter_button_background</item>
    <item name="android:textColor">@color/goods_hunter_button_text</item>
  </style>
</resources>\n`,
      'color/goods_hunter_button_background.xml': buttonStateColors('background'),
      'color/goods_hunter_button_text.xml': buttonStateColors('text'),
      'drawable/goods_hunter_splash.xml': `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/activityBackground" />
  <item android:drawable="@drawable/splashscreen_logo" android:gravity="center" />
</layer-list>\n`,
    };
    await Promise.all(Object.entries(files).map(async ([relative, xml]) => {
      const output = path.join(res, relative);
      await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, xml, 'utf8');
    }));
    return mod;
  }]);
};

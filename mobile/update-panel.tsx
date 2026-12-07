import { useSyncExternalStore } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { createSessionUpdater } from './software-update';
import { cornflowerCorner as corner, cornflowerSpace as space, cornflowerType as typography } from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const menma = require('./assets/menma/settings.png');

export function UpdatePanel({ updater: softwareUpdater }: { updater: ReturnType<typeof createSessionUpdater> }) {
  const { colors } = useCornflower();
  const state = useSyncExternalStore(softwareUpdater.subscribe, softwareUpdater.read, softwareUpdater.read);
  const blocked = ['checking', 'downloading', 'apk-downloading'].includes(state.status);
  const failed = state.status === 'error' || state.status === 'apk-error';
  const ready = state.status === 'ready' || state.status === 'apk-ready' || state.status === 'current';
  const messageColor = failed ? colors.onErrorContainer : ready ? colors.onSuccessContainer : colors.onSurface;
  const messageBackground = failed ? colors.errorContainer : ready ? colors.successContainer : colors.surfaceContainerHigh;
  const action = (title: string, run: () => Promise<void>, disabled = false, secondary = false) => (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      onPress={() => void run()} style={({ pressed }) => [styles.button, {
        backgroundColor: disabled ? colors.surfaceContainerHighest : pressed || secondary ? colors.primaryContainer : colors.primary,
      }]}>
      {({ pressed }) => <Text style={[typography.labelLarge, {
        color: disabled ? colors.onSurfaceVariant : pressed || secondary ? colors.onPrimaryContainer : colors.onPrimary,
      }]}>{title}</Text>}
    </Pressable>
  );

  const progress = state.apkProgress;
  const received = progress ? Math.max(0, Math.min(progress.received, progress.total)) : 0;
  const percent = progress?.total ? received / progress.total * 100 : 0;
  return <View style={[styles.card, { borderColor: colors.outlineVariant, backgroundColor: colors.surfaceContainerLow }]}>
    <View style={styles.heading}>
      <Image source={menma} style={styles.avatar} />
      <View>
        <Text style={[typography.titleMedium, { color: colors.onSurface }]}>应用更新</Text>
        <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant }]}>{state.version} · {state.revision}</Text>
      </View>
    </View>
    <Text accessibilityLiveRegion="polite" style={[styles.message, { color: messageColor, backgroundColor: messageBackground }]}>{state.message}</Text>
    {state.notes ? <Text style={[typography.bodyMedium, { color: colors.onSurface }]}>{state.notes}</Text> : null}
    {progress ? <>
      <View accessibilityRole="progressbar" accessibilityLabel="安装包下载进度"
        accessibilityValue={{ min: 0, max: progress.total, now: received }}
        style={[styles.track, { backgroundColor: colors.surfaceContainerHighest }]}>
        <View style={{ height: '100%', width: `${percent}%`, backgroundColor: colors.primary }} />
      </View>
      <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant }]}>
        {(progress.received / 1e6).toFixed(1)} / {(progress.total / 1e6).toFixed(1)} MB
      </Text>
    </> : null}
    {state.status === 'ready' ? action('重启应用，使用新版', softwareUpdater.restart) : null}
    {['apk', 'apk-error'].includes(state.status) && state.apk?.downloadUrl ? action('在 App 内下载', softwareUpdater.downloadApk) : null}
    {state.status === 'apk-downloading' ? action('取消下载', softwareUpdater.cancelApk, false, true) : null}
    {state.status === 'apk-ready' ? action('安装新版本', softwareUpdater.installApk) : null}
    {state.status !== 'ready' && state.status !== 'disabled' ? action('检查更新', () => softwareUpdater.check(true), blocked, true) : null}
  </View>;
}

const styles = StyleSheet.create({
  card: { padding: space[16], gap: space[8], borderWidth: 1, borderRadius: corner.medium },
  heading: { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  avatar: { width: 42, height: 42, resizeMode: 'contain' },
  message: { ...typography.bodyMedium, borderRadius: corner.small, padding: space[8] },
  button: { minHeight: space[48], justifyContent: 'center', alignItems: 'center', borderRadius: corner.full, paddingHorizontal: space[12] },
  track: { height: space[4], borderRadius: corner.full, overflow: 'hidden' },
});

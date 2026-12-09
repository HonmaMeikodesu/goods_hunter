import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  cornflowerCorner as corner, cornflowerDisabled, cornflowerSpace as space,
  cornflowerState, cornflowerType as typography,
} from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const tabs = {
  discoveries: '发现',
  search: '搜索',
  tracking: '追踪',
  settings: '设置',
} as const;

export type DashboardTab = keyof typeof tabs;

export function DashboardTabs({ current, onChange }: { current: DashboardTab; onChange: (tab: DashboardTab) => void }) {
  const { colors } = useCornflower();
  return <View style={[styles.bar, { backgroundColor: colors.surfaceContainerLow, borderColor: colors.outlineVariant }]}>
    <View accessibilityRole="tablist" style={styles.tabs}>
      {(Object.keys(tabs) as DashboardTab[]).map(tab => {
        const selected = tab === current;
        const ink = selected ? colors.onPrimaryContainer : colors.onSurfaceVariant;
        return <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={tabs[tab]}
          onPress={() => onChange(tab)} style={styles.tab}>
          {({ pressed }) => <>
            <View style={[styles.tabPill, { backgroundColor: selected || pressed ? colors.primaryContainer : 'transparent' }]}>
              <Glyph name={tab} color={ink} />
            </View>
            <Text style={[typography.labelMedium, { color: selected ? colors.primary : colors.onSurfaceVariant }]}>{tabs[tab]}</Text>
          </>}
        </Pressable>;
      })}
    </View>
  </View>;
}

export function SearchButton({ label, device, disabled, onPress }: {
  label: string; device: 'search' | 'phone'; disabled: boolean; onPress: () => void;
}) {
  const { colors } = useCornflower();
  const ink = disabled ? colors.onSurface : colors.onPrimary;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={[styles.searchButton, {
      backgroundColor: disabled ? colors.surfaceContainerHighest : colors.primary,
    }]}>
    {({ pressed }) => <>
      {pressed ? <View pointerEvents="none" style={[styles.pressLayer, { backgroundColor: ink }]} /> : null}
      <View style={[styles.searchLabel, disabled && styles.disabledContent]}>
        <Glyph name={device} color={ink} />
        <Text style={[typography.labelLarge, styles.buttonText, { color: ink }]}>{label}</Text>
      </View>
    </>}
  </Pressable>;
}

export function PanelLink({ label, summary, onPress }: { label: string; summary?: string; onPress: () => void }) {
  const { colors } = useCornflower();
  return <Pressable accessibilityRole="button" accessibilityLabel={summary ? `${label}，${summary}` : label}
    onPress={onPress} style={({ pressed }) => [styles.panelLink, pressed && { backgroundColor: colors.surfaceContainerHigh }]}>
    <View style={styles.panelLabel}>
      <Text style={[typography.titleSmall, { color: colors.onSurface }]}>{label}</Text>
      {summary ? <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant }]}>{summary}</Text> : null}
    </View>
    <View aria-hidden style={[styles.chevron, { borderColor: colors.onSurfaceVariant }]} />
  </Pressable>;
}

function Glyph({ name, color }: { name: DashboardTab | 'phone'; color: string }) {
  const stroke = { borderColor: color };
  const fill = { backgroundColor: color };
  let shape;
  switch (name) {
    case 'discoveries':
      shape = <View style={[styles.news, stroke]}>
        <View style={[styles.newsLine, fill]} /><View style={[styles.newsLine, fill]} />
      </View>;
      break;
    case 'search':
      shape = <><View style={[styles.lens, stroke]} /><View style={[styles.handle, fill]} /></>;
      break;
    case 'tracking':
      shape = <View style={[styles.target, stroke]}><View style={[styles.targetCenter, fill]} /></View>;
      break;
    case 'phone':
      shape = <View style={[styles.phone, stroke]}><View style={[styles.phoneLine, fill]} /></View>;
      break;
    case 'settings':
      shape = <>
        <View style={[styles.slider, fill, { top: 6 }]} /><View style={[styles.slider, fill, { top: 13 }]} />
        <View style={[styles.sliderKnob, fill, { top: 4, left: 6 }]} />
        <View style={[styles.sliderKnob, fill, { top: 11, right: 5 }]} />
      </>;
      break;
  }
  return <View aria-hidden pointerEvents="none" style={styles.icon}>{shape}</View>;
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: StyleSheet.hairlineWidth },
  tabs: { width: '100%', maxWidth: 620, alignSelf: 'center', flexDirection: 'row', paddingHorizontal: space[12] },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: space[64], padding: space[4], gap: space[4] },
  tabPill: { width: space[48], height: space[24] + space[4], alignItems: 'center', justifyContent: 'center', borderRadius: corner.full },
  searchButton: { flex: 1, minWidth: 0, minHeight: space[64] + space[8], borderRadius: corner.large, overflow: 'hidden',
    padding: space[12], justifyContent: 'center', alignItems: 'center' },
  searchLabel: { alignItems: 'center', gap: space[4] },
  buttonText: { textAlign: 'center' },
  disabledContent: { opacity: cornflowerDisabled.contentOpacity },
  pressLayer: { ...StyleSheet.absoluteFill, opacity: cornflowerState.pressedStateLayerOpacity },
  panelLink: { minHeight: space[64], paddingVertical: space[12], paddingHorizontal: space[16], gap: space[16],
    flexDirection: 'row', alignItems: 'center' },
  panelLabel: { flex: 1, minWidth: 0, gap: space[4] },
  chevron: { width: space[8], height: space[8], borderTopWidth: 2, borderRightWidth: 2, transform: [{ rotate: '45deg' }] },
  icon: { width: space[20], height: space[20], alignItems: 'center', justifyContent: 'center' },
  news: { width: 16, height: 16, borderWidth: 2, borderRadius: corner.extraSmall, justifyContent: 'center',
    alignItems: 'center', gap: 2 },
  newsLine: { width: 7, height: 1.5 },
  lens: { position: 'absolute', left: 2, top: 2, width: 12, height: 12, borderWidth: 2, borderRadius: corner.full },
  handle: { position: 'absolute', left: 12, top: 13, width: 7, height: 2, transform: [{ rotate: '45deg' }] },
  target: { width: 16, height: 16, borderWidth: 2, borderRadius: corner.full, alignItems: 'center', justifyContent: 'center' },
  targetCenter: { width: 5, height: 5, borderRadius: corner.full },
  phone: { width: 12, height: 18, borderWidth: 2, borderRadius: corner.extraSmall, alignItems: 'center', justifyContent: 'flex-end' },
  phoneLine: { width: 4, height: 1.5, marginBottom: 1 },
  slider: { position: 'absolute', width: 16, height: 2, borderRadius: corner.full },
  sliderKnob: { position: 'absolute', width: 4, height: 6, borderRadius: corner.extraSmall },
});

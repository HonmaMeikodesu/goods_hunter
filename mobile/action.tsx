import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  cornflowerColors, cornflowerCorner as corner, cornflowerDisabled, cornflowerSpace as space, cornflowerState,
  cornflowerType as typography, type CornflowerColors,
} from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const disabledContainerAlpha = Math.round(cornflowerDisabled.containerOpacity * 255).toString(16).padStart(2, '0');

export function Action({ label, onPress, disabled, primary, selected, accessibilityLabel }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; selected?: boolean; accessibilityLabel?: string;
}) {
  const { colors, mode } = useCornflower();
  const styles = actionStyles[mode];
  const foreground = primary ? colors.onBrand : selected ? colors.onPrimaryContainer : colors.primary;
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, selected }}
    disabled={disabled} onPress={onPress} style={[styles.action, selected && styles.selected, primary && styles.primary, disabled && styles.disabled]}>
    {({ pressed }) => <>
      {pressed ? <View pointerEvents="none" style={[styles.pressLayer, { backgroundColor: foreground }]} /> : null}
      <Text style={[styles.actionText, { color: foreground }, disabled && styles.disabledText]}>{label}</Text>
    </>}
  </Pressable>;
}

function createStyles(colors: CornflowerColors) {
  return StyleSheet.create({
    action: {
      minHeight: space[48], justifyContent: 'center', alignItems: 'center', overflow: 'hidden',
      borderRadius: corner.full, paddingHorizontal: space[12],
    },
    actionText: { ...typography.labelLarge, color: colors.primary },
    primary: { backgroundColor: colors.brand, borderWidth: 1, borderColor: colors.brandOutline, marginTop: space[4] },
    selected: { backgroundColor: colors.primaryContainer },
    pressLayer: { ...StyleSheet.absoluteFill, opacity: cornflowerState.pressedStateLayerOpacity },
    disabled: { backgroundColor: `${colors.onSurface}${disabledContainerAlpha}`, borderColor: 'transparent' },
    disabledText: { color: colors.onSurface, opacity: cornflowerDisabled.contentOpacity },
  });
}

const actionStyles = { light: createStyles(cornflowerColors.light), dark: createStyles(cornflowerColors.dark) };

import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type PressableProps } from 'react-native';
import {
  cornflowerCorner as corner, cornflowerDisabled, cornflowerSpace as space, cornflowerState, cornflowerType as typography,
} from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const disabledContainerAlpha = Math.round(cornflowerDisabled.containerOpacity * 255).toString(16).padStart(2, '0');
export const disabledContainer = (onSurface: string) => `${onSurface}${disabledContainerAlpha}`;

export function ThemePressable({ ink, children, style, onFocus, onBlur, onHoverIn, onHoverOut, ...props }: PressableProps & { ink?: string }) {
  const { colors } = useCornflower();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const focusRing = focused && !props.disabled ? {
    outlineColor: colors.primary, outlineStyle: 'solid' as const, outlineWidth: 2,
    outlineOffset: ink === colors.onPrimary ? 2 : -2,
  } : undefined;
  return <Pressable {...props}
    onHoverIn={event => { setHovered(true); onHoverIn?.(event); }}
    onHoverOut={event => { setHovered(false); onHoverOut?.(event); }}
    onFocus={event => { setFocused(true); onFocus?.(event); }}
    onBlur={event => { setFocused(false); onBlur?.(event); }}
    style={state => [typeof style === 'function' ? style(state) : style, focusRing]}>
    {state => {
      const opacity = props.disabled ? 0 : state.pressed ? cornflowerState.pressedStateLayerOpacity :
        focused ? cornflowerState.focusStateLayerOpacity : hovered ? cornflowerState.hoverStateLayerOpacity : 0;
      return <>
        {opacity ? <View aria-hidden pointerEvents="none" style={[styles.pressLayer, { backgroundColor: ink ?? colors.onSurface, opacity }]} /> : null}
        {typeof children === 'function' ? children(state) : children}
      </>;
    }}
  </Pressable>;
}

export function Action({ label, onPress, disabled, primary, tonal, accessibilityLabel }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; tonal?: boolean; accessibilityLabel?: string;
}) {
  const { colors } = useCornflower();
  const ink = disabled ? colors.onSurface : primary ? colors.onPrimary : tonal ? colors.onSecondaryContainer : colors.primary;
  const backgroundColor = disabled ? (primary || tonal ? disabledContainer(colors.onSurface) : 'transparent') :
    primary ? colors.primary : tonal ? colors.secondaryContainer : 'transparent';
  return <ThemePressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} ink={ink} style={[styles.action, { backgroundColor }]}>
    <Text style={[typography.labelLarge, styles.label, { color: ink, opacity: disabled ? cornflowerDisabled.contentOpacity : 1 }]}>{label}</Text>
  </ThemePressable>;
}

const styles = StyleSheet.create({
  action: {
    minHeight: space[48], justifyContent: 'center', alignItems: 'center', overflow: 'hidden',
    borderRadius: corner.full, paddingHorizontal: space[12],
  },
  label: { textAlign: 'center' },
  pressLayer: { ...StyleSheet.absoluteFill },
});

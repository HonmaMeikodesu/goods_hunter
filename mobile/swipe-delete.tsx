import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { cornflowerCorner as corner, cornflowerDuration as duration, cornflowerSpace as space,
  cornflowerType as typography } from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const actionWidth = space[80];

function settle(offset: Animated.Value, open: boolean) {
  Animated.timing(offset, {
    toValue: open ? -actionWidth : 0,
    duration: duration.short3,
    easing: Easing.out(Easing.cubic),
    useNativeDriver: Platform.OS !== 'web',
  }).start();
}

export function SwipeDelete({ open, disabled, label, onOpenChange, onDelete, children }: {
  open: boolean; disabled: boolean; label: string; onOpenChange: (open: boolean) => void;
  onDelete: () => void; children: ReactNode;
}) {
  const { colors } = useCornflower();
  const offset = useRef(new Animated.Value(open ? -actionWidth : 0)).current;
  const origin = useRef(0);
  const state = useRef({ open, disabled, onOpenChange });
  state.current = { open, disabled, onOpenChange };

  useEffect(() => {
    settle(offset, open);
    return () => offset.stopAnimation();
  }, [offset, open]);

  const gesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, move) =>
      !state.current.disabled && move.numberActiveTouches === 1 && (state.current.open || move.dx < 0) &&
      Math.abs(move.dx) > space[8] && Math.abs(move.dx) > Math.abs(move.dy) * 1.5,
    onPanResponderGrant: () => {
      origin.current = state.current.open ? -actionWidth : 0;
      offset.stopAnimation(value => { origin.current = value; });
    },
    onPanResponderMove: (_, move) => {
      offset.setValue(Math.max(-actionWidth, Math.min(0, origin.current + move.dx)));
    },
    onPanResponderRelease: (_, move) => {
      const current = state.current;
      const next = current.disabled ? current.open : origin.current + move.dx < -actionWidth / 2;
      if (next === current.open) settle(offset, next);
      else current.onOpenChange(next);
    },
    onPanResponderTerminate: () => settle(offset, state.current.open),
  }), [offset]);
  const actionOpacity = offset.interpolate({ inputRange: [-actionWidth, 0], outputRange: [1, 0], extrapolate: 'clamp' });

  return <View style={styles.card}>
    <Animated.View style={[styles.action, { opacity: actionOpacity }]}
      pointerEvents={open ? 'auto' : 'none'} aria-hidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
        disabled={disabled || !open} onPress={onDelete}
        style={({ pressed }) => [styles.button, { backgroundColor: pressed ? colors.error : colors.errorContainer }]}>
        {({ pressed }) => <Text style={[typography.labelLarge, { color: pressed ? colors.onError : colors.onErrorContainer }]}>删除</Text>}
      </Pressable>
    </Animated.View>
    <Animated.View {...gesture.panHandlers} style={[styles.draggable, { transform: [{ translateX: offset }] }]}>
      {children}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: corner.large, marginBottom: space[8], overflow: 'hidden' },
  action: { position: 'absolute', top: 0, right: 0, bottom: 0, width: actionWidth },
  button: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  draggable: Platform.OS === 'web' ? { touchAction: 'pan-y' } as ViewStyle : {},
});

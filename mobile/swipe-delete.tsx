import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { ThemePressable } from './action';
import tokens from './design/menma/cornflower.tokens.json';
import { cornflowerCorner as corner, cornflowerDuration as duration, cornflowerSpace as space, cornflowerState,
  cornflowerType as typography } from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const actionWidth = space[80];
const [x1, y1, x2, y2] = tokens.foundations.motion.easing['standard-decelerate']
  .slice('cubic-bezier('.length, -1).split(',').map(Number);
const easing = Easing.bezier(x1, y1, x2, y2);

function settle(offset: Animated.Value, open: boolean, reducedMotion: boolean) {
  if (reducedMotion) {
    offset.setValue(open ? -actionWidth : 0);
    return;
  }
  Animated.timing(offset, {
    toValue: open ? -actionWidth : 0,
    duration: duration.short3,
    easing,
    useNativeDriver: Platform.OS !== 'web',
  }).start();
}

export function SwipeDelete({ open, disabled, label, onOpenChange, onDelete, children }: {
  open: boolean; disabled: boolean; label: string; onOpenChange: (open: boolean) => void;
  onDelete: () => void; children: ReactNode;
}) {
  const { colors, reducedMotion } = useCornflower();
  const [dragging, setDragging] = useState(false);
  const offset = useRef(new Animated.Value(open ? -actionWidth : 0)).current;
  const origin = useRef(0);
  const state = useRef({ open, disabled, onOpenChange, reducedMotion });
  state.current = { open, disabled, onOpenChange, reducedMotion };

  useEffect(() => {
    settle(offset, open, reducedMotion);
    return () => offset.stopAnimation();
  }, [offset, open, reducedMotion]);

  const gesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, move) =>
      !state.current.disabled && move.numberActiveTouches === 1 && (state.current.open || move.dx < 0) &&
      Math.abs(move.dx) > space[8] && Math.abs(move.dx) > Math.abs(move.dy) * 1.5,
    onPanResponderGrant: () => {
      setDragging(true);
      origin.current = state.current.open ? -actionWidth : 0;
      offset.stopAnimation(value => { origin.current = value; });
    },
    onPanResponderMove: (_, move) => {
      offset.setValue(Math.max(-actionWidth, Math.min(0, origin.current + move.dx)));
    },
    onPanResponderRelease: (_, move) => {
      setDragging(false);
      const current = state.current;
      const next = current.disabled ? current.open : origin.current + move.dx < -actionWidth / 2;
      if (next === current.open) settle(offset, next, current.reducedMotion);
      else current.onOpenChange(next);
    },
    onPanResponderTerminate: () => {
      setDragging(false);
      settle(offset, state.current.open, state.current.reducedMotion);
    },
  }), [offset]);
  const reveal = offset.interpolate({ inputRange: [-actionWidth, 0], outputRange: [0, actionWidth / 2], extrapolate: 'clamp' });

  return <View style={[styles.card, { borderColor: colors.outlineVariant, backgroundColor: colors.surfaceContainerLowest }]}>
    <Animated.View style={[styles.action, { backgroundColor: colors.errorContainer, transform: [{ translateX: reveal }] }]}
      pointerEvents={open ? 'auto' : 'none'} aria-hidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
      <ThemePressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
        disabled={disabled || !open} onPress={onDelete}
        ink={colors.onErrorContainer} style={styles.button}>
        <View aria-hidden style={styles.icon}>
          <View style={[styles.handle, { borderColor: colors.onErrorContainer }]} />
          <View style={[styles.lid, { backgroundColor: colors.onErrorContainer }]} />
          <View style={[styles.bin, { borderColor: colors.onErrorContainer }]}>
            {[0, 1].map(key => <View key={key} style={[styles.line, { backgroundColor: colors.onErrorContainer }]} />)}
          </View>
        </View>
        <Text style={[typography.labelLarge, { color: colors.onErrorContainer }]}>删除</Text>
      </ThemePressable>
    </Animated.View>
    <Animated.View {...gesture.panHandlers} style={[styles.draggable, { backgroundColor: colors.surfaceContainerLowest, transform: [{ translateX: offset }] }]}>
      {children}
      {dragging ? <View aria-hidden pointerEvents="none" style={[styles.dragLayer, { backgroundColor: colors.onSurface }]} /> : null}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: corner.medium, marginBottom: space[8], overflow: 'hidden' },
  action: { position: 'absolute', top: 0, right: 0, bottom: 0, width: actionWidth },
  button: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space[4] },
  icon: { width: space[24], height: space[24], alignItems: 'center', justifyContent: 'center' },
  handle: { width: space[8], height: 3, borderWidth: 2, borderBottomWidth: 0, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  lid: { width: space[20], height: 2, borderRadius: corner.full },
  bin: { width: space[16], height: 15, borderWidth: 2, borderTopWidth: 0, borderBottomLeftRadius: 3, borderBottomRightRadius: 3,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly' },
  line: { width: 2, height: space[8], borderRadius: corner.full },
  draggable: Platform.OS === 'web' ? { touchAction: 'pan-y' } as ViewStyle : {},
  dragLayer: { ...StyleSheet.absoluteFill, opacity: cornflowerState.draggedStateLayerOpacity },
});

import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, useColorScheme } from 'react-native';
import { cornflowerColors, type CornflowerColors, type CornflowerMode } from './native';

type CornflowerTheme = Readonly<{ mode: CornflowerMode; colors: CornflowerColors; reducedMotion: boolean }>;

const CornflowerContext = createContext<CornflowerTheme | null>(null);

export function CornflowerProvider({ children, mode }: { children: ReactNode; mode?: CornflowerMode }) {
  const systemMode = useColorScheme();
  const selectedMode = mode ?? (systemMode === 'dark' ? 'dark' : 'light');
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const media = window.matchMedia('(prefers-reduced-motion: reduce)');
      const update = () => setReducedMotion(media.matches);
      update();
      media.addEventListener('change', update);
      return () => media.removeEventListener('change', update);
    }
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (mounted) setReducedMotion(value);
    }).catch(() => {});
    const event = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    return () => { mounted = false; event.remove(); };
  }, []);
  const theme = useMemo(() => ({ mode: selectedMode, colors: cornflowerColors[selectedMode], reducedMotion }), [selectedMode, reducedMotion]);
  return createElement(CornflowerContext.Provider, { value: theme }, children);
}

export function useCornflower(): CornflowerTheme {
  const theme = useContext(CornflowerContext);
  if (!theme) throw new Error('Wrap the app in CornflowerProvider.');
  return theme;
}

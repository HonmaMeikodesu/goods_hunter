import { createContext, createElement, useContext, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { cornflowerColors, type CornflowerColors, type CornflowerMode } from './native';

type CornflowerTheme = Readonly<{ mode: CornflowerMode; colors: CornflowerColors }>;

const themes: Record<CornflowerMode, CornflowerTheme> = {
  light: { mode: 'light', colors: cornflowerColors.light },
  dark: { mode: 'dark', colors: cornflowerColors.dark }
};
const CornflowerContext = createContext<CornflowerTheme | null>(null);

export function CornflowerProvider({ children, mode }: { children: ReactNode; mode?: CornflowerMode }) {
  const systemMode = useColorScheme();
  const selectedMode = mode ?? (systemMode === 'dark' ? 'dark' : 'light');
  return createElement(CornflowerContext.Provider, { value: themes[selectedMode] }, children);
}

export function useCornflower(): CornflowerTheme {
  const theme = useContext(CornflowerContext);
  if (!theme) throw new Error('Wrap the app in CornflowerProvider.');
  return theme;
}

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type LayoutTheme = 'classic' | 'desktop';
export type ColorMode = 'light' | 'dark';

interface ThemeContextValue {
  layout: LayoutTheme;
  setLayout: (layout: LayoutTheme) => void;
  colorMode: ColorMode;
  setColorMode: (mode: ColorMode) => void;
  toggleColorMode: () => void;
  showDock: boolean;
  setShowDock: (show: boolean) => void;
}

const LAYOUT_KEY = 'ariesforge-nav-style';
const COLOR_KEY = 'ariesforge-color-mode';
const DOCK_KEY = 'ariesforge-show-dock';

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readLayout(): LayoutTheme {
  try {
    const v = window.localStorage.getItem(LAYOUT_KEY);
    return v === 'desktop' ? 'desktop' : 'classic';
  } catch {
    return 'classic';
  }
}

function readColorMode(): ColorMode {
  try {
    const v = window.localStorage.getItem(COLOR_KEY);
    return v === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function readShowDock(): boolean {
  try {
    const v = window.localStorage.getItem(DOCK_KEY);
    return v !== 'false';
  } catch {
    return true;
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [layout, setLayoutState] = useState<LayoutTheme>(readLayout);
  const [colorMode, setColorModeState] = useState<ColorMode>(readColorMode);
  const [showDock, setShowDockState] = useState<boolean>(readShowDock);

  useEffect(() => {
    document.documentElement.dataset.theme = colorMode;
    try {
      window.localStorage.setItem(COLOR_KEY, colorMode);
    } catch {
      // Ignore storage errors.
    }
  }, [colorMode]);

  useEffect(() => {
    document.documentElement.dataset.layout = layout;
    try {
      window.localStorage.setItem(LAYOUT_KEY, layout);
    } catch {
      // Ignore storage errors.
    }
  }, [layout]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DOCK_KEY, String(showDock));
    } catch {
      // Ignore storage errors.
    }
  }, [showDock]);

  const setLayout = (next: LayoutTheme) => setLayoutState(next);
  const setColorMode = (next: ColorMode) => setColorModeState(next);
  const toggleColorMode = () => setColorModeState((m) => (m === 'dark' ? 'light' : 'dark'));
  const setShowDock = (next: boolean) => setShowDockState(next);

  return (
    <ThemeContext.Provider
      value={{ layout, setLayout, colorMode, setColorMode, toggleColorMode, showDock, setShowDock }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}

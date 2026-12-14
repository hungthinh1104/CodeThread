'use client';

import { useEffect, useState } from 'react';
import type { ThemePreference } from '../investigation/useWorkbenchLayout.ts';
import type { HealthStatus, ScanState } from './admin-api.ts';
import { formatScanState, formatServiceState, useI18n } from './i18n/index.tsx';

const STORAGE_KEY = 'codethread-workspace-layout-v1';

export function useStandaloneTheme() {
  const [theme, setTheme] = useState<ThemePreference>('system');
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { theme?: unknown };
        if (
          parsed.theme === 'system' ||
          parsed.theme === 'light' ||
          parsed.theme === 'dark'
        )
          setTheme(parsed.theme);
      }
    } catch {
      // Ignore storage errors.
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const existing = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...existing, theme }));
    } catch {
      // Ignore storage errors.
    }
  }, [theme, hydrated]);

  return { theme, setTheme };
}

export function ThemeSwitcher({
  theme,
  onChange,
}: {
  theme: ThemePreference;
  onChange: (next: ThemePreference) => void;
}) {
  const { m } = useI18n();
  return (
    <div
      className="theme-switcher"
      role="group"
      aria-label={m.status.colorTheme}
    >
      {(['system', 'light', 'dark'] as const).map((option) => (
        <button
          key={option}
          className={`theme-btn${theme === option ? ' is-active' : ''}`}
          type="button"
          aria-pressed={theme === option}
          onClick={() => onChange(option)}
        >
          {option === 'system'
            ? m.status.themeAuto
            : option === 'light'
              ? m.status.themeLight
              : m.status.themeDark}
        </button>
      ))}
    </div>
  );
}

export function ScanStateBadge({ state }: { state: ScanState }) {
  const { m } = useI18n();
  const tone =
    state === 'succeeded'
      ? 'state-ready'
      : state === 'failed'
        ? 'state-error'
        : state === 'cancelled'
          ? 'state-muted'
          : 'state-active';
  return (
    <span className={`state-badge ${tone}`} title={state}>
      {formatScanState(m, state)}
    </span>
  );
}

export function HealthSummary({
  health,
  error,
}: {
  health: HealthStatus | null;
  error: string | null;
}) {
  const { m } = useI18n();
  if (error) {
    return (
      <div className="notice error" role="alert">
        <span>{error}</span>
      </div>
    );
  }
  if (!health) {
    return <p className="muted small">{m.status.checkingHealth}</p>;
  }
  return (
    <ul className="coverage-checks" aria-label={m.status.backendReadiness}>
      <li className="check-complete">
        <span className="check-label">{m.status.api}</span>
        <span className="check-state">{formatServiceState(m, health.api)}</span>
      </li>
      <li
        className={
          health.database === 'ready' ? 'check-complete' : 'check-incomplete'
        }
      >
        <span className="check-label">{m.status.database}</span>
        <span className="check-state">
          {formatServiceState(m, health.database)}
        </span>
      </li>
      <li
        className={
          health.worker === 'ready' ? 'check-complete' : 'check-incomplete'
        }
      >
        <span className="check-label">{m.status.worker}</span>
        <span className="check-state">
          {formatServiceState(m, health.worker)}
        </span>
      </li>
      <li className={health.ready ? 'check-complete' : 'check-incomplete'}>
        <span className="check-label">{m.status.overall}</span>
        <span className="check-state">
          {health.ready ? m.status.ready : m.status.degraded}
        </span>
      </li>
    </ul>
  );
}

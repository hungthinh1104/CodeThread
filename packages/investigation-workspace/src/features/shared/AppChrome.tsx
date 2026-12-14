'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { readRememberedWorkspaceScan } from '../investigation/api.ts';
import type { ThemePreference } from '../investigation/useWorkbenchLayout.ts';
import { LanguageSwitcher, useI18n } from './i18n/index.tsx';
import { ThemeSwitcher } from './StatusChrome.tsx';

export type WorkspaceScreen = 'investigate' | 'repositories' | 'scan';

type AppHeaderProps = {
  screen: WorkspaceScreen;
  title: string;
  activeScanId?: string | null;
  explicitScanIdOnly?: boolean;
  context?: ReactNode;
  actions?: ReactNode;
  inert?: boolean;
};

export function AppHeader({
  screen,
  title,
  activeScanId,
  explicitScanIdOnly = false,
  context,
  actions,
  inert,
}: AppHeaderProps) {
  const { m } = useI18n();
  const [rememberedScanId, setRememberedScanId] = useState<string | null>(null);

  useEffect(() => {
    setRememberedScanId(readRememberedWorkspaceScan());
  }, [activeScanId, screen]);

  const scanLinkId = explicitScanIdOnly
    ? (activeScanId ?? null)
    : (activeScanId ?? rememberedScanId);

  return (
    <header className="page-header" inert={inert}>
      <div className="header-left">
        <div className="header-brand">
          <Link className="brand-mark" href="/">
            CodeThread
          </Link>
          <h1 className="sr-only">{title}</h1>
        </div>
        <nav className="screen-nav" aria-label={m.nav.primaryLabel}>
          <Link
            id="nav-investigate"
            className={`screen-nav-link${screen === 'investigate' ? ' is-active' : ''}`}
            href="/"
            aria-current={screen === 'investigate' ? 'page' : undefined}
          >
            {m.nav.investigate}
          </Link>
          <Link
            id="nav-repositories"
            className={`screen-nav-link${screen === 'repositories' ? ' is-active' : ''}`}
            href="/repositories"
            aria-current={screen === 'repositories' ? 'page' : undefined}
          >
            {m.nav.repositories}
          </Link>
          {scanLinkId ? (
            <Link
              id="nav-scan"
              className={`screen-nav-link${screen === 'scan' ? ' is-active' : ''}`}
              href={`/scans/${scanLinkId}`}
              aria-current={screen === 'scan' ? 'page' : undefined}
            >
              {m.nav.scan}
            </Link>
          ) : (
            <span
              id="nav-scan"
              className="screen-nav-link is-disabled"
              aria-disabled="true"
              title={m.nav.scanDisabledTitle}
            >
              {m.nav.scan}
            </span>
          )}
        </nav>
        {context ? <div className="header-context">{context}</div> : null}
      </div>
      {actions ? <div className="header-actions">{actions}</div> : null}
    </header>
  );
}

type AppStatusBarProps = {
  summary: string;
  leftExtra?: ReactNode;
  rightExtra?: ReactNode;
  theme: ThemePreference;
  onThemeChange: (next: ThemePreference) => void;
  inert?: boolean;
};

export function AppStatusBar({
  summary,
  leftExtra,
  rightExtra,
  theme,
  onThemeChange,
  inert,
}: AppStatusBarProps) {
  return (
    <footer className="page-footer" inert={inert}>
      <div className="status-left">
        <span className="status-summary">{summary}</span>
        {leftExtra}
      </div>
      <div className="status-right">
        {rightExtra}
        <LanguageSwitcher />
        <ThemeSwitcher theme={theme} onChange={onThemeChange} />
      </div>
    </footer>
  );
}

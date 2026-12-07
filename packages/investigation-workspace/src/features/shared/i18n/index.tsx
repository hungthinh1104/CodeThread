'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { en, type Messages } from './en.ts';
import { vi } from './vi.ts';

export type Locale = 'en' | 'vi';

export const LOCALE_STORAGE_KEY = 'codethread-workspace-locale-v1';

export const MESSAGE_CATALOGS: Readonly<Record<Locale, Messages>> = {
  en,
  vi,
};

export function formatMessage(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    key in vars ? String(vars[key]) : match,
  );
}

type I18nContextValue = {
  locale: Locale;
  setLocale: (next: Locale) => void;
  m: Messages;
  format: typeof formatMessage;
};

const defaultContextValue: I18nContextValue = {
  locale: 'en',
  setLocale: () => {},
  m: en,
  format: formatMessage,
};

const I18nContext = createContext<I18nContextValue>(defaultContextValue);

function readStoredLocale(): Locale {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'vi' || raw === 'en') return raw;
  } catch {
    // Ignore storage errors in restricted browser profiles.
  }
  return 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('en');
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setLocaleState(readStoredLocale());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    document.documentElement.lang = locale;
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage errors.
    }
  }, [locale, hydrated]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      m: MESSAGE_CATALOGS[locale],
      format: formatMessage,
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function LanguageSwitcher() {
  const { locale, setLocale, m } = useI18n();
  return (
    <div
      className="theme-switcher locale-switcher"
      role="group"
      aria-label={m.status.languageLabel}
    >
      {(['en', 'vi'] as const).map((option) => (
        <button
          key={option}
          className={`theme-btn${locale === option ? ' is-active' : ''}`}
          type="button"
          aria-pressed={locale === option}
          onClick={() => setLocale(option)}
        >
          {option.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

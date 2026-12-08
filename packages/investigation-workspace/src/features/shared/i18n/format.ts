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

export function formatDateTime(
  iso: string,
  locale: Locale,
  includeYear = true,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : undefined, {
    ...(includeYear ? { year: 'numeric' as const } : {}),
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(locale === 'vi' ? { hour12: false } : {}),
  }).format(date);
}

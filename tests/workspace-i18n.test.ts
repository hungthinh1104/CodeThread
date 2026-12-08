import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { en } from '../packages/investigation-workspace/src/features/shared/i18n/en.ts';
import {
  formatMessage,
  LOCALE_STORAGE_KEY,
  MESSAGE_CATALOGS,
} from '../packages/investigation-workspace/src/features/shared/i18n/format.ts';
import { vi } from '../packages/investigation-workspace/src/features/shared/i18n/vi.ts';
import { startWorkspaceApp } from './browser/workspace-app.ts';

function extractPlaceholders(template: string): string[] {
  return [
    ...new Set(
      [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!),
    ),
  ].sort();
}

describe('workspace i18n catalogs & formatter', () => {
  it('keeps en and vi sections, keys, values, and placeholders in strict parity', () => {
    const enSections = Object.keys(en).sort();
    const viSections = Object.keys(vi).sort();
    expect(viSections).toEqual(enSections);

    for (const section of enSections as (keyof typeof en)[]) {
      const enGroup = en[section];
      const viGroup = vi[section];
      expect(Object.keys(viGroup).sort()).toEqual(Object.keys(enGroup).sort());

      for (const key of Object.keys(enGroup) as (keyof typeof enGroup)[]) {
        const enValue = enGroup[key] as string;
        const viValue = viGroup[key] as string;
        expect(
          enValue.trim().length,
          `en.${section}.${String(key)}`,
        ).toBeGreaterThan(0);
        expect(
          viValue.trim().length,
          `vi.${section}.${String(key)}`,
        ).toBeGreaterThan(0);
        expect(
          extractPlaceholders(viValue),
          `placeholder parity for ${section}.${String(key)}`,
        ).toEqual(extractPlaceholders(enValue));
      }
    }
    expect(Object.keys(MESSAGE_CATALOGS).sort()).toEqual(['en', 'vi']);
  });

  it('formats template variables and leaves unknown tokens intact', () => {
    expect(
      formatMessage('Verified {verified} of {total} claims', {
        verified: 3,
        total: 4,
      }),
    ).toBe('Verified 3 of 4 claims');
    expect(formatMessage('{count} symbol khớp', { count: 0 })).toBe(
      '0 symbol khớp',
    );
    expect(formatMessage('Keep {unknown} token', {})).toBe(
      'Keep {unknown} token',
    );
  });
});

const repositoryId = '86666666-6666-4666-8666-666666666666';
const source = Buffer.from(
  [
    'export function leaf(value: number) {',
    '  return value + 1;',
    '}',
    '',
    'export function mid(value: number) {',
    '  return leaf(value);',
    '}',
    '',
    'export function entry(value: number) {',
    '  return mid(value);',
    '}',
    '',
  ].join('\n'),
);

describe('workspace i18n switcher (EN / VI)', () => {
  it('switches between EN and VI across panes, tabs, and screens and persists locale in localStorage', async () => {
    const snapshot = await analyzeManifest({
      repositoryId,
      compilerOptions: COMPILER_PROFILE,
      files: [
        {
          path: 'src/pipeline.ts',
          bytes: source,
          sha256: createHash('sha256').update(source).digest('hex'),
        },
      ],
    });

    const app = await startWorkspaceApp(snapshot);
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1360, height: 860 },
      });
      page.setDefaultTimeout(15_000);
      await page.goto(app.origin, { waitUntil: 'domcontentloaded' });

      // Default locale is English
      await page.locator('#explorer-heading').waitFor();
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(
        'en',
      );
      expect(await page.locator('#explorer-heading').innerText()).toBe(
        'Explorer',
      );

      const localeGroup = page.locator('.locale-switcher');
      const enBtn = localeGroup.getByRole('button', {
        name: 'EN',
        exact: true,
      });
      const viBtn = localeGroup.getByRole('button', {
        name: 'VI',
        exact: true,
      });
      expect(await enBtn.getAttribute('aria-pressed')).toBe('true');
      expect(await viBtn.getAttribute('aria-pressed')).toBe('false');

      // Select repository and symbol so Source, Direct connections, and Evidence populate
      await page.getByLabel('Repository and scan').selectOption(repositoryId);
      await page.getByRole('button', { name: /\bmid\b/ }).click();
      await page
        .getByText('Verified declaration excerpt', { exact: true })
        .waitFor();

      // Switch to Vietnamese
      await viBtn.click();
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(
        'vi',
      );
      expect(
        await page.evaluate(
          (key) => localStorage.getItem(key),
          LOCALE_STORAGE_KEY,
        ),
      ).toBe('vi');
      expect(await viBtn.getAttribute('aria-pressed')).toBe('true');
      expect(await enBtn.getAttribute('aria-pressed')).toBe('false');

      // Verify Vietnamese copy across navigation, Explorer, tabs, Source, Direct connections, and Evidence
      expect(await page.locator('#nav-investigate').innerText()).toBe(
        'Điều tra',
      );
      expect(await page.locator('#nav-repositories').innerText()).toBe(
        'Kho mã',
      );
      expect(await page.locator('#explorer-heading').innerText()).toBe(
        'Khám phá',
      );
      expect(await page.locator('#search-heading').innerText()).toBe(
        'Tìm symbol',
      );
      expect(await page.locator('#files-heading').innerText()).toBe(
        'Danh sách file',
      );
      expect(await page.locator('#source-tab').innerText()).toBe('Mã nguồn');
      expect(await page.locator('#trace-tab').innerText()).toContain(
        'Luồng gọi',
      );
      expect(await page.locator('#paths-tab').innerText()).toBe('Đường dẫn');
      expect(await page.locator('#tests-tab').innerText()).toBe('Kiểm thử');
      expect(await page.locator('#evidence-heading').innerText()).toBe(
        'Chứng cứ',
      );

      const sourceText = await page.locator('#source-panel').innerText();
      expect(sourceText).toContain('Đoạn khai báo đã xác thực');
      expect(sourceText).toContain('Kết nối trực tiếp');
      expect(sourceText).toContain('Được gọi bởi');
      expect(sourceText).toContain('Gọi tới');
      expect(sourceText).toContain('export function mid');
      expect(sourceText).toMatch(/SHA-256 [a-f0-9]{64}/i);

      const evidenceText = await page
        .locator('#evidence-inspector')
        .innerText();
      expect(evidenceText).toContain('Chứng cứ khai báo');

      // Verify Trace & Paths tabs reflect Vietnamese
      await page.locator('#trace-tab').click();
      const traceText = await page.locator('#trace-panel').innerText();
      expect(traceText).toContain('Chiều');
      expect(traceText).toContain('Xem vị trí gọi');

      await page.locator('#paths-tab').click();
      const pathsText = await page.locator('#paths-panel').innerText();
      expect(pathsText).toContain('Độ sâu tối đa');
      expect(pathsText).toContain('Tìm đường dẫn');

      // Verify Folder Tree mode in Source inventory (Thư mục)
      const inventory = page.getByRole('region', { name: 'Danh sách file' });
      await inventory
        .getByRole('button', { name: 'Thư mục', exact: true })
        .click();
      await inventory.locator('.folder-tree').waitFor();
      await inventory
        .getByRole('button', { name: /Lọc symbol trong thư mục/ })
        .first()
        .click();
      expect(await page.locator('#symbol-query').inputValue()).toBe('src/');

      // Reload and confirm Vietnamese persists via localStorage
      await page.reload();
      await page.locator('#explorer-heading').waitFor();
      await page.waitForFunction(() => document.documentElement.lang === 'vi');
      expect(await page.locator('#explorer-heading').innerText()).toBe(
        'Khám phá',
      );

      // Navigate to /repositories and confirm Vietnamese Clone/Pull/Subfolder controls render
      await page.locator('#nav-repositories').click();
      await page.locator('#intake-heading').waitFor();
      expect(await page.locator('#intake-heading').innerText()).toBe(
        'Kho mã nguồn',
      );
      expect(await page.locator('#register-repo-heading').innerText()).toBe(
        'Đăng ký kho mã',
      );
      await page
        .getByRole('button', { name: 'Clone từ Git URL', exact: true })
        .click();
      await page.locator('#repo-remote-input').waitFor();
      await page
        .getByRole('button', { name: 'Pull từ Git', exact: true })
        .waitFor();
      await page.locator('#scan-scope-input').waitFor();

      // Switch back to English and verify restoration
      await page
        .locator('.locale-switcher')
        .getByRole('button', { name: 'EN', exact: true })
        .click();
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(
        'en',
      );
      expect(
        await page.evaluate(
          (key) => localStorage.getItem(key),
          LOCALE_STORAGE_KEY,
        ),
      ).toBe('en');
      expect(await page.locator('#intake-heading').innerText()).toBe(
        'Repositories',
      );
      expect(await page.locator('#register-repo-heading').innerText()).toBe(
        'Register repository',
      );
    } finally {
      await browser.close();
      await app.close();
    }
  }, 60_000);
});

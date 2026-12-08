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
import {
  formatActivationResult,
  formatAppliedLimitKey,
  formatCapabilityName,
  formatCoverageStatus,
  formatFileStatus,
  formatProjectStatus,
  formatRejectedKind,
  formatResolutionStatus,
  formatScanState,
  formatServiceState,
  formatSymbolKind,
  formatTestLinkKind,
  formatTestParameterization,
  formatTestStepKind,
  formatTruncationReason,
} from '../packages/investigation-workspace/src/features/shared/i18n/labels.ts';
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

  it('normalizes backend enum keys into human labels across EN and VI with safe fallbacks', () => {
    expect(formatScanState(en, 'succeeded')).toBe('Succeeded');
    expect(formatScanState(vi, 'succeeded')).toBe('Hoàn tất');
    expect(formatScanState(vi, 'queued')).toBe('Đang chờ');

    expect(formatActivationResult(en, 'activated')).toBe('Activated');
    expect(formatActivationResult(vi, 'activated')).toBe('Đang kích hoạt');
    expect(formatActivationResult(vi, 'not_eligible')).toBe('Không kích hoạt');

    expect(formatProjectStatus(en, 'ready')).toBe('Ready');
    expect(formatProjectStatus(vi, 'ready')).toBe('Sẵn sàng');
    expect(formatProjectStatus(vi, 'solution')).toBe('Cấu hình tổng hợp');
    expect(formatProjectStatus(vi, 'invalid')).toBe('Không hợp lệ');
    expect(formatProjectStatus(vi, 'not_analyzed')).toBe('Chưa phân tích');

    expect(formatServiceState(en, 'ready')).toBe('ready');
    expect(formatServiceState(vi, 'ready')).toBe('sẵn sàng');
    expect(formatServiceState(vi, 'unavailable')).toBe('không khả dụng');

    expect(formatResolutionStatus(en, 'exact')).toBe('exact');
    expect(formatResolutionStatus(vi, 'exact')).toBe('chính xác');
    expect(formatResolutionStatus(vi, 'ambiguous')).toBe('mơ hồ');
    expect(formatResolutionStatus(vi, 'unsupported')).toBe('chưa hỗ trợ');

    expect(formatCoverageStatus(en, 'not_analyzed')).toBe('not analyzed');
    expect(formatCoverageStatus(vi, 'full')).toBe('đầy đủ');
    expect(formatCoverageStatus(vi, 'complete')).toBe('đầy đủ');

    expect(formatTruncationReason(vi, 'result_limit')).toBe('giới hạn kết quả');
    expect(formatSymbolKind(en, 'function')).toBe('function');
    expect(formatSymbolKind(vi, 'function')).toBe('hàm');
    expect(formatCapabilityName(vi, 'direct_calls.v1')).toBe(
      'Lời gọi trực tiếp',
    );
    expect(formatAppliedLimitKey(vi, 'maxDepth')).toBe('Độ sâu tối đa');
    expect(formatTestStepKind(vi, 'assertion')).toBe('Kiểm định');
    expect(formatTestLinkKind(vi, 'call')).toBe('Lời gọi');
    expect(formatTestParameterization(vi, 'each')).toBe('Tham số hóa (each)');
    expect(formatRejectedKind(vi, 'claim')).toBe('Nhận định');
    expect(formatFileStatus(vi, 'analyzed')).toBe('đã phân tích');
    expect(formatFileStatus(vi, 'excluded')).toBe('loại trừ');

    // Unknown backend keys fall back cleanly without raw underscores/version tags
    expect(formatCapabilityName(vi, 'custom_feature.v2')).toBe(
      'custom feature',
    );
    expect(formatAppliedLimitKey(vi, 'maxCustomItems')).toBe(
      'Max Custom Items',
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

      // Select repository -> Project Overview map appears before choosing any symbol
      await page.getByLabel('Repository and scan').selectOption(repositoryId);
      await page.locator('.project-overview').waitFor();
      await page
        .locator('.project-overview')
        .getByRole('button', { name: /\bentry\b/ })
        .first()
        .click();
      await page
        .getByText('Verified declaration excerpt', { exact: true })
        .waitFor();

      // Inline Call-Site Lens inside verified source code: click "→ mid" to drill straight down
      await page
        .locator('.code-lens-btn')
        .filter({ hasText: '→ mid' })
        .first()
        .click();
      await page
        .locator('.selected-symbol')
        .getByText('function mid')
        .waitFor();

      // Breadcrumb trail shows entry › mid; switch to Vietnamese and verify
      await page.locator('.investigation-trail').waitFor();
      expect(await page.locator('.investigation-trail').innerText()).toContain(
        'entry',
      );
      expect(await page.locator('.investigation-trail').innerText()).toContain(
        'mid',
      );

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

      // Verify Trace depth selector, grouped relations, layered diagram, and Paths in Vietnamese
      await page.locator('#trace-tab').click();
      const traceText = await page.locator('#trace-panel').innerText();
      expect(traceText).toContain('Chiều');
      expect(traceText).toContain('Độ sâu');
      expect(traceText).toContain('Xem vị trí gọi');
      expect(traceText).toContain('chính xác');
      expect(traceText).toContain('Gọi trực tiếp vào mid');
      expect(traceText).toContain('mid gọi trực tiếp tới');
      expect(traceText).not.toContain('not_analyzed');
      await page.locator('#trace-depth-select').selectOption('1');
      await page.locator('.trace-graph-disclosure summary').click();
      await page.locator('.trace-col-label').first().waitFor();

      // Clicking an edge on TraceGraph opens call-site occurrence evidence in Evidence dock
      await page.locator('.trace-edge').first().click({ force: true });
      await page
        .locator('#evidence-inspector')
        .getByText('Chứng cứ vị trí gọi', { exact: true })
        .waitFor();

      // Quick Jump (Ctrl+K): search "leaf", press Enter to jump directly
      await page.keyboard.press('Control+k');
      await page.locator('#quick-jump-input').waitFor();
      await page.fill('#quick-jump-input', 'leaf');
      await page
        .locator('.quick-jump-item')
        .filter({ hasText: 'leaf' })
        .first()
        .waitFor();
      await page.keyboard.press('Enter');
      await page.locator('.selected-symbol').getByText('hàm leaf').waitFor();

      // Keyboard shortcut "2" switches to Trace tab & syncs symbolId + view=trace into URL
      await page.keyboard.press('2');
      await page.waitForFunction(
        () =>
          window.location.search.includes('symbolId=') &&
          window.location.search.includes('view=trace'),
      );

      // Reload (F5) preserves Vietnamese locale AND deep-linked symbol + Trace tab
      await page.reload();
      await page.locator('#explorer-heading').waitFor();
      await page.waitForFunction(() => document.documentElement.lang === 'vi');
      await page.locator('.selected-symbol').getByText('hàm leaf').waitFor();
      expect(
        await page.locator('#trace-tab').getAttribute('aria-selected'),
      ).toBe('true');

      // Return to Project Overview map in Vietnamese and open mid
      await page.locator('.project-map-return-btn').click();
      await page.locator('.project-overview').waitFor();
      expect(await page.locator('.project-overview').innerText()).toContain(
        'Bản đồ dự án — Bắt đầu đọc từ đâu',
      );
      await page
        .locator('.project-overview')
        .getByRole('button', { name: /\bmid\b/ })
        .first()
        .click();
      await page.locator('.selected-symbol').getByText('hàm mid').waitFor();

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
      await page.locator('.state-badge').first().waitFor();
      const repoScreenText = await page.locator('body').innerText();
      expect(repoScreenText).toMatch(/sẵn sàng/i);
      expect(repoScreenText).toMatch(/hoàn tất/i);
      expect(repoScreenText).toContain('Đang kích hoạt');

      // Navigate to Scan Detail and confirm normalized Vietnamese states & metadata labels
      await page
        .getByRole('link', { name: 'Xem bản quét hiện tại', exact: true })
        .click();
      await page.locator('#scan-lifecycle-heading').waitFor();
      await page.locator('.scan-status-banner').waitFor();
      await page.locator('.relation-resolution').first().waitFor();
      const scanText = await page.locator('body').innerText();
      expect(scanText).toMatch(/hoàn tất/i);
      expect(scanText).toContain('Đang kích hoạt');
      expect(scanText).toMatch(/mã bản quét/i);
      expect(scanText).toContain('Sẵn sàng');
      expect(scanText).not.toContain('Activation:');

      // Return to Repositories and switch back to English to verify restoration
      await page.locator('#nav-repositories').click();
      await page.locator('#intake-heading').waitFor();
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

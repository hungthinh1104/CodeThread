import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { startWorkspaceApp } from './browser/workspace-app.ts';

const repositoryId = '89999999-9999-4999-8999-999999999999';
const source = Buffer.from(
  [
    'export function entry(dyn: unknown, value: number) {',
    '  return (dyn as (n: number) => number)(value);',
    '}',
    '',
  ].join('\n'),
);

const snapshot = await analyzeManifest({
  repositoryId,
  compilerOptions: COMPILER_PROFILE,
  files: [
    {
      path: 'src/uncertain.ts',
      bytes: source,
      sha256: createHash('sha256').update(source).digest('hex'),
    },
  ],
});

describe('Audit regressions: Investigation Workspace UI', () => {
  it('H-08, H-09, M-09: keeps SourcePanel visible on inline uncertain lens click, recovers expired sessions via reconnect button, and shows test-specific empty filter copy', async () => {
    const app = await startWorkspaceApp(snapshot);
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);

    try {
      // Intercept first /api/workspace/open to simulate an already-expired workspace session for H-09
      let openCount = 0;
      await page.route('**/api/workspace/open', async (route) => {
        openCount += 1;
        const response = await route.fetch();
        const body = (await response.json()) as {
          workspace: { expiresAt: string };
        };
        if (openCount === 1) {
          body.workspace.expiresAt = new Date(Date.now() - 5_000).toISOString();
        }
        await route.fulfill({ response, json: body });
      });

      await page.goto(app.origin, { waitUntil: 'domcontentloaded' });
      await page.getByLabel('Repository and scan').selectOption(repositoryId);

      // H-09: expired status bar renders an interactive reconnect button that re-opens the scan
      const reconnectBtn = page.getByRole('button', {
        name: /Session expired/i,
      });
      await reconnectBtn.waitFor();
      await reconnectBtn.click();
      await page.locator('.status-expiry').waitFor();
      expect(openCount).toBe(2);

      // Select `entry` symbol from Explorer
      await page
        .getByRole('button', { name: /entry.*function/ })
        .first()
        .click();
      await page.locator('#source-panel .source-excerpt').waitFor();

      // H-08: clicking inline uncertain lens opens Inspector while keeping SourcePanel visible
      const lens = page.locator('#source-panel .code-lens-btn').first();
      await lens.waitFor();
      await lens.click();
      await page.locator('#evidence-inspector .evidence-card').waitFor();
      expect(await page.locator('#source-panel .source-excerpt').count()).toBe(
        1,
      );
      expect(
        await page.locator('#source-panel .source-excerpt').isVisible(),
      ).toBe(true);

      // M-09: TestsPanel empty filter shows test-specific message, not file-inventory copy
      await page.locator('#tests-tab').click();
      await page.locator('#tests-panel input[type="search"]').fill('nomatch');
      await page
        .locator('#tests-panel form.inline-filter-form button[type="submit"]')
        .click();
      const emptyMsg = page
        .locator('#tests-panel')
        .getByText(/No static tests match/i);
      await emptyMsg.waitFor();
      expect(
        await page
          .locator('#tests-panel')
          .getByText(/No files on this page/i)
          .count(),
      ).toBe(0);
    } finally {
      await context.close();
      await browser.close();
      await app.close();
    }
  }, 90_000);
});

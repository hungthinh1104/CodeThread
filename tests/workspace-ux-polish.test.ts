import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { tokenizeCodeLines } from '../packages/investigation-workspace/src/features/investigation/syntax-highlight.ts';
import { startWorkspaceApp } from './browser/workspace-app.ts';

describe('Warm Graphite TS/JS syntax tokenizer', () => {
  it('preserves every source character across multi-line comments, template interpolations, strings, types, numbers, and decorators', () => {
    const lines = [
      '/* multi-line',
      '   block comment */',
      '@Injectable',
      'export async function greet(name: string, cfg: ConfigBox): Promise<number> {',
      '  const MAX_RETRIES = 3_000; // trailing comment',
      '  const msg = `Hello ${name} "quoted" \\`escaped\\``;',
      '  const ok = true && name !== null ? 0xff : 1.5e2;',
      '  return ok + MAX_RETRIES;',
      '}',
    ];

    const tokenized = tokenizeCodeLines(lines);
    expect(tokenized).not.toBeNull();
    expect(tokenized!).toHaveLength(lines.length);

    // Lossless character preservation invariant
    lines.forEach((line, index) => {
      const joined = tokenized![index]!.map((tok) => tok.text).join('');
      expect(joined).toBe(line);
    });

    // Multi-line block comment stays comment across both lines
    expect(tokenized![0]![0]).toEqual({
      kind: 'comment',
      text: '/* multi-line',
    });
    expect(tokenized![1]![0]).toEqual({
      kind: 'comment',
      text: '   block comment */',
    });

    // Decorator, keyword, built-in & PascalCase types, ALL_CAPS constant stays plain
    expect(tokenized![2]).toContainEqual({
      kind: 'decorator',
      text: '@Injectable',
    });
    expect(tokenized![3]).toContainEqual({ kind: 'keyword', text: 'export' });
    expect(tokenized![3]).toContainEqual({ kind: 'type', text: 'string' });
    expect(tokenized![3]).toContainEqual({ kind: 'type', text: 'ConfigBox' });
    expect(tokenized![3]).toContainEqual({ kind: 'type', text: 'Promise' });
    expect(tokenized![4]).toContainEqual({ kind: 'number', text: '3_000' });
    expect(tokenized![4]).toContainEqual({
      kind: 'comment',
      text: '// trailing comment',
    });
    expect(
      tokenized![4]!.some(
        (tok) => tok.kind === 'type' && tok.text === 'MAX_RETRIES',
      ),
    ).toBe(false);

    // Template literal highlights string parts while keeping interpolation expression tokens distinct
    expect(tokenized![5]).toContainEqual({ kind: 'string', text: '`Hello ' });
    expect(tokenized![5]).toContainEqual({ kind: 'plain', text: '${name}' });

    // Literals and hex/exponent numbers
    expect(tokenized![6]).toContainEqual({ kind: 'literal', text: 'true' });
    expect(tokenized![6]).toContainEqual({ kind: 'literal', text: 'null' });
    expect(tokenized![6]).toContainEqual({ kind: 'number', text: '0xff' });
    expect(tokenized![6]).toContainEqual({ kind: 'number', text: '1.5e2' });
  });

  it('bails out cleanly to null for oversized files', () => {
    const huge = Array.from({ length: 3005 }, () => 'const x = 1;');
    expect(tokenizeCodeLines(huge)).toBeNull();
  });
});

const repositoryId = '87777777-7777-4777-8777-777777777777';
const source = Buffer.from(
  [
    '// Verified static example',
    'export function helper(label: string): number {',
    '  return label.length + 42;',
    '}',
    '',
    'export function entry(name: string): number {',
    '  return helper(`hi ${name}`);',
    '}',
    '',
    'export function isolated(): boolean {',
    '  return true;',
    '}',
    '',
  ].join('\n'),
);

describe('Investigation Workspace UX polish (Level 1 + Level 2)', () => {
  it('renders empty-state CTA, guards inactive tab shortcuts, supports ? shortcuts guide, syntax highlights excerpts, zooms TraceGraph, and hides Explain path on zero paths', async () => {
    const snapshot = await analyzeManifest({
      repositoryId,
      compilerOptions: COMPILER_PROFILE,
      files: [
        {
          path: 'src/polish.ts',
          bytes: source,
          sha256: createHash('sha256').update(source).digest('hex'),
        },
      ],
    });

    const app = await startWorkspaceApp(snapshot, {
      ai: {
        status: {
          enabled: true,
          provider: 'openai_compatible',
          model: 'mock-v1',
          locality: 'local',
        },
      },
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      page.setDefaultTimeout(20_000);
      await page.goto(app.origin, { waitUntil: 'domcontentloaded' });

      // Wait for client hydration (repositories fetched via useEffect)
      await page
        .locator(`#repository-select option[value="${repositoryId}"]`)
        .waitFor({ state: 'attached' });

      // Empty-state primary CTA links directly to /repositories
      const cta = page.locator('#source-panel .empty-state-cta');
      await cta.waitFor();
      expect(await cta.getAttribute('href')).toBe('/repositories');

      // Level 1: number shortcuts 1-5 are ignored when no workspace/scan is open
      await page.keyboard.press('2');
      expect(
        await page.locator('#source-tab').getAttribute('aria-selected'),
      ).toBe('true');

      // Level 2: '?' opens ShortcutsDialog and Escape closes it
      await page.keyboard.press('?');
      const shortcutsDialog = page.locator('#shortcuts-dialog');
      await shortcutsDialog.waitFor();
      expect(await shortcutsDialog.innerText()).toContain('Ctrl+K');
      await page.keyboard.press('Escape');
      await shortcutsDialog.waitFor({ state: 'hidden' });

      // Trigger button in status bar also opens ShortcutsDialog
      await page.locator('#shortcuts-help-trigger').click();
      await shortcutsDialog.waitFor();
      await page
        .locator('#shortcuts-dialog')
        .getByRole('button', { name: 'Done' })
        .click();
      await shortcutsDialog.waitFor({ state: 'hidden' });

      // Open scan & choose `entry`
      await page.getByLabel('Repository and scan').selectOption(repositoryId);
      await page
        .getByRole('button', { name: /entry.*function/ })
        .first()
        .click();
      await page.locator('#source-panel .source-excerpt').waitFor();

      // Level 2: Syntax highlighting renders semantic token classes without altering source text
      const excerptPre = page.locator('#source-panel .source-excerpt pre');
      expect(await excerptPre.locator('.tok-keyword').count()).toBeGreaterThan(
        0,
      );
      expect(await excerptPre.locator('.tok-type').count()).toBeGreaterThan(0);
      expect(await excerptPre.locator('.tok-string').count()).toBeGreaterThan(
        0,
      );
      expect(await excerptPre.innerText()).toContain(
        'export function entry(name: string): number',
      );

      // Level 2: TraceGraph zoom controls scale SVG width cleanly
      await page.locator('#trace-tab').click();
      await page.locator('.trace-graph-disclosure summary').click();
      const svg = page.locator('svg.trace-graph');
      await svg.waitFor();
      const baseWidth = Number(await svg.getAttribute('width'));
      expect(baseWidth).toBeGreaterThan(0);

      await page.getByRole('button', { name: 'Zoom in diagram' }).click();
      const zoomedWidth = Number(await svg.getAttribute('width'));
      expect(zoomedWidth).toBeGreaterThan(baseWidth);
      expect(
        await page
          .getByRole('button', { name: 'Reset diagram zoom to 100%' })
          .innerText(),
      ).toBe('115%');

      await page
        .getByRole('button', { name: 'Reset diagram zoom to 100%' })
        .click();
      expect(Number(await svg.getAttribute('width'))).toBe(baseWidth);

      // Level 1: Paths tab hides "Explain path" when 0 exact paths exist (entry -> isolated)
      await page.locator('#paths-tab').click();
      await page
        .locator('#paths-panel')
        .getByRole('button', { name: /isolated/ })
        .click();
      await page
        .locator('#paths-panel')
        .getByText(/No exact static path found/i)
        .waitFor();
      expect(
        await page
          .locator('#paths-panel')
          .getByRole('button', { name: 'Explain path' })
          .count(),
      ).toBe(0);
    } finally {
      await browser.close();
      await app.close();
    }
  }, 90_000);
});

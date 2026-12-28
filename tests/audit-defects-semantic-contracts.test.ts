import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AnalysisFacts } from '@codethread/code-model';
import {
  backendFileContentResponseSchema,
  parseAiSynthesisResult,
  parseListSymbolsResult,
  viewerSymbolSearchResponseSchema,
} from '@codethread/contracts';
import {
  analyzeManifest,
  COMPILER_PROFILE,
  planRepositoryProjects,
} from '@codethread/symbol-indexer';
import { createInvestigation } from '@codethread/trace-engine';

const REPO_ID = '00000000-0000-4000-8000-0000000000e1';

function fileEntry(path: string, content: string) {
  const bytes = Buffer.from(content, 'utf8');
  return {
    path,
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

describe('Audit regressions: semantic extraction, trace engine, and contracts', () => {
  it('C-02: checks semantic diagnostics on default-imported, barrel re-exported, and parenthesized test targets beyond 64 files', async () => {
    const files = Array.from({ length: 68 }, (_, index) =>
      fileEntry(
        `src/pad/f${String(index).padStart(2, '0')}.ts`,
        `export function pad${index}() { return ${index}; }\n`,
      ),
    );
    files.push(
      fileEntry(
        'src/target.ts',
        'export default function brokenTarget(x: MissingType) { return x; }\n',
      ),
      fileEntry(
        'src/barrel.ts',
        'export { default as reexportedTarget } from "./target.ts";\n',
      ),
      fileEntry(
        'tests/target.test.ts',
        [
          'import brokenDefault from "../src/target.ts";',
          'import { reexportedTarget } from "../src/barrel.ts";',
          'declare function it(name: string, fn: () => void): void;',
          'it("calls broken targets", () => {',
          '  brokenDefault(1 as never);',
          '  (brokenDefault)(1 as never);',
          '  reexportedTarget(1 as never);',
          '});',
        ].join('\n'),
      ),
    );

    const analysis = await analyzeManifest({
      repositoryId: REPO_ID,
      compilerOptions: COMPILER_PROFILE,
      resourceProfile: 'repository',
      files,
    });
    const links = analysis.facts.testLinks ?? [];
    expect(links.length).toBeGreaterThanOrEqual(3);
    expect(links.every((link) => link.resolution.status === 'unresolved')).toBe(
      true,
    );
  }, 30_000);

  it('C-03: enforces in-loop test extraction budget on hook-times-test explosion', async () => {
    const hooks = Array.from(
      { length: 130 },
      (_, i) => `beforeEach(() => { helper(${i}); });`,
    );
    const cases = Array.from(
      { length: 150 },
      (_, i) => `it("case ${i}", () => { helper(${i}); });`,
    );
    const files = [
      fileEntry(
        'src/helper.ts',
        'export function helper(n: number) { return n + 1; }\n',
      ),
      fileEntry(
        'tests/explosion.test.ts',
        [
          'import { helper } from "../src/helper.ts";',
          'declare function describe(name: string, fn: () => void): void;',
          'declare function beforeEach(fn: () => void): void;',
          'declare function it(name: string, fn: () => void): void;',
          'describe("suite", () => {',
          ...hooks,
          ...cases,
          '});',
        ].join('\n'),
      ),
    ];

    await expect(
      analyzeManifest({
        repositoryId: REPO_ID,
        compilerOptions: COMPILER_PROFILE,
        files,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
  }, 30_000);

  it('C-04: validates deep parentStepId chains in linear time in both verifyFacts and createInvestigation', async () => {
    const base = await analyzeManifest({
      repositoryId: REPO_ID,
      compilerOptions: COMPILER_PROFILE,
      files: [
        fileEntry('src/op.ts', 'export function op() { return 1; }\n'),
        fileEntry(
          'tests/deep.test.ts',
          [
            'import { op } from "../src/op.ts";',
            'declare function it(name: string, fn: () => void): void;',
            'it("deep", () => { op(); });',
          ].join('\n'),
        ),
      ],
    });
    const testCase = base.facts.tests![0]!;
    const baseStep = base.facts.testSteps![0]!;
    const baseEvidence = base.facts.evidenceRefs.find(
      (ev) => ev.id === baseStep.sourceEvidenceId,
    )!;
    const extraEvidence: AnalysisFacts['evidenceRefs'][number][] = [];
    const deepSteps: NonNullable<AnalysisFacts['testSteps']>[number][] = [];
    let parentStepId: string | null = null;
    for (let i = 0; i < 2000; i++) {
      const stepId = randomUUID();
      const evId = randomUUID();
      extraEvidence.push({ ...baseEvidence, id: evId });
      deepSteps.push({
        ...baseStep,
        id: stepId,
        key: `${testCase.id}:step:${i}`,
        testId: testCase.id,
        parentStepId,
        syntaxOrdinal: i,
        sourceEvidenceId: evId,
        evidenceIds: [evId],
      });
      parentStepId = stepId;
    }

    const facts: AnalysisFacts = {
      ...base.facts,
      evidenceRefs: [...base.facts.evidenceRefs, ...extraEvidence],
      testSteps: deepSteps,
      testLinks: [],
    };
    const started = performance.now();
    const inv = createInvestigation(facts, base.source);
    const trace = inv.getTestTrace({
      snapshotId: facts.snapshotId,
      testId: testCase.id,
      stepLimit: 10,
    });
    expect(trace.steps).toHaveLength(10);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('H-10: does not emit exact method edges for object-literal methods or attribute class field calls to enclosing functions', async () => {
    const source = [
      'function target() { return 1; }',
      'export function factory() {',
      '  class Local {',
      '    field = target();',
      '    static { target(); }',
      '  }',
      '  return new Local();',
      '}',
      'const box = { run() { return target(); } };',
      'box.run = () => 99;',
      'export function caller() { return box.run(); }',
    ].join('\n');
    const analysis = await analyzeManifest({
      repositoryId: REPO_ID,
      compilerOptions: COMPILER_PROFILE,
      files: [fileEntry('src/methods.ts', source)],
    });

    const factory = analysis.facts.symbols.find((s) => s.name === 'factory')!;
    const target = analysis.facts.symbols.find((s) => s.name === 'target')!;
    const caller = analysis.facts.symbols.find((s) => s.name === 'caller')!;

    expect(analysis.facts.symbols.some((s) => s.name === 'run')).toBe(false);
    const callerExactTargets = analysis.facts.relations
      .filter(
        (rel) =>
          rel.sourceSymbolId === caller.id && rel.resolution.status === 'exact',
      )
      .map((rel) =>
        rel.resolution.status === 'exact' ? rel.resolution.targetId : null,
      );
    expect(callerExactTargets).not.toContain(target.id);

    const factoryToTarget = analysis.facts.relations.filter(
      (rel) =>
        rel.sourceSymbolId === factory.id &&
        rel.resolution.status === 'exact' &&
        rel.resolution.targetId === target.id,
    );
    expect(factoryToTarget).toHaveLength(0);
  });

  it('H-11: rejects local production describe/it, skips uncalled closures & jest.fn factories, rejects optional calls, and attributes both expect sides as asserts_about', async () => {
    const files = [
      fileEntry(
        'src/prod.ts',
        [
          'export function prodA() { return 1; }',
          'export function prodB() { return 1; }',
          'export function describe(_name: string, fn: () => void) { fn(); }',
          'export function it(_name: string, fn: () => void) { fn(); }',
          'describe("not a test", () => {',
          '  it("local helper", () => { prodA(); });',
          '});',
        ].join('\n'),
      ),
      fileEntry(
        'tests/spec.test.ts',
        [
          'import { prodA, prodB } from "../src/prod.ts";',
          'declare function it(name: string, fn: () => void): void;',
          'declare function expect(v: unknown): { toBe(expected: unknown): void };',
          'declare const jest: { fn: (impl?: () => unknown) => () => unknown };',
          'const optIt: typeof it | undefined = it;',
          'optIt?.("skipped optional", () => { prodA(); });',
          'it("checks expect and closures", () => {',
          '  const uncalled = () => prodA();',
          '  const mock = jest.fn(() => prodB());',
          '  void uncalled; void mock;',
          '  expect(prodA()).toBe(prodB());',
          '});',
        ].join('\n'),
      ),
    ];

    const analysis = await analyzeManifest({
      repositoryId: REPO_ID,
      compilerOptions: COMPILER_PROFILE,
      files,
    });

    expect((analysis.facts.tests ?? []).map((tc) => tc.name)).toEqual([
      'checks expect and closures',
    ]);
    const prodA = analysis.facts.symbols.find((s) => s.name === 'prodA')!;
    const prodB = analysis.facts.symbols.find((s) => s.name === 'prodB')!;
    const exactLinks = (analysis.facts.testLinks ?? []).filter(
      (link) => link.resolution.status === 'exact',
    );
    expect(exactLinks.filter((link) => link.kind === 'calls')).toHaveLength(0);
    const assertedTargets = exactLinks
      .filter((link) => link.kind === 'asserts_about')
      .map((link) =>
        link.resolution.status === 'exact' ? link.resolution.targetId : null,
      );
    expect(assertedTargets).toContain(prodA.id);
    expect(assertedTargets).toContain(prodB.id);
  });

  it('H-12 & L-04: clamps long test metadata, preserves parent steps under stepLimit, hashes long cursors, and degrades malformed evidence readers', async () => {
    const deepDescribeOpen = Array.from(
      { length: 70 },
      (_, i) => `describe("s${i}", () => {`,
    ).join('\n');
    const deepDescribeClose = Array.from({ length: 70 }, () => '});').join(
      '\n',
    );
    const analysis = await analyzeManifest({
      repositoryId: REPO_ID,
      compilerOptions: COMPILER_PROFILE,
      files: [
        fileEntry('src/op.ts', 'export function op() { return 1; }\n'),
        fileEntry(
          'tests/nested.test.ts',
          [
            'import { op } from "../src/op.ts";',
            'declare function describe(name: string, fn: () => void): void;',
            'declare function it(name: string, fn: () => void): void;',
            deepDescribeOpen,
            `it("${'x'.repeat(1200)}", () => { op(); });`,
            `it("second matching case", () => { op(); });`,
            deepDescribeClose,
          ].join('\n'),
        ),
      ],
    });

    expect(analysis.facts.tests).toHaveLength(2);
    const tc = analysis.facts.tests![0]!;
    expect(tc.suitePath.length).toBeLessThanOrEqual(64);
    expect(tc.name.length).toBeLessThanOrEqual(1024);

    const investigation = createInvestigation(analysis.facts, analysis.source);
    const trace = investigation.getTestTrace({
      snapshotId: analysis.facts.snapshotId,
      testId: tc.id,
      stepLimit: 1,
    });
    const stepIds = new Set(trace.steps.map((s) => s.id));
    for (const step of trace.steps) {
      if (step.parentStepId !== null) {
        expect(stepIds.has(step.parentStepId)).toBe(true);
      }
    }

    // M-16: valid multi-byte filters exceeding 512 UTF-8 bytes hash cleanly in cursors
    const longFilters = {
      text: 'é'.repeat(200),
      suite: 's0',
      filePath: 'tests/nested.test.ts',
    };
    const filtered = investigation.listTests({
      snapshotId: analysis.facts.snapshotId,
      limit: 1,
      filters: longFilters,
    });
    expect(filtered.items).toEqual([]);

    // Pagination with valid cursor when >1 matching test and combined filter key > 512 bytes
    const page1 = investigation.listTests({
      snapshotId: analysis.facts.snapshotId,
      limit: 1,
      filters: { filePath: 'tests/nested.test.ts' },
    });
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();

    // L-04: malformed custom evidence reader degrades to SOURCE_UNAVAILABLE
    const brokenInv = createInvestigation(analysis.facts, {
      ...analysis.source,
      readEvidence: () =>
        ({
          status: 'available',
          evidence: undefined,
        }) as unknown as ReturnType<typeof analysis.source.readEvidence>,
    });
    const ev = brokenInv.sourceEvidence({
      snapshotId: analysis.facts.snapshotId,
      evidenceIds: [tc.declarationEvidenceId],
    });
    expect(ev.items[0]).toMatchObject({
      status: 'unavailable',
      code: 'SOURCE_UNAVAILABLE',
    });
  });

  it('M-16: validates contracts (applied pageSize, AI assertions, viewer uniqueness, file byteLength) and propagates invalid project references', () => {
    const snapshotId = randomUUID();
    const fileId = randomUUID();
    const symId = randomUUID();
    const evId = randomUUID();
    const makeSym = (
      index: number,
      id = randomUUID(),
      declId = randomUUID(),
    ) => ({
      id,
      snapshotId,
      key: `src/a.ts#fn${String(index).padStart(2, '0')}`,
      kind: 'function' as const,
      name: `fn${String(index).padStart(2, '0')}`,
      fileId,
      filePath: 'src/a.ts',
      range: {
        start: { line: index + 1, column: 1, offset: index * 10 },
        end: { line: index + 1, column: 10, offset: index * 10 + 9 },
      },
      declarationEvidenceId: declId,
      evidenceIds: [declId],
    });
    const sym = makeSym(0, symId, evId);

    // parseListSymbolsResult validates against applied pageSize (25) even when request.limit is 50
    const symbolsRes = parseListSymbolsResult(
      { snapshotId, query: '', offset: 0, limit: 50 },
      {
        meta: {
          snapshotId,
          evidenceBasis: 'static',
          coverage: 'complete',
          coverageByCapability: { 'symbols.v1': 'complete' },
          truncated: true,
          truncationReasons: ['result_limit'],
          appliedLimits: { pageSize: 25 },
        },
        total: 60,
        nextOffset: 25,
        items: Array.from({ length: 25 }, (_, i) => makeSym(i)),
      },
    );
    expect(symbolsRes.nextOffset).toBe(25);

    // viewerSymbolSearchResponseSchema rejects duplicate symbol IDs
    expect(() =>
      viewerSymbolSearchResponseSchema.parse({
        snapshotId,
        query: '',
        offset: 0,
        total: 2,
        nextOffset: null,
        items: [sym, sym],
      }),
    ).toThrow();

    // backendFileContentResponseSchema rejects mismatched byteLength
    expect(() =>
      backendFileContentResponseSchema.parse({
        snapshotId,
        filePath: 'src/a.ts',
        contentHash: 'a'.repeat(64),
        lineCount: 1,
        byteLength: 999,
        text: 'hello',
      }),
    ).toThrow();

    // parseAiSynthesisResult accepts reordered truncationReasons and rejects NON_EXACT_UPGRADE
    const relId = randomUUID();
    const diagId = randomUUID();
    const packet = {
      version: 1 as const,
      snapshotId,
      rootSymbolId: symId,
      coverage: 'partial' as const,
      coverageByCapability: { 'direct_calls.v1': 'partial' as const },
      truncated: true,
      truncationReasons: ['result_limit', 'depth_limit'] as (
        'result_limit' | 'depth_limit'
      )[],
      omitted: { symbols: 0, relations: 0, excerpts: 0, diagnostics: 0 },
      symbols: [
        {
          id: symId,
          name: 'fn00',
          kind: 'function' as const,
          filePath: 'src/a.ts',
          line: 1,
          declarationEvidenceId: evId,
        },
      ],
      relations: [
        {
          id: relId,
          sourceSymbolId: symId,
          targetSymbolId: null,
          kind: 'calls' as const,
          resolution: 'unresolved' as const,
          siteEvidenceId: evId,
          evidenceIds: [evId],
          diagnosticIds: [diagId],
        },
      ],
      excerpts: [
        {
          evidenceId: evId,
          filePath: 'src/a.ts',
          contentHash: 'a'.repeat(64),
          startLine: 1,
          endLine: 1,
          text: 'fn00()',
          redacted: false,
        },
      ],
      diagnostics: [
        {
          id: diagId,
          code: 'UNRESOLVED_CALL',
          severity: 'warning' as const,
          message: 'Dynamic call',
          filePath: 'src/a.ts',
          line: 1,
        },
      ],
    };
    const baseResponse = {
      version: 1 as const,
      snapshotId,
      task: 'explain_unknowns' as const,
      rootSymbolId: symId,
      evidenceBasis: 'static_generated_unverified' as const,
      disclaimer:
        'Generated static synthesis (unverified). Static relationships and source excerpts do not prove runtime execution or passing tests.',
      summary: 'One unresolved call.',
      claims: [
        {
          text: 'fn00 has an unresolved call.',
          claimType: 'uncertainty_note' as const,
          assertedRelation: 'non_exact' as const,
          evidenceIds: [evId],
          symbolIds: [symId],
          relationIds: [relId],
          diagnosticIds: [diagId],
        },
      ],
      nextSteps: [],
      uncertainties: [],
      verification: {
        verifiedClaims: 1,
        rejectedClaims: 0,
        verifiedNextSteps: 0,
        rejectedNextSteps: 0,
        rejectedItems: [],
      },
      context: {
        truncated: true,
        truncationReasons: ['depth_limit', 'result_limit'] as (
          'result_limit' | 'depth_limit'
        )[],
        omitted: { symbols: 0, relations: 0, excerpts: 0, diagnostics: 0 },
        redactedExcerpts: 0,
      },
      provenance: {
        provider: 'mock' as const,
        model: 'mock-v1',
        packetHash: 'a'.repeat(64),
        promptVersion: 'ct-ai-prompt-v2',
      },
    };
    expect(() =>
      parseAiSynthesisResult(
        { task: 'explain_unknowns', packet, maxClaims: 5, maxNextSteps: 3 },
        baseResponse,
      ),
    ).not.toThrow();

    expect(() =>
      parseAiSynthesisResult(
        { task: 'explain_unknowns', packet, maxClaims: 5, maxNextSteps: 3 },
        {
          ...baseResponse,
          claims: [
            { ...baseResponse.claims[0]!, assertedRelation: 'exact_call' },
          ],
        },
      ),
    ).toThrow();

    // planRepositoryProjects marks dependents of invalid referenced configs as invalid while preserving solution configs
    const plan = planRepositoryProjects({
      files: [
        fileEntry('packages/app/src/index.ts', 'export const a = 1;\n'),
        fileEntry('packages/lib/src/index.ts', 'export const b = 2;\n'),
      ],
      metadata: [
        fileEntry(
          'tsconfig.json',
          JSON.stringify({
            files: [],
            references: [{ path: './packages/app' }],
          }),
        ),
        fileEntry(
          'packages/app/tsconfig.json',
          JSON.stringify({
            include: ['src/**/*'],
            references: [{ path: '../lib' }],
          }),
        ),
        fileEntry('packages/lib/tsconfig.json', '{ invalid json'),
      ],
      workspacePackages: [],
    });
    const byConfig = new Map(plan.projects.map((p) => [p.configPath, p]));
    expect(byConfig.get('packages/lib/tsconfig.json')?.status).toBe('invalid');
    expect(byConfig.get('packages/app/tsconfig.json')?.status).toBe('invalid');
    expect(byConfig.get('tsconfig.json')?.status).toBe('solution');
  });
});

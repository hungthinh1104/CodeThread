import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { createInvestigation } from '@codethread/trace-engine';

const repositoryId = '00000000-0000-4000-8000-000000000083';

function sourceFile(path: string, source: string) {
  const bytes = new TextEncoder().encode(source);
  return {
    path,
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

describe('ADR-0013 static Jest/Vitest test extractor and Visual Test Trace', () => {
  it('extracts suites, hooks, phased steps, mocks, assertions, and exact test-to-code links without executing code', async () => {
    const prod = sourceFile(
      'src/calc.ts',
      [
        'export function normalize(n: number) { return Math.abs(n); }',
        'export class Calculator {',
        '  add(a: number, b: number) { return normalize(a) + normalize(b); }',
        '}',
        'export const doubleValue = (n: number) => normalize(n) * 2;',
        '',
      ].join('\n'),
    );
    const testSource = sourceFile(
      'tests/calc.test.ts',
      [
        "import { Calculator, doubleValue, normalize } from '../src/calc.js';",
        'declare function describe(name: string, fn: () => void): void;',
        'declare function beforeEach(fn: () => void): void;',
        'declare function afterEach(fn: () => void): void;',
        'declare function it(name: string, fn: () => void): void;',
        'declare function expect(value: unknown): { toBe(expected: unknown): void };',
        'declare const jest: { spyOn(target: object, method: string): { mockRestore(): void } };',
        "describe('Calculator suite', () => {",
        '  let calc: Calculator;',
        '  beforeEach(() => {',
        '    calc = new Calculator();',
        '    jest.spyOn(calc, "add");',
        '  });',
        "  it('adds normalized numbers', () => {",
        '    const sum = calc.add(2, 3);',
        '    expect(sum).toBe(5);',
        '    expect(doubleValue(3)).toBe(6);',
        '  });',
        '  afterEach(() => {',
        '    normalize(0);',
        '  });',
        '});',
        '',
      ].join('\n'),
    );

    const snapshot = await analyzeManifest({
      repositoryId,
      compilerOptions: COMPILER_PROFILE,
      files: [prod, testSource],
    });
    expect(snapshot.facts.coverageByCapability['test_behavior.v1']).toBe(
      'partial',
    );
    expect(snapshot.facts.tests).toHaveLength(1);
    const investigation = createInvestigation(snapshot.facts, snapshot.source);

    const listed = investigation.listTests({
      snapshotId: snapshot.facts.snapshotId,
      limit: 20,
      filters: { suite: 'Calculator' },
    });
    expect(listed.items).toHaveLength(1);
    const testCase = listed.items[0]!;
    expect(testCase.name).toBe('adds normalized numbers');
    expect(testCase.suitePath).toEqual(['Calculator suite']);
    expect(testCase.parameterization).toBe('none');
    expect(testCase.caseKey).toBeNull();

    const trace = investigation.getTestTrace({
      snapshotId: snapshot.facts.snapshotId,
      testId: testCase.id,
    });
    expect(trace.meta.evidenceBasis).toBe('static');
    expect(trace.steps.map((s) => `${s.phase}:${s.kind}`)).toEqual([
      'beforeEach:setup',
      'beforeEach:mock',
      'testBody:action',
      'testBody:assertion',
      'testBody:assertion',
      'afterEach:teardown',
    ]);
    expect(trace.links.map((l) => `${l.kind}:${l.resolution.status}`)).toEqual([
      'mocks:exact',
      'calls:exact',
      'asserts_about:exact',
      'calls:exact',
    ]);
    const tracedNames = trace.symbols.map((s) => s.name).sort();
    expect(tracedNames).toEqual(['add', 'doubleValue', 'normalize']);
    // Includes 1-hop production relation add -> normalize
    expect(trace.relations.some((r) => r.resolution.status === 'exact')).toBe(
      true,
    );

    const related = investigation.relatedProductionSymbols({
      snapshotId: snapshot.facts.snapshotId,
      testId: testCase.id,
      limit: 20,
    });
    expect(related.items.map((item) => item.symbol.name).sort()).toEqual([
      'add',
      'doubleValue',
      'normalize',
    ]);

    const addSymbol = snapshot.facts.symbols.find((s) => s.name === 'add')!;
    const reverse = investigation.findTestsForSymbol({
      snapshotId: snapshot.facts.snapshotId,
      symbolId: addSymbol.id,
      limit: 20,
    });
    expect(reverse.items).toHaveLength(1);
    expect(reverse.items[0]!.test.id).toBe(testCase.id);
    expect(reverse.items[0]!.links).toHaveLength(2); // mocks + calls
  }, 20000);

  it('marks dynamic and parameterized .each tests honestly and leaves code-only snapshots unchanged', async () => {
    const codeOnly = await analyzeManifest({
      repositoryId,
      compilerOptions: COMPILER_PROFILE,
      files: [
        sourceFile('src/only.ts', 'export function ping() { return 1; }\n'),
      ],
    });
    expect(codeOnly.facts.tests).toBeUndefined();
    expect(codeOnly.facts.coverageByCapability['test_behavior.v1']).toBe(
      'not_analyzed',
    );
    const invOnly = createInvestigation(codeOnly.facts, codeOnly.source);
    expect(
      invOnly.listTests({ snapshotId: codeOnly.facts.snapshotId, limit: 10 })
        .items,
    ).toEqual([]);

    const paramTest = await analyzeManifest({
      repositoryId,
      compilerOptions: COMPILER_PROFILE,
      files: [
        sourceFile(
          'src/math.ts',
          'export function inc(x: number) { return x + 1; }\n',
        ),
        sourceFile(
          'tests/math.test.ts',
          [
            "import { inc } from '../src/math.js';",
            'declare const it: { each(cases: number[]): (name: string, fn: (n: number) => void) => void };',
            "it.each([1, 2])('increments %d', (n) => { inc(n); });",
            '',
          ].join('\n'),
        ),
      ],
    });
    expect(paramTest.facts.tests).toHaveLength(1);
    expect(paramTest.facts.tests![0]!.parameterization).toBe('static');
    expect(paramTest.facts.tests![0]!.caseKey).not.toBeNull();
  }, 20000);
});

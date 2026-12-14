import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { createInvestigation } from '@codethread/trace-engine';
import { libraries } from '../packages/symbol-indexer/src/compiler-libraries.ts';
import { createMockProvider, redactSecrets } from '../scripts/ai/index.ts';
import { BackendAiService } from '../scripts/backend/ai-service.ts';
import type { AiProjectionReader } from '../scripts/backend/ai-service.ts';
import { uuid } from '../scripts/backend/config.ts';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Latent bug regressions across indexer, AI, and backend', () => {
  it('loads ES5 default compiler library lib.d.ts without rejecting it', () => {
    const loaded = libraries(['lib.d.ts']);
    expect(
      [...loaded.files.keys()].some((key) => key.endsWith('/lib.d.ts')),
    ).toBe(true);
  });

  it('does not emit exact links for optional calls in tests and detects aliased shorthand writes', async () => {
    const prod = 'export function target() { return 1; }\n';
    const mut = [
      'let localTarget = () => 1;',
      'export function run(obj: { localTarget: () => number }) {',
      '  ({ localTarget } = obj);',
      '  return localTarget();',
      '}',
    ].join('\n');
    const testFile = [
      "import { target } from './prod.ts';",
      'declare function it(name: string, fn: () => void): void;',
      'it("skips optional call", () => {',
      '  const maybe: typeof target | undefined = target;',
      '  maybe?.();',
      '  target?.();',
      '});',
    ].join('\n');

    const analysis = await analyzeManifest({
      repositoryId: '00000000-0000-4000-8000-0000000000e1',
      compilerOptions: COMPILER_PROFILE,
      files: [
        {
          path: 'src/prod.ts',
          bytes: Buffer.from(prod, 'utf8'),
          sha256: sha256(prod),
        },
        {
          path: 'src/mut.ts',
          bytes: Buffer.from(mut, 'utf8'),
          sha256: sha256(mut),
        },
        {
          path: 'tests/prod.test.ts',
          bytes: Buffer.from(testFile, 'utf8'),
          sha256: sha256(testFile),
        },
      ],
    });

    const targetSym = analysis.facts.symbols.find((s) => s.name === 'target')!;
    const exactTestLinksToTarget = (analysis.facts.testLinks ?? []).filter(
      (link) =>
        link.resolution.status === 'exact' &&
        link.resolution.targetId === targetSym.id,
    );
    expect(exactTestLinksToTarget).toHaveLength(0);

    const runSym = analysis.facts.symbols.find((s) => s.name === 'run')!;
    const exactRunCalls = analysis.facts.relations.filter(
      (rel) =>
        rel.sourceSymbolId === runSym.id && rel.resolution.status === 'exact',
    );
    expect(exactRunCalls).toHaveLength(0);
  });

  it('redacts embedded URL credentials and opaque Bearer tokens while preserving ordinary URLs', () => {
    const dbUrl =
      'const url = "postgres://admin:supersecret@db.internal:5432/app";';
    const cleanedUrl = redactSecrets(dbUrl);
    expect(cleanedUrl.redacted).toBe(true);
    expect(cleanedUrl.text).not.toContain('supersecret');
    expect(cleanedUrl.text).toContain(
      'postgres://[REDACTED_CREDENTIALS]@db.internal:5432/app',
    );

    const bearer = 'const hdr = "Bearer opaque_token_value_1234567890";';
    const cleanedBearer = redactSecrets(bearer);
    expect(cleanedBearer.redacted).toBe(true);
    expect(cleanedBearer.text).not.toContain('opaque_token_value_1234567890');
    expect(cleanedBearer.text).toContain('Bearer [REDACTED_TOKEN]');

    const safe = 'const docs = "https://example.com/docs/reference";';
    expect(redactSecrets(safe).redacted).toBe(false);
  });

  it('does not cache total-rejection AI responses where summary is null', async () => {
    const source = [
      'export function helper(x: string) { return x.trim(); }',
      'export function entry(x: string) { return helper(x); }',
    ].join('\n');
    const analysis = await analyzeManifest({
      repositoryId: '00000000-0000-4000-8000-0000000000e2',
      compilerOptions: COMPILER_PROFILE,
      files: [
        {
          path: 'src/app.ts',
          bytes: Buffer.from(source, 'utf8'),
          sha256: sha256(source),
        },
      ],
    });
    const investigation = createInvestigation(analysis.facts, analysis.source);
    const entry = analysis.facts.symbols.find((s) => s.name === 'entry')!;

    const reader: AiProjectionReader = {
      async aiProjection(_jobId, _projectId, neighborsInput) {
        const graph = investigation.neighbors(
          neighborsInput as Parameters<typeof investigation.neighbors>[0],
        );
        const evidenceIds = [
          ...new Set([
            ...graph.symbols.map((s) => s.declarationEvidenceId),
            ...graph.relations.flatMap((r) => r.resolution.evidenceIds),
          ]),
        ];
        const evidenceBatch = investigation.sourceEvidence({
          snapshotId: analysis.facts.snapshotId,
          evidenceIds,
        });
        return { graph, evidenceBatch };
      },
    };

    let calls = 0;
    const provider = createMockProvider((input) => {
      calls++;
      const packet = JSON.parse(input.userPrompt.split('\n\n').at(-1)!) as {
        relations: {
          id: string;
          from: string;
          to: string | null;
          siteEv: string;
        }[];
      };
      const rel = packet.relations[0]!;
      return {
        summary: 'entry statically calls helper.',
        claims: [
          {
            // First attempt triggers runtime overclaim rejection -> summary becomes null.
            text:
              calls === 1
                ? 'entry executes at runtime and calls helper.'
                : 'entry statically calls helper.',
            claimType: 'observed_fact',
            assertedRelation: 'exact_call',
            evidenceIds: [rel.siteEv],
            symbolIds: [rel.from, rel.to!],
            relationIds: [rel.id],
            diagnosticIds: [],
          },
        ],
        nextSteps: [],
        uncertainties: [],
      };
    });

    const service = new BackendAiService(
      reader,
      {
        enabled: true,
        provider: 'openai_compatible',
        locality: 'local',
        apiKey: null,
        model: 'local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        timeoutMs: 5_000,
        maxResponseBytes: 65_536,
      },
      { provider },
    );

    const body = {
      task: 'explain_trace' as const,
      neighbors: {
        snapshotId: analysis.facts.snapshotId,
        symbolId: entry.id,
        direction: 'outgoing' as const,
        relationKinds: ['calls' as const],
        depth: 1,
      },
    };

    const first = await service.synthesize(
      '00000000-0000-4000-8000-000000000001',
      'project:root',
      body,
    );
    expect(first.summary).toBeNull();
    expect(first.verification.rejectedClaims).toBe(1);

    const second = await service.synthesize(
      '00000000-0000-4000-8000-000000000001',
      'project:root',
      body,
    );
    expect(calls).toBe(2);
    expect(second.summary).toBe('entry statically calls helper.');
    expect(second.verification.verifiedClaims).toBe(1);
  });

  it('normalizes backend UUID route parameters to lowercase', () => {
    expect(uuid.parse('AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE')).toBe(
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    );
  });
});

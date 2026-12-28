import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyzeManifest, COMPILER_PROFILE } from '@codethread/symbol-indexer';
import { createInvestigation } from '@codethread/trace-engine';
import {
  AiError,
  buildAiContextPacketFromProjection,
  hasRuntimeExecutionOverclaim,
  hashAiContextPacket,
  redactSecrets,
  sanitizeAiMessage,
  verifyAiModelOutput,
} from '../scripts/ai/index.ts';
import {
  sanitizeGitErrorDetail,
  validateGitRemoteUrl,
} from '../scripts/git-source/remote-url.ts';
import { repositoryWorkspaces } from '../scripts/investigation/repository-workspaces.ts';
import { readBackendHealth } from '../packages/investigation-workspace/src/server/backend-client.ts';
import {
  forwardViewerOperation,
  openWorkspace,
  WorkspaceBffError,
} from '../packages/investigation-workspace/src/server/workspace-bff.ts';

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function pinned(path: string, content: string) {
  const bytes = Buffer.from(content, 'utf8');
  return {
    path,
    bytes,
    sha256: sha256(content),
    blobId: 'a'.repeat(40),
    mode: '100644' as const,
  };
}

describe('Audit regressions: remote Git URL, workspaces, AI hardening, and BFF', () => {
  it('H-01: blocks IPv4-mapped/ULA/link-local/multicast/NAT64/6to4 IPv6 SSRF hosts while allowing fdroid.org/fcode.dev and redacting paths', () => {
    const blocked = [
      'https://[::ffff:127.0.0.1]/org/repo.git',
      'https://[::ffff:7f00:1]/org/repo.git',
      'https://[fe81::1]/org/repo.git',
      'https://[fc00::1]/org/repo.git',
      'https://[fd12:3456::1]/org/repo.git',
      'https://[ff02::1]/org/repo.git',
      'https://[64:ff9b::127.0.0.1]/org/repo.git',
      'https://[2002:7f00:1::1]/org/repo.git',
      'https://100.64.0.1/org/repo.git',
    ];
    for (const url of blocked) {
      expect(() => validateGitRemoteUrl(url), url).toThrow();
    }

    expect(
      validateGitRemoteUrl('https://fdroid.org/repo/app.git').hostname,
    ).toBe('fdroid.org');
    expect(
      validateGitRemoteUrl('https://fcode.dev/team/service.git').hostname,
    ).toBe('fcode.dev');

    const redacted = sanitizeGitErrorDetail(
      "fatal: could not create work tree dir 'C:\\Users\\alice\\repos\\demo' and /var/data/secret/repo",
      ['C:\\Users\\alice\\repos\\demo'],
    );
    expect(redacted).not.toContain('alice');
    expect(redacted).not.toContain('/var/data/secret/repo');
    expect(redacted).toContain('<local-path>');
  });

  it('M-15: normalizes leading ./ and trailing / in workspace include/exclude patterns', () => {
    const { packages, diagnostics } = repositoryWorkspaces([
      pinned(
        'package.json',
        JSON.stringify({
          workspaces: ['packages/*/', './apps/*', '!packages/legacy/'],
        }),
      ),
      pinned('packages/core/package.json', JSON.stringify({ name: '@a/core' })),
      pinned(
        'packages/legacy/package.json',
        JSON.stringify({ name: '@a/legacy' }),
      ),
      pinned('apps/web/package.json', JSON.stringify({ name: '@a/web' })),
    ]);
    expect(diagnostics).toEqual([]);
    expect(packages.map((p) => p.name).sort()).toEqual(['@a/core', '@a/web']);
  });

  it('H-05: redacts compound secret names, .env unquoted assignments, mixed-quote strings, and JSON-quoted error keys without false positives', () => {
    const cases = [
      'const DB_PASSWORD = "super-secret-value";',
      'const OPENAI_API_KEY = "sk-live-secret-value";',
      'const dbPassword = "it\'s-a-secret!";',
      'const authToken = `tok-${"abc123456789"}`;',
      'PASSWORD=supersecret123',
    ];
    for (const sample of cases) {
      const result = redactSecrets(sample);
      expect(result.redacted, sample).toBe(true);
      expect(result.text, sample).not.toContain('super-secret-value');
      expect(result.text, sample).not.toContain("it's-a-secret!");
      expect(result.text, sample).not.toContain('supersecret123');
    }

    const safe = redactSecrets('const password = readPassword();');
    expect(safe.redacted).toBe(false);
    expect(safe.text).toBe('const password = readPassword();');

    const sanitized = sanitizeAiMessage(
      'Provider error: {"api_key": "secret-val-999", "OPENAI_API_KEY": "other-secret"}',
    );
    expect(sanitized).not.toContain('secret-val-999');
    expect(sanitized).not.toContain('other-secret');
  });

  it('H-04, H-06, M-01, M-02, M-03: redacts before 4096 clamp, throws AiError on empty excerpts, suppresses summary on zero claims, and catches M-01/M-02 overclaims', async () => {
    // Secret spanning the 4096-char boundary + redaction expansion stays within schema max
    const padding = 'a'.repeat(4085);
    const source = `export function big() {\n  const pad = "${padding}";\n  const token = "ghp_${'Z'.repeat(36)}";\n  return pad + token;\n}\n`;
    const analysis = await analyzeManifest({
      repositoryId: '00000000-0000-4000-8000-0000000000e2',
      compilerOptions: COMPILER_PROFILE,
      files: [pinned('src/big.ts', source)],
    });
    const inv = createInvestigation(analysis.facts, analysis.source);
    const root = analysis.facts.symbols.find((s) => s.name === 'big')!;
    const graph = inv.neighbors({
      snapshotId: analysis.facts.snapshotId,
      symbolId: root.id,
      direction: 'outgoing',
      relationKinds: ['calls', 'references'],
      depth: 1,
    });
    const batch = inv.sourceEvidence({
      snapshotId: analysis.facts.snapshotId,
      evidenceIds: [root.declarationEvidenceId],
    });
    const packet = buildAiContextPacketFromProjection(graph, batch);
    expect(packet.excerpts[0]!.text.length).toBeLessThanOrEqual(4096);
    expect(packet.excerpts[0]!.text).not.toContain('ghp_');

    // Empty available excerpts -> typed AiError('AI_INVALID_REQUEST') instead of ZodError
    expect(() =>
      buildAiContextPacketFromProjection(graph, {
        ...batch,
        items: [
          {
            evidenceId: root.declarationEvidenceId,
            snapshotId: analysis.facts.snapshotId,
            status: 'unavailable',
            code: 'SOURCE_UNAVAILABLE',
          },
        ],
      }),
    ).toThrow(AiError);

    // M-03: siteEvidenceId is preserved even when resolution.evidenceIds has >20 entries
    const extraIds = Array.from({ length: 25 }, () => randomUUID());
    const relGraph = {
      ...graph,
      relations: [
        {
          id: randomUUID(),
          key: 'calls:big:self',
          snapshotId: analysis.facts.snapshotId,
          kind: 'calls' as const,
          sourceSymbolId: root.id,
          siteEvidenceId: root.declarationEvidenceId,
          resolution: {
            status: 'exact' as const,
            targetId: root.id,
            evidenceIds: [...extraIds, root.declarationEvidenceId],
          },
        },
      ],
    };
    const relPacket = buildAiContextPacketFromProjection(relGraph, batch);
    expect(relPacket.relations[0]!.evidenceIds[0]).toBe(
      root.declarationEvidenceId,
    );

    // H-06: claims: [] suppresses summary (Citation-or-Silence)
    const emptyClaimsResult = verifyAiModelOutput(
      { task: 'explain_trace', packet, maxClaims: 5, maxNextSteps: 3 },
      {
        summary: 'Uncited model summary.',
        claims: [],
        nextSteps: [],
        uncertainties: [],
      },
      {
        provider: 'mock',
        model: 'mock-v1',
        packetHash: hashAiContextPacket(packet),
        promptVersion: 'ct-ai-prompt-v2',
      },
    );
    expect(emptyClaimsResult.summary).toBeNull();

    // M-01: assertedRelation: 'non_exact' with relationIds: [] is rejected
    const nonExactEmpty = verifyAiModelOutput(
      { task: 'explain_unknowns', packet, maxClaims: 5, maxNextSteps: 3 },
      {
        summary: 'Claimed uncertainty.',
        claims: [
          {
            text: 'Static structure around big.',
            claimType: 'uncertainty_note',
            assertedRelation: 'non_exact',
            evidenceIds: [root.declarationEvidenceId],
            symbolIds: [root.id],
            relationIds: [],
            diagnosticIds: [],
          },
        ],
        nextSteps: [],
        uncertainties: [],
      },
      {
        provider: 'mock',
        model: 'mock-v1',
        packetHash: hashAiContextPacket(packet),
        promptVersion: 'ct-ai-prompt-v2',
      },
    );
    expect(nonExactEmpty.claims).toHaveLength(0);
    expect(nonExactEmpty.verification.rejectedItems[0]?.reasons).toContain(
      'RELATION_KIND_MISMATCH',
    );

    // M-02: conjunction splitting & multi-match scanning catches runtime overclaims
    expect(
      hasRuntimeExecutionOverclaim(
        'This was not executed in production because it executed at runtime during smoke testing.',
      ),
    ).toBe(true);
    expect(
      hasRuntimeExecutionOverclaim(
        'Tests did not pass locally while the test suite passed in CI.',
      ),
    ).toBe(true);
    expect(
      hasRuntimeExecutionOverclaim(
        'This does not execute at runtime when it runs at runtime on user input.',
      ),
    ).toBe(true);
    expect(
      hasRuntimeExecutionOverclaim(
        'Static evidence does not prove execution or passing tests.',
      ),
    ).toBe(false);
  });

  describe('M-04, M-05, H-07: BFF dead-session eviction, streaming timeout 504, and path redaction', () => {
    const scanId = '11111111-1111-4111-8111-111111111111';
    const repositoryId = '22222222-2222-4222-8222-222222222222';
    const commitId = 'c'.repeat(40);
    const token = 'd'.repeat(64);

    beforeEach(() => {
      vi.stubEnv('CODETHREAD_API_TOKEN', 'test-token');
      vi.stubEnv('CODETHREAD_WORKSPACE_PORT', '3000');
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    it('evicts dead viewer sessions on 401/403, keeps valid sessions on 404 ENTITY_NOT_FOUND, maps body timeouts to 504, and redacts backend paths', async () => {
      let viewerMode: 'ok' | 'entity-404' | 'auth-401' | 'body-timeout' = 'ok';
      const now = new Date().toISOString();
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === 'http://127.0.0.1:8765/v1/health') {
            return new Response(
              JSON.stringify({
                error: {
                  code: 'INTERNAL_ERROR',
                  message:
                    'Failed reading C:\\Users\\dev\\secret\\repo.git and /opt/internal/db',
                },
              }),
              { status: 500, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url === `http://127.0.0.1:8765/v1/scans/${scanId}`) {
            return new Response(
              JSON.stringify({
                id: scanId,
                repository_id: repositoryId,
                generation: '1',
                state: 'succeeded',
                attempt: 1,
                revision_selector: 'HEAD',
                git_commit_oid: commitId,
                git_tree_oid: null,
                activation_result: 'activated',
                error_code: null,
                error_message: null,
                created_at: now,
                updated_at: now,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url === `http://127.0.0.1:8765/v1/scans/${scanId}/viewer`) {
            return new Response(
              JSON.stringify({
                url: `http://127.0.0.1:43999/#${token}`,
                expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url === 'http://127.0.0.1:43999/api/projects') {
            if (viewerMode === 'entity-404') {
              return new Response(
                JSON.stringify({
                  error: {
                    code: 'ENTITY_NOT_FOUND',
                    message: 'Symbol not found.',
                  },
                }),
                {
                  status: 404,
                  headers: { 'content-type': 'application/json' },
                },
              );
            }
            if (viewerMode === 'auth-401') {
              return new Response(
                JSON.stringify({
                  error: {
                    code: 'UNAUTHORIZED',
                    message: 'Expired token.',
                  },
                }),
                {
                  status: 401,
                  headers: { 'content-type': 'application/json' },
                },
              );
            }
            if (viewerMode === 'body-timeout') {
              const err = new Error('The operation was aborted due to timeout');
              err.name = 'TimeoutError';
              return {
                ok: true,
                status: 200,
                headers: new Headers({ 'content-type': 'application/json' }),
                body: {
                  getReader: () => ({
                    read: () => Promise.reject(err),
                    cancel: () => Promise.resolve(),
                    releaseLock: () => {},
                  }),
                },
              } as unknown as Response;
            }
            return new Response(
              JSON.stringify({
                mode: 'repository',
                initialProjectId: null,
                repositoryId,
                commitId,
                source: null,
                items: [],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ error: { code: 'NOT_FOUND', message: 'nope' } }),
            { status: 404, headers: { 'content-type': 'application/json' } },
          );
        }),
      );

      // H-07: backend-client redacts local paths from forwarded error messages
      await expect(readBackendHealth()).rejects.toMatchObject({
        status: 500,
        message: expect.not.stringContaining('C:\\Users\\dev'),
      });
      await expect(readBackendHealth()).rejects.toMatchObject({
        message: expect.not.stringContaining('/opt/internal/db'),
      });

      const opened = await openWorkspace(scanId);

      // Valid session stays alive after domain 404 ENTITY_NOT_FOUND
      viewerMode = 'entity-404';
      await expect(
        forwardViewerOperation(opened.sessionId, scanId, 'projects', {}),
      ).rejects.toMatchObject({ status: 404, code: 'ENTITY_NOT_FOUND' });

      // M-05: streaming timeout inside boundedJson maps to HTTP 504
      viewerMode = 'body-timeout';
      await expect(
        forwardViewerOperation(opened.sessionId, scanId, 'projects', {}),
      ).rejects.toMatchObject({ status: 504 });

      // M-04: 401 from dead viewer evicts the session immediately
      viewerMode = 'auth-401';
      await expect(
        forwardViewerOperation(opened.sessionId, scanId, 'projects', {}),
      ).rejects.toBeInstanceOf(WorkspaceBffError);

      viewerMode = 'ok';
      await expect(
        forwardViewerOperation(opened.sessionId, scanId, 'projects', {}),
      ).rejects.toMatchObject({
        status: 401,
        code: 'WORKSPACE_SESSION_EXPIRED',
      });
    });
  });
});

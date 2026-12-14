import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelBackendScan,
  queryBackendProjectPaths,
  queryBackendProjectTests,
  queryBackendProjectTestTrace,
  queryBackendSymbolTests,
  queueBackendRepositoryScan,
  readBackendProjectFileContent,
  registerBackendRepository,
} from '../packages/investigation-workspace/src/server/backend-client.ts';
import { POST as pullRepoRoute } from '../packages/investigation-workspace/src/app/api/repositories/[id]/pull/route.ts';
import { POST as cancelScanRoute } from '../packages/investigation-workspace/src/app/api/scans/[id]/cancel/route.ts';
import { POST as workspaceOperation } from '../packages/investigation-workspace/src/app/api/workspace/[...path]/route.ts';

const scanId = '11111111-1111-4111-8111-111111111111';
const repositoryId = '22222222-2222-4222-8222-222222222222';
const snapshotId = '33333333-3333-4333-8333-333333333333';
const otherSnapshotId = '44444444-4444-4444-8444-444444444444';
const symbolId = '55555555-5555-4555-8555-555555555555';
const targetId = '66666666-6666-4666-8666-666666666666';
const testId = '77777777-7777-4777-8777-777777777777';
const fileId = '88888888-8888-4888-8888-888888888888';
const evidenceId = '99999999-9999-4999-8999-999999999999';
const sha = 'a'.repeat(64);
const apiToken = 'b'.repeat(40);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function queryMeta(id = snapshotId) {
  return {
    snapshotId: id,
    evidenceBasis: 'static' as const,
    coverage: 'partial' as const,
    coverageByCapability: {
      'declarations.v1': 'partial',
      'relationships.v1': 'partial',
      'test_behavior.v1': 'partial',
    },
    truncated: false,
    truncationReasons: [],
    appliedLimits: {
      relationships: 1000,
      evidence: 5000,
      diagnostics: 200,
    },
  };
}

describe('Investigation Workspace M3/M4 BFF routes and contract guards', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CODETHREAD_API_ORIGIN = 'http://127.0.0.1:8765';
    process.env.CODETHREAD_API_TOKEN = apiToken;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it('validates projectId safety and file-content path safety and response path correspondence', async () => {
    for (const unsafeProjectId of ['.', '..', 'a/b', 'a\\b']) {
      await expect(
        readBackendProjectFileContent(scanId, {
          projectId: unsafeProjectId,
          path: 'src/index.ts',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
      await expect(
        queryBackendProjectPaths(scanId, {
          projectId: unsafeProjectId,
          request: { snapshotId, fromSymbolId: symbolId, toSymbolId: targetId },
        }),
      ).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    }

    await expect(
      readBackendProjectFileContent(scanId, {
        projectId: 'root',
        path: '../escape.ts',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          snapshotId,
          filePath: 'src/other.ts',
          contentHash: sha,
          byteLength: 10,
          lineCount: 1,
          text: 'const a=1;',
        }),
      ),
    );
    await expect(
      readBackendProjectFileContent(scanId, {
        projectId: 'root',
        path: 'src/index.ts',
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'UPSTREAM_CONTRACT_MISMATCH',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          snapshotId,
          filePath: 'src/index.ts',
          contentHash: sha,
          byteLength: 10,
          lineCount: 1,
          text: 'const a=1;',
        }),
      ),
    );
    const ok = await readBackendProjectFileContent(scanId, {
      projectId: 'root',
      path: 'src/index.ts',
    });
    expect(ok.file.filePath).toBe('src/index.ts');
    expect(ok.file.lineCount).toBe(1);
  });

  it('checks snapshot and entity correspondence for paths, tests, test-trace, and symbol-tests', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/paths'))
          return json({
            meta: queryMeta(otherSnapshotId),
            fromSymbolId: symbolId,
            toSymbolId: targetId,
            paths: [],
            symbols: [],
            relations: [],
            evidenceRefs: [],
            diagnostics: [],
          });
        if (url.endsWith('/tests'))
          return json({
            meta: queryMeta(otherSnapshotId),
            items: [],
            nextCursor: null,
          });
        if (url.endsWith('/test-trace'))
          return json({
            meta: queryMeta(snapshotId),
            test: {
              snapshotId,
              id: targetId,
              key: 'test:v1:wrong',
              fileId,
              filePath: 'src/a.test.ts',
              framework: 'jest',
              name: 'wrong test',
              suitePath: [],
              parameterization: 'none',
              range: {
                start: { offset: 0, line: 1, column: 1 },
                end: { offset: 10, line: 1, column: 11 },
              },
              declarationEvidenceId: evidenceId,
              evidenceIds: [evidenceId],
            },
            steps: [],
            links: [],
            symbols: [],
            relations: [],
            evidenceRefs: [],
            diagnostics: [],
          });
        if (url.endsWith('/symbol-tests'))
          return json({
            meta: queryMeta(snapshotId),
            symbolId: targetId,
            items: [],
            evidenceRefs: [],
            nextCursor: null,
          });
        return json({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404);
      }),
    );

    await expect(
      queryBackendProjectPaths(scanId, {
        projectId: 'root',
        request: { snapshotId, fromSymbolId: symbolId, toSymbolId: targetId },
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'UPSTREAM_CONTRACT_MISMATCH',
    });

    await expect(
      queryBackendProjectTests(scanId, {
        projectId: 'root',
        request: { snapshotId, limit: 50, filters: {} },
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'UPSTREAM_CONTRACT_MISMATCH',
    });

    await expect(
      queryBackendProjectTestTrace(scanId, {
        projectId: 'root',
        request: { snapshotId, testId },
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'UPSTREAM_CONTRACT_MISMATCH',
    });

    await expect(
      queryBackendSymbolTests(scanId, {
        projectId: 'root',
        request: { snapshotId, symbolId, limit: 25 },
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'UPSTREAM_CONTRACT_MISMATCH',
    });
  });

  it('forwards repository intake, preserves scan idempotencyKey, and enforces empty cancel body & 4 KiB AI cap', async () => {
    let seenIdempotencyKey: string | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/v1/repositories') && init?.method === 'POST')
          return json({ id: repositoryId, locator: '/allowed/demo-app' });
        if (url.endsWith(`/v1/repositories/${repositoryId}/scans`)) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            idempotencyKey?: string;
          };
          seenIdempotencyKey = parsed.idempotencyKey;
          return json({
            id: scanId,
            repositoryId,
            state: 'queued',
            reused: false,
          });
        }
        if (url.endsWith(`/v1/scans/${scanId}/cancel`))
          return json({ id: scanId, state: 'cancelled' });
        return json({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404);
      }),
    );

    const registered = await registerBackendRepository({
      locator: ' /allowed/demo-app ',
    });
    expect(registered.repository.label).toBe('demo-app');

    const queued = await queueBackendRepositoryScan(repositoryId, {
      revision: 'HEAD',
      idempotencyKey: 'ui-retry-key-1',
    });
    expect(queued.scan.state).toBe('queued');
    expect(seenIdempotencyKey).toBe('ui-retry-key-1');

    const cancelled = await cancelBackendScan(scanId);
    expect(cancelled.scan.state).toBe('cancelled');

    // Cancel route rejects a chunked non-empty body even without Content-Length.
    const chunkedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{}'));
        controller.close();
      },
    });
    const badCancel = await cancelScanRoute(
      new Request(`http://127.0.0.1:3000/api/scans/${scanId}/cancel`, {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3000',
          origin: 'http://127.0.0.1:3000',
        },
        body: chunkedBody,
        // @ts-expect-error duplex is required by Node undici Request for streams
        duplex: 'half',
      }),
      { params: Promise.resolve({ id: scanId }) },
    );
    expect(badCancel.status).toBe(400);

    // Workspace AI route enforces 4 KiB request cap matching backend MAX_AI_BODY.
    const oversizedAi = await workspaceOperation(
      new Request('http://127.0.0.1:3000/api/workspace/ai', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3000',
          origin: 'http://127.0.0.1:3000',
          'content-type': 'application/json',
          'x-codethread-scan-id': scanId,
        },
        body: JSON.stringify({ pad: 'x'.repeat(5000) }),
      }),
      { params: Promise.resolve({ path: ['ai'] }) },
    );
    expect(oversizedAi.status).toBe(413);
  });

  it('propagates caller abort signals and classifies streaming-body timeouts as 504', async () => {
    const callerAbort = new AbortController();
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        seenSignal = init?.signal ?? undefined;
        callerAbort.abort();
        throw new DOMException('Aborted', 'AbortError');
      }),
    );

    const { synthesizeBackendProjectAi } =
      await import('../packages/investigation-workspace/src/server/backend-client.ts');
    await expect(
      synthesizeBackendProjectAi(
        scanId,
        {
          projectId: 'root',
          request: {
            task: 'explain_trace',
            neighbors: {
              snapshotId,
              symbolId,
              direction: 'outgoing',
              relationKinds: ['calls'],
              depth: 1,
              nodeLimit: 50,
            },
          },
        },
        callerAbort.signal,
      ),
    ).rejects.toMatchObject({ status: 504, code: 'BACKEND_TIMEOUT' });
    expect(seenSignal?.aborted).toBe(true);

    // Streaming-body TimeoutError during response read must classify as 504, not 500.
    const hangingStream = new ReadableStream<Uint8Array>({
      pull() {
        return Promise.reject(
          new DOMException('Stream timed out', 'TimeoutError'),
        );
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(hangingStream, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    await expect(
      readBackendProjectFileContent(scanId, {
        projectId: 'root',
        path: 'src/index.ts',
      }),
    ).rejects.toMatchObject({ status: 504, code: 'BACKEND_TIMEOUT' });
  });

  it('rejects non-empty pull request bodies and invalid pathPrefixes before calling backend', async () => {
    const badPull = await pullRepoRoute(
      new Request(
        `http://127.0.0.1:3000/api/repositories/${repositoryId}/pull`,
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ unexpected: true }),
        },
      ),
      { params: Promise.resolve({ id: repositoryId }) },
    );
    expect(badPull.status).toBe(400);

    await expect(
      queueBackendRepositoryScan(repositoryId, {
        revision: 'HEAD',
        pathPrefixes: ['../escape'],
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
  });
});

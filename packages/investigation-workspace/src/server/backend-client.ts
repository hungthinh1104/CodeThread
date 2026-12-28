import { randomUUID } from 'node:crypto';
import {
  aiSynthesizeApiRequestSchema,
  backendApiErrorResponseSchema,
  backendApiResponseSchemas,
  findSymbolPathsRequestSchema,
  findTestsForSymbolRequestSchema,
  getTestTraceRequestSchema,
  listTestsRequestSchema,
} from '@codethread/contracts';
import { z } from 'zod';
import { WorkspaceBffError, workspaceScanIdSchema } from './workspace-bff.ts';

const DEFAULT_BACKEND_ORIGIN = 'http://127.0.0.1:8765';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_AI_RESPONSE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_AI_REQUEST_TIMEOUT_MS = 35_000;

function aiRequestTimeoutMs(): number {
  const raw = process.env.CODETHREAD_AI_TIMEOUT_MS?.trim();
  if (!raw || !/^[0-9]+$/.test(raw)) return DEFAULT_AI_REQUEST_TIMEOUT_MS;
  const configured = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(configured) || configured < 1_000) {
    return DEFAULT_AI_REQUEST_TIMEOUT_MS;
  }
  return Math.min(
    65_000,
    Math.max(DEFAULT_AI_REQUEST_TIMEOUT_MS, configured + 5_000),
  );
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const projectIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      value !== '.' &&
      value !== '..' &&
      !value.includes('/') &&
      !value.includes('\\') &&
      !hasControlChar(value),
    'Project identity must be a single safe path segment.',
  );

export const workspacePathsBodySchema = z.strictObject({
  projectId: projectIdSchema,
  request: findSymbolPathsRequestSchema,
});

export const workspaceAiBodySchema = z.strictObject({
  projectId: projectIdSchema,
  request: aiSynthesizeApiRequestSchema,
});

export const workspaceTestsBodySchema = z.strictObject({
  projectId: projectIdSchema,
  request: listTestsRequestSchema,
});

export const workspaceTestTraceBodySchema = z.strictObject({
  projectId: projectIdSchema,
  request: getTestTraceRequestSchema,
});

export const workspaceSymbolTestsBodySchema = z.strictObject({
  projectId: projectIdSchema,
  request: findTestsForSymbolRequestSchema,
});

const fileContentPathSchema =
  backendApiResponseSchemas[
    'GET /v1/scans/:id/projects/:projectId/files/content'
  ].shape.filePath;

export const workspaceFileContentBodySchema = z.strictObject({
  projectId: projectIdSchema,
  path: fileContentPathSchema,
});

const registerRepositoryBodySchema = z.strictObject({
  locator: z.string().trim().min(1).max(4096),
});

const cloneRepositoryBodySchema = z.strictObject({
  remoteUrl: z.string().trim().min(1).max(2048),
  name: z.string().trim().min(1).max(64).optional(),
});

const pathPrefixBodySchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .transform((value) => value.replace(/\/+$/, ''))
  .pipe(fileContentPathSchema);

const queueScanBodySchema = z.strictObject({
  revision: z.string().trim().min(1).max(1024).default('HEAD'),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  pathPrefixes: z.array(pathPrefixBodySchema).min(1).max(64).optional(),
});

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

function backendOrigin(): string {
  let origin: URL;
  try {
    origin = new URL(
      process.env.CODETHREAD_API_ORIGIN ?? DEFAULT_BACKEND_ORIGIN,
    );
  } catch {
    throw new WorkspaceBffError(
      503,
      'BACKEND_NOT_CONFIGURED',
      'The local CodeThread backend address is invalid.',
    );
  }
  if (
    origin.protocol !== 'http:' ||
    origin.hostname !== '127.0.0.1' ||
    !/^\d{1,5}$/.test(origin.port) ||
    Number(origin.port) < 1 ||
    Number(origin.port) > 65535 ||
    origin.pathname !== '/' ||
    origin.search !== '' ||
    origin.hash !== '' ||
    origin.username !== '' ||
    origin.password !== ''
  )
    throw new WorkspaceBffError(
      503,
      'BACKEND_NOT_CONFIGURED',
      'The local CodeThread backend address must use IPv4 loopback.',
    );
  return origin.origin;
}

export function sanitizeRepositoryLabel(locator: string): string {
  return (
    locator
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1)
      ?.replace(/[\p{Cc}\p{Cf}]/gu, '')
      .slice(0, 120) || 'Local repository'
  );
}

async function readBoundedJson(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<unknown> {
  const mediaType = response.headers
    .get('content-type')
    ?.split(';')[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== 'application/json') {
    await response.body?.cancel();
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_INVALID_RESPONSE',
      'Local service returned an invalid response.',
    );
  }
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > maxBytes) {
    await response.body?.cancel();
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_RESPONSE_TOO_LARGE',
      'Local service response exceeds the workspace limit.',
    );
  }
  const reader = response.body?.getReader();
  if (!reader)
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_INVALID_RESPONSE',
      'Local service returned an empty response.',
    );
  const chunks: Uint8Array[] = [];
  let used = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      used += value.byteLength;
      if (used > maxBytes) {
        await reader.cancel();
        throw new WorkspaceBffError(
          502,
          'UPSTREAM_RESPONSE_TOO_LARGE',
          'Local service response exceeds the workspace limit.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(used);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_INVALID_RESPONSE',
      'Local service returned malformed data.',
    );
  }
}

async function callBackend<R extends keyof typeof backendApiResponseSchemas>(
  route: R,
  path: string,
  method: 'GET' | 'POST',
  options?: {
    body?: unknown;
    acceptStatus?: number[];
    timeoutMs?: number;
    maxResponseBytes?: number;
    signal?: AbortSignal;
  },
): Promise<{
  status: number;
  data: z.infer<(typeof backendApiResponseSchemas)[R]>;
}> {
  const token = process.env.CODETHREAD_API_TOKEN;
  if (!token)
    throw new WorkspaceBffError(
      503,
      'BACKEND_NOT_CONFIGURED',
      'The local CodeThread backend is not configured.',
    );
  const origin = backendOrigin();
  const headers: Record<string, string> = {
    accept: 'application/json',
    authorization: `Bearer ${token}`,
  };
  let encodedBody: string | undefined;
  if (options?.body !== undefined) {
    headers['content-type'] = 'application/json';
    encodedBody = JSON.stringify(options.body);
  }
  const timeoutSignal = AbortSignal.timeout(
    options?.timeoutMs ?? REQUEST_TIMEOUT_MS,
  );
  const requestSignal = options?.signal
    ? AbortSignal.any([timeoutSignal, options.signal])
    : timeoutSignal;
  let response: Response;
  try {
    response = await fetch(`${origin}${path}`, {
      method,
      headers,
      ...(encodedBody === undefined ? {} : { body: encodedBody }),
      redirect: 'manual',
      signal: requestSignal,
    });
  } catch (error) {
    if (isTimeoutError(error))
      throw new WorkspaceBffError(
        504,
        'BACKEND_TIMEOUT',
        'The local CodeThread backend timed out.',
      );
    throw new WorkspaceBffError(
      503,
      'BACKEND_UNAVAILABLE',
      'The local CodeThread backend is unavailable.',
    );
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_REDIRECT_REJECTED',
      'The local backend returned an unexpected redirect.',
    );
  }
  let value: unknown;
  try {
    value = await readBoundedJson(response, options?.maxResponseBytes);
  } catch (error) {
    if (error instanceof WorkspaceBffError) throw error;
    if (isTimeoutError(error))
      throw new WorkspaceBffError(
        504,
        'BACKEND_TIMEOUT',
        'The local CodeThread backend timed out while reading the response.',
      );
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_INVALID_RESPONSE',
      'Local service returned malformed data.',
    );
  }
  const accepted =
    response.ok || (options?.acceptStatus?.includes(response.status) ?? false);
  if (!accepted) {
    const parsedError = backendApiErrorResponseSchema.safeParse(value);
    const rawMessage = parsedError.success
      ? parsedError.data.error.message
      : 'The local backend could not complete this request.';
    const safeMessage = rawMessage
      .replace(/[A-Za-z]:[\\/][^\s'"`]+/g, '<local-path>')
      .replace(/(^|[\s'"`])\/(?:[^\s'"`/]+\/)+[^\s'"`]*/g, '$1<local-path>');
    throw new WorkspaceBffError(
      response.status,
      parsedError.success
        ? parsedError.data.error.code
        : 'BACKEND_REQUEST_FAILED',
      safeMessage,
    );
  }
  try {
    const data = backendApiResponseSchemas[route].parse(value) as z.infer<
      (typeof backendApiResponseSchemas)[R]
    >;
    return { status: response.status, data };
  } catch {
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'The local backend response failed contract validation.',
    );
  }
}

export function parseUuidParam(raw: string, label = 'identifier'): string {
  const parsed = workspaceScanIdSchema.safeParse(raw);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      `A valid ${label} is required.`,
    );
  return parsed.data;
}

export async function readBackendHealth() {
  const { status, data } = await callBackend(
    'GET /v1/health',
    '/v1/health',
    'GET',
    { acceptStatus: [503] },
  );
  return { status, health: data };
}

export async function readBackendRepository(repositoryId: string) {
  const id = parseUuidParam(repositoryId, 'repository identity');
  const { data } = await callBackend(
    'GET /v1/repositories/:id',
    `/v1/repositories/${id}`,
    'GET',
  );
  return {
    id: data.id,
    label: sanitizeRepositoryLabel(data.locator),
    activeScanId: data.active_job_id,
    generation: data.desired_generation,
  };
}

export async function listBackendRepositoryScans(repositoryId: string) {
  const id = parseUuidParam(repositoryId, 'repository identity');
  const { data } = await callBackend(
    'GET /v1/repositories/:id/scans',
    `/v1/repositories/${id}/scans`,
    'GET',
  );
  return { items: data };
}

export async function readBackendScan(scanId: string) {
  const id = parseUuidParam(scanId, 'scan identity');
  const { data } = await callBackend(
    'GET /v1/scans/:id',
    `/v1/scans/${id}`,
    'GET',
  );
  return data;
}

export async function readBackendScanProjects(scanId: string) {
  const id = parseUuidParam(scanId, 'scan identity');
  const { data } = await callBackend(
    'GET /v1/scans/:id/projects',
    `/v1/scans/${id}/projects`,
    'GET',
  );
  return { items: data };
}

export async function readBackendScanFiles(
  scanId: string,
  offsetRaw: string | null,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  let offset = 0;
  if (offsetRaw !== null) {
    if (!/^(0|[1-9][0-9]*)$/.test(offsetRaw))
      throw new WorkspaceBffError(
        400,
        'INVALID_REQUEST',
        'Offset must be a non-negative integer.',
      );
    offset = Number(offsetRaw);
    if (offset > 1256)
      throw new WorkspaceBffError(
        400,
        'INVALID_REQUEST',
        'Offset exceeds the file inventory limit.',
      );
  }
  const { data } = await callBackend(
    'GET /v1/scans/:id/files',
    `/v1/scans/${id}/files?offset=${offset}`,
    'GET',
  );
  return data;
}

export async function queryBackendProjectPaths(
  scanId: string,
  rawBody: unknown,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  const parsed = workspacePathsBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'Path query failed contract validation.',
    );
  const { projectId, request } = parsed.data;
  const { data } = await callBackend(
    'POST /v1/scans/:id/projects/:projectId/paths',
    `/v1/scans/${id}/projects/${encodeURIComponent(projectId)}/paths`,
    'POST',
    { body: request },
  );
  if (
    data.meta.snapshotId !== request.snapshotId ||
    data.fromSymbolId !== request.fromSymbolId ||
    data.toSymbolId !== request.toSymbolId
  )
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'Path result did not match the requested snapshot or symbols.',
    );
  return { projectId, result: data };
}

export async function readBackendAiStatus() {
  const { data } = await callBackend(
    'GET /v1/ai/status',
    '/v1/ai/status',
    'GET',
  );
  return data;
}

export async function synthesizeBackendProjectAi(
  scanId: string,
  rawBody: unknown,
  signal?: AbortSignal,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  const parsed = workspaceAiBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'AI synthesis request failed contract validation.',
    );
  const { projectId, request } = parsed.data;
  const expectedSnapshotId =
    request.task === 'explain_path'
      ? request.paths!.snapshotId
      : request.neighbors!.snapshotId;
  const expectedRootSymbolId =
    request.task === 'explain_path'
      ? request.paths!.fromSymbolId
      : request.neighbors!.symbolId;
  const { data } = await callBackend(
    'POST /v1/scans/:id/projects/:projectId/ai/synthesize',
    `/v1/scans/${id}/projects/${encodeURIComponent(projectId)}/ai/synthesize`,
    'POST',
    {
      body: request,
      timeoutMs: aiRequestTimeoutMs(),
      maxResponseBytes: MAX_AI_RESPONSE_BYTES,
      ...(signal ? { signal } : {}),
    },
  );
  if (
    data.snapshotId !== expectedSnapshotId ||
    data.rootSymbolId !== expectedRootSymbolId ||
    data.task !== request.task
  ) {
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'The AI synthesis response did not match the requested snapshot, symbol, or task.',
    );
  }
  return { projectId, result: data };
}

export async function queryBackendProjectTests(
  scanId: string,
  rawBody: unknown,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  const parsed = workspaceTestsBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'Test list query failed contract validation.',
    );
  const { projectId, request } = parsed.data;
  const { data } = await callBackend(
    'POST /v1/scans/:id/projects/:projectId/tests',
    `/v1/scans/${id}/projects/${encodeURIComponent(projectId)}/tests`,
    'POST',
    { body: request },
  );
  if (data.meta.snapshotId !== request.snapshotId)
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'Test list did not match the requested snapshot.',
    );
  return { projectId, result: data };
}

export async function queryBackendProjectTestTrace(
  scanId: string,
  rawBody: unknown,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  const parsed = workspaceTestTraceBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'Test trace query failed contract validation.',
    );
  const { projectId, request } = parsed.data;
  const { data } = await callBackend(
    'POST /v1/scans/:id/projects/:projectId/test-trace',
    `/v1/scans/${id}/projects/${encodeURIComponent(projectId)}/test-trace`,
    'POST',
    { body: request },
  );
  if (
    data.meta.snapshotId !== request.snapshotId ||
    data.test.id !== request.testId
  )
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'Test trace did not match the requested snapshot or test.',
    );
  return { projectId, result: data };
}

export async function queryBackendSymbolTests(
  scanId: string,
  rawBody: unknown,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  const parsed = workspaceSymbolTestsBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'Symbol test lookup failed contract validation.',
    );
  const { projectId, request } = parsed.data;
  const { data } = await callBackend(
    'POST /v1/scans/:id/projects/:projectId/symbol-tests',
    `/v1/scans/${id}/projects/${encodeURIComponent(projectId)}/symbol-tests`,
    'POST',
    { body: request },
  );
  if (
    data.meta.snapshotId !== request.snapshotId ||
    data.symbolId !== request.symbolId
  )
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'Symbol test lookup did not match the requested snapshot or symbol.',
    );
  return { projectId, result: data };
}

export async function readBackendProjectFileContent(
  scanId: string,
  rawBody: unknown,
) {
  const id = parseUuidParam(scanId, 'scan identity');
  const parsed = workspaceFileContentBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'File content query failed contract validation.',
    );
  const { projectId, path } = parsed.data;
  const { data } = await callBackend(
    'GET /v1/scans/:id/projects/:projectId/files/content',
    `/v1/scans/${id}/projects/${encodeURIComponent(projectId)}/files/content?path=${encodeURIComponent(path)}`,
    'GET',
  );
  if (data.filePath !== path)
    throw new WorkspaceBffError(
      502,
      'UPSTREAM_CONTRACT_MISMATCH',
      'File content response did not match the requested path.',
    );
  return { projectId, file: data };
}

export async function registerBackendRepository(rawBody: unknown) {
  const parsed = registerRepositoryBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'Repository path is required.',
    );
  const { data } = await callBackend(
    'POST /v1/repositories',
    '/v1/repositories',
    'POST',
    { body: { locator: parsed.data.locator } },
  );
  return {
    repository: {
      id: data.id,
      label: sanitizeRepositoryLabel(data.locator),
      activeScanId: null,
      generation: '0',
    },
  };
}

export async function cloneBackendRepository(rawBody: unknown) {
  const parsed = cloneRepositoryBodySchema.safeParse(rawBody);
  if (!parsed.success)
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      'A valid HTTPS remote Git URL is required.',
    );
  const { data } = await callBackend(
    'POST /v1/repositories/clone',
    '/v1/repositories/clone',
    'POST',
    {
      body: {
        remoteUrl: parsed.data.remoteUrl,
        ...(parsed.data.name ? { name: parsed.data.name } : {}),
      },
      timeoutMs: 125_000,
    },
  );
  return {
    repository: {
      id: data.id,
      label: sanitizeRepositoryLabel(data.locator),
      activeScanId: null,
      generation: '0',
    },
    commitId: data.commitId,
  };
}

export async function pullBackendRepository(repositoryId: string) {
  const id = parseUuidParam(repositoryId, 'repository identity');
  const { data } = await callBackend(
    'POST /v1/repositories/:id/pull',
    `/v1/repositories/${id}/pull`,
    'POST',
    { timeoutMs: 125_000 },
  );
  return { pull: data };
}

export async function queueBackendRepositoryScan(
  repositoryId: string,
  rawBody: unknown,
) {
  const id = parseUuidParam(repositoryId, 'repository identity');
  const parsed = queueScanBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    const prefixIssue = parsed.error.issues.some((issue) =>
      issue.path.includes('pathPrefixes'),
    );
    throw new WorkspaceBffError(
      400,
      'INVALID_REQUEST',
      prefixIssue
        ? 'Path prefixes must be 1 to 64 valid relative repository paths.'
        : 'A valid Git revision selector is required.',
    );
  }
  const { data } = await callBackend(
    'POST /v1/repositories/:id/scans',
    `/v1/repositories/${id}/scans`,
    'POST',
    {
      body: {
        revision: parsed.data.revision,
        idempotencyKey: parsed.data.idempotencyKey ?? `ws-${randomUUID()}`,
        ...(parsed.data.pathPrefixes
          ? { pathPrefixes: parsed.data.pathPrefixes }
          : {}),
      },
    },
  );
  return { scan: data };
}

export async function cancelBackendScan(scanId: string) {
  const id = parseUuidParam(scanId, 'scan identity');
  const { data } = await callBackend(
    'POST /v1/scans/:id/cancel',
    `/v1/scans/${id}/cancel`,
    'POST',
  );
  return { scan: data };
}

import {
  hashSchema,
  idSchema,
  snapshotPathSchema,
} from '@codethread/code-model';
import { z } from 'zod';
import { aiStatusResponseSchema } from './ai-api.js';
import { aiSynthesisResponseSchema } from './ai-queries.js';
import {
  findSymbolPathsResponseSchema,
  graphNeighborsResponseSchema,
} from './graph-queries.js';
import {
  getSourceEvidenceResponseSchema,
  listSymbolsResponseSchema,
} from './source-queries.js';
import {
  findTestsForSymbolResponseSchema,
  getTestTraceResponseSchema,
  listTestsResponseSchema,
} from './test-queries.js';

const generation = z
  .union([
    z.string().regex(/^(0|[1-9][0-9]*)$/),
    z.number().int().nonnegative(),
    z.bigint().nonnegative(),
  ])
  .transform(String);
const repositoryLocatorSchema = z.string().min(1).max(4096);
export const backendRepositoryResponseSchema = z.strictObject({
  id: idSchema,
  locator: repositoryLocatorSchema,
  desired_generation: generation,
  active_job_id: idSchema.nullable(),
});
export const backendScanResponseSchema = z.strictObject({
  id: idSchema,
  repository_id: idSchema,
  generation,
  state: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  attempt: z.number().int().nonnegative(),
  revision_selector: z.string().min(1).max(1024),
  path_prefixes: z
    .array(snapshotPathSchema)
    .min(1)
    .max(64)
    .nullable()
    .optional(),
  git_commit_oid: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .nullable(),
  git_tree_oid: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .nullable(),
  activation_result: z.enum(['activated', 'stale', 'not_eligible']).nullable(),
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export const backendApiErrorResponseSchema = z.strictObject({
  error: z.strictObject({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/),
    message: z.string().min(1).max(1024),
  }),
});

const healthResponseSchema = z
  .strictObject({
    api: z.literal('ready'),
    database: z.enum(['ready', 'unavailable']),
    worker: z.enum(['ready', 'unavailable']),
    ready: z.boolean(),
  })
  .refine(
    (value) =>
      value.ready ===
      (value.api === 'ready' &&
        value.database === 'ready' &&
        value.worker === 'ready'),
    'Readiness flag must match component status.',
  );
const registeredRepositorySchema = z.strictObject({
  id: idSchema,
  locator: repositoryLocatorSchema,
});
const clonedRepositorySchema = z.strictObject({
  id: idSchema,
  locator: repositoryLocatorSchema,
  remoteUrl: z.string().min(1).max(2048),
  commitId: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
});
const pulledRepositorySchema = z.strictObject({
  repositoryId: idSchema,
  headBefore: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  headAfter: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  remoteHead: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  updated: z.boolean(),
  fastForwarded: z.boolean(),
});
const acceptedScanSchema = z.strictObject({
  id: idSchema,
  repositoryId: idSchema,
  state: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  reused: z.boolean(),
});
const projectSchema = z.strictObject({
  project_id: z.string().min(1).max(256),
  project_label: z.string().min(1),
  status: z.enum([
    'ready',
    'solution',
    'invalid',
    'unsupported',
    'failed',
    'not_analyzed',
  ]),
  snapshot_id: idSchema.nullable(),
  diagnostics: z.array(
    z.strictObject({
      code: z.string().min(1),
      message: z.string().min(1),
      path: z.string().optional(),
    }),
  ),
});
const filesSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        path: snapshotPathSchema,
        content_hash: z.string().regex(/^[0-9a-f]{64}$/),
        git_blob_oid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
        git_mode: z.enum(['100644', '100755']),
      }),
    )
    .max(50),
  total: z.number().int().nonnegative(),
  nextOffset: z.number().int().min(0).max(1512).nullable(),
});
const viewerSchema = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
const cancelSchema = z.strictObject({
  id: idSchema,
  state: z.literal('cancelled'),
});
export const backendFileContentResponseSchema = z
  .strictObject({
    snapshotId: idSchema,
    filePath: snapshotPathSchema,
    contentHash: hashSchema,
    byteLength: z.number().int().min(0).max(262144),
    lineCount: z.number().int().min(1),
    text: z.string().max(262144),
  })
  .superRefine((value, context) => {
    if (new TextEncoder().encode(value.text).byteLength !== value.byteLength) {
      context.addIssue({
        code: 'custom',
        path: ['byteLength'],
        message: 'File content byteLength must match UTF-8 length of text.',
      });
    }
  });
export type BackendFileContentResponse = z.infer<
  typeof backendFileContentResponseSchema
>;

export const backendApiResponseSchemas = {
  'GET /v1/health': healthResponseSchema,
  'POST /v1/repositories': registeredRepositorySchema,
  'POST /v1/repositories/clone': clonedRepositorySchema,
  'GET /v1/repositories': z.array(backendRepositoryResponseSchema).max(50),
  'GET /v1/repositories/:id': backendRepositoryResponseSchema,
  'POST /v1/repositories/:id/pull': pulledRepositorySchema,
  'GET /v1/repositories/:id/scans': z.array(backendScanResponseSchema).max(25),
  'POST /v1/repositories/:id/scans': acceptedScanSchema,
  'GET /v1/scans/:id': backendScanResponseSchema,
  'POST /v1/scans/:id/viewer': viewerSchema,
  'POST /v1/scans/:id/cancel': cancelSchema,
  'GET /v1/scans/:id/projects': z.array(projectSchema).max(32),
  'GET /v1/scans/:id/files': filesSchema,
  'GET /v1/scans/:id/projects/:projectId/symbols': listSymbolsResponseSchema,
  'GET /v1/scans/:id/projects/:projectId/files/content':
    backendFileContentResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/neighbors':
    graphNeighborsResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/paths': findSymbolPathsResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/evidence':
    getSourceEvidenceResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/tests': listTestsResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/test-trace':
    getTestTraceResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/symbol-tests':
    findTestsForSymbolResponseSchema,
  'GET /v1/ai/status': aiStatusResponseSchema,
  'POST /v1/scans/:id/projects/:projectId/ai/synthesize':
    aiSynthesisResponseSchema,
} as const;

export type BackendApiRoute = keyof typeof backendApiResponseSchemas;

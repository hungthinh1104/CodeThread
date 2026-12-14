import { createHash } from 'node:crypto';
import { snapshotPathSchema, summarizeCoverage } from '@codethread/code-model';
import { z } from 'zod';
import {
  findTestsForSymbolRequestSchema,
  getSourceEvidenceRequestSchema,
  getTestTraceRequestSchema,
  graphNeighborsRequestSchema,
  findSymbolPathsRequestSchema,
  listSymbolsRequestSchema,
  listTestsRequestSchema,
  parseGetSourceEvidenceResult,
  parseGetTestTraceResult,
  parseGraphNeighborsResult,
  parseFindSymbolPathsResult,
  parseListSymbolsResult,
  parseListTestsResult,
} from '@codethread/contracts';
import type {
  FindSymbolPathsResponse,
  GetSourceEvidenceResponse,
  GraphNeighborsResponse,
} from '@codethread/contracts';
import type { CoverageStatus } from '@codethread/code-model';
import { withScanRead, type Database } from './database.ts';
import {
  loadSnapshotContentsInTransaction,
  protectSnapshotRead,
} from './snapshot-persistence.ts';
import { searchPublishedSymbols } from './symbol-search.ts';
import { ServiceError } from './service.ts';
import type { ScanService } from './service.ts';

type ProjectQuery =
  'neighbors' | 'paths' | 'evidence' | 'tests' | 'test-trace' | 'symbol-tests';
const MAX_HEAVY_QUERIES = 4;
const symbolSearchParameters = z.strictObject({
  query: z.string().max(256).default(''),
  offset: z.number().int().min(0).max(20000).default(0),
  limit: z.number().int().min(1).max(50).default(50),
});

function validateServerResult<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new Error('Stored query result failed validation', {
        cause: error,
      });
    throw error;
  }
}

/**
 * Selects up to 60 unique evidence IDs for an AI projection, always placing
 * the root symbol's declaration evidence first so packet caps never drop it.
 */
export function selectBoundedEvidenceIds(
  symbols: readonly { id: string; declarationEvidenceId: string }[],
  relations: readonly {
    siteEvidenceId: string;
    resolution: { evidenceIds: readonly string[] };
  }[],
  rootSymbolId: string,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (ids.length >= 60 || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  const rootSymbol = symbols.find((sym) => sym.id === rootSymbolId);
  if (rootSymbol?.declarationEvidenceId) add(rootSymbol.declarationEvidenceId);
  for (const rel of relations) {
    add(rel.siteEvidenceId);
    for (const id of rel.resolution.evidenceIds) add(id);
  }
  for (const sym of symbols) {
    if (sym.declarationEvidenceId) add(sym.declarationEvidenceId);
  }
  return ids;
}

/** Application boundary for snapshot-scoped API reads. */
export class BackendQueryService {
  private readonly db: Database;
  private readonly scans: Pick<ScanService, 'publishedSnapshot'>;
  private activeHeavyQueries = 0;

  constructor(db: Database, scans: Pick<ScanService, 'publishedSnapshot'>) {
    this.db = db;
    this.scans = scans;
  }

  async symbols(jobId: string, projectId: string, input: unknown) {
    if (this.activeHeavyQueries >= MAX_HEAVY_QUERIES)
      throw new ServiceError(
        429,
        'QUERY_CAPACITY_EXCEEDED',
        'Too many symbol, graph or evidence queries are active; retry shortly.',
      );
    this.activeHeavyQueries++;
    try {
      return await this.executeSymbols(jobId, projectId, input);
    } finally {
      this.activeHeavyQueries--;
    }
  }

  private async executeSymbols(
    jobId: string,
    projectId: string,
    input: unknown,
  ) {
    return withScanRead(this.db, jobId, async (db) => {
      const snapshotId = await this.scans.publishedSnapshot(
        jobId,
        projectId,
        db,
      );
      const request = listSymbolsRequestSchema.parse({
        ...symbolSearchParameters.parse(input),
        snapshotId,
      });
      await protectSnapshotRead(db, snapshotId);
      const [snapshotRows, capabilityRows] = await Promise.all([
        db`SELECT coverage FROM codethread.repository_snapshot
          WHERE id=${snapshotId} AND state='published'`,
        db`SELECT capability_key,coverage FROM codethread.snapshot_capability
          WHERE snapshot_id=${snapshotId} ORDER BY capability_key COLLATE "C"`,
      ]);
      const snapshot = snapshotRows[0];
      if (!snapshot)
        throw new ServiceError(
          404,
          'NOT_FOUND',
          'Published snapshot not found',
        );
      const coverageByCapability = Object.fromEntries(
        capabilityRows.map((row) => [
          String(row.capability_key),
          String(row.coverage) as CoverageStatus,
        ]),
      );
      const coverage = summarizeCoverage(coverageByCapability);
      if (coverage !== snapshot.coverage)
        throw new Error('Stored snapshot capability coverage is inconsistent');
      const page = await searchPublishedSymbols(
        db,
        snapshotId,
        request.query,
        request.offset,
        request.limit,
      );
      const { total, items } = page;
      const end = request.offset + items.length,
        hasMore = total > end;
      return validateServerResult(() =>
        parseListSymbolsResult(request, {
          meta: {
            snapshotId,
            evidenceBasis: 'static',
            coverage,
            coverageByCapability,
            truncated: hasMore,
            truncationReasons: hasMore ? ['result_limit'] : [],
            appliedLimits: { pageSize: request.limit },
          },
          items,
          total,
          nextOffset: hasMore ? end : null,
        }),
      );
    });
  }

  async fileContent(jobId: string, projectId: string, rawPath: unknown) {
    if (this.activeHeavyQueries >= MAX_HEAVY_QUERIES)
      throw new ServiceError(
        429,
        'QUERY_CAPACITY_EXCEEDED',
        'Too many symbol, graph or evidence queries are active; retry shortly.',
      );
    const filePath = snapshotPathSchema.parse(rawPath);
    this.activeHeavyQueries++;
    try {
      return await withScanRead(this.db, jobId, async (db) => {
        const snapshotId = await this.scans.publishedSnapshot(
          jobId,
          projectId,
          db,
        );
        await protectSnapshotRead(db, snapshotId);
        const rows = await db`
          SELECT
            f.path,
            f.content_hash,
            f.byte_length,
            CASE
              WHEN f.byte_length <= 262144 AND o.byte_length <= 262144
                THEN o.bytes
              ELSE NULL
            END AS bytes
          FROM codethread.snapshot_file f
          JOIN codethread.source_object o ON o.sha256 = f.content_hash
          WHERE f.snapshot_id = ${snapshotId} AND f.path = ${filePath}
          LIMIT 1`;
        const row = rows[0];
        if (!row)
          throw new ServiceError(
            404,
            'NOT_FOUND',
            'Snapshot source file not found',
          );
        if (Number(row.byte_length) > 262144 || row.bytes == null)
          throw new ServiceError(
            413,
            'FILE_TOO_LARGE',
            'Source file exceeds the 256 KiB full-file viewer limit.',
          );
        const bytes = Buffer.from(row.bytes as Uint8Array);
        if (bytes.byteLength > 262144)
          throw new ServiceError(
            413,
            'FILE_TOO_LARGE',
            'Source file exceeds the 256 KiB full-file viewer limit.',
          );
        const contentHash = String(row.content_hash);
        const actualHash = createHash('sha256').update(bytes).digest('hex');
        if (actualHash !== contentHash)
          throw new Error('Stored source object hash mismatch');
        const text = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
        const lineCount = text.length
          ? text.replace(/\r\n/g, '\n').split('\n').length
          : 1;
        return {
          snapshotId,
          filePath: String(row.path),
          contentHash,
          byteLength: bytes.byteLength,
          lineCount,
          text,
        };
      });
    } finally {
      this.activeHeavyQueries--;
    }
  }

  async project(
    jobId: string,
    projectId: string,
    kind: ProjectQuery,
    input: unknown,
  ) {
    if (this.activeHeavyQueries >= MAX_HEAVY_QUERIES)
      throw new ServiceError(
        429,
        'QUERY_CAPACITY_EXCEEDED',
        'Too many symbol, graph or evidence queries are active; retry shortly.',
      );
    this.activeHeavyQueries++;
    try {
      return await this.executeProject(jobId, projectId, kind, input);
    } finally {
      this.activeHeavyQueries--;
    }
  }

  private async executeProject(
    jobId: string,
    projectId: string,
    kind: ProjectQuery,
    input: unknown,
  ) {
    const snapshot = await withScanRead(this.db, jobId, async (db) => {
      const expectedSnapshotId = await this.scans.publishedSnapshot(
        jobId,
        projectId,
        db,
      );
      const request =
        kind === 'neighbors'
          ? graphNeighborsRequestSchema.parse(input)
          : kind === 'paths'
            ? findSymbolPathsRequestSchema.parse(input)
            : kind === 'tests'
              ? listTestsRequestSchema.parse(input)
              : kind === 'test-trace'
                ? getTestTraceRequestSchema.parse(input)
                : kind === 'symbol-tests'
                  ? findTestsForSymbolRequestSchema.parse(input)
                  : getSourceEvidenceRequestSchema.parse(input);
      if (request.snapshotId !== expectedSnapshotId)
        throw new ServiceError(
          409,
          'SNAPSHOT_MISMATCH',
          'Query snapshot does not match the selected project.',
        );
      await protectSnapshotRead(db, expectedSnapshotId);
      return loadSnapshotContentsInTransaction(db, expectedSnapshotId);
    });
    const { investigation } = snapshot;
    if (kind === 'neighbors') {
      const neighbors = graphNeighborsRequestSchema.parse(input);
      return validateServerResult(() =>
        parseGraphNeighborsResult(
          neighbors,
          investigation.neighbors(neighbors),
        ),
      );
    }
    if (kind === 'paths') {
      const paths = findSymbolPathsRequestSchema.parse(input);
      return validateServerResult(() =>
        parseFindSymbolPathsResult(paths, investigation.paths(paths)),
      );
    }
    if (kind === 'tests') {
      const testsRequest = listTestsRequestSchema.parse(input);
      return validateServerResult(() =>
        parseListTestsResult(
          testsRequest,
          investigation.listTests(testsRequest),
        ),
      );
    }
    if (kind === 'test-trace') {
      const traceRequest = getTestTraceRequestSchema.parse(input);
      return validateServerResult(() =>
        parseGetTestTraceResult(
          traceRequest,
          investigation.getTestTrace(traceRequest),
        ),
      );
    }
    if (kind === 'symbol-tests') {
      const symbolTestsRequest = findTestsForSymbolRequestSchema.parse(input);
      return validateServerResult(() =>
        investigation.findTestsForSymbol(symbolTestsRequest),
      );
    }
    const evidence = getSourceEvidenceRequestSchema.parse(input);
    return validateServerResult(() =>
      parseGetSourceEvidenceResult(
        evidence,
        investigation.sourceEvidence(evidence),
      ),
    );
  }

  private collectBoundedEvidenceIds(
    symbols: readonly { id: string; declarationEvidenceId: string }[],
    relations: readonly {
      siteEvidenceId: string;
      resolution: { evidenceIds: readonly string[] };
    }[],
    rootSymbolId: string,
  ): string[] {
    return selectBoundedEvidenceIds(symbols, relations, rootSymbolId);
  }

  /**
   * Hydrates the snapshot once for graph-neighbors + verified source excerpts,
   * releasing the heavy-query slot immediately before any AI provider I/O.
   */
  async aiProjection(
    jobId: string,
    projectId: string,
    neighborsInput: unknown,
  ): Promise<{
    graph: GraphNeighborsResponse;
    evidenceBatch: GetSourceEvidenceResponse;
  }> {
    if (this.activeHeavyQueries >= MAX_HEAVY_QUERIES)
      throw new ServiceError(
        429,
        'QUERY_CAPACITY_EXCEEDED',
        'Too many symbol, graph or evidence queries are active; retry shortly.',
      );
    this.activeHeavyQueries++;
    try {
      const request = graphNeighborsRequestSchema.parse(neighborsInput);
      const snapshot = await withScanRead(this.db, jobId, async (db) => {
        const expectedSnapshotId = await this.scans.publishedSnapshot(
          jobId,
          projectId,
          db,
        );
        if (request.snapshotId !== expectedSnapshotId)
          throw new ServiceError(
            409,
            'SNAPSHOT_MISMATCH',
            'Query snapshot does not match the selected project.',
          );
        await protectSnapshotRead(db, expectedSnapshotId);
        return loadSnapshotContentsInTransaction(db, expectedSnapshotId);
      });
      const { investigation } = snapshot;
      const graph = validateServerResult(() =>
        parseGraphNeighborsResult(request, investigation.neighbors(request)),
      );
      const evidenceIds = this.collectBoundedEvidenceIds(
        graph.symbols,
        graph.relations,
        graph.rootSymbolId,
      );
      const evidenceRequest = getSourceEvidenceRequestSchema.parse({
        snapshotId: request.snapshotId,
        evidenceIds,
      });
      const evidenceBatch = validateServerResult(() =>
        parseGetSourceEvidenceResult(
          evidenceRequest,
          investigation.sourceEvidence(evidenceRequest),
        ),
      );
      return { graph, evidenceBatch };
    } finally {
      this.activeHeavyQueries--;
    }
  }

  /**
   * Hydrates the snapshot once for symbol-paths + verified source excerpts,
   * releasing the heavy-query slot immediately before any AI provider I/O.
   */
  async aiPathProjection(
    jobId: string,
    projectId: string,
    pathsInput: unknown,
  ): Promise<{
    paths: FindSymbolPathsResponse;
    evidenceBatch: GetSourceEvidenceResponse;
  }> {
    if (this.activeHeavyQueries >= MAX_HEAVY_QUERIES)
      throw new ServiceError(
        429,
        'QUERY_CAPACITY_EXCEEDED',
        'Too many symbol, graph or evidence queries are active; retry shortly.',
      );
    this.activeHeavyQueries++;
    try {
      const request = findSymbolPathsRequestSchema.parse(pathsInput);
      const snapshot = await withScanRead(this.db, jobId, async (db) => {
        const expectedSnapshotId = await this.scans.publishedSnapshot(
          jobId,
          projectId,
          db,
        );
        if (request.snapshotId !== expectedSnapshotId)
          throw new ServiceError(
            409,
            'SNAPSHOT_MISMATCH',
            'Query snapshot does not match the selected project.',
          );
        await protectSnapshotRead(db, expectedSnapshotId);
        return loadSnapshotContentsInTransaction(db, expectedSnapshotId);
      });
      const { investigation } = snapshot;
      const paths = validateServerResult(() =>
        parseFindSymbolPathsResult(request, investigation.paths(request)),
      );
      const evidenceIds = this.collectBoundedEvidenceIds(
        paths.symbols,
        paths.relations,
        paths.fromSymbolId,
      );
      const evidenceRequest = getSourceEvidenceRequestSchema.parse({
        snapshotId: request.snapshotId,
        evidenceIds,
      });
      const evidenceBatch = validateServerResult(() =>
        parseGetSourceEvidenceResult(
          evidenceRequest,
          investigation.sourceEvidence(evidenceRequest),
        ),
      );
      return { paths, evidenceBatch };
    } finally {
      this.activeHeavyQueries--;
    }
  }
}

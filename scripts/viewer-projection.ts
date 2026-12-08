import { summarizeCoverage } from '@codethread/code-model';
import type { CodeSymbol } from '@codethread/code-model';
import {
  getSourceEvidenceRequestSchema,
  graphNeighborsRequestSchema,
  parseGetSourceEvidenceResult,
  parseGraphNeighborsResult,
  viewerGraphResponseSchema,
  viewerSessionResponseSchema,
  viewerSymbolSearchResponseSchema,
} from '@codethread/contracts';
import type { AnalysisSnapshot } from '@codethread/symbol-indexer';
import type { createInvestigation } from '@codethread/trace-engine';
import { z } from 'zod';
import { ViewerFailure } from './viewer-errors.ts';

const MAX_SYMBOLS_PER_PAGE = 50;
const MAX_GRAPH_DEPTH = 2;
const MAX_GRAPH_NODES = 50;
const MAX_UNKNOWN_ROWS = 50;
const ORDER = (left: string, right: string): number =>
  Buffer.compare(Buffer.from(left), Buffer.from(right));

export const sessionResponseSchema = viewerSessionResponseSchema;
const symbolSearchRequestSchema = z.strictObject({
  query: z.string().max(256).default(''),
  offset: z.number().int().min(0).max(20000).default(0),
});
export const symbolSearchResponseSchema = viewerSymbolSearchResponseSchema;

function compareSymbols(left: CodeSymbol, right: CodeSymbol): number {
  return (
    ORDER(left.filePath, right.filePath) ||
    left.range.start.offset - right.range.start.offset ||
    ORDER(left.key, right.key)
  );
}

function moduleDirectory(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 1) return '.';
  if (parts.length === 2) return parts[0]!;
  return `${parts[0]}/${parts[1]}`;
}

function summarizeProjectOverview(facts: AnalysisSnapshot['facts']) {
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  const symbolById = new Map(
    facts.symbols.map((sym) => [sym.id, sym] as const),
  );
  const moduleStats = new Map<
    string,
    { fileCount: number; symbolCount: number; exactRelationCount: number }
  >();

  for (const file of facts.files) {
    const dir = moduleDirectory(file.path);
    const stat = moduleStats.get(dir) ?? {
      fileCount: 0,
      symbolCount: 0,
      exactRelationCount: 0,
    };
    stat.fileCount += 1;
    moduleStats.set(dir, stat);
  }
  for (const sym of facts.symbols) {
    const dir = moduleDirectory(sym.filePath);
    const stat = moduleStats.get(dir);
    if (stat) stat.symbolCount += 1;
  }
  for (const rel of facts.relations) {
    if (rel.resolution.status !== 'exact') continue;
    const targetId = rel.resolution.targetId;
    if (rel.sourceSymbolId === targetId) continue;
    if (!symbolById.has(rel.sourceSymbolId) || !symbolById.has(targetId))
      continue;
    let outSet = outgoing.get(rel.sourceSymbolId);
    if (!outSet) {
      outSet = new Set();
      outgoing.set(rel.sourceSymbolId, outSet);
    }
    outSet.add(targetId);
    let inSet = incoming.get(targetId);
    if (!inSet) {
      inSet = new Set();
      incoming.set(targetId, inSet);
    }
    inSet.add(rel.sourceSymbolId);
    const srcSym = symbolById.get(rel.sourceSymbolId)!;
    const stat = moduleStats.get(moduleDirectory(srcSym.filePath));
    if (stat) stat.exactRelationCount += 1;
  }

  const scored = facts.symbols.map((symbol) => ({
    symbol,
    incomingCount: incoming.get(symbol.id)?.size ?? 0,
    outgoingCount: outgoing.get(symbol.id)?.size ?? 0,
  }));

  const entryPoints = scored
    .filter((item) => item.outgoingCount > 0)
    .sort(
      (a, b) =>
        (a.incomingCount === 0 ? 0 : 1) - (b.incomingCount === 0 ? 0 : 1) ||
        b.outgoingCount - a.outgoingCount ||
        a.incomingCount - b.incomingCount ||
        compareSymbols(a.symbol, b.symbol),
    )
    .slice(0, 6);

  const hotspots = scored
    .filter((item) => item.incomingCount > 0)
    .sort(
      (a, b) =>
        b.incomingCount - a.incomingCount ||
        b.outgoingCount - a.outgoingCount ||
        compareSymbols(a.symbol, b.symbol),
    )
    .slice(0, 6);

  const modules = [...moduleStats.entries()]
    .map(([directory, stat]) => ({ directory, ...stat }))
    .sort(
      (a, b) =>
        b.symbolCount - a.symbolCount ||
        b.fileCount - a.fileCount ||
        ORDER(a.directory, b.directory),
    )
    .slice(0, 8);

  return { entryPoints, hotspots, modules };
}

export function querySnapshot(
  snapshot: AnalysisSnapshot,
  investigation: ReturnType<typeof createInvestigation>,
  pathname: string,
  body: unknown,
): unknown {
  if (pathname === '/api/session') {
    z.strictObject({}).parse(body);
    return sessionResponseSchema.parse({
      snapshotId: snapshot.facts.snapshotId,
      identity: snapshot.facts.identity,
      counts: snapshot.facts.counts,
      coverage: summarizeCoverage(snapshot.facts.coverageByCapability),
      coverageByCapability: snapshot.facts.coverageByCapability,
      overview: summarizeProjectOverview(snapshot.facts),
    });
  }
  if (pathname === '/api/symbols') {
    const query = symbolSearchRequestSchema.parse(body);
    const normalized = query.query.toLowerCase();
    const matches = [...snapshot.facts.symbols]
      .sort(compareSymbols)
      .filter(
        (symbol) =>
          normalized.length === 0 ||
          symbol.name.toLowerCase().includes(normalized) ||
          symbol.filePath.toLowerCase().includes(normalized),
      );
    const items = matches.slice(
      query.offset,
      query.offset + MAX_SYMBOLS_PER_PAGE,
    );
    const next = query.offset + items.length;
    const result = symbolSearchResponseSchema.parse({
      snapshotId: snapshot.facts.snapshotId,
      query: query.query,
      offset: query.offset,
      limit: MAX_SYMBOLS_PER_PAGE,
      total: matches.length,
      nextOffset: next < matches.length ? next : null,
      items,
    });
    return result;
  }
  if (pathname === '/api/neighbors') {
    const request = graphNeighborsRequestSchema.parse(body);
    if (
      request.depth > MAX_GRAPH_DEPTH ||
      request.nodeLimit > MAX_GRAPH_NODES ||
      request.relationKinds.some(
        (kind) => kind !== 'calls' && kind !== 'references',
      )
    )
      throw new ViewerFailure(
        'INVALID_REQUEST',
        'Graph request exceeds the visual investigation profile.',
        400,
      );
    const graph = parseGraphNeighborsResult(
      request,
      investigation.neighbors(request),
    );
    const owned = snapshot.facts.observations.filter(
      (item) =>
        item.ownerId === request.symbolId &&
        item.status !== 'exact' &&
        item.relationId === null,
    );
    const diagnostics = new Map(
      snapshot.facts.diagnostics.map((item) => [item.id, item]),
    );
    const unknowns = {
      total: owned.length,
      items: owned.slice(0, MAX_UNKNOWN_ROWS).map((item) => ({
        evidenceId: item.evidenceId,
        status: item.status,
        diagnostic: item.diagnosticId
          ? (diagnostics.get(item.diagnosticId) ?? null)
          : null,
      })),
    };
    const result = viewerGraphResponseSchema.parse({ graph, unknowns });
    return result;
  }
  if (pathname === '/api/evidence') {
    const evidenceRequest = getSourceEvidenceRequestSchema.parse(body);
    const result = parseGetSourceEvidenceResult(
      evidenceRequest,
      investigation.sourceEvidence(evidenceRequest),
    );
    return result;
  }

  throw new ViewerFailure('NOT_FOUND', 'Resource not found.', 404);
}

import { summarizeCoverage } from '@codethread/code-model';
import type {
  CodeRelation,
  CodeSymbol,
  Diagnostic,
  SourceEvidence,
  TestCase,
  TestCodeLink,
  TestStep,
} from '@codethread/code-model';
import {
  decodeCursor,
  encodeCursor,
  filterKey,
  findTestsForSymbolRequestSchema,
  getTestTraceRequestSchema,
  listTestsRequestSchema,
  parseFindTestsForSymbolResult,
  parseGetTestTraceResult,
  parseListTestsResult,
  parseRelatedProductionSymbolsResult,
  relatedProductionSymbolsRequestSchema,
} from '@codethread/contracts';
import type {
  CursorPayload,
  FindTestsForSymbolResponse,
  ListTestsResponse,
  RelatedProductionSymbolsResponse,
  TestTrace,
} from '@codethread/contracts';
import type { InvestigationContext } from './context.js';
import { TraceError } from './fact-integrity.js';

interface PositionKey {
  filePath: string;
  offset: number;
  key: string;
}

function comparePosition(a: PositionKey, b: PositionKey): number {
  const pathCmp =
    a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0;
  if (pathCmp !== 0) return pathCmp;
  if (a.offset !== b.offset) return a.offset - b.offset;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function paginate<T>(
  items: readonly T[],
  positionOf: (item: T) => PositionKey,
  snapshotId: string,
  query: CursorPayload['query'],
  filters: unknown,
  limit: number,
  cursor?: string,
): { page: T[]; nextCursor: string | null; truncated: boolean } {
  const startAfter =
    cursor !== undefined ? decodeCursor(cursor).position : undefined;
  const filtered = startAfter
    ? items.filter((item) => comparePosition(positionOf(item), startAfter) > 0)
    : [...items];
  const hasMore = filtered.length > limit;
  const page = filtered.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          version: 1,
          snapshotId,
          query,
          filterKey: filterKey(filters),
          order: 'source-v1',
          position: positionOf(last),
        })
      : null;
  return { page, nextCursor, truncated: hasMore };
}

function baseMeta(
  context: InvestigationContext,
  truncated: boolean,
  appliedLimits: Record<string, number>,
  truncationReasons: (
    'result_limit' | 'step_limit' | 'symbol_limit' | 'relation_limit'
  )[] = [],
) {
  return {
    snapshotId: context.facts.snapshotId,
    evidenceBasis: 'static' as const,
    coverage: summarizeCoverage(context.facts.coverageByCapability),
    coverageByCapability: context.facts.coverageByCapability,
    truncated,
    truncationReasons,
    appliedLimits,
  };
}

function buildLinkSupport(
  context: InvestigationContext,
  links: readonly TestCodeLink[],
  declarations: readonly (CodeSymbol | TestCase)[],
) {
  const stepMap = new Map(
    (context.facts.testSteps ?? []).map((step) => [step.id, step]),
  );
  const stepIds = new Set<string>();
  const evidenceIds = new Set<string>();
  for (const decl of declarations) {
    evidenceIds.add(decl.declarationEvidenceId);
    if ('evidenceIds' in decl)
      for (const id of decl.evidenceIds) evidenceIds.add(id);
  }
  for (const link of links) {
    stepIds.add(link.stepId);
    evidenceIds.add(link.siteEvidenceId);
    for (const id of link.resolution.evidenceIds) evidenceIds.add(id);
  }
  const steps: TestStep[] = [];
  for (const id of stepIds) {
    const step = stepMap.get(id);
    if (step) {
      steps.push(step);
      evidenceIds.add(step.sourceEvidenceId);
      for (const evId of step.evidenceIds) evidenceIds.add(evId);
    }
  }
  const evidenceRefs: SourceEvidence[] = [];
  for (const id of evidenceIds) {
    const ev = context.evidence.get(id);
    if (ev) evidenceRefs.push(ev);
  }
  evidenceRefs.sort(context.compareEvidence);
  return { steps, evidenceRefs };
}

export function listTests(
  context: InvestigationContext,
  requestInput: unknown,
): ListTestsResponse {
  const request = listTestsRequestSchema.parse(requestInput);
  context.scope(request.snapshotId);
  const textFilter = request.filters.text?.toLowerCase();
  const suiteFilter = request.filters.suite?.toLowerCase();
  const all = [...(context.facts.tests ?? [])]
    .filter((test) => {
      if (
        request.filters.filePath !== undefined &&
        test.filePath !== request.filters.filePath
      )
        return false;
      if (
        suiteFilter !== undefined &&
        !test.suitePath.some((part) =>
          part.toLowerCase().includes(suiteFilter),
        ) &&
        !test.suitePath.join(' ').toLowerCase().includes(suiteFilter)
      )
        return false;
      if (
        textFilter !== undefined &&
        !test.name.toLowerCase().includes(textFilter) &&
        !test.filePath.toLowerCase().includes(textFilter) &&
        !test.suitePath.some((part) => part.toLowerCase().includes(textFilter))
      )
        return false;
      return true;
    })
    .sort((a, b) =>
      comparePosition(
        { filePath: a.filePath, offset: a.range.start.offset, key: a.key },
        { filePath: b.filePath, offset: b.range.start.offset, key: b.key },
      ),
    );
  const { page, nextCursor, truncated } = paginate(
    all,
    (test) => ({
      filePath: test.filePath,
      offset: test.range.start.offset,
      key: test.key,
    }),
    request.snapshotId,
    'list_tests',
    request.filters,
    request.limit,
    request.cursor,
  );
  return parseListTestsResult(request, {
    meta: baseMeta(
      context,
      truncated,
      { pageSize: request.limit },
      truncated ? ['result_limit'] : [],
    ),
    items: page,
    nextCursor,
  });
}

export function getTestTrace(
  context: InvestigationContext,
  requestInput: unknown,
): TestTrace {
  const request = getTestTraceRequestSchema.parse(requestInput);
  context.scope(request.snapshotId);
  const test = (context.facts.tests ?? []).find(
    (item) => item.id === request.testId,
  );
  if (!test) throw new TraceError('ENTITY_NOT_FOUND', 'Test case not found');

  const allSteps = (context.facts.testSteps ?? [])
    .filter((step) => step.testId === test.id)
    .sort((a, b) => a.syntaxOrdinal - b.syntaxOrdinal);
  const stepsTruncated = allSteps.length > request.stepLimit;
  const steps = allSteps.slice(0, request.stepLimit);
  const stepIds = new Set(steps.map((step) => step.id));

  const candidateLinks = (context.facts.testLinks ?? []).filter(
    (link) => link.testId === test.id && stepIds.has(link.stepId),
  );
  const symbolMap = new Map<string, CodeSymbol>();
  const admittedLinks: TestCodeLink[] = [];
  const admittedRelations: CodeRelation[] = [];
  let symbolsTruncated = false;
  let relationsTruncated = false;

  for (const link of candidateLinks) {
    if (admittedLinks.length >= request.relationLimit) {
      relationsTruncated = true;
      break;
    }
    if (link.resolution.status === 'exact') {
      const target = context.symbols.get(link.resolution.targetId);
      if (!target) continue;
      if (!symbolMap.has(target.id)) {
        if (symbolMap.size >= request.symbolLimit) {
          symbolsTruncated = true;
          continue;
        }
        symbolMap.set(target.id, target);
      }
    }
    admittedLinks.push(link);
  }

  // Include 1-hop exact production outgoing calls for traced production symbols.
  const initialTargets = [...symbolMap.keys()];
  for (const symId of initialTargets) {
    for (const rel of context.outgoing.get(symId) ?? []) {
      if (rel.kind !== 'calls') continue;
      if (
        admittedLinks.length + admittedRelations.length >=
        request.relationLimit
      ) {
        relationsTruncated = true;
        break;
      }
      if (rel.resolution.status === 'exact') {
        const target = context.symbols.get(rel.resolution.targetId);
        if (!target) continue;
        if (!symbolMap.has(target.id)) {
          if (symbolMap.size >= request.symbolLimit) {
            symbolsTruncated = true;
            continue;
          }
          symbolMap.set(target.id, target);
        }
      }
      admittedRelations.push(rel);
    }
  }

  const evidenceIds = new Set<string>([test.declarationEvidenceId]);
  const diagnosticIds = new Set<string>();
  for (const step of steps) {
    evidenceIds.add(step.sourceEvidenceId);
    for (const id of step.evidenceIds) evidenceIds.add(id);
  }
  for (const sym of symbolMap.values()) {
    evidenceIds.add(sym.declarationEvidenceId);
    for (const id of sym.evidenceIds) evidenceIds.add(id);
  }
  for (const link of admittedLinks) {
    evidenceIds.add(link.siteEvidenceId);
    for (const id of link.resolution.evidenceIds) evidenceIds.add(id);
    if (link.resolution.status !== 'exact')
      for (const id of link.resolution.diagnosticIds) diagnosticIds.add(id);
  }
  for (const rel of admittedRelations) {
    evidenceIds.add(rel.siteEvidenceId);
    for (const id of rel.resolution.evidenceIds) evidenceIds.add(id);
    if (rel.resolution.status !== 'exact')
      for (const id of rel.resolution.diagnosticIds) diagnosticIds.add(id);
  }

  const evidenceRefs: SourceEvidence[] = [];
  for (const id of evidenceIds) {
    const ev = context.evidence.get(id);
    if (ev) evidenceRefs.push(ev);
  }
  evidenceRefs.sort(context.compareEvidence);

  const diagnostics: Diagnostic[] = [];
  for (const id of diagnosticIds) {
    const diag = context.diagnostics.get(id);
    if (diag) diagnostics.push(diag);
  }
  diagnostics.sort(context.compareDiagnostic);
  const limitedDiagnostics = diagnostics.slice(0, 200);

  const reasons: (
    'step_limit' | 'symbol_limit' | 'relation_limit' | 'result_limit'
  )[] = [];
  if (stepsTruncated) reasons.push('step_limit');
  if (symbolsTruncated) reasons.push('symbol_limit');
  if (relationsTruncated) reasons.push('relation_limit');
  if (diagnostics.length > 200) reasons.push('result_limit');
  const truncated = reasons.length > 0;

  return parseGetTestTraceResult(request, {
    meta: baseMeta(
      context,
      truncated,
      {
        steps: request.stepLimit,
        symbols: request.symbolLimit,
        relationships: request.relationLimit,
        evidence: 5000,
        diagnostics: 200,
      },
      reasons,
    ),
    test,
    steps,
    links: admittedLinks,
    symbols: [...symbolMap.values()].sort(context.compareSymbol),
    relations: admittedRelations.sort(context.compareRelation),
    evidenceRefs,
    diagnostics: limitedDiagnostics,
  });
}

export function relatedProductionSymbols(
  context: InvestigationContext,
  requestInput: unknown,
): RelatedProductionSymbolsResponse {
  const request = relatedProductionSymbolsRequestSchema.parse(requestInput);
  context.scope(request.snapshotId);
  const test = (context.facts.tests ?? []).find(
    (item) => item.id === request.testId,
  );
  if (!test) throw new TraceError('ENTITY_NOT_FOUND', 'Test case not found');
  const bySymbol = new Map<string, TestCodeLink[]>();
  for (const link of context.facts.testLinks ?? []) {
    if (link.testId !== test.id || link.resolution.status !== 'exact') continue;
    const rows = bySymbol.get(link.resolution.targetId);
    if (rows) rows.push(link);
    else bySymbol.set(link.resolution.targetId, [link]);
  }
  const items = [...bySymbol.entries()]
    .map(([symbolId, links]) => ({
      symbol: context.symbols.get(symbolId)!,
      links,
    }))
    .filter((item) => item.symbol !== undefined)
    .sort((a, b) =>
      comparePosition(
        {
          filePath: a.symbol.filePath,
          offset: a.symbol.range.start.offset,
          key: a.symbol.key,
        },
        {
          filePath: b.symbol.filePath,
          offset: b.symbol.range.start.offset,
          key: b.symbol.key,
        },
      ),
    );
  const { page, nextCursor, truncated } = paginate(
    items,
    (item) => ({
      filePath: item.symbol.filePath,
      offset: item.symbol.range.start.offset,
      key: item.symbol.key,
    }),
    request.snapshotId,
    'related_symbols',
    { testId: request.testId },
    request.limit,
    request.cursor,
  );
  const support = buildLinkSupport(
    context,
    page.flatMap((item) => item.links),
    page.map((item) => item.symbol),
  );
  return parseRelatedProductionSymbolsResult(
    request,
    {
      meta: baseMeta(
        context,
        truncated,
        { pageSize: request.limit, relationships: 1000 },
        truncated ? ['result_limit'] : [],
      ),
      testId: request.testId,
      items: page,
      nextCursor,
    },
    support,
  );
}

export function findTestsForSymbol(
  context: InvestigationContext,
  requestInput: unknown,
): FindTestsForSymbolResponse {
  const request = findTestsForSymbolRequestSchema.parse(requestInput);
  context.scope(request.snapshotId);
  context.requiredSymbol(request.symbolId);
  const testMap = new Map(
    (context.facts.tests ?? []).map((test) => [test.id, test]),
  );
  const byTest = new Map<string, TestCodeLink[]>();
  for (const link of context.facts.testLinks ?? []) {
    if (
      link.resolution.status !== 'exact' ||
      link.resolution.targetId !== request.symbolId
    )
      continue;
    const rows = byTest.get(link.testId);
    if (rows) rows.push(link);
    else byTest.set(link.testId, [link]);
  }
  const items = [...byTest.entries()]
    .map(([testId, links]) => ({ test: testMap.get(testId)!, links }))
    .filter((item) => item.test !== undefined)
    .sort((a, b) =>
      comparePosition(
        {
          filePath: a.test.filePath,
          offset: a.test.range.start.offset,
          key: a.test.key,
        },
        {
          filePath: b.test.filePath,
          offset: b.test.range.start.offset,
          key: b.test.key,
        },
      ),
    );
  const { page, nextCursor, truncated } = paginate(
    items,
    (item) => ({
      filePath: item.test.filePath,
      offset: item.test.range.start.offset,
      key: item.test.key,
    }),
    request.snapshotId,
    'tests_for_symbol',
    { symbolId: request.symbolId },
    request.limit,
    request.cursor,
  );
  const support = buildLinkSupport(
    context,
    page.flatMap((item) => item.links),
    page.map((item) => item.test),
  );
  return parseFindTestsForSymbolResult(
    request,
    {
      meta: baseMeta(
        context,
        truncated,
        { pageSize: request.limit, relationships: 1000 },
        truncated ? ['result_limit'] : [],
      ),
      symbolId: request.symbolId,
      items: page,
      nextCursor,
    },
    support,
  );
}

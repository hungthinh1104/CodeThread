import type {
  CodeRelation,
  CodeSymbol,
  Diagnostic,
  SourceEvidence,
  TestCodeLink,
  TestStep,
} from '@codethread/code-model';
import {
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
  FindTestsForSymbolResponse,
  ListTestsResponse,
  RelatedProductionSymbolsResponse,
  TestTrace,
} from '@codethread/contracts';
import type { InvestigationContext } from './context.js';
import { TraceError } from './fact-integrity.js';
import {
  baseMeta,
  comparePosition,
  MAX_DIAGNOSTICS,
  MAX_EVIDENCE_REFS,
  MAX_PAGE_LINKS,
  paginate,
  paginateWithLinkBudget,
} from './test-pagination.js';

function compareTestLink(
  context: InvestigationContext,
  left: TestCodeLink,
  right: TestCodeLink,
): number {
  const leftEv = context.evidence.get(left.siteEvidenceId);
  const rightEv = context.evidence.get(right.siteEvidenceId);
  if (leftEv && rightEv) {
    const order = context.compareEvidence(leftEv, rightEv);
    if (order !== 0) return order;
  }
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

function admitBudget(
  evidenceIds: Set<string>,
  diagnosticIds: Set<string>,
  neededEvidence: Iterable<string>,
  neededDiagnostics: Iterable<string>,
): boolean {
  const addEv = new Set<string>();
  const addDiag = new Set<string>();
  for (const id of neededEvidence) {
    if (!evidenceIds.has(id)) addEv.add(id);
  }
  for (const id of neededDiagnostics) {
    if (!diagnosticIds.has(id)) addDiag.add(id);
  }
  if (
    evidenceIds.size + addEv.size > MAX_EVIDENCE_REFS ||
    diagnosticIds.size + addDiag.size > MAX_DIAGNOSTICS
  )
    return false;
  for (const id of addEv) evidenceIds.add(id);
  for (const id of addDiag) diagnosticIds.add(id);
  return true;
}

interface TraceBudgetState {
  readonly context: InvestigationContext;
  readonly symbolLimit: number;
  readonly relationLimit: number;
  readonly evidenceIds: Set<string>;
  readonly diagnosticIds: Set<string>;
  readonly symbolMap: Map<string, CodeSymbol>;
  readonly admittedLinks: TestCodeLink[];
  readonly admittedRelations: CodeRelation[];
  truncated: boolean;
}

function admitTestLinks(
  state: TraceBudgetState,
  candidateLinks: readonly TestCodeLink[],
): void {
  for (const link of candidateLinks) {
    if (state.admittedLinks.length >= state.relationLimit) {
      state.truncated = true;
      break;
    }
    let nextTarget: CodeSymbol | undefined;
    if (link.resolution.status === 'exact') {
      const target = state.context.symbols.get(link.resolution.targetId);
      if (!target) continue;
      if (!state.symbolMap.has(target.id)) {
        if (state.symbolMap.size >= state.symbolLimit) {
          state.truncated = true;
          continue;
        }
        nextTarget = target;
      }
    }
    const reqEv = [
      link.siteEvidenceId,
      ...link.resolution.evidenceIds,
      ...(nextTarget
        ? [nextTarget.declarationEvidenceId, ...nextTarget.evidenceIds]
        : []),
    ];
    const reqDiag =
      link.resolution.status !== 'exact' ? link.resolution.diagnosticIds : [];
    if (!admitBudget(state.evidenceIds, state.diagnosticIds, reqEv, reqDiag)) {
      state.truncated = true;
      continue;
    }
    if (nextTarget) state.symbolMap.set(nextTarget.id, nextTarget);
    state.admittedLinks.push(link);
  }
}

function admitDownstreamCalls(state: TraceBudgetState): void {
  for (const symId of [...state.symbolMap.keys()]) {
    for (const rel of state.context.outgoing.get(symId) ?? []) {
      if (rel.kind !== 'calls') continue;
      if (
        state.admittedLinks.length + state.admittedRelations.length >=
        state.relationLimit
      ) {
        state.truncated = true;
        break;
      }
      let nextTarget: CodeSymbol | undefined;
      if (rel.resolution.status === 'exact') {
        const target = state.context.symbols.get(rel.resolution.targetId);
        if (!target) continue;
        if (!state.symbolMap.has(target.id)) {
          if (state.symbolMap.size >= state.symbolLimit) {
            state.truncated = true;
            continue;
          }
          nextTarget = target;
        }
      }
      const reqEv = [
        rel.siteEvidenceId,
        ...rel.resolution.evidenceIds,
        ...(nextTarget
          ? [nextTarget.declarationEvidenceId, ...nextTarget.evidenceIds]
          : []),
      ];
      const reqDiag =
        rel.resolution.status !== 'exact' ? rel.resolution.diagnosticIds : [];
      if (
        !admitBudget(state.evidenceIds, state.diagnosticIds, reqEv, reqDiag)
      ) {
        state.truncated = true;
        continue;
      }
      if (nextTarget) state.symbolMap.set(nextTarget.id, nextTarget);
      state.admittedRelations.push(rel);
    }
  }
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

  const state: TraceBudgetState = {
    context,
    symbolLimit: request.symbolLimit,
    relationLimit: request.relationLimit,
    evidenceIds: new Set<string>([test.declarationEvidenceId]),
    diagnosticIds: new Set<string>(),
    symbolMap: new Map<string, CodeSymbol>(),
    admittedLinks: [],
    admittedRelations: [],
    truncated: false,
  };

  const allSteps = (context.facts.testSteps ?? [])
    .filter((step) => step.testId === test.id)
    .sort((a, b) => a.syntaxOrdinal - b.syntaxOrdinal);
  const stepById = new Map(allSteps.map((step) => [step.id, step]));
  const steps: TestStep[] = [];
  const admittedStepIds = new Set<string>();
  for (const step of allSteps) {
    if (admittedStepIds.has(step.id)) continue;
    const chain: TestStep[] = [];
    let cursor: TestStep | undefined = step;
    while (cursor && !admittedStepIds.has(cursor.id)) {
      chain.push(cursor);
      cursor = cursor.parentStepId
        ? stepById.get(cursor.parentStepId)
        : undefined;
    }
    chain.reverse();
    if (steps.length + chain.length > request.stepLimit) {
      state.truncated = true;
      break;
    }
    const reqEv = chain.flatMap((item) => [
      item.sourceEvidenceId,
      ...item.evidenceIds,
    ]);
    if (!admitBudget(state.evidenceIds, state.diagnosticIds, reqEv, [])) {
      state.truncated = true;
      break;
    }
    for (const item of chain) {
      steps.push(item);
      admittedStepIds.add(item.id);
    }
  }
  steps.sort((a, b) => a.syntaxOrdinal - b.syntaxOrdinal);
  const candidateLinks = (context.facts.testLinks ?? [])
    .filter(
      (link) => link.testId === test.id && admittedStepIds.has(link.stepId),
    )
    .sort((a, b) => compareTestLink(context, a, b));
  admitTestLinks(state, candidateLinks);
  admitDownstreamCalls(state);

  const evidenceRefs: SourceEvidence[] = [];
  for (const id of state.evidenceIds) {
    const ev = context.evidence.get(id);
    if (ev) evidenceRefs.push(ev);
  }
  evidenceRefs.sort(context.compareEvidence);

  const diagnostics: Diagnostic[] = [];
  for (const id of state.diagnosticIds) {
    const diag = context.diagnostics.get(id);
    if (diag) diagnostics.push(diag);
  }
  diagnostics.sort(context.compareDiagnostic);

  return parseGetTestTraceResult(request, {
    meta: baseMeta(
      context,
      state.truncated,
      {
        steps: request.stepLimit,
        symbols: request.symbolLimit,
        relationships: request.relationLimit,
        evidence: MAX_EVIDENCE_REFS,
        diagnostics: MAX_DIAGNOSTICS,
      },
      state.truncated ? ['result_limit'] : [],
    ),
    test,
    steps,
    links: state.admittedLinks,
    symbols: [...state.symbolMap.values()].sort(context.compareSymbol),
    relations: state.admittedRelations.sort(context.compareRelation),
    evidenceRefs,
    diagnostics,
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
      links: links.sort((a, b) => compareTestLink(context, a, b)),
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
  const { page, steps, evidenceRefs, nextCursor, truncated } =
    paginateWithLinkBudget(
      context,
      items,
      (item) => ({
        filePath: item.symbol.filePath,
        offset: item.symbol.range.start.offset,
        key: item.symbol.key,
      }),
      (item) => item.symbol,
      request.snapshotId,
      'related_symbols',
      { testId: request.testId },
      request.limit,
      request.cursor,
    );
  return parseRelatedProductionSymbolsResult(
    request,
    {
      meta: baseMeta(
        context,
        truncated,
        { pageSize: request.limit, relationships: MAX_PAGE_LINKS },
        truncated ? ['result_limit'] : [],
      ),
      testId: request.testId,
      items: page,
      nextCursor,
    },
    { steps, evidenceRefs },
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
    .map(([testId, links]) => ({
      test: testMap.get(testId)!,
      links: links.sort((a, b) => compareTestLink(context, a, b)),
    }))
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
  const { page, steps, evidenceRefs, nextCursor, truncated } =
    paginateWithLinkBudget(
      context,
      items,
      (item) => ({
        filePath: item.test.filePath,
        offset: item.test.range.start.offset,
        key: item.test.key,
      }),
      (item) => item.test,
      request.snapshotId,
      'tests_for_symbol',
      { symbolId: request.symbolId },
      request.limit,
      request.cursor,
    );
  return parseFindTestsForSymbolResult(
    request,
    {
      meta: baseMeta(
        context,
        truncated,
        { pageSize: request.limit, relationships: MAX_PAGE_LINKS },
        truncated ? ['result_limit'] : [],
      ),
      symbolId: request.symbolId,
      items: page,
      nextCursor,
    },
    { steps, evidenceRefs },
  );
}

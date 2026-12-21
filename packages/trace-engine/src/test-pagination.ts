import { summarizeCoverage } from '@codethread/code-model';
import type {
  CodeSymbol,
  SourceEvidence,
  TestCase,
  TestCodeLink,
  TestStep,
} from '@codethread/code-model';
import { decodeCursor, encodeCursor, filterKey } from '@codethread/contracts';
import type { CursorPayload } from '@codethread/contracts';
import type { InvestigationContext } from './context.js';

export interface PositionKey {
  filePath: string;
  offset: number;
  key: string;
}

export const MAX_EVIDENCE_REFS = 5000;
export const MAX_DIAGNOSTICS = 200;
export const MAX_PAGE_LINKS = 1000;
export const MAX_PAGE_STEPS = 1000;

const utf8 = new TextEncoder();

export function compareUtf8(a: string, b: string): number {
  if (a === b) return 0;
  const left = utf8.encode(a),
    right = utf8.encode(b);
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}

export function comparePosition(a: PositionKey, b: PositionKey): number {
  const pathCmp = compareUtf8(a.filePath, b.filePath);
  if (pathCmp !== 0) return pathCmp;
  if (a.offset !== b.offset) return a.offset - b.offset;
  return compareUtf8(a.key, b.key);
}

export function baseMeta(
  context: InvestigationContext,
  truncated: boolean,
  appliedLimits: Record<string, number>,
  truncationReasons: ('result_limit' | 'depth_limit' | 'search_budget')[] = [],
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

function encodeNextCursor<T>(
  page: readonly T[],
  hasMore: boolean,
  positionOf: (item: T) => PositionKey,
  snapshotId: string,
  query: CursorPayload['query'],
  filters: unknown,
): string | null {
  const last = page.at(-1);
  if (!hasMore || !last) return null;
  return encodeCursor({
    version: 1,
    snapshotId,
    query,
    filterKey: filterKey(filters),
    order: 'source-v1',
    position: positionOf(last),
  });
}

export function paginate<T>(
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
  return {
    page,
    nextCursor: encodeNextCursor(
      page,
      hasMore,
      positionOf,
      snapshotId,
      query,
      filters,
    ),
    truncated: hasMore,
  };
}

export function paginateWithLinkBudget<
  T extends { links: readonly TestCodeLink[] },
>(
  context: InvestigationContext,
  items: readonly T[],
  positionOf: (item: T) => PositionKey,
  declarationOf: (item: T) => CodeSymbol | TestCase,
  snapshotId: string,
  query: CursorPayload['query'],
  filters: unknown,
  limit: number,
  cursor?: string,
): {
  page: T[];
  steps: TestStep[];
  evidenceRefs: SourceEvidence[];
  nextCursor: string | null;
  truncated: boolean;
} {
  const startAfter =
    cursor !== undefined ? decodeCursor(cursor).position : undefined;
  const filtered = startAfter
    ? items.filter((item) => comparePosition(positionOf(item), startAfter) > 0)
    : [...items];
  const stepMap = new Map(
    (context.facts.testSteps ?? []).map((step) => [step.id, step]),
  );
  const page: T[] = [];
  const stepIds = new Set<string>();
  const evidenceIds = new Set<string>();
  let totalLinks = 0;
  let truncated = false;

  for (const item of filtered) {
    if (page.length >= limit) {
      truncated = true;
      break;
    }
    const decl = declarationOf(item);
    const addedSteps = new Set<string>();
    const addedEvidence = new Set<string>();
    const addEv = (id: string) => {
      if (!evidenceIds.has(id)) addedEvidence.add(id);
    };
    addEv(decl.declarationEvidenceId);
    if ('evidenceIds' in decl) {
      for (const id of decl.evidenceIds) addEv(id);
    }
    for (const link of item.links) {
      if (!stepIds.has(link.stepId)) addedSteps.add(link.stepId);
      addEv(link.siteEvidenceId);
      for (const id of link.resolution.evidenceIds) addEv(id);
      const step = stepMap.get(link.stepId);
      if (step) {
        addEv(step.sourceEvidenceId);
        for (const id of step.evidenceIds) addEv(id);
      }
    }
    const nextLinks = totalLinks + item.links.length;
    const nextSteps = stepIds.size + addedSteps.size;
    const nextEvidence = evidenceIds.size + addedEvidence.size;
    if (
      nextLinks > MAX_PAGE_LINKS ||
      nextSteps > MAX_PAGE_STEPS ||
      nextEvidence > MAX_EVIDENCE_REFS
    ) {
      truncated = true;
      if (page.length === 0) {
        // Admit a bounded prefix of an oversized first item so pagination never deadlocks.
        const keptLinks: TestCodeLink[] = [];
        const declEv = new Set<string>([decl.declarationEvidenceId]);
        if ('evidenceIds' in decl) {
          for (const id of decl.evidenceIds) declEv.add(id);
        }
        if (declEv.size <= MAX_EVIDENCE_REFS) {
          for (const id of declEv) evidenceIds.add(id);
          for (const link of item.links) {
            if (keptLinks.length >= MAX_PAGE_LINKS) break;
            const linkSteps = new Set<string>();
            if (!stepIds.has(link.stepId)) linkSteps.add(link.stepId);
            const linkEv = new Set<string>();
            const addLinkEv = (id: string) => {
              if (!evidenceIds.has(id)) linkEv.add(id);
            };
            addLinkEv(link.siteEvidenceId);
            for (const id of link.resolution.evidenceIds) addLinkEv(id);
            const step = stepMap.get(link.stepId);
            if (step) {
              addLinkEv(step.sourceEvidenceId);
              for (const id of step.evidenceIds) addLinkEv(id);
            }
            if (
              stepIds.size + linkSteps.size > MAX_PAGE_STEPS ||
              evidenceIds.size + linkEv.size > MAX_EVIDENCE_REFS
            )
              break;
            keptLinks.push(link);
            for (const id of linkSteps) stepIds.add(id);
            for (const id of linkEv) evidenceIds.add(id);
          }
          if (keptLinks.length > 0) {
            page.push({ ...item, links: keptLinks });
          }
        }
      }
      break;
    }
    page.push(item);
    totalLinks = nextLinks;
    for (const id of addedSteps) stepIds.add(id);
    for (const id of addedEvidence) evidenceIds.add(id);
  }

  const steps: TestStep[] = [];
  for (const id of stepIds) {
    const step = stepMap.get(id);
    if (step) steps.push(step);
  }
  const evidenceRefs: SourceEvidence[] = [];
  for (const id of evidenceIds) {
    const ev = context.evidence.get(id);
    if (ev) evidenceRefs.push(ev);
  }
  evidenceRefs.sort(context.compareEvidence);

  return {
    page,
    steps,
    evidenceRefs,
    nextCursor: encodeNextCursor(
      page,
      truncated,
      positionOf,
      snapshotId,
      query,
      filters,
    ),
    truncated,
  };
}

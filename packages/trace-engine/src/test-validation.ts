import {
  testCaseSchema,
  testCodeLinkSchema,
  testStepSchema,
} from '@codethread/code-model';
import type { AnalysisFacts, SourceRange } from '@codethread/code-model';
import { ensure, sameRange, unique } from './fact-integrity.js';

function rangeContains(outer: SourceRange, inner: SourceRange): boolean {
  return (
    inner.start.offset >= outer.start.offset &&
    inner.end.offset <= outer.end.offset
  );
}

export function validateTestFacts(facts: AnalysisFacts): void {
  const tests = facts.tests ?? [];
  const steps = facts.testSteps ?? [];
  const links = facts.testLinks ?? [];
  if (!tests.length && !steps.length && !links.length) return;

  unique(tests);
  unique(steps);
  unique(links);

  const snapshot = facts.snapshotId;
  const files = new Map(facts.files.map((item) => [item.id, item]));
  const symbols = new Map(facts.symbols.map((item) => [item.id, item]));
  const evidence = new Map(facts.evidenceRefs.map((item) => [item.id, item]));
  const diagnostics = new Map(facts.diagnostics.map((item) => [item.id, item]));
  const testMap = new Map(tests.map((item) => [item.id, item]));
  const stepMap = new Map(steps.map((item) => [item.id, item]));

  for (const test of tests) {
    testCaseSchema.parse(test);
    const file = files.get(test.fileId);
    const decl = evidence.get(test.declarationEvidenceId);
    ensure(
      file &&
        decl &&
        test.snapshotId === snapshot &&
        test.filePath === file.path &&
        decl.fileId === file.id &&
        sameRange(test.range, decl.range),
    );
  }

  const verifiedSteps = new Set<string>();
  for (const step of steps) {
    testStepSchema.parse(step);
    const src = evidence.get(step.sourceEvidenceId);
    ensure(
      step.snapshotId === snapshot &&
        testMap.has(step.testId) &&
        src !== undefined &&
        step.evidenceIds.every((id) => evidence.has(id)),
    );
    if (step.parentStepId !== null && !verifiedSteps.has(step.id)) {
      const seen = new Set<string>([step.id]);
      let cursor: string | null = step.parentStepId;
      while (cursor !== null && !verifiedSteps.has(cursor)) {
        ensure(!seen.has(cursor));
        seen.add(cursor);
        const parent = stepMap.get(cursor);
        ensure(parent && parent.testId === step.testId);
        cursor = parent.parentStepId;
      }
      if (cursor !== null) {
        const parent = stepMap.get(cursor);
        ensure(parent && parent.testId === step.testId);
      }
      for (const id of seen) verifiedSteps.add(id);
    } else {
      verifiedSteps.add(step.id);
    }
  }

  for (const link of links) {
    testCodeLinkSchema.parse(link);
    const step = stepMap.get(link.stepId);
    const site = evidence.get(link.siteEvidenceId);
    const stepSrc = step ? evidence.get(step.sourceEvidenceId) : undefined;
    ensure(
      step &&
        site &&
        stepSrc &&
        link.snapshotId === snapshot &&
        link.testId === step.testId &&
        site.fileId === stepSrc.fileId &&
        rangeContains(stepSrc.range, site.range) &&
        link.resolution.evidenceIds.every((id) => evidence.has(id)),
    );
    if (link.resolution.status === 'exact') {
      const target = symbols.get(link.resolution.targetId);
      ensure(
        target &&
          link.resolution.evidenceIds.includes(target.declarationEvidenceId),
      );
    } else {
      ensure(link.resolution.diagnosticIds.every((id) => diagnostics.has(id)));
    }
  }
}

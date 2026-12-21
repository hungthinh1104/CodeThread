import { z } from 'zod';
import { responseContextFor } from './ai-packet.js';
import {
  aiSynthesisResponseSchema,
  aiSynthesizeRequestSchema,
} from './ai-queries.js';
import type { AiSynthesisResponse, AiSynthesizeRequest } from './ai-queries.js';

function assertSubset(
  cited: readonly string[],
  allowed: ReadonlySet<string>,
  path: (string | number)[],
  label: string,
  context: z.RefinementCtx,
): void {
  for (const id of cited) {
    if (!allowed.has(id)) {
      context.addIssue({
        code: 'custom',
        path,
        message: `${label} ${id} is not present in the request packet`,
      });
      return;
    }
  }
}

/** Validates an AI synthesis response against its originating snapshot packet. */
function sameContext(
  actual: ReturnType<typeof responseContextFor>,
  expected: ReturnType<typeof responseContextFor>,
): boolean {
  const actualReasons = [...actual.truncationReasons].sort();
  const expectedReasons = [...expected.truncationReasons].sort();
  return (
    actual.truncated === expected.truncated &&
    actual.redactedExcerpts === expected.redactedExcerpts &&
    actualReasons.length === expectedReasons.length &&
    actualReasons.every((reason, idx) => reason === expectedReasons[idx]) &&
    JSON.stringify(actual.omitted) === JSON.stringify(expected.omitted)
  );
}

export function parseAiSynthesisResult(
  request: AiSynthesizeRequest,
  response: unknown,
): AiSynthesisResponse {
  const checkedRequest = aiSynthesizeRequestSchema.parse(request);
  const { packet } = checkedRequest;
  const excerptIds = new Set(packet.excerpts.map((item) => item.evidenceId));
  const symbolIds = new Set(packet.symbols.map((item) => item.id));
  const relationIds = new Set(packet.relations.map((item) => item.id));
  const diagnosticIds = new Set(packet.diagnostics.map((item) => item.id));

  return aiSynthesisResponseSchema
    .superRefine((value, context) => {
      if (value.snapshotId !== packet.snapshotId) {
        context.addIssue({
          code: 'custom',
          path: ['snapshotId'],
          message: 'AI synthesis snapshot does not match request packet',
        });
      }
      if (value.rootSymbolId !== packet.rootSymbolId) {
        context.addIssue({
          code: 'custom',
          path: ['rootSymbolId'],
          message: 'AI synthesis root symbol does not match request packet',
        });
      }
      const relationById = new Map(
        packet.relations.map((item) => [item.id, item] as const),
      );
      const expectedContext = responseContextFor(packet);
      if (!sameContext(value.context, expectedContext)) {
        context.addIssue({
          code: 'custom',
          path: ['context'],
          message:
            'AI synthesis context limits do not match the request packet',
        });
      }
      if (value.task !== checkedRequest.task) {
        context.addIssue({
          code: 'custom',
          path: ['task'],
          message: 'AI synthesis task does not match request',
        });
      }
      if (value.claims.length > checkedRequest.maxClaims) {
        context.addIssue({
          code: 'custom',
          path: ['claims'],
          message: 'AI synthesis claims exceed requested maxClaims',
        });
      }
      if (value.nextSteps.length > checkedRequest.maxNextSteps) {
        context.addIssue({
          code: 'custom',
          path: ['nextSteps'],
          message: 'AI synthesis nextSteps exceed requested maxNextSteps',
        });
      }
      value.claims.forEach((claim, index) => {
        assertSubset(
          claim.evidenceIds,
          excerptIds,
          ['claims', index, 'evidenceIds'],
          'Evidence ID',
          context,
        );
        assertSubset(
          claim.symbolIds,
          symbolIds,
          ['claims', index, 'symbolIds'],
          'Symbol ID',
          context,
        );
        assertSubset(
          claim.relationIds,
          relationIds,
          ['claims', index, 'relationIds'],
          'Relation ID',
          context,
        );
        assertSubset(
          claim.diagnosticIds,
          diagnosticIds,
          ['claims', index, 'diagnosticIds'],
          'Diagnostic ID',
          context,
        );
        const citedRels = claim.relationIds
          .map((id) => relationById.get(id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item));
        if (
          claim.assertedRelation === 'exact_call' &&
          (citedRels.length === 0 ||
            citedRels.some(
              (rel) => rel.resolution !== 'exact' || rel.kind !== 'calls',
            ))
        ) {
          context.addIssue({
            code: 'custom',
            path: ['claims', index, 'assertedRelation'],
            message: 'exact_call claim must cite only exact calls relations',
          });
        } else if (
          claim.assertedRelation === 'exact_reference' &&
          (citedRels.length === 0 ||
            citedRels.some(
              (rel) => rel.resolution !== 'exact' || rel.kind !== 'references',
            ))
        ) {
          context.addIssue({
            code: 'custom',
            path: ['claims', index, 'assertedRelation'],
            message:
              'exact_reference claim must cite only exact references relations',
          });
        } else if (
          claim.assertedRelation === 'non_exact' &&
          (citedRels.length === 0 ||
            citedRels.every((rel) => rel.resolution === 'exact'))
        ) {
          context.addIssue({
            code: 'custom',
            path: ['claims', index, 'assertedRelation'],
            message:
              'non_exact claim must cite at least one non-exact relation',
          });
        }
      });
      value.nextSteps.forEach((step, index) => {
        if (!symbolIds.has(step.symbolId)) {
          context.addIssue({
            code: 'custom',
            path: ['nextSteps', index, 'symbolId'],
            message: `Next-step symbol ${step.symbolId} is not in the request packet`,
          });
        }
        assertSubset(
          step.supportingEvidenceIds,
          excerptIds,
          ['nextSteps', index, 'supportingEvidenceIds'],
          'Evidence ID',
          context,
        );
      });
    })
    .parse(response);
}

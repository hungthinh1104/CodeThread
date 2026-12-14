import type {
  AnalysisFacts,
  AnalysisResourceProfile,
  VerifiedSourceReader,
} from '@codethread/code-model';
import { createContext } from './context.js';
import { neighbors, paths } from './traversal.js';
import { sourceEvidence } from './evidence.js';
import {
  findTestsForSymbol,
  getTestTrace,
  listTests,
  relatedProductionSymbols,
} from './test-trace.js';
export { TraceError } from './fact-integrity.js';

export function createInvestigation(
  input: AnalysisFacts,
  source: VerifiedSourceReader,
  options: { resourceProfile?: AnalysisResourceProfile } = {},
) {
  const context = createContext(input, source, options.resourceProfile);
  return Object.freeze({
    neighbors: (requestInput: unknown) => neighbors(context, requestInput),
    paths: (requestInput: unknown) => paths(context, requestInput),
    sourceEvidence: (requestInput: unknown) =>
      sourceEvidence(context, requestInput),
    listTests: (requestInput: unknown) => listTests(context, requestInput),
    getTestTrace: (requestInput: unknown) =>
      getTestTrace(context, requestInput),
    relatedProductionSymbols: (requestInput: unknown) =>
      relatedProductionSymbols(context, requestInput),
    findTestsForSymbol: (requestInput: unknown) =>
      findTestsForSymbol(context, requestInput),
  });
}

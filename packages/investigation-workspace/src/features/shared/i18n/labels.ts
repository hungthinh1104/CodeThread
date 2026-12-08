import type { Messages } from './en.ts';

function humanizeFallback(raw: string): string {
  return raw
    .replace(/\.v\d+$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
}

export function formatScanState(m: Messages, state: string): string {
  switch (state) {
    case 'queued':
      return m.enums.scanQueued;
    case 'running':
      return m.enums.scanRunning;
    case 'succeeded':
      return m.enums.scanSucceeded;
    case 'failed':
      return m.enums.scanFailed;
    case 'cancelled':
      return m.enums.scanCancelled;
    default:
      return humanizeFallback(state);
  }
}

export function formatActivationResult(m: Messages, value: string): string {
  switch (value) {
    case 'activated':
      return m.enums.actActivated;
    case 'stale':
      return m.enums.actStale;
    case 'not_eligible':
      return m.enums.actNotEligible;
    default:
      return humanizeFallback(value);
  }
}

export function formatProjectStatus(m: Messages, status: string): string {
  switch (status) {
    case 'ready':
      return m.enums.projReady;
    case 'solution':
      return m.enums.projSolution;
    case 'invalid':
      return m.enums.projInvalid;
    case 'unsupported':
      return m.enums.projUnsupported;
    case 'failed':
      return m.enums.projFailed;
    case 'not_analyzed':
      return m.enums.projNotAnalyzed;
    default:
      return humanizeFallback(status);
  }
}

export function formatServiceState(m: Messages, state: string): string {
  switch (state) {
    case 'ready':
      return m.enums.svcReady;
    case 'unavailable':
      return m.enums.svcUnavailable;
    default:
      return humanizeFallback(state);
  }
}

export function formatResolutionStatus(m: Messages, status: string): string {
  switch (status) {
    case 'exact':
      return m.enums.resExact;
    case 'unresolved':
      return m.enums.resUnresolved;
    case 'ambiguous':
      return m.enums.resAmbiguous;
    case 'unsupported':
      return m.enums.resUnsupported;
    default:
      return humanizeFallback(status);
  }
}

export function formatCoverageStatus(m: Messages, status: string): string {
  switch (status) {
    case 'full':
      return m.enums.covFull;
    case 'complete':
      return m.enums.covComplete;
    case 'partial':
      return m.enums.covPartial;
    case 'not_analyzed':
      return m.enums.covNotAnalyzed;
    case 'unsupported':
      return m.enums.covUnsupported;
    default:
      return humanizeFallback(status);
  }
}

export function formatTruncationReason(m: Messages, reason: string): string {
  switch (reason) {
    case 'result_limit':
      return m.enums.reasonResultLimit;
    case 'depth_limit':
      return m.enums.reasonDepthLimit;
    case 'node_limit':
      return m.enums.reasonNodeLimit;
    case 'edge_limit':
      return m.enums.reasonEdgeLimit;
    case 'search_budget':
      return m.enums.reasonSearchBudget;
    case 'byte_limit':
      return m.enums.reasonByteLimit;
    case 'time_limit':
      return m.enums.reasonTimeLimit;
    default:
      return humanizeFallback(reason);
  }
}

export function formatSymbolKind(m: Messages, kind: string): string {
  switch (kind) {
    case 'function':
      return m.enums.symFunction;
    case 'method':
      return m.enums.symMethod;
    case 'class':
      return m.enums.symClass;
    case 'arrow_function':
      return m.enums.symArrow;
    case 'variable':
      return m.enums.symVariable;
    case 'interface':
      return m.enums.symInterface;
    case 'type':
      return m.enums.symType;
    case 'enum':
      return m.enums.symEnum;
    case 'module':
      return m.enums.symModule;
    default:
      return humanizeFallback(kind);
  }
}

export function formatCapabilityName(m: Messages, key: string): string {
  switch (key) {
    case 'declarations.v1':
      return m.enums.capDeclarations;
    case 'relationships.v1':
      return m.enums.capRelationships;
    case 'named_functions.v1':
      return m.enums.capNamedFunctions;
    case 'direct_calls.v1':
      return m.enums.capDirectCalls;
    case 'imports.v1':
      return m.enums.capImports;
    case 'references.v1':
      return m.enums.capReferences;
    case 'property_calls.v1':
      return m.enums.capPropertyCalls;
    case 'arrow_functions.v1':
      return m.enums.capArrowFunctions;
    case 'test_behavior.v1':
      return m.enums.capTestBehavior;
    case 'decorators.v1':
      return m.enums.capDecorators;
    case 'framework_wiring.v1':
      return m.enums.capFrameworkWiring;
    case 'constructors.v1':
      return m.enums.capConstructors;
    default:
      return humanizeFallback(key);
  }
}

export function formatAppliedLimitKey(m: Messages, key: string): string {
  switch (key) {
    case 'maxDepth':
      return m.enums.limitMaxDepth;
    case 'maxNodes':
      return m.enums.limitMaxNodes;
    case 'maxEdges':
      return m.enums.limitMaxEdges;
    case 'maxRelations':
      return m.enums.limitMaxRelations;
    case 'maxResults':
      return m.enums.limitMaxResults;
    case 'maxUnknowns':
      return m.enums.limitMaxUnknowns;
    case 'maxPaths':
      return m.enums.limitMaxPaths;
    case 'maxSteps':
      return m.enums.limitMaxSteps;
    case 'maxSymbols':
      return m.enums.limitMaxSymbols;
    default: {
      const normalized = humanizeFallback(key);
      return normalized.charAt(0).toUpperCase() + normalized.slice(1);
    }
  }
}

export function formatTestStepKind(m: Messages, kind: string): string {
  switch (kind) {
    case 'setup':
      return m.enums.stepSetup;
    case 'call':
      return m.enums.stepCall;
    case 'assertion':
      return m.enums.stepAssertion;
    case 'act':
      return m.enums.stepAct;
    case 'arrange':
      return m.enums.stepArrange;
    case 'cleanup':
      return m.enums.stepCleanup;
    default:
      return humanizeFallback(kind);
  }
}

export function formatTestLinkKind(m: Messages, kind: string): string {
  switch (kind) {
    case 'call':
    case 'calls':
      return m.enums.linkCall;
    case 'reference':
    case 'references':
      return m.enums.linkReference;
    case 'assertion_target':
      return m.enums.linkAssertionTarget;
    case 'subject':
      return m.enums.linkSubject;
    default:
      return humanizeFallback(kind);
  }
}

export function formatTestParameterization(m: Messages, value: string): string {
  switch (value) {
    case 'each':
      return m.enums.paramEach;
    case 'table':
      return m.enums.paramTable;
    default:
      return humanizeFallback(value);
  }
}

export function formatRejectedKind(m: Messages, kind: string): string {
  switch (kind) {
    case 'claim':
      return m.enums.rejectedClaim;
    case 'nextStep':
    case 'next_step':
      return m.enums.rejectedNextStep;
    default:
      return humanizeFallback(kind);
  }
}

export function formatFileStatus(m: Messages, status: string): string {
  switch (status) {
    case 'analyzed':
      return m.explorer.statusAnalyzed;
    case 'not_analyzed':
      return m.explorer.statusNotAnalyzed;
    case 'excluded':
      return m.enums.fileExcluded;
    default:
      return humanizeFallback(status);
  }
}

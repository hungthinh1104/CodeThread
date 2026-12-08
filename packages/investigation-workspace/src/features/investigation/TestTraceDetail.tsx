import { useMemo } from 'react';
import type { TestTrace } from '@codethread/contracts';
import {
  formatResolutionStatus,
  formatSymbolKind,
  formatTestLinkKind,
  formatTestStepKind,
  formatTruncationReason,
  useI18n,
} from '../shared/i18n/index.tsx';
import type { CodeSymbol } from './types.ts';

const PHASE_ORDER = [
  'beforeAll',
  'beforeEach',
  'testBody',
  'afterEach',
  'afterAll',
] as const;

type Props = {
  trace: TestTrace;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
    verifiedFromPath?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
};

export function TestTraceDetail({
  trace,
  onSelectEvidence,
  onFollowSymbol,
}: Props) {
  const { m, format } = useI18n();
  const phaseLabels = {
    beforeAll: m.tests.phaseBeforeAll,
    beforeEach: m.tests.phaseBeforeEach,
    testBody: m.tests.phaseTestBody,
    afterEach: m.tests.phaseAfterEach,
    afterAll: m.tests.phaseAfterAll,
  } as const;
  const { symbolMap, stepsByPhase, linksByStepId } = useMemo(() => {
    const syms = new Map(trace.symbols.map((sym) => [sym.id, sym] as const));
    const phases = new Map<(typeof PHASE_ORDER)[number], typeof trace.steps>();
    for (const step of trace.steps) {
      const bucket = phases.get(step.phase);
      if (bucket) bucket.push(step);
      else phases.set(step.phase, [step]);
    }
    const links = new Map<string, typeof trace.links>();
    for (const link of trace.links) {
      const bucket = links.get(link.stepId);
      if (bucket) bucket.push(link);
      else links.set(link.stepId, [link]);
    }
    return { symbolMap: syms, stepsByPhase: phases, linksByStepId: links };
  }, [trace]);

  return (
    <section
      className="explorer-section"
      aria-labelledby="active-test-trace-heading"
    >
      <div className="section-heading-row">
        <h3 id="active-test-trace-heading">{trace.test.name}</h3>
        <button
          type="button"
          className="btn-subtle"
          onClick={(event) =>
            onSelectEvidence(
              trace.test.declarationEvidenceId,
              event.currentTarget,
              undefined,
              true,
            )
          }
        >
          {m.tests.inspectTestSource}
        </button>
      </div>
      <p className="muted small">
        {format(m.scan.testSummaryStats, {
          steps: trace.steps.length,
          links: trace.links.length,
          symbols: trace.symbols.length,
        })}
        {trace.relations.length > 0
          ? format(m.scan.testDownstreamCalls, {
              count: trace.relations.length,
            })
          : ''}
        {trace.meta.truncated
          ? format(m.scan.testTruncated, {
              reasons: trace.meta.truncationReasons
                .map((reason) => formatTruncationReason(m, reason))
                .join(', '),
            })
          : ''}
      </p>
      {PHASE_ORDER.map((phase) => {
        const phaseSteps = stepsByPhase.get(phase) ?? [];
        if (phaseSteps.length === 0) return null;
        return (
          <div key={phase} className="explorer-section">
            <h4 className="trace-phase-heading">{phaseLabels[phase]}</h4>
            <ol className="trace-step-list">
              {phaseSteps.map((step) => {
                const stepLinks = linksByStepId.get(step.id) ?? [];
                return (
                  <li key={step.id} className="trace-step-item">
                    <div className="trace-row">
                      <span className="badge" title={step.kind}>
                        {formatTestStepKind(m, step.kind)}
                      </span>
                      <span>
                        {format(m.tests.stepLabel, {
                          number: step.syntaxOrdinal + 1,
                        })}
                      </span>
                      <button
                        type="button"
                        className="btn-ghost small-btn"
                        onClick={(event) =>
                          onSelectEvidence(
                            step.sourceEvidenceId,
                            event.currentTarget,
                            undefined,
                            true,
                          )
                        }
                      >
                        {m.tests.evidenceBtn}
                      </button>
                    </div>
                    {stepLinks.length > 0 ? (
                      <ul className="trace-links">
                        {stepLinks.map((link) => {
                          const target =
                            link.resolution.status === 'exact'
                              ? symbolMap.get(link.resolution.targetId)
                              : undefined;
                          return (
                            <li key={link.id} className="trace-row">
                              <span className="badge" title={link.kind}>
                                {formatTestLinkKind(m, link.kind)}
                              </span>
                              <span
                                className="badge"
                                title={link.resolution.status}
                              >
                                {formatResolutionStatus(
                                  m,
                                  link.resolution.status,
                                )}
                              </span>
                              {target ? (
                                <button
                                  type="button"
                                  className="btn-subtle small-btn"
                                  onClick={() => onFollowSymbol(target)}
                                >
                                  {formatSymbolKind(m, target.kind)}{' '}
                                  {target.name} ({target.filePath}:
                                  {target.range.start.line})
                                </button>
                              ) : (
                                <span className="muted small">
                                  {m.tests.unresolvedTarget}
                                </span>
                              )}
                              <button
                                type="button"
                                className="btn-ghost small-btn"
                                onClick={(event) =>
                                  onSelectEvidence(
                                    link.siteEvidenceId,
                                    event.currentTarget,
                                    undefined,
                                    true,
                                  )
                                }
                              >
                                {m.tests.siteBtn}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
      {trace.diagnostics.length > 0 ? (
        <details className="diagnostics">
          <summary>
            {format(m.tests.traceDiagnostics, {
              count: trace.diagnostics.length,
            })}
          </summary>
          <ul>
            {trace.diagnostics.map((diag) => (
              <li key={diag.id}>
                <strong>{diag.code}</strong> {diag.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

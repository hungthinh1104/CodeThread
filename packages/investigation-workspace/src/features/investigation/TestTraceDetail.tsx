import { useMemo } from 'react';
import type { TestTrace } from '@codethread/contracts';
import type { CodeSymbol } from './types.ts';

const PHASE_LABELS = {
  beforeAll: 'Before all',
  beforeEach: 'Before each',
  testBody: 'Test body',
  afterEach: 'After each',
  afterAll: 'After all',
} as const;

const PHASE_ORDER = [
  'beforeAll',
  'beforeEach',
  'testBody',
  'afterEach',
  'afterAll',
] as const;

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function humanizeToken(value: string): string {
  return value.replace(/_/g, ' ').replace(/^./, (ch) => ch.toUpperCase());
}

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
          Inspect test source
        </button>
      </div>
      <p className="muted small">
        {plural(trace.steps.length, 'step', 'steps')} ·{' '}
        {plural(trace.links.length, 'link', 'links')} ·{' '}
        {plural(trace.symbols.length, 'symbol', 'symbols')}
        {trace.relations.length > 0
          ? ` · ${plural(trace.relations.length, 'downstream call', 'downstream calls')}`
          : ''}
        {trace.meta.truncated
          ? ` · truncated (${trace.meta.truncationReasons.map((reason) => reason.replace(/_/g, ' ')).join(', ')})`
          : ''}
      </p>
      {PHASE_ORDER.map((phase) => {
        const phaseSteps = stepsByPhase.get(phase) ?? [];
        if (phaseSteps.length === 0) return null;
        return (
          <div key={phase} className="explorer-section">
            <h4 className="trace-phase-heading">{PHASE_LABELS[phase]}</h4>
            <ol className="trace-step-list">
              {phaseSteps.map((step) => {
                const stepLinks = linksByStepId.get(step.id) ?? [];
                return (
                  <li key={step.id} className="trace-step-item">
                    <div className="trace-row">
                      <span className="badge">{humanizeToken(step.kind)}</span>
                      <span>Step {step.syntaxOrdinal + 1}</span>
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
                        Evidence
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
                              <span className="badge">
                                {humanizeToken(link.kind)}
                              </span>
                              <span className="badge">
                                {link.resolution.status}
                              </span>
                              {target ? (
                                <button
                                  type="button"
                                  className="btn-subtle small-btn"
                                  onClick={() => onFollowSymbol(target)}
                                >
                                  {target.kind} {target.name} ({target.filePath}
                                  :{target.range.start.line})
                                </button>
                              ) : (
                                <span className="muted small">
                                  Unresolved target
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
                                Site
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
          <summary>Test trace diagnostics ({trace.diagnostics.length})</summary>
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

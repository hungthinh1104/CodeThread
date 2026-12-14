import { useMemo } from 'react';
import {
  formatMessage,
  formatRejectedKind,
  formatResolutionStatus,
  formatTruncationReason,
  useI18n,
  type Messages,
} from '../shared/i18n/index.tsx';
import type {
  AiSynthesisResponse,
  CodeSymbol,
  GraphProjection,
  PathsProjection,
} from './types.ts';

type ClaimType = AiSynthesisResponse['claims'][number]['claimType'];

function formatContextBounds(
  notes: AiSynthesisResponse,
  m: Messages,
  format: typeof formatMessage,
): string | null {
  const parts: string[] = [];
  if (notes.context.truncated) {
    const reasons = notes.context.truncationReasons
      .map((reason) => formatTruncationReason(m, reason))
      .join(', ');
    parts.push(format(m.scan.boundsTruncated, { reasons }));
  }
  const { omitted } = notes.context;
  const dropped = [
    omitted.symbols > 0
      ? format(m.scan.boundsSymbols, { count: omitted.symbols })
      : null,
    omitted.relations > 0
      ? format(m.scan.boundsRelations, { count: omitted.relations })
      : null,
    omitted.excerpts > 0
      ? format(m.scan.boundsExcerpts, { count: omitted.excerpts })
      : null,
    omitted.diagnostics > 0
      ? format(m.scan.boundsDiagnostics, { count: omitted.diagnostics })
      : null,
  ].filter((entry): entry is string => entry !== null);
  if (dropped.length > 0) {
    parts.push(format(m.scan.boundsOmitted, { items: dropped.join(', ') }));
  }
  if (notes.context.redactedExcerpts > 0) {
    parts.push(
      format(m.scan.boundsRedacted, { count: notes.context.redactedExcerpts }),
    );
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

type Props = {
  notes: AiSynthesisResponse;
  graph: GraphProjection | null;
  pathContext: PathsProjection | null;
  pathTarget: CodeSymbol | null;
  candidates: readonly CodeSymbol[];
  onSelectEvidence: (
    evidenceId: string,
    trigger: HTMLButtonElement,
    relationId?: string,
    verifiedFromProjection?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
};

export function NotesResult(props: Props) {
  const { m, format } = useI18n();
  const { notes, graph, pathContext, pathTarget, candidates } = props;
  const claimTypeLabels: Record<ClaimType, string> = {
    observed_fact: m.notes.claimObservedFact,
    static_inference: m.notes.claimStaticInference,
    uncertainty_note: m.notes.claimUncertainty,
  };

  const { symbolsById, relationsById, evidenceById, filePathById } =
    useMemo(() => {
      const syms = new Map<string, CodeSymbol>();
      for (const sym of graph?.graph.symbols ?? []) syms.set(sym.id, sym);
      for (const sym of pathContext?.symbols ?? []) syms.set(sym.id, sym);
      for (const sym of candidates) syms.set(sym.id, sym);
      if (pathTarget) syms.set(pathTarget.id, pathTarget);

      const rels = new Map<
        string,
        GraphProjection['graph']['relations'][number]
      >();
      for (const rel of graph?.graph.relations ?? []) rels.set(rel.id, rel);
      for (const rel of pathContext?.relations ?? []) rels.set(rel.id, rel);

      const evs = new Map<
        string,
        GraphProjection['graph']['evidenceRefs'][number]
      >();
      for (const ev of graph?.graph.evidenceRefs ?? []) evs.set(ev.id, ev);
      for (const ev of pathContext?.evidenceRefs ?? []) evs.set(ev.id, ev);

      const files = new Map<string, string>();
      for (const sym of syms.values()) files.set(sym.fileId, sym.filePath);

      return {
        symbolsById: syms,
        relationsById: rels,
        evidenceById: evs,
        filePathById: files,
      };
    }, [graph, pathContext, pathTarget, candidates]);

  function citationLabel(evidenceId: string, fallbackIndex: number): string {
    const ref = evidenceById.get(evidenceId);
    if (!ref) {
      return format(m.notes.sourceExcerptFallback, {
        index: fallbackIndex + 1,
      });
    }
    const path = filePathById.get(ref.fileId);
    const base = path ? (path.split('/').at(-1) ?? path) : 'source';
    return `${base}:${ref.range.start.line}`;
  }

  const boundsNotice = formatContextBounds(notes, m, format);

  return (
    <div className="notes-result">
      <div className="coverage-summary">
        <div className="coverage-status" role="status">
          <span>{m.notes.headerStatus}</span>
          <span>
            {format(m.notes.verifiedClaims, {
              verified: notes.verification.verifiedClaims,
              total:
                notes.verification.verifiedClaims +
                notes.verification.rejectedClaims,
            })}
          </span>
          <code>
            {format(m.notes.packetLabel, {
              hash: notes.provenance.packetHash.slice(0, 12),
            })}
          </code>
        </div>
      </div>

      {boundsNotice ? (
        <p className="notice warning" role="status">
          {format(m.notes.contextBounds, { bounds: boundsNotice })}
        </p>
      ) : null}

      {notes.summary ? (
        <p className="notes-summary">{notes.summary}</p>
      ) : (
        <p className="notice warning" role="status">
          {m.notes.summarySuppressed}
        </p>
      )}

      {notes.claims.length > 0 ? (
        <ol className="relationship-list notes-claim-list">
          {notes.claims.map((claim, index) => (
            <li
              key={index}
              className={`relation-row notes-claim-row notes-claim-${claim.claimType}`}
            >
              <div className="relation-body">
                <p className="notes-claim-text">{claim.text}</p>
                <div className="notes-claim-meta">
                  <span
                    className={`notes-claim-type claim-type-${claim.claimType}`}
                  >
                    {claimTypeLabels[claim.claimType]}
                  </span>
                  {claim.relationIds.map((relId) => {
                    const rel = relationsById.get(relId);
                    if (!rel) {
                      return (
                        <span key={relId} className="badge">
                          {m.notes.verifiedRelation}
                        </span>
                      );
                    }
                    const isExact = rel.resolution.status === 'exact';
                    return (
                      <span
                        key={relId}
                        className={
                          isExact
                            ? `relation-kind kind-${rel.kind}`
                            : 'relation-kind notes-relation-non-exact'
                        }
                        title={rel.resolution.status}
                      >
                        {rel.kind.toUpperCase()} ·{' '}
                        {formatResolutionStatus(m, rel.resolution.status)}
                      </span>
                    );
                  })}
                  <div className="notes-citations">
                    {claim.evidenceIds.map((evId, evIdx) => (
                      <button
                        key={evId}
                        className="btn-subtle notes-cite-btn"
                        type="button"
                        title={`Inspect verified excerpt ${evId.slice(0, 8)}`}
                        onClick={(event) =>
                          props.onSelectEvidence(
                            evId,
                            event.currentTarget,
                            claim.relationIds[0],
                            true,
                          )
                        }
                      >
                        {citationLabel(evId, evIdx)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {notes.nextSteps.length > 0 ? (
        <section
          className="notes-subsection"
          aria-labelledby="notes-next-heading"
        >
          <h3 id="notes-next-heading">{m.notes.suggestedNextHeading}</h3>
          <ol className="relationship-list">
            {notes.nextSteps.map((step) => {
              const sym = symbolsById.get(step.symbolId);
              return (
                <li key={step.symbolId} className="relation-row">
                  <div className="relation-body">
                    <span className="relation-flow">
                      {sym ? sym.name : `Symbol ${step.symbolId.slice(0, 8)}`}
                    </span>
                    <span className="muted small">{step.reason}</span>
                  </div>
                  <div className="row-actions">
                    <div className="notes-citations">
                      {step.supportingEvidenceIds.map((evId, evIdx) => (
                        <button
                          key={evId}
                          className="btn-subtle notes-cite-btn"
                          type="button"
                          title={`Inspect verified excerpt ${evId.slice(0, 8)}`}
                          onClick={(event) =>
                            props.onSelectEvidence(
                              evId,
                              event.currentTarget,
                              undefined,
                              true,
                            )
                          }
                        >
                          {citationLabel(evId, evIdx)}
                        </button>
                      ))}
                    </div>
                    {sym ? (
                      <button
                        className="btn-subtle"
                        type="button"
                        onClick={() => props.onFollowSymbol(sym)}
                      >
                        {format(m.trace.followSymbol, { name: sym.name })}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {notes.uncertainties.length > 0 ? (
        <section
          className="notes-subsection"
          aria-labelledby="notes-uncertainties-heading"
        >
          <h3 id="notes-uncertainties-heading">
            {m.notes.uncertaintiesHeading}
          </h3>
          <ul className="notes-bullet-list">
            {notes.uncertainties.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {notes.verification.rejectedItems.length > 0 ? (
        <details className="diagnostics">
          <summary>
            {format(m.notes.rejectedHeading, {
              count: notes.verification.rejectedItems.length,
            })}
          </summary>
          <ul>
            {notes.verification.rejectedItems.map((item, idx) => (
              <li key={idx}>
                <strong>
                  {formatRejectedKind(m, item.kind)} #{item.index + 1}:
                </strong>{' '}
                <code>{item.reasons.join(', ')}</code>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <p className="caption">{notes.disclaimer}</p>
    </div>
  );
}

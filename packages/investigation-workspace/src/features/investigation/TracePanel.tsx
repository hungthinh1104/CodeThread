import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../shared/i18n/index.tsx';
import { TraceGraph } from './TraceGraph.tsx';
import type { CodeSymbol, GraphProjection } from './types.ts';

const UNKNOWNS_PREVIEW_LIMIT = 25;

type Props = {
  hidden: boolean;
  root: CodeSymbol | null;
  graphProjection: GraphProjection | null;
  graphLoading: boolean;
  graphError: string | null;
  onRetryGraph: () => void;
  relationKinds: ('calls' | 'references')[];
  onRelationKindsChange: (value: ('calls' | 'references')[]) => void;
  direction: 'outgoing' | 'incoming' | 'both';
  onDirectionChange: (value: 'outgoing' | 'incoming' | 'both') => void;
  selectedRelationId: string | null;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
};

export function TracePanel(props: Props) {
  const { m, format } = useI18n();
  const { root, graphProjection } = props;
  const [showAllUnknowns, setShowAllUnknowns] = useState(false);

  useEffect(() => {
    setShowAllUnknowns(false);
  }, [root?.id]);

  const formatCoverage = (value: string) =>
    value === 'complete'
      ? m.trace.coverageComplete
      : value === 'partial'
        ? m.trace.coveragePartial
        : value;
  const formatReason = (reason: string) => {
    switch (reason) {
      case 'result_limit':
        return m.trace.reasonResultLimit;
      case 'depth_limit':
        return m.trace.reasonDepthLimit;
      case 'node_limit':
        return m.trace.reasonNodeLimit;
      case 'edge_limit':
        return m.trace.reasonEdgeLimit;
      default:
        return reason.replace(/_/g, ' ');
    }
  };
  const graph = graphProjection?.graph;
  const { symbolById, evidenceById } = useMemo(
    () => ({
      symbolById: new Map(
        (graph?.symbols ?? []).map((symbol) => [symbol.id, symbol] as const),
      ),
      evidenceById: new Map(
        (graph?.evidenceRefs ?? []).map((ref) => [ref.id, ref] as const),
      ),
    }),
    [graph],
  );

  return (
    <section
      id="trace-panel"
      role="tabpanel"
      aria-labelledby="trace-tab"
      hidden={props.hidden}
      tabIndex={0}
    >
      <fieldset className="filters">
        <legend className="sr-only">{m.trace.relationKindsLegend}</legend>
        <div className="filter-group">
          {(['calls', 'references'] as const).map((kind) => (
            <label
              key={kind}
              className={`filter-check filter-${kind}${props.relationKinds.includes(kind) ? ' is-checked' : ''}`}
            >
              <input
                type="checkbox"
                checked={props.relationKinds.includes(kind)}
                onChange={(event) => {
                  const next = event.currentTarget.checked
                    ? [...props.relationKinds, kind]
                    : props.relationKinds.filter((value) => value !== kind);
                  if (next.length) props.onRelationKindsChange(next);
                }}
                disabled={
                  !root ||
                  (props.relationKinds.length === 1 &&
                    props.relationKinds.includes(kind))
                }
              />
              <span className="kind-swatch" aria-hidden="true" />
              {kind.toUpperCase()}
            </label>
          ))}
        </div>
        <div className="filter-direction">
          <label htmlFor="direction-select">{m.trace.direction}</label>
          <select
            id="direction-select"
            value={props.direction}
            onChange={(event) =>
              props.onDirectionChange(
                event.currentTarget.value as Props['direction'],
              )
            }
            disabled={!root}
          >
            <option value="outgoing">{m.trace.dirOutgoing}</option>
            <option value="incoming">{m.trace.dirIncoming}</option>
            <option value="both">{m.trace.dirBoth}</option>
          </select>
        </div>
      </fieldset>
      {!root ? <p className="empty-state">{m.trace.selectPrompt}</p> : null}
      {props.graphLoading ? <p role="status">{m.trace.querying}</p> : null}
      {props.graphError ? (
        <div className="notice error" role="alert">
          <span>{props.graphError}</span>
          <button type="button" onClick={props.onRetryGraph}>
            {m.trace.retryTrace}
          </button>
        </div>
      ) : null}
      {graph?.meta ? (
        <div className="coverage-summary">
          <div className="coverage-status" role="status">
            <span>{m.trace.evidenceBasisStatic}</span>
            <span>
              {format(m.trace.coverage, {
                coverage: formatCoverage(graph.meta.coverage),
              })}
            </span>
            <span>
              {graph.meta.truncated
                ? format(m.trace.truncated, {
                    reasons: graph.meta.truncationReasons
                      .map(formatReason)
                      .join(', '),
                  })
                : m.trace.notTruncated}
            </span>
          </div>
          <details>
            <summary>{m.trace.appliedLimits}</summary>
            <dl className="limits-list">
              {Object.entries(graph.meta.appliedLimits).map(([key, value]) => (
                <div key={key} className="limits-row">
                  <dt>
                    {key
                      .replace(/([A-Z])/g, ' $1')
                      .replace(/^./, (ch) => ch.toUpperCase())}
                  </dt>
                  <dd>{String(value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      ) : null}
      {!props.hidden && graph?.relations.length ? (
        <TraceGraph
          graph={graph}
          rootSymbolId={root?.id ?? null}
          onFollowSymbol={props.onFollowSymbol}
        />
      ) : null}
      {graph?.relations.length ? (
        <ol className="relationship-list">
          {graph.relations.map((relation) => {
            const source = symbolById.get(relation.sourceSymbolId);
            const site = evidenceById.get(relation.siteEvidenceId);
            const target =
              relation.resolution.status === 'exact'
                ? symbolById.get(relation.resolution.targetId)
                : undefined;
            const isSelected = props.selectedRelationId === relation.id;
            const isIncoming =
              root !== null &&
              relation.resolution.status === 'exact' &&
              relation.resolution.targetId === root.id &&
              relation.sourceSymbolId !== root.id;
            const resolutionClass =
              relation.resolution.status === 'exact'
                ? 'status-exact'
                : 'status-uncertain';
            return (
              <li
                key={relation.id}
                className={`relation-row relation-${relation.kind}${isSelected ? ' selected' : ''}`}
                aria-current={isSelected ? 'true' : undefined}
                data-relation-id={relation.id}
              >
                <div className="relation-body">
                  <div className="relation-head">
                    {props.direction === 'both' ? (
                      <span className="relation-dir-tag">
                        {isIncoming ? m.trace.tagIncoming : m.trace.tagOutgoing}
                      </span>
                    ) : null}
                    <strong className={`relation-kind kind-${relation.kind}`}>
                      {relation.kind.toUpperCase()}
                    </strong>
                    <span className={`relation-resolution ${resolutionClass}`}>
                      {relation.resolution.status}
                    </span>
                    {source ? (
                      <code className="relation-location">
                        {source.filePath}:
                        {site?.range.start.line ?? source.range.start.line}
                      </code>
                    ) : null}
                  </div>
                  <span className="relation-flow">
                    {source?.name ?? relation.sourceSymbolId}
                    {target
                      ? ` → ${target.name}`
                      : relation.resolution.status === 'exact'
                        ? m.trace.targetOmitted
                        : m.trace.noExactTarget}
                  </span>
                </div>
                <div className="row-actions">
                  <button
                    className="btn-ghost"
                    type="button"
                    aria-label={m.trace.inspectOccurrenceAria}
                    onClick={(event) =>
                      props.onSelectEvidence(
                        relation.siteEvidenceId,
                        event.currentTarget,
                        relation.id,
                      )
                    }
                  >
                    {m.trace.showCallSite}
                  </button>
                  {relation.resolution.status === 'exact' && target ? (
                    <button
                      className="btn-subtle"
                      type="button"
                      onClick={() => props.onFollowSymbol(target)}
                    >
                      {format(m.trace.followSymbol, { name: target.name })}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : graph && root && !props.graphLoading ? (
        <p className="empty-state">{m.trace.emptyFiltered}</p>
      ) : null}
      {graphProjection?.unknowns.items.length ? (
        <section aria-labelledby="unknown-heading">
          <h3 id="unknown-heading">{m.trace.unknownHeading}</h3>
          <ol className="relationship-list">
            {(showAllUnknowns
              ? graphProjection.unknowns.items
              : graphProjection.unknowns.items.slice(0, UNKNOWNS_PREVIEW_LIMIT)
            ).map((item) => (
              <li
                key={item.evidenceId}
                className="relation-row relation-observation"
              >
                <div className="relation-body">
                  <div className="relation-head">
                    <strong className="relation-resolution status-uncertain">
                      {item.status}
                    </strong>
                    {item.diagnostic?.code ? (
                      <code className="relation-location">
                        {item.diagnostic.code}
                      </code>
                    ) : null}
                  </div>
                  <span className="observation-message">
                    {item.diagnostic?.message ?? m.trace.noExactTargetMsg}
                  </span>
                </div>
                <div className="row-actions">
                  <button
                    className="btn-ghost"
                    type="button"
                    aria-label={m.trace.inspectSourceAria}
                    onClick={(event) =>
                      props.onSelectEvidence(
                        item.evidenceId,
                        event.currentTarget,
                      )
                    }
                  >
                    {m.trace.showSource}
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {graphProjection.unknowns.items.length > UNKNOWNS_PREVIEW_LIMIT ? (
            <button
              type="button"
              className="btn-subtle unknowns-toggle-btn"
              aria-expanded={showAllUnknowns}
              onClick={() => setShowAllUnknowns((value) => !value)}
            >
              {showAllUnknowns
                ? format(m.trace.showFewerUnknowns, {
                    count: UNKNOWNS_PREVIEW_LIMIT,
                  })
                : format(m.trace.showAllUnknowns, {
                    count: graphProjection.unknowns.items.length,
                  })}
            </button>
          ) : null}
          {graphProjection.unknowns.total >
          graphProjection.unknowns.items.length ? (
            <p className="notice warning">
              {graphProjection.unknowns.total -
                graphProjection.unknowns.items.length}{' '}
              more uncertain observations are omitted.
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}

import { useEffect, useMemo, useState } from 'react';
import {
  formatAppliedLimitKey,
  formatCoverageStatus,
  formatResolutionStatus,
  formatTruncationReason,
  useI18n,
} from '../shared/i18n/index.tsx';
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
  depth: 1 | 2;
  onDepthChange: (value: 1 | 2) => void;
  selectedRelationId: string | null;
  onSelectEvidence: (
    id: string,
    trigger: HTMLElement | null,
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

  const graph = graphProjection?.graph;
  const { symbolById, evidenceById, groupedRelations } = useMemo(() => {
    const syms = new Map(
      (graph?.symbols ?? []).map((symbol) => [symbol.id, symbol] as const),
    );
    const evs = new Map(
      (graph?.evidenceRefs ?? []).map((ref) => [ref.id, ref] as const),
    );
    const directCallers: NonNullable<typeof graph>['relations'] = [];
    const directCallees: NonNullable<typeof graph>['relations'] = [];
    const extended: NonNullable<typeof graph>['relations'] = [];
    for (const rel of graph?.relations ?? []) {
      const isDirectIncoming =
        root !== null &&
        rel.resolution.status === 'exact' &&
        rel.resolution.targetId === root.id &&
        rel.sourceSymbolId !== root.id;
      const isDirectOutgoing = root !== null && rel.sourceSymbolId === root.id;
      if (isDirectIncoming) directCallers.push(rel);
      else if (isDirectOutgoing) directCallees.push(rel);
      else extended.push(rel);
    }
    return {
      symbolById: syms,
      evidenceById: evs,
      groupedRelations: { directCallers, directCallees, extended },
    };
  }, [graph, root]);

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
          <label htmlFor="trace-depth-select">
            {m.comprehension.depthLabel}
          </label>
          <select
            id="trace-depth-select"
            value={props.depth}
            onChange={(event) =>
              props.onDepthChange(Number(event.currentTarget.value) as 1 | 2)
            }
            disabled={!root}
          >
            <option value={1}>{m.comprehension.depthDirect}</option>
            <option value={2}>{m.comprehension.depthExpanded}</option>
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
                coverage: formatCoverageStatus(m, graph.meta.coverage),
              })}
            </span>
            <span>
              {graph.meta.truncated
                ? format(m.trace.truncated, {
                    reasons: graph.meta.truncationReasons
                      .map((reason) => formatTruncationReason(m, reason))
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
                  <dt title={key}>{formatAppliedLimitKey(m, key)}</dt>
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
          depth={props.depth}
          onDepthChange={props.onDepthChange}
          onFollowSymbol={props.onFollowSymbol}
          onInspectEdge={(evId, relId) =>
            props.onSelectEvidence(evId, null, relId)
          }
        />
      ) : null}
      {graph?.relations.length ? (
        <ol className="relationship-list">
          {(
            [
              {
                key: 'callers',
                title: root
                  ? format(m.comprehension.groupDirectCallers, {
                      name: root.name,
                      count: groupedRelations.directCallers.length,
                    })
                  : null,
                hop: 1,
                items: groupedRelations.directCallers,
              },
              {
                key: 'callees',
                title: root
                  ? format(m.comprehension.groupDirectCallees, {
                      name: root.name,
                      count: groupedRelations.directCallees.length,
                    })
                  : null,
                hop: 1,
                items: groupedRelations.directCallees,
              },
              {
                key: 'extended',
                title: format(m.comprehension.groupExtendedChain, {
                  count: groupedRelations.extended.length,
                }),
                hop: 2,
                items: groupedRelations.extended,
              },
            ] as const
          ).flatMap((group) => {
            if (!group.items.length) return [];
            const rows = group.items.map((relation) => {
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
              const followTarget =
                relation.resolution.status === 'exact'
                  ? isIncoming
                    ? source
                    : target
                  : undefined;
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
                      {group.hop === 2 ? (
                        <span className="relation-hop-tag">
                          {format(m.comprehension.hopTag, { hop: 2 })}
                        </span>
                      ) : props.direction === 'both' ? (
                        <span className="relation-dir-tag">
                          {isIncoming
                            ? m.trace.tagIncoming
                            : m.trace.tagOutgoing}
                        </span>
                      ) : null}
                      <strong className={`relation-kind kind-${relation.kind}`}>
                        {relation.kind.toUpperCase()}
                      </strong>
                      <span
                        className={`relation-resolution ${resolutionClass}`}
                        title={relation.resolution.status}
                      >
                        {formatResolutionStatus(m, relation.resolution.status)}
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
                    {followTarget && followTarget.id !== root?.id ? (
                      <button
                        className="btn-subtle"
                        type="button"
                        onClick={() => props.onFollowSymbol(followTarget)}
                      >
                        {format(m.trace.followSymbol, {
                          name: followTarget.name,
                        })}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            });
            return group.title
              ? [
                  <li
                    key={`group-${group.key}`}
                    className="relation-group-header"
                    role="presentation"
                  >
                    {group.title}
                  </li>,
                  ...rows,
                ]
              : rows;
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
                    <strong
                      className="relation-resolution status-uncertain"
                      title={item.status}
                    >
                      {formatResolutionStatus(m, item.status)}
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
              {format(m.scan.omittedUnknowns, {
                count:
                  graphProjection.unknowns.total -
                  graphProjection.unknowns.items.length,
              })}
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}

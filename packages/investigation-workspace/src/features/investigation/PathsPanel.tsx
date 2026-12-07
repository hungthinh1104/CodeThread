import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../shared/i18n/index.tsx';
import { readViewer } from './api.ts';
import {
  errorMessage,
  readSymbolPaths,
  unwrapScoped,
  type ApiResponse,
} from './scoped-api.ts';
import type {
  CodeSymbol,
  PathsProjection,
  Scope,
  SymbolPage,
} from './types.ts';

type Props = {
  hidden: boolean;
  root: CodeSymbol | null;
  scope: Scope | null;
  relationKinds: ('calls' | 'references')[];
  onRelationKindsChange: (value: ('calls' | 'references')[]) => void;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
    verifiedFromPath?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
  aiEnabled?: boolean;
  onExplainPath?: (
    target: CodeSymbol,
    depth: number,
    projection: PathsProjection,
  ) => void;
};

export function PathsPanel(props: Props) {
  const { m, format } = useI18n();
  const { root, scope } = props;
  const [targetQuery, setTargetQuery] = useState('');
  const [candidates, setCandidates] = useState<CodeSymbol[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [target, setTarget] = useState<CodeSymbol | null>(null);
  const [depth, setDepth] = useState(3);
  const [result, setResult] = useState<PathsProjection | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const searchGen = useRef(0);
  const pathGen = useRef(0);

  useEffect(() => {
    ++searchGen.current;
    ++pathGen.current;
    setTarget(null);
    setTargetQuery('');
    setCandidates([]);
    setSearching(false);
    setLoading(false);
    setResult(null);
    setError(null);
    setSearchError(null);
  }, [root?.id, scope?.snapshotId]);

  const relationKindsKey = props.relationKinds.join(',');
  useEffect(() => {
    ++pathGen.current;
    if (target && scope && root && !props.hidden) {
      void runPathQuery(target, props.relationKinds, depth);
      return;
    }
    setLoading(false);
    setResult(null);
    setError(null);
  }, [relationKindsKey]);

  useEffect(() => {
    if (props.hidden || !scope || !root) return;
    const gen = ++searchGen.current;
    const timer = setTimeout(() => {
      if (gen !== searchGen.current) return;
      setSearching(true);
      setSearchError(null);
      void readViewer<ApiResponse<SymbolPage>>(scope.scanId, 'symbols', {
        projectId: scope.projectId,
        request: { query: targetQuery, offset: 0 },
      })
        .then((response) => {
          if (gen !== searchGen.current) return;
          const page = unwrapScoped(response, scope);
          setCandidates(page.items.filter((item) => item.id !== root.id));
        })
        .catch((err: unknown) => {
          if (gen === searchGen.current) setSearchError(errorMessage(err));
        })
        .finally(() => {
          if (gen === searchGen.current) setSearching(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [
    props.hidden,
    scope?.scanId,
    scope?.projectId,
    scope?.snapshotId,
    root?.id,
    targetQuery,
  ]);

  async function runPathQuery(
    selectedTarget: CodeSymbol | null = target,
    kinds: ('calls' | 'references')[] = props.relationKinds,
    maxDepth: number = depth,
  ) {
    if (!scope || !root || !selectedTarget) return;
    const gen = ++pathGen.current;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const projection = await readSymbolPaths(
        root.id,
        selectedTarget.id,
        scope,
        kinds,
        maxDepth,
      );
      if (gen === pathGen.current) setResult(projection);
    } catch (err) {
      if (gen === pathGen.current) setError(errorMessage(err));
    } finally {
      if (gen === pathGen.current) setLoading(false);
    }
  }

  const { symbolById, relationById } = useMemo(
    () => ({
      symbolById: new Map(
        (result?.symbols ?? []).map((symbol) => [symbol.id, symbol] as const),
      ),
      relationById: new Map(
        (result?.relations ?? []).map(
          (relation) => [relation.id, relation] as const,
        ),
      ),
    }),
    [result],
  );

  return (
    <section
      id="paths-panel"
      role="tabpanel"
      aria-labelledby="paths-tab"
      hidden={props.hidden}
      tabIndex={0}
    >
      {props.hidden ? null : !root || !scope ? (
        <p className="empty-state">{m.paths.selectPrompt}</p>
      ) : (
        <>
          <fieldset className="filters paths-filters">
            <legend className="sr-only">{m.paths.legend}</legend>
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
                      if (!next.length) return;
                      props.onRelationKindsChange(next);
                    }}
                    disabled={
                      props.relationKinds.length === 1 &&
                      props.relationKinds.includes(kind)
                    }
                  />
                  <span className="kind-swatch" aria-hidden="true" />
                  {kind.toUpperCase()}
                </label>
              ))}
            </div>
            <div className="filter-direction">
              <label htmlFor="path-depth-select">{m.paths.maxDepth}</label>
              <select
                id="path-depth-select"
                value={depth}
                onChange={(event) => {
                  const nextDepth = Number(event.currentTarget.value);
                  setDepth(nextDepth);
                  if (target)
                    void runPathQuery(target, props.relationKinds, nextDepth);
                }}
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <option key={value} value={value}>
                    {format(
                      value === 1 ? m.paths.hopSingular : m.paths.hopPlural,
                      { count: value },
                    )}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>

          <div className="paths-toolbar">
            <div className="paths-target-field">
              <label className="field-label" htmlFor="path-target-query">
                {format(m.paths.targetFrom, { name: root.name })}
              </label>
              <input
                id="path-target-query"
                value={targetQuery}
                onChange={(event) => setTargetQuery(event.currentTarget.value)}
                placeholder={m.paths.filterPlaceholder}
                maxLength={256}
                autoComplete="off"
              />
            </div>
            <button
              className="btn-primary paths-run-btn"
              type="button"
              disabled={!target || loading}
              onClick={() => void runPathQuery()}
            >
              {loading ? m.paths.searching : m.paths.findPaths}
            </button>
          </div>

          {target ? (
            <p className="muted small paths-selection-note">
              {m.paths.targetSelected} <strong>{target.name}</strong>{' '}
              <code>
                {target.filePath}:{target.range.start.line}
              </code>
            </p>
          ) : null}

          {searching ? (
            <p className="muted small" role="status">
              {m.paths.searchingCandidates}
            </p>
          ) : null}
          {searchError ? (
            <div className="notice error" role="alert">
              <span>{searchError}</span>
            </div>
          ) : null}

          {candidates.length ? (
            <ul className="paths-candidate-list" aria-label="Target candidates">
              {candidates.slice(0, 8).map((candidate) => {
                const isPicked = target?.id === candidate.id;
                return (
                  <li key={candidate.id}>
                    <button
                      className={`symbol-result${isPicked ? ' is-selected' : ''}`}
                      type="button"
                      aria-pressed={isPicked}
                      onClick={() => {
                        setTarget(candidate);
                        void runPathQuery(candidate);
                      }}
                    >
                      <strong>{candidate.name}</strong>
                      <span>
                        {candidate.kind} · {candidate.filePath}:
                        {candidate.range.start.line}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : !searching && !searchError ? (
            <p className="muted small">{m.paths.noCandidates}</p>
          ) : null}

          {error ? (
            <div className="notice error" role="alert">
              <span>{error}</span>
              {target ? (
                <button type="button" onClick={() => void runPathQuery()}>
                  {m.paths.retryPaths}
                </button>
              ) : null}
            </div>
          ) : null}

          {result ? (
            <>
              <div className="coverage-summary">
                <div className="coverage-status" role="status">
                  <span>{m.trace.evidenceBasisStatic}</span>
                  <span>
                    {format(m.trace.coverage, {
                      coverage:
                        result.meta.coverage === 'complete'
                          ? m.trace.coverageComplete
                          : result.meta.coverage === 'partial'
                            ? m.trace.coveragePartial
                            : result.meta.coverage,
                    })}
                  </span>
                  <span>
                    {result.meta.truncated
                      ? format(m.trace.truncated, {
                          reasons: result.meta.truncationReasons
                            .map((reason: string) =>
                              reason === 'result_limit'
                                ? m.trace.reasonResultLimit
                                : reason === 'depth_limit'
                                  ? m.trace.reasonDepthLimit
                                  : reason === 'node_limit'
                                    ? m.trace.reasonNodeLimit
                                    : reason === 'edge_limit'
                                      ? m.trace.reasonEdgeLimit
                                      : reason.replace(/_/g, ' '),
                            )
                            .join(', '),
                        })
                      : m.trace.notTruncated}
                  </span>
                  <span>
                    {format(m.paths.exactPathsCount, {
                      count: result.paths.length,
                    })}
                  </span>
                  {props.aiEnabled && props.onExplainPath && target ? (
                    <button
                      type="button"
                      className="btn-subtle small-btn"
                      onClick={() =>
                        props.onExplainPath?.(target, depth, result)
                      }
                    >
                      {m.paths.explainPath}
                    </button>
                  ) : null}
                </div>
              </div>
              {result.paths.length ? (
                <ol className="relationship-list">
                  {result.paths.map((path, pathIndex) => {
                    const hasCalls = path.relationIds.some(
                      (id) => relationById.get(id)?.kind === 'calls',
                    );
                    const hasRefs = path.relationIds.some(
                      (id) => relationById.get(id)?.kind === 'references',
                    );
                    const rowTone =
                      hasRefs && !hasCalls
                        ? 'relation-references'
                        : 'relation-calls';
                    const kindTone =
                      hasRefs && !hasCalls ? 'kind-references' : 'kind-calls';
                    const hopCount = path.relationIds.length;
                    return (
                      <li
                        key={`${path.symbolIds.join('>')}-${pathIndex}`}
                        className={`relation-row ${rowTone} path-result-row`}
                      >
                        <div className="relation-body">
                          <div className="relation-head">
                            <strong className={`relation-kind ${kindTone}`}>
                              PATH #{pathIndex + 1}
                            </strong>
                            <span className="relation-resolution status-exact">
                              {format(
                                hopCount === 1
                                  ? m.paths.hopSingular
                                  : m.paths.hopPlural,
                                { count: hopCount },
                              )}
                            </span>
                          </div>
                          <span className="relation-flow">
                            {path.symbolIds
                              .map((id) => symbolById.get(id)?.name ?? id)
                              .join(' → ')}
                          </span>
                          <div className="path-hops">
                            {path.relationIds.map((relId, hopIndex) => {
                              const relation = relationById.get(relId);
                              const nextSymbol = symbolById.get(
                                path.symbolIds[hopIndex + 1]!,
                              );
                              if (!relation) return null;
                              return (
                                <div key={relId} className="path-hop-item">
                                  <span className="small muted">
                                    Hop {hopIndex + 1} (
                                    {relation.kind.toUpperCase()}
                                    ):
                                  </span>
                                  <button
                                    className="btn-ghost"
                                    type="button"
                                    onClick={(event) => {
                                      if (
                                        result.evidenceRefs.some(
                                          (ref) =>
                                            ref.id === relation.siteEvidenceId,
                                        )
                                      )
                                        props.onSelectEvidence(
                                          relation.siteEvidenceId,
                                          event.currentTarget,
                                          relation.id,
                                          true,
                                        );
                                    }}
                                  >
                                    {m.paths.inspectEvidence}
                                  </button>
                                  {nextSymbol ? (
                                    <button
                                      className="btn-subtle"
                                      type="button"
                                      onClick={() =>
                                        props.onFollowSymbol(nextSymbol)
                                      }
                                    >
                                      {format(m.trace.followSymbol, {
                                        name: nextSymbol.name,
                                      })}
                                    </button>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="empty-state">
                  {format(m.paths.noPathFound, { depth })}
                </p>
              )}
            </>
          ) : null}
        </>
      )}
    </section>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  FindTestsForSymbolResponse,
  ListTestsResponse,
  TestTrace,
} from '@codethread/contracts';
import {
  formatTestParameterization,
  formatTruncationReason,
  useI18n,
} from '../shared/i18n/index.tsx';
import { readViewer } from './api.ts';
import { errorMessage } from './scoped-api.ts';
import { TestTraceDetail } from './TestTraceDetail.tsx';
import type { CodeSymbol, Scope } from './types.ts';

type Props = {
  hidden: boolean;
  scope: Scope | null;
  selected: CodeSymbol | null;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
    verifiedFromPath?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
};

export function TestsPanel({
  hidden,
  scope,
  selected,
  onSelectEvidence,
  onFollowSymbol,
}: Props) {
  const { m, format } = useI18n();
  const [filterText, setFilterText] = useState('');
  const [submittedFilter, setSubmittedFilter] = useState('');
  const [tests, setTests] = useState<ListTestsResponse | null>(null);
  const [testsLoading, setTestsLoading] = useState(false);
  const [testsError, setTestsError] = useState<string | null>(null);

  const [symbolTests, setSymbolTests] =
    useState<FindTestsForSymbolResponse | null>(null);
  const [symbolTestsLoading, setSymbolTestsLoading] = useState(false);
  const [symbolTestsError, setSymbolTestsError] = useState<string | null>(null);
  const [symbolTestsRetryTick, setSymbolTestsRetryTick] = useState(0);

  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const [trace, setTrace] = useState<TestTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);

  const listGen = useRef(0);
  const traceGen = useRef(0);
  const reverseGen = useRef(0);

  async function loadTests(activeScope: Scope, text: string) {
    const gen = ++listGen.current;
    const trimmed = text.trim();
    setSubmittedFilter(trimmed);
    setTestsLoading(true);
    setTestsError(null);
    try {
      const response = await readViewer<{
        projectId: string;
        result: ListTestsResponse;
      }>(activeScope.scanId, 'tests', {
        projectId: activeScope.projectId,
        request: {
          snapshotId: activeScope.snapshotId,
          limit: 50,
          filters: trimmed ? { text: trimmed } : {},
        },
      });
      if (gen !== listGen.current) return;
      if (
        response.projectId !== activeScope.projectId ||
        response.result.meta.snapshotId !== activeScope.snapshotId
      ) {
        setTestsError('Returned tests did not match the active snapshot.');
        return;
      }
      setTests(response.result);
    } catch (error) {
      if (gen === listGen.current) setTestsError(errorMessage(error));
    } finally {
      if (gen === listGen.current) setTestsLoading(false);
    }
  }

  async function loadTrace(activeScope: Scope, testId: string) {
    const gen = ++traceGen.current;
    setSelectedTestId(testId);
    setTrace(null);
    setTraceLoading(true);
    setTraceError(null);
    try {
      const response = await readViewer<{
        projectId: string;
        result: TestTrace;
      }>(activeScope.scanId, 'test-trace', {
        projectId: activeScope.projectId,
        request: {
          snapshotId: activeScope.snapshotId,
          testId,
        },
      });
      if (gen !== traceGen.current) return;
      if (
        response.projectId !== activeScope.projectId ||
        response.result.meta.snapshotId !== activeScope.snapshotId ||
        response.result.test.id !== testId
      ) {
        setTraceError('Returned test trace did not match the requested test.');
        return;
      }
      setTrace(response.result);
    } catch (error) {
      if (gen === traceGen.current) setTraceError(errorMessage(error));
    } finally {
      if (gen === traceGen.current) setTraceLoading(false);
    }
  }

  const loadedScopeKeyRef = useRef<string | null>(null);

  useEffect(() => {
    ++listGen.current;
    ++traceGen.current;
    loadedScopeKeyRef.current = null;
    setFilterText('');
    setSubmittedFilter('');
    setTests(null);
    setTestsLoading(false);
    setTestsError(null);
    setSelectedTestId(null);
    setTrace(null);
    setTraceLoading(false);
    setTraceError(null);
    return () => {
      ++listGen.current;
      ++traceGen.current;
    };
  }, [scope?.scanId, scope?.projectId, scope?.snapshotId]);

  useEffect(() => {
    if (!scope || hidden) return;
    const scopeKey = `${scope.scanId}:${scope.projectId}:${scope.snapshotId}`;
    if (loadedScopeKeyRef.current === scopeKey) return;
    loadedScopeKeyRef.current = scopeKey;
    void loadTests(scope, '');
  }, [scope?.scanId, scope?.projectId, scope?.snapshotId, hidden]);

  useEffect(() => {
    ++reverseGen.current;
    setSymbolTests(null);
    setSymbolTestsError(null);
    if (!scope || !selected || hidden) {
      setSymbolTestsLoading(false);
      return;
    }
    const gen = reverseGen.current;
    setSymbolTestsLoading(true);
    void (async () => {
      try {
        const response = await readViewer<{
          projectId: string;
          result: FindTestsForSymbolResponse;
        }>(scope.scanId, 'symbol-tests', {
          projectId: scope.projectId,
          request: {
            snapshotId: scope.snapshotId,
            symbolId: selected.id,
            limit: 25,
          },
        });
        if (gen !== reverseGen.current) return;
        if (
          response.projectId !== scope.projectId ||
          response.result.meta.snapshotId !== scope.snapshotId ||
          response.result.symbolId !== selected.id
        ) {
          setSymbolTestsError(
            'Returned symbol test matches did not match the active snapshot.',
          );
          return;
        }
        setSymbolTests(response.result);
      } catch (error) {
        if (gen === reverseGen.current)
          setSymbolTestsError(errorMessage(error));
      } finally {
        if (gen === reverseGen.current) setSymbolTestsLoading(false);
      }
    })();
    return () => {
      ++reverseGen.current;
    };
  }, [
    scope?.scanId,
    scope?.projectId,
    scope?.snapshotId,
    selected?.id,
    hidden,
    symbolTestsRetryTick,
  ]);

  return (
    <section
      id="tests-panel"
      role="tabpanel"
      aria-labelledby="tests-tab"
      hidden={hidden}
      tabIndex={0}
    >
      <p className="muted small">{m.scan.testsStaticNotice}</p>

      {!scope ? (
        <div className="empty-workbench">
          <p className="empty-state-lead">{m.tests.selectPrompt}</p>
        </div>
      ) : (
        <>
          {selected ? (
            <section
              className="explorer-section"
              aria-labelledby="symbol-tests-heading"
            >
              <h3 id="symbol-tests-heading">
                {format(m.tests.referencingHeading, { name: selected.name })}
              </h3>
              {symbolTestsLoading ? (
                <p className="status-line" role="status">
                  {format(m.tests.loadingSymbolTests, { name: selected.name })}
                </p>
              ) : symbolTestsError ? (
                <div className="notice error" role="alert">
                  <span>{symbolTestsError}</span>
                  <button
                    type="button"
                    onClick={() => setSymbolTestsRetryTick((v) => v + 1)}
                  >
                    {m.tests.retry}
                  </button>
                </div>
              ) : symbolTests && symbolTests.items.length > 0 ? (
                <>
                  <ul className="result-list">
                    {symbolTests.items.map(({ test, links }) => (
                      <li key={test.id}>
                        <button
                          type="button"
                          className={`symbol-result${selectedTestId === test.id ? ' is-selected' : ''}`}
                          onClick={() => void loadTrace(scope, test.id)}
                        >
                          <strong>{test.name}</strong>
                          <span>
                            {test.suitePath.length
                              ? `${test.suitePath.join(' › ')} · `
                              : ''}
                            {format(m.scan.staticLinksCount, {
                              count: links.length,
                            })}
                          </span>
                          <code>
                            {test.filePath}:{test.range.start.line}
                          </code>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {symbolTests.meta.truncated ? (
                    <p className="muted small">
                      {format(m.tests.showingFirstMatches, {
                        count: symbolTests.items.length,
                        reasons: symbolTests.meta.truncationReasons
                          .map((reason) => formatTruncationReason(m, reason))
                          .join(', '),
                      })}
                    </p>
                  ) : null}
                </>
              ) : symbolTests ? (
                <p className="muted small">{m.tests.noReferencingTests}</p>
              ) : null}
            </section>
          ) : null}

          <section
            className="explorer-section"
            aria-labelledby="snapshot-tests-heading"
          >
            <div className="section-heading-row">
              <h3 id="snapshot-tests-heading">
                {m.tests.snapshotTestsHeading}
              </h3>
              <form
                className="inline-filter-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void loadTests(scope, filterText);
                }}
              >
                <input
                  type="search"
                  maxLength={256}
                  aria-label="Filter tests"
                  placeholder={m.tests.filterPlaceholder}
                  value={filterText}
                  onChange={(event) => setFilterText(event.target.value)}
                />
                <button
                  type="submit"
                  className="btn-subtle"
                  disabled={testsLoading}
                >
                  {m.scan.filterBtn}
                </button>
              </form>
            </div>

            {testsLoading ? (
              <p className="status-line" role="status">
                {m.tests.loadingTests}
              </p>
            ) : null}
            {testsError ? (
              <div className="notice error" role="alert">
                <span>{testsError}</span>
                <button
                  type="button"
                  onClick={() => void loadTests(scope, filterText)}
                >
                  {m.tests.retry}
                </button>
              </div>
            ) : null}
            {tests && tests.items.length === 0 ? (
              <p className="muted small">
                {submittedFilter
                  ? format(m.tests.noTestsMatchFilter, {
                      query: submittedFilter,
                    })
                  : m.tests.noTestsFound}
              </p>
            ) : null}
            {tests && tests.items.length > 0 ? (
              <>
                <ul className="result-list">
                  {tests.items.map((test) => (
                    <li key={test.id}>
                      <button
                        type="button"
                        className={`symbol-result${selectedTestId === test.id ? ' is-selected' : ''}`}
                        onClick={() => void loadTrace(scope, test.id)}
                      >
                        <strong>{test.name}</strong>
                        <span>
                          {test.suitePath.length
                            ? test.suitePath.join(' › ')
                            : m.scan.topLevelTest}
                          {test.parameterization !== 'none'
                            ? ` · ${formatTestParameterization(m, test.parameterization)}`
                            : ''}
                        </span>
                        <code>
                          {test.filePath}:{test.range.start.line}
                        </code>
                      </button>
                    </li>
                  ))}
                </ul>
                {tests.meta.truncated ? (
                  <p className="muted small">
                    {format(m.tests.showingFirstTests, {
                      count: tests.items.length,
                      reasons: tests.meta.truncationReasons
                        .map((reason) => formatTruncationReason(m, reason))
                        .join(', '),
                    })}
                  </p>
                ) : null}
              </>
            ) : null}
          </section>

          {traceLoading ? (
            <p className="status-line" role="status">
              {m.tests.loadingTrace}
            </p>
          ) : null}
          {traceError ? (
            <div className="notice error" role="alert">
              <span>{traceError}</span>
              {selectedTestId ? (
                <button
                  type="button"
                  onClick={() => void loadTrace(scope, selectedTestId)}
                >
                  {m.tests.retry}
                </button>
              ) : null}
            </div>
          ) : null}

          {trace ? (
            <TestTraceDetail
              trace={trace}
              onSelectEvidence={onSelectEvidence}
              onFollowSymbol={onFollowSymbol}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

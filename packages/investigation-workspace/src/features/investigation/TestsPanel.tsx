'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  FindTestsForSymbolResponse,
  ListTestsResponse,
  TestTrace,
} from '@codethread/contracts';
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

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function humanizeToken(value: string): string {
  return value.replace(/_/g, ' ').replace(/^./, (ch) => ch.toUpperCase());
}

export function TestsPanel({
  hidden,
  scope,
  selected,
  onSelectEvidence,
  onFollowSymbol,
}: Props) {
  const [filterText, setFilterText] = useState('');
  const [tests, setTests] = useState<ListTestsResponse | null>(null);
  const [testsLoading, setTestsLoading] = useState(false);
  const [testsError, setTestsError] = useState<string | null>(null);

  const [symbolTests, setSymbolTests] =
    useState<FindTestsForSymbolResponse | null>(null);
  const [symbolTestsLoading, setSymbolTestsLoading] = useState(false);
  const [symbolTestsError, setSymbolTestsError] = useState<string | null>(null);

  const [selectedTestId, setSelectedTestId] = useState<string | null>(null);
  const [trace, setTrace] = useState<TestTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);

  const listGen = useRef(0);
  const traceGen = useRef(0);
  const reverseGen = useRef(0);

  async function loadTests(activeScope: Scope, text: string) {
    const gen = ++listGen.current;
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
          filters: text.trim() ? { text: text.trim() } : {},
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
  ]);

  return (
    <section
      id="tests-panel"
      role="tabpanel"
      aria-labelledby="tests-tab"
      hidden={hidden}
      tabIndex={0}
    >
      <p className="muted small">
        Static syntax and type links from the pinned commit. Tests are not
        executed.
      </p>

      {!scope ? (
        <div className="empty-workbench">
          <p className="empty-state-lead">No project context selected</p>
          <p className="empty-state-body">
            Choose a ready compiler project context to inspect static Jest or
            Vitest test traces.
          </p>
        </div>
      ) : (
        <>
          {selected ? (
            <section
              className="explorer-section"
              aria-labelledby="symbol-tests-heading"
            >
              <h3 id="symbol-tests-heading">
                Tests referencing {selected.name}
              </h3>
              {symbolTestsLoading ? (
                <p className="status-line" role="status">
                  Checking tests referencing {selected.name}…
                </p>
              ) : symbolTestsError ? (
                <p className="notice error" role="alert">
                  {symbolTestsError}
                </p>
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
                            {plural(
                              links.length,
                              'static link',
                              'static links',
                            )}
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
                      Showing first {symbolTests.items.length} matches (
                      {symbolTests.meta.truncationReasons.join(', ')}).
                    </p>
                  ) : null}
                </>
              ) : symbolTests ? (
                <p className="muted small">
                  No static test links to {selected.name} in this snapshot.
                </p>
              ) : null}
            </section>
          ) : null}

          <section
            className="explorer-section"
            aria-labelledby="snapshot-tests-heading"
          >
            <div className="section-heading-row">
              <h3 id="snapshot-tests-heading">Snapshot tests</h3>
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
                  placeholder="Filter by test or suite name"
                  value={filterText}
                  onChange={(event) => setFilterText(event.target.value)}
                />
                <button
                  type="submit"
                  className="btn-subtle"
                  disabled={testsLoading}
                >
                  Filter
                </button>
              </form>
            </div>

            {testsLoading ? (
              <p className="status-line" role="status">
                Loading static tests…
              </p>
            ) : null}
            {testsError ? (
              <p className="notice error" role="alert">
                {testsError}
              </p>
            ) : null}
            {tests && tests.items.length === 0 ? (
              <p className="muted small">
                {filterText.trim()
                  ? `No static test matches “${filterText.trim()}”.`
                  : 'No static Jest/Vitest tests in this project context. Run a new scan if this snapshot predates test extraction.'}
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
                            : 'Top-level test'}
                          {test.parameterization !== 'none'
                            ? ` · ${humanizeToken(test.parameterization)}`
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
                    Showing first {tests.items.length} tests (
                    {tests.meta.truncationReasons.join(', ')}). Refine the
                    filter to narrow results.
                  </p>
                ) : null}
              </>
            ) : null}
          </section>

          {traceLoading ? (
            <p className="status-line" role="status">
              Loading static test trace…
            </p>
          ) : null}
          {traceError ? (
            <p className="notice error" role="alert">
              {traceError}
            </p>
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

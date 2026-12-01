'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  FindTestsForSymbolResponse,
  ListTestsResponse,
  TestTrace,
} from '@codethread/contracts';
import { readViewer } from './api.ts';
import { errorMessage } from './scoped-api.ts';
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

const PHASE_ORDER = [
  'beforeAll',
  'beforeEach',
  'testBody',
  'afterEach',
  'afterAll',
] as const;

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
      setTrace(response.result);
    } catch (error) {
      if (gen === traceGen.current) setTraceError(errorMessage(error));
    } finally {
      if (gen === traceGen.current) setTraceLoading(false);
    }
  }

  useEffect(() => {
    setTests(null);
    setSelectedTestId(null);
    setTrace(null);
    setTraceError(null);
    if (!scope || hidden) return;
    void loadTests(scope, filterText);
  }, [scope?.scanId, scope?.projectId, scope?.snapshotId, hidden]);

  useEffect(() => {
    setSymbolTests(null);
    setSymbolTestsError(null);
    if (!scope || !selected || hidden) return;
    const gen = ++reverseGen.current;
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
        if (gen === reverseGen.current) setSymbolTests(response.result);
      } catch (error) {
        if (gen === reverseGen.current)
          setSymbolTestsError(errorMessage(error));
      }
    })();
  }, [
    scope?.scanId,
    scope?.projectId,
    scope?.snapshotId,
    selected?.id,
    hidden,
  ]);

  const symbolMap = new Map((trace?.symbols ?? []).map((sym) => [sym.id, sym]));

  return (
    <section
      id="tests-panel"
      role="tabpanel"
      aria-labelledby="tests-tab"
      hidden={hidden}
      tabIndex={0}
    >
      <p className="notice" role="note">
        Static syntax/semantic test trace only. Phase order and links are
        extracted from pinned source without executing tests or asserting
        pass/fail results.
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
                Static tests referencing {selected.name}
              </h3>
              {symbolTestsError ? (
                <p className="notice error" role="alert">
                  {symbolTestsError}
                </p>
              ) : symbolTests && symbolTests.items.length > 0 ? (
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
                          {links.length} static link(s)
                        </span>
                        <code>
                          {test.filePath}:{test.range.start.line}
                        </code>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">
                  No static test links to {selected.name} in this snapshot.
                </p>
              )}
            </section>
          ) : null}

          <section
            className="explorer-section"
            aria-labelledby="snapshot-tests-heading"
          >
            <div className="section-heading-row">
              <h3 id="snapshot-tests-heading">Snapshot tests</h3>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void loadTests(scope, filterText);
                }}
              >
                <input
                  type="search"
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
                  ? `No static test matches "${filterText.trim()}".`
                  : 'No static Jest/Vitest test cases found in this project context. Test files may live in another context, or this scan predates test extraction; run a new scan to refresh.'}
              </p>
            ) : null}
            {tests && tests.items.length > 0 ? (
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
                          ? ` · ${test.parameterization}`
                          : ''}
                      </span>
                      <code>
                        {test.filePath}:{test.range.start.line}
                      </code>
                    </button>
                  </li>
                ))}
              </ul>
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
            <section
              className="explorer-section"
              aria-labelledby="active-test-trace-heading"
            >
              <div className="section-heading-row">
                <h3 id="active-test-trace-heading">
                  Visual Test Trace: {trace.test.name}
                </h3>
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
                {trace.steps.length} step(s) · {trace.links.length} test-to-code
                link(s) · {trace.symbols.length} production symbol(s)
              </p>
              {PHASE_ORDER.map((phase) => {
                const phaseSteps = trace.steps.filter(
                  (step) => step.phase === phase,
                );
                if (phaseSteps.length === 0) return null;
                return (
                  <div key={phase} className="explorer-section">
                    <h4>{phase}</h4>
                    <ol className="result-list">
                      {phaseSteps.map((step) => {
                        const stepLinks = trace.links.filter(
                          (link) => link.stepId === step.id,
                        );
                        return (
                          <li key={step.id}>
                            <div className="trace-row">
                              <span className="badge">{step.kind}</span>
                              <span>Step #{step.syntaxOrdinal + 1}</span>
                              <button
                                type="button"
                                className="btn-subtle"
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
                              <ul>
                                {stepLinks.map((link) => {
                                  const target =
                                    link.resolution.status === 'exact'
                                      ? symbolMap.get(link.resolution.targetId)
                                      : undefined;
                                  return (
                                    <li key={link.id}>
                                      <span className="badge">{link.kind}</span>{' '}
                                      <span className="badge">
                                        {link.resolution.status}
                                      </span>{' '}
                                      {target ? (
                                        <button
                                          type="button"
                                          className="btn-subtle"
                                          onClick={() => onFollowSymbol(target)}
                                        >
                                          {target.kind} {target.name} (
                                          {target.filePath}:
                                          {target.range.start.line})
                                        </button>
                                      ) : (
                                        <span className="muted small">
                                          Unresolved/non-exact target
                                        </span>
                                      )}{' '}
                                      <button
                                        type="button"
                                        className="btn-subtle"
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
            </section>
          ) : null}
        </>
      )}
    </section>
  );
}

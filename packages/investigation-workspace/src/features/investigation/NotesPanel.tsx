import { useEffect, useRef, useState } from 'react';
import { readViewer } from './api.ts';
import { NotesResult } from './NotesResult.tsx';
import { unwrapScoped, type ApiResponse } from './scoped-api.ts';
import type { AiNotesError } from './useAiNotes.ts';
import type {
  AiStatusResponse,
  AiSynthesisResponse,
  AiTaskKind,
  CodeSymbol,
  GraphProjection,
  PathsProjection,
  Scope,
  SymbolPage,
} from './types.ts';

type Props = {
  hidden: boolean;
  aiStatus: AiStatusResponse;
  root: CodeSymbol | null;
  scope: Scope | null;
  graph: GraphProjection | null;
  direction: 'outgoing' | 'incoming' | 'both';
  relationKinds: ('calls' | 'references')[];
  task: AiTaskKind;
  onTaskChange: (task: AiTaskKind) => void;
  pathTarget: CodeSymbol | null;
  onPathTargetChange: (symbol: CodeSymbol | null) => void;
  pathDepth: number;
  onPathDepthChange: (depth: number) => void;
  pathContext: PathsProjection | null;
  loading: boolean;
  notes: AiSynthesisResponse | null;
  error: AiNotesError | null;
  onDraft: () => void;
  onCancel?: () => void;
  onSelectEvidence: (
    evidenceId: string,
    trigger: HTMLButtonElement,
    relationId?: string,
    verifiedFromProjection?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
};

const TASK_LABELS: Record<AiTaskKind, string> = {
  explain_trace: 'Trace summary',
  explain_path: 'Path walkthrough',
  explain_unknowns: 'Unknowns and gaps',
  suggest_next_steps: 'Next symbols',
};

export function NotesPanel(props: Props) {
  const { aiStatus, root, scope, notes, graph } = props;
  const [targetQuery, setTargetQuery] = useState('');
  const [candidates, setCandidates] = useState<CodeSymbol[]>([]);
  const [searching, setSearching] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const searchGen = useRef(0);

  const showPathPicker =
    props.task === 'explain_path' && (!props.pathTarget || pickerOpen);

  useEffect(() => {
    ++searchGen.current;
    setTargetQuery('');
    setCandidates([]);
    setSearching(false);
    setPickerOpen(false);
  }, [root?.id, scope?.snapshotId]);

  useEffect(() => {
    if (props.hidden || !showPathPicker || !scope || !root || !aiStatus.enabled)
      return;
    const gen = ++searchGen.current;
    const timer = setTimeout(() => {
      if (gen !== searchGen.current) return;
      setSearching(true);
      void readViewer<ApiResponse<SymbolPage>>(scope.scanId, 'symbols', {
        projectId: scope.projectId,
        request: { query: targetQuery, offset: 0 },
      })
        .then((response) => {
          if (gen !== searchGen.current) return;
          const page = unwrapScoped(response, scope);
          setCandidates(page.items.filter((item) => item.id !== root.id));
        })
        .catch(() => {
          if (gen === searchGen.current) setCandidates([]);
        })
        .finally(() => {
          if (gen === searchGen.current) setSearching(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [
    props.hidden,
    showPathPicker,
    scope?.scanId,
    scope?.projectId,
    scope?.snapshotId,
    root?.id,
    aiStatus.enabled,
    targetQuery,
  ]);

  if (!aiStatus.enabled) return null;

  const canDraft =
    Boolean(root && scope) &&
    !props.loading &&
    (props.task !== 'explain_path' || Boolean(props.pathTarget));
  const filterKindsLabel = props.relationKinds
    .map((kind) => kind.toUpperCase())
    .join(', ');

  return (
    <section
      id="notes-panel"
      role="tabpanel"
      aria-labelledby="notes-tab"
      hidden={props.hidden}
      tabIndex={0}
    >
      {props.hidden ? null : !root || !scope ? (
        <p className="empty-state">
          Select a symbol in Explorer to draft evidence-bound static notes.
        </p>
      ) : (
        <>
          <div className="notes-toolbar">
            <div className="notes-controls">
              <div className="filter-direction">
                <label htmlFor="ai-task-select">Focus</label>
                <select
                  id="ai-task-select"
                  value={props.task}
                  onChange={(event) =>
                    props.onTaskChange(event.currentTarget.value as AiTaskKind)
                  }
                  disabled={props.loading}
                >
                  {(Object.keys(TASK_LABELS) as AiTaskKind[]).map((kind) => (
                    <option key={kind} value={kind}>
                      {TASK_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </div>
              {props.task === 'explain_path' ? (
                <div className="filter-direction">
                  <label htmlFor="ai-path-depth">Depth</label>
                  <select
                    id="ai-path-depth"
                    value={props.pathDepth}
                    onChange={(event) =>
                      props.onPathDepthChange(Number(event.currentTarget.value))
                    }
                    disabled={props.loading}
                  >
                    {[1, 2, 3, 4, 5].map((value) => (
                      <option key={value} value={value}>
                        {value} {value === 1 ? 'hop' : 'hops'}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <button
                className="btn-primary"
                type="button"
                disabled={!canDraft}
                onClick={props.onDraft}
              >
                {props.loading ? 'Drafting…' : 'Draft notes'}
              </button>
              {props.loading && props.onCancel ? (
                <button
                  className="btn-subtle"
                  type="button"
                  onClick={props.onCancel}
                >
                  Cancel
                </button>
              ) : null}
            </div>
            <div className="notes-toolbar-meta">
              {props.task !== 'explain_path' ? (
                <span className="notes-scope-meta">
                  Scope: {props.direction} · {filterKindsLabel}
                </span>
              ) : null}
              <span className="notes-provider-tag">
                {aiStatus.locality === 'remote' ? 'Remote' : 'Local'} ·{' '}
                <code>{aiStatus.model}</code>
              </span>
            </div>
          </div>

          {props.task === 'explain_path' ? (
            props.pathTarget && !pickerOpen ? (
              <div className="notes-target-bar">
                <p className="muted small notes-target-summary">
                  Path from <strong>{root.name}</strong> to{' '}
                  <strong>{props.pathTarget.name}</strong>{' '}
                  <code>
                    {props.pathTarget.filePath}:
                    {props.pathTarget.range.start.line}
                  </code>
                </p>
                <button
                  className="btn-subtle small-btn"
                  type="button"
                  disabled={props.loading}
                  onClick={() => setPickerOpen(true)}
                >
                  Change target
                </button>
              </div>
            ) : (
              <div className="notes-path-picker">
                <div className="notes-target-bar">
                  <label className="field-label" htmlFor="ai-path-target">
                    Target symbol from {root.name}
                  </label>
                  {props.pathTarget ? (
                    <button
                      className="btn-ghost small-btn"
                      type="button"
                      onClick={() => {
                        setPickerOpen(false);
                        setTargetQuery('');
                      }}
                    >
                      Done
                    </button>
                  ) : null}
                </div>
                <input
                  id="ai-path-target"
                  value={targetQuery}
                  onChange={(event) =>
                    setTargetQuery(event.currentTarget.value)
                  }
                  placeholder="Filter target symbol in active project…"
                  maxLength={256}
                  autoComplete="off"
                  disabled={props.loading}
                />
                {props.pathTarget ? (
                  <p className="muted small paths-selection-note">
                    Target: <strong>{props.pathTarget.name}</strong>{' '}
                    <code>
                      {props.pathTarget.filePath}:
                      {props.pathTarget.range.start.line}
                    </code>
                  </p>
                ) : null}
                {!searching && candidates.length > 0 ? (
                  <ul
                    className="paths-candidate-list"
                    aria-label="Path explanation target candidates"
                  >
                    {candidates.slice(0, 6).map((candidate) => {
                      const isPicked = props.pathTarget?.id === candidate.id;
                      return (
                        <li key={candidate.id}>
                          <button
                            className={`symbol-result${isPicked ? ' is-selected' : ''}`}
                            type="button"
                            aria-pressed={isPicked}
                            disabled={props.loading}
                            onClick={() => {
                              props.onPathTargetChange(candidate);
                              setPickerOpen(false);
                              setTargetQuery('');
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
                ) : null}
              </div>
            )
          ) : null}

          {props.loading ? (
            <p className="status-line" role="status">
              Synthesizing and verifying citations against snapshot{' '}
              <code>{scope.snapshotId.slice(0, 8)}</code>…
            </p>
          ) : null}

          {props.error ? (
            <div className="notice error" role="alert">
              <span>
                <strong>{props.error.code}:</strong> {props.error.message}
              </span>
              {props.error.retryable ? (
                <button type="button" onClick={props.onDraft}>
                  Retry notes
                </button>
              ) : null}
            </div>
          ) : null}

          {!notes && !props.loading && !props.error ? (
            <div className="empty-workbench">
              <p className="empty-state-lead">No generated notes yet</p>
              <p className="empty-state-body">
                {aiStatus.locality === 'remote'
                  ? `Drafting sends redacted snapshot excerpts to ${aiStatus.model}. `
                  : ''}
                Every claim is checked against verified snapshot IDs before
                display. Select any citation to inspect its SHA-256 excerpt in
                Evidence.
              </p>
            </div>
          ) : null}

          {notes ? (
            <NotesResult
              notes={notes}
              graph={graph}
              pathContext={props.pathContext}
              pathTarget={props.pathTarget}
              candidates={candidates}
              onSelectEvidence={props.onSelectEvidence}
              onFollowSymbol={props.onFollowSymbol}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

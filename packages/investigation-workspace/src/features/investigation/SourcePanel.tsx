import { useEffect, useRef, useState } from 'react';
import type { BackendFileContentResponse } from '@codethread/contracts';
import { ApiFailure, readViewer } from './api.ts';
import { CodeExcerpt } from './CodeExcerpt.tsx';
import { errorMessage } from './scoped-api.ts';
import type {
  CodeSymbol,
  EvidenceProjection,
  FollowContextProjection,
  Scope,
} from './types.ts';

type Props = {
  hidden: boolean;
  scope: Scope | null;
  root: CodeSymbol | null;
  evidence: EvidenceProjection['items'][number] | null;
  evidenceLoading: boolean;
  evidenceError: string | null;
  onRetryEvidence: () => void;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
  ) => void;
  contextCandidates: FollowContextProjection['candidates'];
  contextSearchLoading: boolean;
  contextSearchMessage: string | null;
  onFindContexts: () => void;
  onChooseContext: (
    candidate: FollowContextProjection['candidates'][number],
  ) => void;
};

export function SourcePanel(props: Props) {
  const { root, evidence, scope } = props;
  const [sourceMode, setSourceMode] = useState<'excerpt' | 'full'>('excerpt');
  const [fullFile, setFullFile] = useState<BackendFileContentResponse | null>(
    null,
  );
  const [fullFileLoading, setFullFileLoading] = useState(false);
  const [fullFileError, setFullFileError] = useState<string | null>(null);
  const [fullFileRetryable, setFullFileRetryable] = useState(true);
  const fileRequestGen = useRef(0);

  const declaration =
    root &&
    evidence &&
    (evidence.status === 'available'
      ? evidence.evidence.id === root.declarationEvidenceId &&
        evidence.evidence.snapshotId === root.snapshotId
      : evidence.evidenceId === root.declarationEvidenceId)
      ? evidence
      : null;

  useEffect(() => {
    setSourceMode('excerpt');
    setFullFile(null);
    setFullFileError(null);
    setFullFileRetryable(true);
    setFullFileLoading(false);
    ++fileRequestGen.current;
  }, [root?.id, scope?.snapshotId]);

  async function openFullFile() {
    if (!scope || !root) return;
    setSourceMode('full');
    if (
      fullFile &&
      fullFile.snapshotId === scope.snapshotId &&
      fullFile.filePath === root.filePath
    )
      return;
    const gen = ++fileRequestGen.current;
    setFullFileLoading(true);
    setFullFileError(null);
    setFullFileRetryable(true);
    try {
      const response = await readViewer<{
        projectId: string;
        file: BackendFileContentResponse;
      }>(scope.scanId, 'file-content', {
        projectId: scope.projectId,
        path: root.filePath,
      });
      if (gen !== fileRequestGen.current) return;
      if (
        response.projectId !== scope.projectId ||
        response.file.snapshotId !== scope.snapshotId ||
        response.file.filePath !== root.filePath
      ) {
        setFullFileRetryable(false);
        setFullFileError(
          'Returned source file did not match the active snapshot and path.',
        );
        return;
      }
      setFullFile(response.file);
    } catch (error) {
      if (gen === fileRequestGen.current) {
        setFullFileRetryable(
          !(
            error instanceof ApiFailure &&
            (error.status === 400 ||
              error.status === 404 ||
              error.status === 413)
          ),
        );
        setFullFileError(errorMessage(error));
      }
    } finally {
      if (gen === fileRequestGen.current) setFullFileLoading(false);
    }
  }

  return (
    <section
      id="source-panel"
      role="tabpanel"
      aria-labelledby="source-tab"
      hidden={props.hidden}
      tabIndex={0}
    >
      {!root ? (
        <div className="empty-workbench">
          <p className="empty-state-lead">No symbol selected</p>
          <p className="empty-state-body">
            Choose a repository and symbol in Explorer to read its verified
            declaration, trace static <code>CALLS</code> and{' '}
            <code>REFERENCES</code>, inspect paths, or browse static tests.
          </p>
        </div>
      ) : null}
      {root && props.evidenceLoading ? (
        <p className="status-line" role="status">
          Loading verified source evidence…
        </p>
      ) : null}
      {root && props.evidenceError ? (
        <div className="notice error" role="alert">
          <span>{props.evidenceError}</span>
          <button type="button" onClick={props.onRetryEvidence}>
            Retry evidence
          </button>
        </div>
      ) : null}
      {root && declaration?.status === 'available' ? (
        <div className="source-excerpt code-frame">
          <div className="code-frame-header">
            <div className="code-frame-title">
              <h3>
                {sourceMode === 'full'
                  ? 'Verified full source file'
                  : 'Verified declaration excerpt'}
              </h3>
              <code className="code-frame-path">
                {declaration.filePath}:{declaration.evidence.range.start.line}
              </code>
            </div>
            <div className="row-actions">
              <div
                className="segmented-control"
                role="group"
                aria-label="Source view"
              >
                <button
                  type="button"
                  className={`segment-btn${sourceMode === 'excerpt' ? ' is-active' : ''}`}
                  aria-pressed={sourceMode === 'excerpt'}
                  onClick={() => setSourceMode('excerpt')}
                >
                  Excerpt
                </button>
                <button
                  type="button"
                  className={`segment-btn${sourceMode === 'full' ? ' is-active' : ''}`}
                  aria-pressed={sourceMode === 'full'}
                  disabled={!scope}
                  onClick={() => void openFullFile()}
                >
                  Full file
                </button>
              </div>
              <button
                id="inspect-declaration-evidence"
                className="btn-subtle"
                type="button"
                onClick={(event) =>
                  props.onSelectEvidence(
                    root.declarationEvidenceId,
                    event.currentTarget,
                  )
                }
              >
                Inspect evidence
              </button>
            </div>
          </div>
          {sourceMode === 'full' ? (
            fullFileLoading ? (
              <p className="status-line" role="status">
                Loading verified full source file…
              </p>
            ) : fullFileError ? (
              <div className="notice error" role="alert">
                <span>{fullFileError}</span>
                {fullFileRetryable ? (
                  <button type="button" onClick={() => void openFullFile()}>
                    Retry file
                  </button>
                ) : null}
              </div>
            ) : fullFile ? (
              <>
                <CodeExcerpt
                  text={fullFile.text}
                  startLine={1}
                  highlightStartLine={declaration.evidence.range.start.line}
                  highlightEndLine={declaration.evidence.range.end.line}
                />
                <div className="code-frame-footer">
                  <code className="hash">SHA-256 {fullFile.contentHash}</code>
                  <span className="caption">
                    {fullFile.lineCount} lines · {fullFile.byteLength} bytes ·
                    snapshot {root.snapshotId}
                  </span>
                </div>
              </>
            ) : null
          ) : (
            <>
              <CodeExcerpt
                text={declaration.text}
                startLine={declaration.evidence.range.start.line}
              />
              <div className="code-frame-footer">
                <code className="hash">
                  SHA-256 {declaration.evidence.contentHash}
                </code>
                <span className="caption">
                  Verified excerpt · snapshot {root.snapshotId}
                </span>
              </div>
            </>
          )}
        </div>
      ) : null}
      {root && declaration?.status === 'unavailable' ? (
        <p className="notice warning" role="status">
          Declaration evidence unavailable: {declaration.code}. Mutable worktree
          source was not used.
        </p>
      ) : null}
      {root ? (
        <section
          className="context-matches"
          aria-labelledby="context-matches-heading"
        >
          <h3 id="context-matches-heading">Other compiler projects</h3>
          <p className="muted small">
            Locate this declaration in other compiler contexts within the same
            scan.
          </p>
          <button
            type="button"
            onClick={props.onFindContexts}
            disabled={props.contextSearchLoading}
          >
            {props.contextSearchLoading
              ? 'Checking contexts…'
              : 'Find matching project contexts'}
          </button>
          {props.contextSearchMessage ? (
            <p role="status">{props.contextSearchMessage}</p>
          ) : null}
          {props.contextCandidates.length ? (
            <ul className="context-candidate-list">
              {props.contextCandidates.map((candidate) => (
                <li key={`${candidate.projectId}:${candidate.snapshotId}`}>
                  <button
                    type="button"
                    onClick={() => props.onChooseContext(candidate)}
                  >
                    Open {candidate.projectLabel} · snapshot{' '}
                    {candidate.snapshotId}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}

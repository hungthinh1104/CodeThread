import { useEffect, useRef, useState } from 'react';
import type { BackendFileContentResponse } from '@codethread/contracts';
import { readViewer } from './api.ts';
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
    try {
      const response = await readViewer<{
        projectId: string;
        file: BackendFileContentResponse;
      }>(scope.scanId, 'file-content', {
        projectId: scope.projectId,
        path: root.filePath,
      });
      if (gen === fileRequestGen.current) setFullFile(response.file);
    } catch (error) {
      if (gen === fileRequestGen.current) setFullFileError(errorMessage(error));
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
            Select a symbol in Explorer to view its verified declaration
            excerpt, static <code>CALLS</code> and <code>REFERENCES</code>, and
            paths within the pinned snapshot.
          </p>
          <ol className="empty-state-steps">
            <li>
              Pick a <strong>repository</strong> and a{' '}
              <strong>project context</strong> in Explorer.
            </li>
            <li>
              Search a function or method name, then select it as the root of
              your investigation.
            </li>
            <li>
              Read the declaration here, then use <strong>Trace</strong> (who it
              calls and who calls it), <strong>Paths</strong> (how it reaches
              another symbol) and <strong>Tests</strong> (which static tests
              touch it).
            </li>
            <li>
              Select any relationship to verify its exact source in the Evidence
              dock. Anything the analyzer cannot prove stays <em>unknown</em>.
            </li>
          </ol>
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
              <button
                type="button"
                className={
                  sourceMode === 'excerpt' ? 'btn-primary' : 'btn-subtle'
                }
                aria-pressed={sourceMode === 'excerpt'}
                onClick={() => setSourceMode('excerpt')}
              >
                Excerpt
              </button>
              <button
                type="button"
                className={sourceMode === 'full' ? 'btn-primary' : 'btn-subtle'}
                aria-pressed={sourceMode === 'full'}
                disabled={!scope}
                onClick={() => void openFullFile()}
              >
                Full file
              </button>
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
                <button type="button" onClick={() => void openFullFile()}>
                  Retry file
                </button>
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
                    Complete verified file ({fullFile.lineCount} lines,{' '}
                    {fullFile.byteLength} bytes) from snapshot {root.snapshotId}
                    .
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
                  Exact verified excerpt from snapshot {root.snapshotId}; switch
                  to Full file to view the complete committed source.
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

import { useEffect, useMemo, useRef, useState } from 'react';
import type { BackendFileContentResponse } from '@codethread/contracts';
import { useI18n } from '../shared/i18n/index.tsx';
import { ApiFailure, readViewer } from './api.ts';
import { CodeExcerpt } from './CodeExcerpt.tsx';
import { ProjectOverview } from './ProjectOverview.tsx';
import { errorMessage } from './scoped-api.ts';
import {
  buildSourceCallLenses,
  summarizeDirectConnections,
} from './source-lenses.ts';
import type {
  CodeSymbol,
  EvidenceProjection,
  FollowContextProjection,
  GraphProjection,
  Scope,
  SessionProjection,
} from './types.ts';

type Props = {
  hidden: boolean;
  scope: Scope | null;
  session: SessionProjection | null;
  root: CodeSymbol | null;
  graph: GraphProjection | null;
  projectCount: number;
  evidence: EvidenceProjection['items'][number] | null;
  evidenceLoading: boolean;
  evidenceError: string | null;
  onRetryEvidence: () => void;
  onSelectEvidence: (
    id: string,
    trigger: HTMLButtonElement,
    relationId?: string,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
  onFilterModule: (directory: string) => void;
  onOpenTrace: () => void;
  contextCandidates: FollowContextProjection['candidates'];
  contextSearchLoading: boolean;
  contextSearchMessage: string | null;
  onFindContexts: () => void;
  onChooseContext: (
    candidate: FollowContextProjection['candidates'][number],
  ) => void;
};

export function SourcePanel(props: Props) {
  const { m, format } = useI18n();
  const { root, evidence, scope } = props;
  const [sourceMode, setSourceMode] = useState<'excerpt' | 'full'>('excerpt');
  const [codeExpanded, setCodeExpanded] = useState(false);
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
    setCodeExpanded(false);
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

  const graph = props.graph;
  const connections = useMemo(
    () => summarizeDirectConnections(root, graph),
    [root, graph],
  );

  const lineLenses = useMemo(
    () =>
      buildSourceCallLenses({
        root,
        graph,
        m,
        format,
        onFollowSymbol: props.onFollowSymbol,
        onSelectEvidence: props.onSelectEvidence,
      }),
    [root, graph, m, format, props.onFollowSymbol, props.onSelectEvidence],
  );

  return (
    <section
      id="source-panel"
      role="tabpanel"
      aria-labelledby="source-tab"
      hidden={props.hidden}
      tabIndex={0}
    >
      {!root ? (
        props.session ? (
          <ProjectOverview
            session={props.session}
            onSelectSymbol={props.onFollowSymbol}
            onFilterModule={props.onFilterModule}
          />
        ) : (
          <div className="empty-workbench">
            <p className="empty-state-lead">{m.source.noSymbolLead}</p>
            <p className="empty-state-body">{m.source.noSymbolBody}</p>
          </div>
        )
      ) : null}
      {root && graph ? (
        <div className="symbol-role-strip">
          <span>
            {format(m.comprehension.roleSummary, {
              callers: connections.callers.length,
              callees: connections.calls.length,
            })}
            {connections.references.length > 0
              ? format(m.comprehension.roleSummaryRefs, {
                  refs: connections.references.length,
                })
              : ''}
            {connections.nonExactCount > 0
              ? format(m.comprehension.roleSummaryUncertain, {
                  count: connections.nonExactCount,
                })
              : ''}
          </span>
          {lineLenses.size > 0 ? (
            <span className="muted small">
              {m.comprehension.inlineLensHint}
            </span>
          ) : null}
        </div>
      ) : null}
      {root && props.evidenceLoading ? (
        <p className="status-line" role="status">
          {m.source.loadingEvidence}
        </p>
      ) : null}
      {root && props.evidenceError ? (
        <div className="notice error" role="alert">
          <span>{props.evidenceError}</span>
          <button type="button" onClick={props.onRetryEvidence}>
            {m.source.retryEvidence}
          </button>
        </div>
      ) : null}
      {root && declaration?.status === 'available' ? (
        <div
          className={`source-excerpt code-frame${codeExpanded ? ' is-expanded' : ''}`}
        >
          <div className="code-frame-header">
            <div className="code-frame-title">
              <h3>
                {sourceMode === 'full'
                  ? m.source.verifiedFullFile
                  : m.source.verifiedExcerpt}
              </h3>
              <code className="code-frame-path">
                {declaration.filePath}:{declaration.evidence.range.start.line}
              </code>
            </div>
            <div className="row-actions">
              <div
                className="segmented-control"
                role="group"
                aria-label={m.source.sourceViewLabel}
              >
                <button
                  type="button"
                  className={`segment-btn${sourceMode === 'excerpt' ? ' is-active' : ''}`}
                  aria-pressed={sourceMode === 'excerpt'}
                  onClick={() => setSourceMode('excerpt')}
                >
                  {m.source.excerpt}
                </button>
                <button
                  type="button"
                  className={`segment-btn${sourceMode === 'full' ? ' is-active' : ''}`}
                  aria-pressed={sourceMode === 'full'}
                  disabled={!scope}
                  onClick={() => void openFullFile()}
                >
                  {m.source.fullFile}
                </button>
              </div>
              {sourceMode === 'full' ||
              declaration.evidence.range.end.line -
                declaration.evidence.range.start.line >=
                24 ? (
                <button
                  type="button"
                  className="btn-ghost"
                  aria-pressed={codeExpanded}
                  onClick={() => setCodeExpanded((value) => !value)}
                >
                  {codeExpanded ? m.source.fitCode : m.source.expandCode}
                </button>
              ) : null}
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
                {m.source.inspectEvidence}
              </button>
            </div>
          </div>
          {sourceMode === 'full' ? (
            fullFileLoading ? (
              <p className="status-line" role="status">
                {m.source.loadingFullFile}
              </p>
            ) : fullFileError ? (
              <div className="notice error" role="alert">
                <span>{fullFileError}</span>
                {fullFileRetryable ? (
                  <button type="button" onClick={() => void openFullFile()}>
                    {m.source.retryFile}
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
                  lineLenses={lineLenses}
                />
                <div className="code-frame-footer">
                  <code className="hash">SHA-256 {fullFile.contentHash}</code>
                  <span className="caption">
                    {format(m.source.fullFileCaption, {
                      lines: fullFile.lineCount,
                      bytes: fullFile.byteLength,
                      snapshot: root.snapshotId,
                    })}
                  </span>
                </div>
              </>
            ) : null
          ) : (
            <>
              <CodeExcerpt
                text={declaration.text}
                startLine={declaration.evidence.range.start.line}
                lineLenses={lineLenses}
              />
              <div className="code-frame-footer">
                <code
                  className="hash"
                  title={`SHA-256 ${declaration.evidence.contentHash}`}
                >
                  SHA-256 {declaration.evidence.contentHash}
                </code>
                <span className="caption">
                  {format(m.source.excerptCaption, {
                    snapshot: root.snapshotId.slice(0, 8),
                  })}
                </span>
              </div>
            </>
          )}
        </div>
      ) : null}
      {root && graph ? (
        <section
          className="source-connections-card"
          aria-labelledby="source-connections-heading"
        >
          <div className="source-connections-header">
            <h3 id="source-connections-heading">
              {m.source.directConnections}
            </h3>
            <button
              type="button"
              className="btn-subtle small-btn"
              onClick={props.onOpenTrace}
            >
              {m.source.openInTrace}
            </button>
          </div>
          {connections.hasAny ? (
            <div className="source-connections-groups">
              {connections.callers.length > 0 ? (
                <div className="source-connections-row">
                  <span className="source-connections-label">
                    {m.source.calledBy}
                  </span>
                  <div className="source-connections-chips">
                    {connections.callers.slice(0, 6).map((sym) => (
                      <button
                        key={sym.id}
                        type="button"
                        className="btn-subtle source-link-chip"
                        onClick={() => props.onFollowSymbol(sym)}
                      >
                        {sym.name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {connections.calls.length > 0 ? (
                <div className="source-connections-row">
                  <span className="source-connections-label">
                    {m.source.calls}
                  </span>
                  <div className="source-connections-chips">
                    {connections.calls.slice(0, 8).map((sym) => (
                      <button
                        key={sym.id}
                        type="button"
                        className="btn-subtle source-link-chip"
                        onClick={() => props.onFollowSymbol(sym)}
                      >
                        {sym.name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {connections.references.length > 0 ? (
                <div className="source-connections-row">
                  <span className="source-connections-label">
                    {m.source.references}
                  </span>
                  <div className="source-connections-chips">
                    {connections.references.slice(0, 8).map((sym) => (
                      <button
                        key={sym.id}
                        type="button"
                        className="btn-subtle source-link-chip source-link-chip-ref"
                        onClick={() => props.onFollowSymbol(sym)}
                      >
                        {sym.name}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {connections.nonExactCount > 0 ? (
                <p className="source-connections-unknowns">
                  {format(m.source.unknownsNotice, {
                    count: connections.nonExactCount,
                  })}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="muted small source-connections-empty">
              {m.source.noDirectRelations}
            </p>
          )}
        </section>
      ) : null}
      {root && declaration?.status === 'unavailable' ? (
        <p className="notice warning" role="status">
          {format(m.source.declarationUnavailable, { code: declaration.code })}
        </p>
      ) : null}
      {root ? (
        props.projectCount > 1 ||
        props.contextCandidates.length > 0 ||
        props.contextSearchMessage ? (
          <section
            className="context-matches"
            aria-labelledby="context-matches-heading"
          >
            <h3 id="context-matches-heading">
              {m.source.otherCompilerProjects}
            </h3>
            <p className="muted small">{m.source.otherCompilerProjectsHint}</p>
            <button
              type="button"
              onClick={props.onFindContexts}
              disabled={props.contextSearchLoading}
            >
              {props.contextSearchLoading
                ? m.source.checkingContexts
                : m.source.findMatchingContexts}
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
                      {format(m.source.openContextLabel, {
                        label: candidate.projectLabel,
                        snapshot: candidate.snapshotId,
                      })}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : (
          <details className="source-secondary-disclosure">
            <summary>{m.source.otherCompilerProjects}</summary>
            <p className="muted small">{m.source.otherCompilerProjectsHint}</p>
            <button
              type="button"
              onClick={props.onFindContexts}
              disabled={props.contextSearchLoading}
            >
              {props.contextSearchLoading
                ? m.source.checkingContexts
                : m.source.findMatchingContexts}
            </button>
          </details>
        )
      ) : null}
    </section>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import type { BackendFileContentResponse } from '@codethread/contracts';
import { useI18n } from '../shared/i18n/index.tsx';
import { ApiFailure, readViewer } from './api.ts';
import { CodeExcerpt } from './CodeExcerpt.tsx';
import { errorMessage } from './scoped-api.ts';
import type { Scope } from './types.ts';

type Props = {
  scope: Scope;
  filePath: string;
  onShowProjectMap: () => void;
};

export function DirectFileView({ scope, filePath, onShowProjectMap }: Props) {
  const { m, format } = useI18n();
  const [file, setFile] = useState<BackendFileContentResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const genRef = useRef(0);

  useEffect(() => {
    const gen = ++genRef.current;
    setFile(null);
    setLoading(true);
    setError(null);
    setRetryable(true);
    setExpanded(false);
    void readViewer<{
      projectId: string;
      file: BackendFileContentResponse;
    }>(scope.scanId, 'file-content', {
      projectId: scope.projectId,
      path: filePath,
    })
      .then((response) => {
        if (gen !== genRef.current) return;
        if (
          response.projectId !== scope.projectId ||
          response.file.snapshotId !== scope.snapshotId ||
          response.file.filePath !== filePath
        ) {
          setRetryable(false);
          setError(
            'Returned source file did not match the active snapshot and path.',
          );
          return;
        }
        setFile(response.file);
      })
      .catch((err: unknown) => {
        if (gen !== genRef.current) return;
        setRetryable(
          !(
            err instanceof ApiFailure &&
            (err.status === 400 || err.status === 404 || err.status === 413)
          ),
        );
        setError(errorMessage(err));
      })
      .finally(() => {
        if (gen === genRef.current) setLoading(false);
      });
  }, [scope.scanId, scope.projectId, scope.snapshotId, filePath, reloadTick]);

  return (
    <div
      className={`source-excerpt code-frame${expanded ? ' is-expanded' : ''}`}
    >
      <div className="code-frame-header">
        <div className="code-frame-title">
          <h3>{m.comprehension.directFileHeading}</h3>
          <code className="code-frame-path">{filePath}</code>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="btn-ghost"
            aria-pressed={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? m.source.fitCode : m.source.expandCode}
          </button>
          <button
            type="button"
            className="btn-subtle"
            onClick={onShowProjectMap}
          >
            {m.comprehension.projectMapBtn}
          </button>
        </div>
      </div>
      <p className="muted small" style={{ padding: '6px 12px 0' }}>
        {m.comprehension.directFileHint}
      </p>
      {loading ? (
        <p className="status-line" role="status">
          {m.source.loadingFullFile}
        </p>
      ) : error ? (
        <div className="notice error" role="alert">
          <span>{error}</span>
          {retryable ? (
            <button
              type="button"
              onClick={() => setReloadTick((value) => value + 1)}
            >
              {m.source.retryFile}
            </button>
          ) : null}
        </div>
      ) : file ? (
        <>
          <CodeExcerpt text={file.text} startLine={1} />
          <div className="code-frame-footer">
            <code className="hash">SHA-256 {file.contentHash}</code>
            <span className="caption">
              {format(m.source.fullFileCaption, {
                lines: file.lineCount,
                bytes: file.byteLength,
                snapshot: scope.snapshotId,
              })}
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}

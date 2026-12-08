import Link from 'next/link';
import { useEffect, useState } from 'react';
import type {
  ScanFilesPage,
  ScanProjectRecord,
  ScanRecord,
} from '../shared/admin-api.ts';
import { formatProjectStatus, useI18n } from '../shared/i18n/index.tsx';

type Props = {
  scan: ScanRecord | null;
  scanLoading: boolean;
  scanError: string | null;
  isActiveState: boolean;
  activeTab: 'projects' | 'files';
  onTabChange: (tab: 'projects' | 'files') => void;
  projects: ScanProjectRecord[];
  projectsLoading: boolean;
  projectsError: string | null;
  onRetryProjects: () => void;
  files: ScanFilesPage | null;
  filesOffset: number;
  filesLoading: boolean;
  filesError: string | null;
  onRetryFiles: () => void;
  onFilesPage: (offset: number) => void;
};

export function ScanArtifactsPanel(props: Props) {
  const { m, format } = useI18n();
  const { scan, isActiveState } = props;
  const [fileFilter, setFileFilter] = useState('');
  useEffect(() => {
    setFileFilter('');
  }, [scan?.id, props.filesOffset]);
  const normalizedFilter = fileFilter.trim().toLowerCase();
  const visibleFiles = normalizedFilter
    ? (props.files?.items.filter((file) =>
        file.path.toLowerCase().includes(normalizedFilter),
      ) ?? [])
    : (props.files?.items ?? []);
  return (
    <main
      className="region main-region"
      aria-labelledby="scan-artifacts-heading"
    >
      <div className="main-heading pane-header">
        <div className="main-heading-meta">
          <h2 id="scan-artifacts-heading">{m.scan.artifactsHeading}</h2>
        </div>
        <div
          className="view-tabs"
          role="tablist"
          aria-label="Scan details"
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const next = props.activeTab === 'projects' ? 'files' : 'projects';
            props.onTabChange(next);
            document.getElementById(`scan-${next}-tab`)?.focus();
          }}
        >
          <button
            id="scan-projects-tab"
            type="button"
            role="tab"
            aria-selected={props.activeTab === 'projects'}
            aria-controls="scan-projects-panel"
            tabIndex={props.activeTab === 'projects' ? 0 : -1}
            onClick={() => props.onTabChange('projects')}
          >
            {format(m.scan.tabProjects, { count: props.projects.length })}
          </button>
          <button
            id="scan-files-tab"
            type="button"
            role="tab"
            aria-selected={props.activeTab === 'files'}
            aria-controls="scan-files-panel"
            tabIndex={props.activeTab === 'files' ? 0 : -1}
            onClick={() => props.onTabChange('files')}
          >
            {format(m.scan.tabFiles, { count: props.files?.total ?? 0 })}
          </button>
        </div>
      </div>

      <div className="pane-body">
        <div className="main-content">
          {props.activeTab === 'projects' ? (
            <section
              id="scan-projects-panel"
              role="tabpanel"
              aria-labelledby="scan-projects-tab"
            >
              {props.projectsLoading ? (
                <p className="status-line" role="status">
                  {m.common.loading}
                </p>
              ) : null}
              {props.projectsError ? (
                <div className="notice error" role="alert">
                  <span>{props.projectsError}</span>
                  <button type="button" onClick={props.onRetryProjects}>
                    {m.common.retry}
                  </button>
                </div>
              ) : null}
              {props.projects.length ? (
                <ol className="relationship-list">
                  {props.projects.map((project) => (
                    <li
                      key={project.project_id}
                      className={`relation-row ${project.status === 'ready' ? 'project-ready' : 'relation-observation'}`}
                    >
                      <div className="relation-body">
                        <div className="relation-head">
                          <strong
                            className={`relation-resolution ${project.status === 'ready' ? 'status-exact' : 'status-uncertain'}`}
                            title={project.status}
                          >
                            {formatProjectStatus(m, project.status)}
                          </strong>
                          <code className="relation-location">
                            {project.project_id}
                          </code>
                        </div>
                        <span className="relation-flow">
                          {project.project_label}
                        </span>
                        {project.snapshot_id ? (
                          <code>
                            {format(m.scan.snapshotPrefix, {
                              id: project.snapshot_id,
                            })}
                          </code>
                        ) : null}
                        {project.diagnostics.length ? (
                          <details className="diagnostics">
                            <summary>
                              {format(m.scan.diagnosticsSummary, {
                                count: project.diagnostics.length,
                              })}
                            </summary>
                            <ul>
                              {project.diagnostics.map((d, index) => (
                                <li key={`${d.code}-${index}`}>
                                  <strong>{d.code}</strong> {d.message}
                                  {d.path ? <code>{d.path}</code> : null}
                                </li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                      </div>
                      {scan?.state === 'succeeded' &&
                      project.status === 'ready' &&
                      project.snapshot_id ? (
                        <div className="row-actions">
                          <Link
                            className="btn-link btn-primary"
                            href={`/?scanId=${scan.id}&projectId=${encodeURIComponent(project.project_id)}`}
                          >
                            {m.scan.openContext}
                          </Link>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : !props.projectsLoading && !props.projectsError ? (
                <p className="empty-state">
                  {!scan
                    ? props.scanLoading
                      ? m.scan.loadingScan
                      : props.scanError
                        ? m.scan.metadataLoadFailedProjects
                        : m.scan.noScanSelected
                    : isActiveState
                      ? m.scan.noProjectsActive
                      : m.scan.noProjectsDone}
                </p>
              ) : null}
            </section>
          ) : (
            <section
              id="scan-files-panel"
              role="tabpanel"
              aria-labelledby="scan-files-tab"
            >
              {props.filesLoading ? (
                <p className="status-line" role="status">
                  {m.scan.loadingFiles}
                </p>
              ) : null}
              {props.filesError ? (
                <div className="notice error" role="alert">
                  <span>{props.filesError}</span>
                  <button type="button" onClick={props.onRetryFiles}>
                    {m.scan.retryFiles}
                  </button>
                </div>
              ) : null}
              {props.files?.items.length ? (
                <>
                  <div className="search-input-wrap">
                    <label className="sr-only" htmlFor="scan-file-filter">
                      Filter files on this page
                    </label>
                    <input
                      id="scan-file-filter"
                      type="search"
                      placeholder={m.scan.filterFilesPlaceholder}
                      value={fileFilter}
                      onChange={(event) =>
                        setFileFilter(event.currentTarget.value)
                      }
                    />
                    {normalizedFilter ? (
                      <span className="muted small">
                        {format(m.scan.onPageCount, {
                          visible: visibleFiles.length,
                          total: props.files.items.length,
                        })}
                      </span>
                    ) : null}
                  </div>
                  {visibleFiles.length ? (
                    <ol className="relationship-list">
                      {visibleFiles.map((file) => (
                        <li key={file.path} className="relation-row">
                          <div className="relation-body">
                            <span className="relation-flow">{file.path}</span>
                            <code>
                              {file.git_mode === '100755'
                                ? m.scan.executablePrefix
                                : ''}
                              SHA-256 {file.content_hash.slice(0, 16)}… · blob{' '}
                              {file.git_blob_oid.slice(0, 12)}
                            </code>
                          </div>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="muted small">
                      {format(m.scan.noFilesMatchFilter, {
                        query: fileFilter.trim(),
                      })}
                    </p>
                  )}
                  <nav className="pager" aria-label="Scan input file pages">
                    <button
                      type="button"
                      disabled={props.filesOffset === 0 || props.filesLoading}
                      onClick={() =>
                        props.onFilesPage(Math.max(0, props.filesOffset - 50))
                      }
                    >
                      {m.common.previous}
                    </button>
                    <span>
                      {format(m.explorer.pageRange, {
                        start: props.filesOffset + 1,
                        end: Math.min(
                          props.filesOffset + props.files.items.length,
                          props.files.total,
                        ),
                        total: props.files.total,
                      })}
                    </span>
                    <button
                      type="button"
                      disabled={
                        props.files.nextOffset === null || props.filesLoading
                      }
                      onClick={() =>
                        props.onFilesPage(
                          props.files!.nextOffset ?? props.filesOffset,
                        )
                      }
                    >
                      {m.common.next}
                    </button>
                  </nav>
                </>
              ) : !props.filesLoading && !props.filesError ? (
                <p className="empty-state">
                  {!scan
                    ? props.scanLoading
                      ? m.scan.loadingScan
                      : props.scanError
                        ? m.scan.metadataLoadFailedFiles
                        : m.scan.noScanSelected
                    : isActiveState
                      ? m.scan.noFilesActive
                      : m.scan.noFilesDone}
                </p>
              ) : null}
            </section>
          )}
        </div>
      </div>
    </main>
  );
}

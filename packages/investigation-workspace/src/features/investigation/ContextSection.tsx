import Link from 'next/link';
import { formatProjectStatus, useI18n } from '../shared/i18n/index.tsx';
import type {
  ProjectContexts,
  RepositoryItem,
  WorkspaceMetadata,
} from './types.ts';

type Props = {
  repositories: RepositoryItem[];
  selectedRepositoryId: string;
  onRepositoryChange: (id: string) => void;
  workspace: WorkspaceMetadata | null;
  projects: ProjectContexts | null;
  selectedProjectId: string;
  onProjectChange: (id: string) => void;
};

export function ContextSection(props: Props) {
  const { m, format } = useI18n();
  const unavailableProjects =
    props.projects?.items.filter(
      (item) => item.status !== 'ready' || item.snapshotId === null,
    ) ?? [];
  return (
    <>
      <label className="field-label" htmlFor="repository-select">
        {m.explorer.repositoryAndScan}
      </label>
      <select
        id="repository-select"
        value={props.selectedRepositoryId}
        onChange={(event) =>
          props.onRepositoryChange(event.currentTarget.value)
        }
      >
        <option value="">{m.explorer.chooseRepository}</option>
        {props.repositories.map((repository) => (
          <option key={repository.id} value={repository.id}>
            {repository.label}
            {repository.activeScanId ? '' : m.explorer.noScanSuffix}
          </option>
        ))}
      </select>
      {props.workspace ? (
        <div className="context-summary">
          <div className="context-row">
            <span className="context-key">{m.explorer.revision}</span>
            <span className="context-val">{props.workspace.revision}</span>
          </div>
          <div className="context-row">
            <span className="context-key">{m.explorer.scan}</span>
            <code
              className="context-val context-truncate"
              title={props.workspace.scanId}
            >
              {props.workspace.scanId}
            </code>
          </div>
          <code
            className="context-commit context-truncate"
            title={props.workspace.commitId}
          >
            {props.workspace.commitId}
          </code>
        </div>
      ) : (
        <p className="muted small context-hint">
          {m.explorer.selectRepoHintPrefix}
          <Link className="inline-link" href="/repositories">
            {m.nav.repositories}
          </Link>
          .
        </p>
      )}

      <label className="field-label" htmlFor="project-select">
        {m.explorer.projectContext}
      </label>
      <select
        id="project-select"
        value={props.selectedProjectId}
        onChange={(event) => props.onProjectChange(event.currentTarget.value)}
        disabled={!props.projects}
      >
        <option value="">{m.explorer.chooseProject}</option>
        {props.projects?.items.map((item) => (
          <option
            key={item.id}
            value={item.id}
            disabled={item.status !== 'ready' || item.snapshotId === null}
          >
            {item.label} — {formatProjectStatus(m, item.status)}
            {item.diagnosticCount > 0
              ? format(m.explorer.diagnosticsCount, {
                  count: item.diagnosticCount,
                })
              : ''}
          </option>
        ))}
      </select>
      {unavailableProjects.length ? (
        <details className="diagnostics">
          <summary>
            {format(m.explorer.unavailableContexts, {
              count: unavailableProjects.length,
            })}
          </summary>
          <ul>
            {unavailableProjects.map((item) => (
              <li key={item.id}>
                <strong>{item.label}</strong> —{' '}
                {formatProjectStatus(m, item.status)}
                {item.snapshotId ? (
                  <code>
                    {format(m.scan.snapshotPrefix, { id: item.snapshotId })}
                  </code>
                ) : null}
                {item.diagnostics.map((diagnostic, index) => (
                  <span key={`${diagnostic.code}-${index}`}>
                    <code>{diagnostic.code}</code> {diagnostic.message}
                    {diagnostic.path ? <code>{diagnostic.path}</code> : null}
                  </span>
                ))}
                {!item.diagnostics.length ? (
                  <span>{m.explorer.noDetailedDiagnostic}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {props.projects?.source ? (
        <ul
          className="coverage-checks"
          aria-label={m.explorer.repoCompleteness}
        >
          {(
            [
              [
                m.explorer.gitInventory,
                props.projects.source.inventoryComplete,
              ],
              [
                m.explorer.sourceCoverage,
                props.projects.source.sourceCoverageComplete,
              ],
              [
                m.explorer.projectAnalysis,
                props.projects.source.analysisComplete,
              ],
              [
                m.explorer.compilerContexts,
                props.projects.source.contextComplete,
              ],
            ] as const
          ).map(([label, complete]) => (
            <li
              key={label}
              className={complete ? 'check-complete' : 'check-incomplete'}
            >
              <span className="check-label">{label}</span>{' '}
              <span className="check-state">
                {complete ? m.explorer.complete : m.explorer.incomplete}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {props.projects?.source?.diagnostics.length ? (
        <details className="diagnostics">
          <summary>
            {format(m.explorer.repoDiagnostics, {
              count: props.projects.source.diagnostics.length,
            })}
          </summary>
          <ul>
            {props.projects.source.diagnostics.map((item, index) => (
              <li key={`${item.code}-${index}`}>
                <strong>{item.code}</strong> {item.message}
                {item.path ? <code>{item.path}</code> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

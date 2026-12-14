'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { RepositoryItem } from '../investigation/types.ts';
import type { HealthStatus, ScanRecord } from '../shared/admin-api.ts';
import {
  formatActivationResult,
  formatDateTime,
  useI18n,
} from '../shared/i18n/index.tsx';
import { ScanStateBadge } from '../shared/StatusChrome.tsx';

type Props = {
  selectedRepo: RepositoryItem | undefined;
  loadingRepositories?: boolean;
  health: HealthStatus | null;
  scans: ScanRecord[];
  scansLoading: boolean;
  scansError: string | null;
  scanPending?: boolean;
  scanSubmitError?: string | null;
  scanNotice?: string | null;
  pullPending?: boolean;
  pullNotice?: string | null;
  pullError?: string | null;
  onPullRepository?: (repoId: string) => void;
  onQueueScan?: (
    repoId: string,
    revision: string,
    pathPrefixes?: readonly string[],
  ) => void;
  onReloadScans: (repoId: string) => void;
};

export function RepositoryScansPanel(props: Props) {
  const { locale, m, format } = useI18n();
  const { selectedRepo } = props;
  const [revisionInput, setRevisionInput] = useState('HEAD');
  const [scopeInput, setScopeInput] = useState('');
  return (
    <main className="region main-region" aria-labelledby="repo-detail-heading">
      <div className="main-heading pane-header">
        <div className="main-heading-meta">
          <h2 id="repo-detail-heading">
            {selectedRepo
              ? selectedRepo.label
              : m.repositories.selectRepoHeading}
          </h2>
          {selectedRepo ? (
            <p className="selected-symbol">
              <span>
                {format(m.repositories.generation, {
                  generation: selectedRepo.generation,
                })}
              </span>
              <code title={selectedRepo.id}>{selectedRepo.id.slice(0, 8)}</code>
            </p>
          ) : (
            <p className="muted">{m.repositories.selectRepoPrompt}</p>
          )}
        </div>
        {selectedRepo ? (
          <div className="row-actions">
            {props.onPullRepository ? (
              <button
                className="btn-subtle"
                type="button"
                disabled={props.pullPending}
                onClick={() => props.onPullRepository?.(selectedRepo.id)}
              >
                {props.pullPending
                  ? m.repositories.pulling
                  : m.repositories.pullBtn}
              </button>
            ) : null}
            {selectedRepo.activeScanId ? (
              <>
                <Link
                  className="btn-link btn-subtle"
                  href={`/scans/${selectedRepo.activeScanId}`}
                >
                  {m.repositories.viewActiveScan}
                </Link>
                <Link
                  className="btn-link btn-primary"
                  href={`/?scanId=${selectedRepo.activeScanId}`}
                >
                  {m.repositories.openInInvestigate}
                </Link>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="pane-body">
        <div className="main-content">
          {selectedRepo ? (
            <>
              {props.pullNotice ? (
                <p className="notice" role="status">
                  {props.pullNotice}
                </p>
              ) : null}
              {props.pullError ? (
                <p className="notice error" role="alert">
                  {props.pullError}
                </p>
              ) : null}
              {props.health && props.health.worker !== 'ready' ? (
                <p className="notice warning" role="status">
                  {m.repositories.workerDegradedNotice}
                </p>
              ) : null}

              {props.onQueueScan ? (
                <section
                  className="admin-panel"
                  aria-labelledby="queue-scan-heading"
                >
                  <h3 id="queue-scan-heading">
                    {m.repositories.runScanHeading}
                  </h3>
                  <form
                    className="scan-submit-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const rev = revisionInput.trim() || 'HEAD';
                      const prefixes = scopeInput
                        .split(',')
                        .map((item) => item.trim())
                        .filter(Boolean);
                      props.onQueueScan?.(
                        selectedRepo.id,
                        rev,
                        prefixes.length > 0 ? prefixes : undefined,
                      );
                    }}
                  >
                    <div className="inline-scan-form">
                      <label
                        className="field-label"
                        htmlFor="scan-revision-input"
                      >
                        {m.repositories.revision}
                      </label>
                      <input
                        id="scan-revision-input"
                        type="text"
                        maxLength={1024}
                        value={revisionInput}
                        onChange={(event) =>
                          setRevisionInput(event.target.value)
                        }
                        placeholder={m.repositories.revisionPlaceholder}
                        disabled={props.scanPending}
                      />
                      <button
                        className="btn-primary"
                        type="submit"
                        disabled={props.scanPending}
                      >
                        {props.scanPending
                          ? m.repositories.queuing
                          : m.repositories.runScanBtn}
                      </button>
                    </div>
                    <div className="scan-scope-field">
                      <label className="field-label" htmlFor="scan-scope-input">
                        {m.repositories.scopePrefixesLabel}
                      </label>
                      <input
                        id="scan-scope-input"
                        type="text"
                        maxLength={2048}
                        value={scopeInput}
                        onChange={(event) => setScopeInput(event.target.value)}
                        placeholder={m.repositories.scopePrefixesPlaceholder}
                        disabled={props.scanPending}
                      />
                    </div>
                  </form>
                  {props.scanNotice ? (
                    <p className="notice" role="status">
                      {props.scanNotice}
                    </p>
                  ) : null}
                  {props.scanSubmitError ? (
                    <p className="notice error" role="alert">
                      {props.scanSubmitError}
                    </p>
                  ) : null}
                </section>
              ) : null}

              <section
                className="admin-panel"
                aria-labelledby="scan-history-heading"
              >
                <div className="section-heading-row">
                  <h3 id="scan-history-heading">
                    {m.repositories.recentScans}
                  </h3>
                  <button
                    className="btn-ghost"
                    type="button"
                    disabled={props.scansLoading}
                    onClick={() => props.onReloadScans(selectedRepo.id)}
                  >
                    {props.scansLoading
                      ? m.common.loading
                      : m.repositories.reloadScans}
                  </button>
                </div>
                {props.scansError ? (
                  <div className="notice error" role="alert">
                    <span>{props.scansError}</span>
                    <button
                      type="button"
                      onClick={() => props.onReloadScans(selectedRepo.id)}
                    >
                      {m.common.retry}
                    </button>
                  </div>
                ) : null}
                {props.scans.length ? (
                  <ol className="relationship-list">
                    {props.scans.map((scan) => (
                      <li
                        key={scan.id}
                        className={`relation-row scan-row-${scan.state}`}
                      >
                        <div className="relation-body">
                          <div className="relation-head">
                            <ScanStateBadge state={scan.state} />
                            {scan.activation_result ? (
                              <span
                                className="relation-resolution"
                                title={scan.activation_result}
                              >
                                {formatActivationResult(
                                  m,
                                  scan.activation_result,
                                )}
                              </span>
                            ) : null}
                            <code className="relation-location">
                              {format(m.scan.scanRowGenAttempt, {
                                generation: scan.generation,
                                attempt: scan.attempt,
                              })}
                            </code>
                            <span className="muted small">
                              {formatDateTime(scan.created_at, locale, false)}
                            </span>
                          </div>
                          <span className="relation-flow">
                            {scan.revision_selector}
                            {scan.git_commit_oid
                              ? ` · ${scan.git_commit_oid.slice(0, 12)}`
                              : ''}
                            {scan.path_prefixes && scan.path_prefixes.length > 0
                              ? ` · ${scan.path_prefixes.join(', ')}`
                              : ''}
                          </span>
                          {scan.error_message ? (
                            <span className="small notice-inline-error">
                              {scan.error_code}: {scan.error_message}
                            </span>
                          ) : null}
                        </div>
                        <div className="row-actions">
                          <Link
                            className="btn-link btn-ghost"
                            href={`/scans/${scan.id}`}
                          >
                            {m.nav.scan}
                          </Link>
                          {scan.state === 'succeeded' ? (
                            <Link
                              className="btn-link btn-primary"
                              href={`/?scanId=${scan.id}`}
                            >
                              {m.nav.investigate}
                            </Link>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : !props.scansLoading && !props.scansError ? (
                  <p className="empty-state">{m.repositories.noScans}</p>
                ) : null}
              </section>
            </>
          ) : props.loadingRepositories ? (
            <p className="empty-state" role="status">
              {m.repositories.loadingRepos}
            </p>
          ) : (
            <div className="empty-workbench">
              <p className="empty-state-lead">
                {m.repositories.selectRepoHeading}
              </p>
              <p className="empty-state-body">
                {m.repositories.selectRepoPrompt}
              </p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

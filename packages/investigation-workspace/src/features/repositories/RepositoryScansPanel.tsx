'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { RepositoryItem } from '../investigation/types.ts';
import type { HealthStatus, ScanRecord } from '../shared/admin-api.ts';
import { useI18n } from '../shared/i18n/index.tsx';
import { ScanStateBadge } from '../shared/StatusChrome.tsx';

function formatTimestamp(iso: string, locale: 'en' | 'vi'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(locale === 'vi' ? { hour12: false } : {}),
  }).format(date);
}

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
  onQueueScan?: (repoId: string, revision: string) => void;
  onReloadScans: (repoId: string) => void;
};

export function RepositoryScansPanel(props: Props) {
  const { locale, m, format } = useI18n();
  const { selectedRepo } = props;
  const [revisionInput, setRevisionInput] = useState('HEAD');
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
        {selectedRepo?.activeScanId ? (
          <div className="row-actions">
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
          </div>
        ) : null}
      </div>

      <div className="pane-body">
        <div className="main-content">
          {selectedRepo ? (
            <>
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
                    className="inline-scan-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const rev = revisionInput.trim() || 'HEAD';
                      props.onQueueScan?.(selectedRepo.id, rev);
                    }}
                  >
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
                      onChange={(event) => setRevisionInput(event.target.value)}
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
                              <span className="relation-resolution">
                                {scan.activation_result}
                              </span>
                            ) : null}
                            <code className="relation-location">
                              Gen {scan.generation} · attempt {scan.attempt}
                            </code>
                            <span className="muted small">
                              {formatTimestamp(scan.created_at, locale)}
                            </span>
                          </div>
                          <span className="relation-flow">
                            {scan.revision_selector}
                            {scan.git_commit_oid
                              ? ` · ${scan.git_commit_oid.slice(0, 12)}`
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

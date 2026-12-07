'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../investigation/api.ts';
import { errorMessage } from '../investigation/scoped-api.ts';
import {
  cancelAdminScan,
  readRepositoryDetail,
  readScanDetail,
  readScanFiles,
  readScanProjects,
  type ScanFilesPage,
  type ScanProjectRecord,
  type ScanRecord,
} from '../shared/admin-api.ts';
import { AppHeader, AppStatusBar } from '../shared/AppChrome.tsx';
import { useI18n } from '../shared/i18n/index.tsx';
import { ScanStateBadge, useStandaloneTheme } from '../shared/StatusChrome.tsx';
import { ScanArtifactsPanel } from './ScanArtifactsPanel.tsx';

const BASE_POLL_DELAY_MS = 1500;
const MAX_POLL_DELAY_MS = 10_000;
const MAX_CONSECUTIVE_POLL_FAILURES = 8;
type FetchScanOutcome =
  { kind: 'ok'; scan: ScanRecord } | { kind: 'error' } | { kind: 'stale' };
function formatDateTime(iso: string, locale: 'en' | 'vi'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(locale === 'vi' ? { hour12: false } : {}),
  }).format(date);
}
function isScanActive(record: ScanRecord | null): boolean {
  return record?.state === 'queued' || record?.state === 'running';
}

export function ScanDetailScreen({ scanId }: { scanId: string }) {
  const { locale, m } = useI18n();
  const { theme, setTheme } = useStandaloneTheme();
  const [scan, setScan] = useState<ScanRecord | null>(null);
  const [repoLabel, setRepoLabel] = useState<string | null>(null);
  const [scanLoading, setScanLoading] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [pollPaused, setPollPaused] = useState(false);
  const [pollEpoch, setPollEpoch] = useState(0);

  const [activeTab, setActiveTab] = useState<'projects' | 'files'>('projects');
  const [projects, setProjects] = useState<ScanProjectRecord[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);

  const [files, setFiles] = useState<ScanFilesPage | null>(null);
  const [filesOffset, setFilesOffset] = useState(0);
  const [filesRetryOffset, setFilesRetryOffset] = useState(0);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  const scanGen = useRef(0);
  const cancelGen = useRef(0);
  const artifactsGen = useRef(0);
  const filesGen = useRef(0);
  const scanInFlight = useRef(false);

  async function fetchScan(silent = false): Promise<FetchScanOutcome> {
    if (silent && scanInFlight.current) return { kind: 'stale' };
    const gen = ++scanGen.current;
    scanInFlight.current = true;
    if (!silent) {
      setScanLoading(true);
      setScanError(null);
      setPollPaused(false);
    }
    try {
      const { scan: next } = await readScanDetail(scanId);
      if (gen !== scanGen.current) return { kind: 'stale' };
      setScan(next);
      setScanError(null);
      setPollPaused(false);
      return { kind: 'ok', scan: next };
    } catch (error) {
      if (gen === scanGen.current) setScanError(errorMessage(error));
      return gen === scanGen.current ? { kind: 'error' } : { kind: 'stale' };
    } finally {
      if (gen === scanGen.current) {
        scanInFlight.current = false;
        if (!silent) setScanLoading(false);
      }
    }
  }

  async function fetchProjects() {
    const gen = ++artifactsGen.current;
    setProjectsLoading(true);
    setProjectsError(null);
    try {
      const { items } = await readScanProjects(scanId);
      if (gen === artifactsGen.current) setProjects(items);
    } catch (error) {
      if (gen === artifactsGen.current) setProjectsError(errorMessage(error));
    } finally {
      if (gen === artifactsGen.current) setProjectsLoading(false);
    }
  }

  async function fetchFiles(offset: number) {
    const gen = ++filesGen.current;
    setFilesLoading(true);
    setFilesError(null);
    try {
      const page = await readScanFiles(scanId, offset);
      if (gen === filesGen.current) {
        setFiles(page);
        setFilesOffset(offset);
      }
    } catch (error) {
      if (gen === filesGen.current) {
        setFilesRetryOffset(offset);
        setFilesError(errorMessage(error));
      }
    } finally {
      if (gen === filesGen.current) setFilesLoading(false);
    }
  }

  function handleManualRefresh() {
    setPollPaused(false);
    setPollEpoch((value) => value + 1);
    void fetchScan(false);
  }

  async function handleCancelScan() {
    const gen = ++cancelGen.current;
    setCancelPending(true);
    setCancelError(null);
    try {
      await cancelAdminScan(scanId);
      if (gen !== cancelGen.current) return;
      await fetchScan(false);
    } catch (error) {
      if (gen !== cancelGen.current) return;
      setCancelError(errorMessage(error));
      if (error instanceof ApiFailure && error.status === 409) {
        void fetchScan(false);
      }
    } finally {
      if (gen === cancelGen.current) setCancelPending(false);
    }
  }

  useEffect(() => {
    ++cancelGen.current;
    setScan(null);
    setScanError(null);
    setCancelPending(false);
    setCancelError(null);
    setProjects([]);
    setProjectsLoading(false);
    setProjectsError(null);
    setFiles(null);
    setFilesLoading(false);
    setFilesError(null);
    setFilesOffset(0);
    setPollPaused(false);
    void fetchScan(false);
    return () => {
      ++scanGen.current;
      ++cancelGen.current;
      ++artifactsGen.current;
      ++filesGen.current;
      scanInFlight.current = false;
    };
  }, [scanId]);

  const isActiveState = isScanActive(scan);

  useEffect(() => {
    if (!isActiveState) return;
    let cancelled = false;
    let delayMs = BASE_POLL_DELAY_MS;
    let consecutiveFailures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (cancelled || document.visibilityState === 'hidden') return;
      timer = setTimeout(() => {
        timer = undefined;
        void runPoll();
      }, delayMs);
    };

    const runPoll = async () => {
      if (cancelled) return;
      const outcome = await fetchScan(true);
      if (cancelled) return;
      if (outcome.kind === 'ok') {
        const hadFailures = consecutiveFailures > 0;
        consecutiveFailures = 0;
        if (isScanActive(outcome.scan)) {
          delayMs = hadFailures
            ? BASE_POLL_DELAY_MS
            : Math.min(3000, delayMs + 500);
          scheduleNext();
        }
        return;
      }
      if (outcome.kind === 'error') {
        consecutiveFailures += 1;
        if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
          setPollPaused(true);
          return;
        }
        delayMs = Math.min(
          MAX_POLL_DELAY_MS,
          Math.round(BASE_POLL_DELAY_MS * 1.6 ** consecutiveFailures),
        );
        scheduleNext();
        return;
      }
      // Stale/skipped because a manual refresh is in flight: re-arm without backoff penalty.
      scheduleNext();
    };

    const onVisibility = () => {
      clearTimer();
      if (document.visibilityState === 'visible' && !cancelled) {
        delayMs = BASE_POLL_DELAY_MS;
        consecutiveFailures = 0;
        setPollPaused(false);
        void runPoll();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isActiveState, scanId, pollEpoch]);

  useEffect(() => {
    if (!scan) {
      setRepoLabel(null);
      return;
    }
    let cancelled = false;
    void readRepositoryDetail(scan.repository_id)
      .then(({ repository }) => {
        if (!cancelled) setRepoLabel(repository.label);
      })
      .catch(() => {
        if (!cancelled) setRepoLabel(null);
      });
    return () => {
      cancelled = true;
    };
  }, [scan?.repository_id]);

  useEffect(() => {
    if (!scan) return;
    if (
      scan.state === 'succeeded' ||
      scan.state === 'failed' ||
      scan.state === 'cancelled'
    ) {
      void fetchProjects();
      void fetchFiles(0);
    }
  }, [scan?.id, scan?.state]);

  return (
    <div className="page-shell admin-shell">
      <AppHeader
        screen="scan"
        title={m.scan.screenTitle}
        activeScanId={scanId}
        context={
          scan ? (
            <>
              {repoLabel ? (
                <>
                  <strong>{repoLabel}</strong>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <code>{scan.revision_selector}</code>
              {scan.git_commit_oid ? (
                <>
                  <span aria-hidden="true">·</span>
                  <code>{scan.git_commit_oid.slice(0, 10)}</code>
                </>
              ) : null}
            </>
          ) : (
            <code>{scanId.slice(0, 8)}</code>
          )
        }
        actions={
          <>
            <button
              className="btn-subtle"
              type="button"
              disabled={scanLoading}
              onClick={handleManualRefresh}
            >
              {m.scan.refresh}
            </button>
            {isActiveState ? (
              <button
                className="btn-subtle"
                type="button"
                disabled={cancelPending}
                onClick={() => void handleCancelScan()}
              >
                {cancelPending ? m.scan.cancelling : m.scan.cancelScan}
              </button>
            ) : null}
            {scan?.state === 'succeeded' ? (
              <Link
                className="btn-link btn-primary"
                href={`/?scanId=${scan.id}`}
              >
                {m.scan.openInInvestigate}
              </Link>
            ) : null}
          </>
        }
      />

      <div className="admin-grid">
        <aside
          className="region explorer"
          aria-labelledby="scan-lifecycle-heading"
        >
          <div className="region-title pane-header">
            <h2 id="scan-lifecycle-heading">{m.scan.overviewHeading}</h2>
          </div>
          <div className="pane-body">
            {scanLoading && !scan ? (
              <p role="status">{m.scan.loadingScan}</p>
            ) : null}
            {scanError ? (
              <div className="notice error" role="alert">
                <span>{scanError}</span>
                <button type="button" onClick={handleManualRefresh}>
                  {m.common.retry}
                </button>
              </div>
            ) : null}
            {cancelError ? (
              <p className="notice error" role="alert">
                {cancelError}
              </p>
            ) : null}
            {scan ? (
              <>
                <div className="scan-status-banner">
                  <ScanStateBadge state={scan.state} />
                  {scan.activation_result ? (
                    <span className="muted small">
                      Activation: <strong>{scan.activation_result}</strong>
                    </span>
                  ) : null}
                </div>
                {scan.activation_result === 'stale' ? (
                  <p className="notice warning" role="status">
                    This scan succeeded but is stale — a newer generation is
                    active on this repository.
                  </p>
                ) : null}
                {isActiveState ? (
                  <div className="scan-actions">
                    <span className="muted small" role="status">
                      {pollPaused
                        ? 'Automatic polling paused after repeated errors. Select Refresh to resume.'
                        : 'Polling status automatically while active…'}
                    </span>
                  </div>
                ) : null}
                {scan.error_code || scan.error_message ? (
                  <div className="notice error" role="alert">
                    <span>
                      <strong>{scan.error_code ?? 'SCAN_FAILED'}:</strong>{' '}
                      {scan.error_message ?? 'Scan did not complete.'}
                    </span>
                  </div>
                ) : null}
                <dl className="evidence-meta">
                  {repoLabel ? (
                    <div>
                      <dt>Repository</dt>
                      <dd>
                        <strong>{repoLabel}</strong>
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>Scan ID</dt>
                    <dd>
                      <code>{scan.id}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Repo ID</dt>
                    <dd>
                      <code>{scan.repository_id}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Revision</dt>
                    <dd>
                      <code>{scan.revision_selector}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Commit</dt>
                    <dd>
                      <code>{scan.git_commit_oid ?? 'not pinned yet'}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Tree</dt>
                    <dd>
                      <code>{scan.git_tree_oid ?? '—'}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Generation</dt>
                    <dd>
                      {scan.generation} (attempt {scan.attempt})
                    </dd>
                  </div>
                  <div>
                    <dt>Created</dt>
                    <dd>{formatDateTime(scan.created_at, locale)}</dd>
                  </div>
                  <div>
                    <dt>Updated</dt>
                    <dd>{formatDateTime(scan.updated_at, locale)}</dd>
                  </div>
                </dl>
              </>
            ) : null}
          </div>
        </aside>

        <ScanArtifactsPanel
          scan={scan}
          scanLoading={scanLoading}
          scanError={scanError}
          isActiveState={isActiveState}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          projects={projects}
          projectsLoading={projectsLoading}
          projectsError={projectsError}
          onRetryProjects={() => void fetchProjects()}
          files={files}
          filesOffset={filesOffset}
          filesLoading={filesLoading}
          filesError={filesError}
          onRetryFiles={() => void fetchFiles(filesRetryOffset)}
          onFilesPage={(offset) => void fetchFiles(offset)}
        />
      </div>

      <AppStatusBar
        summary={
          isActiveState
            ? pollPaused
              ? m.scan.statusPaused
              : m.scan.statusPolling
            : m.scan.statusComplete
        }
        theme={theme}
        onThemeChange={setTheme}
      />
    </div>
  );
}

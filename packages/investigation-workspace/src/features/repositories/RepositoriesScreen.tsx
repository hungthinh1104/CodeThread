'use client';

import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../investigation/scoped-api.ts';
import type { RepositoryItem } from '../investigation/types.ts';
import {
  cloneAdminRepository,
  listAdminRepositories,
  pullAdminRepository,
  queueRepositoryScan,
  readHealth,
  readRepositoryScans,
  registerAdminRepository,
  type HealthStatus,
  type ScanRecord,
} from '../shared/admin-api.ts';
import { AppHeader, AppStatusBar } from '../shared/AppChrome.tsx';
import { formatScanState, useI18n } from '../shared/i18n/index.tsx';
import { HealthSummary, useStandaloneTheme } from '../shared/StatusChrome.tsx';
import { RepositoryScansPanel } from './RepositoryScansPanel.tsx';

export function RepositoriesScreen() {
  const { m, format } = useI18n();
  const { theme, setTheme } = useStandaloneTheme();
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [repositories, setRepositories] = useState<RepositoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null);
  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [scansLoading, setScansLoading] = useState(false);
  const [scansError, setScansError] = useState<string | null>(null);

  const [intakeMode, setIntakeMode] = useState<'local' | 'clone'>('local');
  const [locatorInput, setLocatorInput] = useState('');
  const [remoteUrlInput, setRemoteUrlInput] = useState('');
  const [cloneNameInput, setCloneNameInput] = useState('');
  const [registerPending, setRegisterPending] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registerNotice, setRegisterNotice] = useState<string | null>(null);
  const [scanPendingRepoId, setScanPendingRepoId] = useState<string | null>(
    null,
  );
  const [scanSubmitError, setScanSubmitError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [pullPendingRepoId, setPullPendingRepoId] = useState<string | null>(
    null,
  );
  const [pullNotice, setPullNotice] = useState<string | null>(null);
  const [pullError, setPullError] = useState<string | null>(null);

  const listGeneration = useRef(0);
  const scanListGeneration = useRef(0);
  const selectedRepoIdRef = useRef(selectedRepoId);
  selectedRepoIdRef.current = selectedRepoId;

  async function refreshAll(preferredRepoId?: string) {
    const generation = ++listGeneration.current;
    setLoading(true);
    setLoadError(null);
    setHealthError(null);
    const [healthResult, repoResult] = await Promise.allSettled([
      readHealth(),
      listAdminRepositories(),
    ]);
    if (generation !== listGeneration.current) return;
    if (healthResult.status === 'fulfilled') setHealth(healthResult.value);
    else setHealthError(errorMessage(healthResult.reason));
    if (repoResult.status === 'fulfilled') {
      setRepositories(repoResult.value.items);
      const currentSelected = preferredRepoId ?? selectedRepoIdRef.current;
      if (
        !currentSelected &&
        repoResult.value.items.length > 0 &&
        repoResult.value.items[0]
      ) {
        setSelectedRepoId(repoResult.value.items[0].id);
      } else if (preferredRepoId) {
        setSelectedRepoId(preferredRepoId);
      }
    } else {
      setLoadError(errorMessage(repoResult.reason));
    }
    setLoading(false);
  }

  async function loadScans(repoId: string) {
    const generation = ++scanListGeneration.current;
    setScansLoading(true);
    setScansError(null);
    try {
      const result = await readRepositoryScans(repoId);
      if (
        generation !== scanListGeneration.current ||
        selectedRepoIdRef.current !== repoId
      )
        return;
      setScans(result.items);
    } catch (error) {
      if (
        generation === scanListGeneration.current &&
        selectedRepoIdRef.current === repoId
      )
        setScansError(errorMessage(error));
    } finally {
      if (generation === scanListGeneration.current) setScansLoading(false);
    }
  }

  useEffect(() => {
    void refreshAll();
    return () => {
      ++listGeneration.current;
      ++scanListGeneration.current;
    };
  }, []);

  useEffect(() => {
    ++scanListGeneration.current;
    setScans([]);
    setScansError(null);
    setScanNotice(null);
    setScanSubmitError(null);
    setPullNotice(null);
    setPullError(null);
    if (!selectedRepoId) {
      setScansLoading(false);
      return;
    }
    void loadScans(selectedRepoId);
  }, [selectedRepoId]);

  const selectedRepo = repositories.find((item) => item.id === selectedRepoId);

  async function handleRegisterRepository(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = locatorInput.trim();
    if (!trimmed) return;
    setRegisterPending(true);
    setRegisterError(null);
    setRegisterNotice(null);
    try {
      const { repository } = await registerAdminRepository(trimmed);
      setLocatorInput('');
      await refreshAll(repository.id);
    } catch (error) {
      setRegisterError(errorMessage(error));
    } finally {
      setRegisterPending(false);
    }
  }

  async function handleCloneRepository(event: React.FormEvent) {
    event.preventDefault();
    const url = remoteUrlInput.trim();
    if (!url) return;
    setRegisterPending(true);
    setRegisterError(null);
    setRegisterNotice(null);
    try {
      const { repository, commitId } = await cloneAdminRepository(
        url,
        cloneNameInput.trim() || undefined,
      );
      setRemoteUrlInput('');
      setCloneNameInput('');
      setRegisterNotice(
        format(m.repositories.clonedNotice, { commit: commitId.slice(0, 10) }),
      );
      await refreshAll(repository.id);
    } catch (error) {
      setRegisterError(errorMessage(error));
    } finally {
      setRegisterPending(false);
    }
  }

  async function handlePullRepository(repoId: string) {
    setPullPendingRepoId(repoId);
    setPullNotice(null);
    setPullError(null);
    try {
      const { pull } = await pullAdminRepository(repoId);
      if (selectedRepoIdRef.current !== repoId) return;
      const shortCommit = pull.remoteHead.slice(0, 10);
      setPullNotice(
        !pull.updated
          ? format(m.repositories.pullUpToDate, { commit: shortCommit })
          : pull.fastForwarded
            ? format(m.repositories.pullUpdated, { commit: shortCommit })
            : format(m.repositories.pullFetched, { commit: shortCommit }),
      );
    } catch (error) {
      if (selectedRepoIdRef.current === repoId) {
        setPullError(errorMessage(error));
      }
    } finally {
      setPullPendingRepoId((current) => (current === repoId ? null : current));
    }
  }

  async function handleQueueScan(
    repoId: string,
    revision: string,
    pathPrefixes?: readonly string[],
  ) {
    setScanPendingRepoId(repoId);
    setScanSubmitError(null);
    setScanNotice(null);
    try {
      const { scan } = await queueRepositoryScan(
        repoId,
        revision,
        pathPrefixes,
      );
      if (selectedRepoIdRef.current === repoId) {
        setScanNotice(
          format(m.scan.queuedNotice, {
            id: scan.id.slice(0, 8),
            state: formatScanState(m, scan.state),
          }),
        );
        await Promise.all([loadScans(repoId), refreshAll()]);
      } else {
        await refreshAll();
      }
    } catch (error) {
      if (selectedRepoIdRef.current === repoId) {
        setScanSubmitError(errorMessage(error));
      }
    } finally {
      setScanPendingRepoId((current) => (current === repoId ? null : current));
    }
  }

  return (
    <div className="page-shell admin-shell">
      <AppHeader
        screen="repositories"
        title={m.repositories.screenTitle}
        activeScanId={selectedRepo?.activeScanId ?? null}
        explicitScanIdOnly={Boolean(selectedRepo)}
        context={
          selectedRepo ? (
            <span className="header-context-repo">{selectedRepo.label}</span>
          ) : null
        }
        actions={
          <button
            className="btn-subtle"
            type="button"
            disabled={loading}
            onClick={() => void refreshAll()}
          >
            {loading ? m.repositories.refreshing : m.repositories.refresh}
          </button>
        }
      />

      <div className="admin-grid">
        <aside className="region explorer" aria-labelledby="intake-heading">
          <div className="region-title pane-header">
            <h2 id="intake-heading">{m.repositories.heading}</h2>
          </div>
          <div className="pane-body">
            <h3>{m.status.backendReadiness}</h3>
            <HealthSummary health={health} error={healthError} />

            <section
              className="explorer-section"
              aria-labelledby="register-repo-heading"
            >
              <h3 id="register-repo-heading">
                {m.repositories.registerHeading}
              </h3>
              <div
                className="segmented-control repo-intake-tabs"
                role="group"
                aria-label={m.repositories.registerHeading}
              >
                <button
                  type="button"
                  className={`segment-btn${intakeMode === 'local' ? ' is-active' : ''}`}
                  aria-pressed={intakeMode === 'local'}
                  onClick={() => {
                    setIntakeMode('local');
                    setRegisterError(null);
                  }}
                >
                  {m.repositories.tabLocal}
                </button>
                <button
                  type="button"
                  className={`segment-btn${intakeMode === 'clone' ? ' is-active' : ''}`}
                  aria-pressed={intakeMode === 'clone'}
                  onClick={() => {
                    setIntakeMode('clone');
                    setRegisterError(null);
                  }}
                >
                  {m.repositories.tabClone}
                </button>
              </div>
              {intakeMode === 'local' ? (
                <form
                  className="stack-form"
                  onSubmit={(event) => void handleRegisterRepository(event)}
                >
                  <label className="field-label" htmlFor="repo-locator-input">
                    {m.repositories.locatorLabel}
                  </label>
                  <input
                    id="repo-locator-input"
                    type="text"
                    maxLength={4096}
                    placeholder={m.repositories.locatorPlaceholder}
                    value={locatorInput}
                    onChange={(event) => setLocatorInput(event.target.value)}
                    disabled={registerPending}
                  />
                  <button
                    className="btn-primary"
                    type="submit"
                    disabled={registerPending || !locatorInput.trim()}
                  >
                    {registerPending
                      ? m.repositories.registering
                      : m.repositories.registerBtn}
                  </button>
                </form>
              ) : (
                <form
                  className="stack-form"
                  onSubmit={(event) => void handleCloneRepository(event)}
                >
                  <label className="field-label" htmlFor="repo-remote-input">
                    {m.repositories.remoteUrlLabel}
                  </label>
                  <input
                    id="repo-remote-input"
                    type="url"
                    maxLength={2048}
                    placeholder={m.repositories.remoteUrlPlaceholder}
                    value={remoteUrlInput}
                    onChange={(event) => setRemoteUrlInput(event.target.value)}
                    disabled={registerPending}
                  />
                  <label className="field-label" htmlFor="repo-folder-input">
                    {m.repositories.folderNameLabel}
                  </label>
                  <input
                    id="repo-folder-input"
                    type="text"
                    maxLength={64}
                    placeholder={m.repositories.folderNamePlaceholder}
                    value={cloneNameInput}
                    onChange={(event) => setCloneNameInput(event.target.value)}
                    disabled={registerPending}
                  />
                  <button
                    className="btn-primary"
                    type="submit"
                    disabled={registerPending || !remoteUrlInput.trim()}
                  >
                    {registerPending
                      ? m.repositories.cloning
                      : m.repositories.cloneBtn}
                  </button>
                </form>
              )}
              {registerNotice ? (
                <p className="notice" role="status">
                  {registerNotice}
                </p>
              ) : null}
              {registerError ? (
                <p className="notice error" role="alert">
                  {registerError}
                </p>
              ) : null}
            </section>

            <section
              className="explorer-section"
              aria-labelledby="repo-list-heading"
            >
              <div className="section-heading-row">
                <h3 id="repo-list-heading">
                  {format(m.repositories.registeredList, {
                    count: repositories.length,
                  })}
                </h3>
              </div>
              {loadError ? (
                <div className="notice error" role="alert">
                  <span>{loadError}</span>
                  <button type="button" onClick={() => void refreshAll()}>
                    {m.common.retry}
                  </button>
                </div>
              ) : null}
              {repositories.length ? (
                <ul className="result-list">
                  {repositories.map((repo) => {
                    const isSelected = repo.id === selectedRepoId;
                    return (
                      <li key={repo.id}>
                        <button
                          className={`symbol-result${isSelected ? ' is-selected' : ''}`}
                          type="button"
                          aria-current={isSelected ? 'true' : undefined}
                          onClick={() => setSelectedRepoId(repo.id)}
                        >
                          <strong>{repo.label}</strong>
                          <span>
                            {format(
                              repo.activeScanId
                                ? m.scan.repoGenScanned
                                : m.scan.repoGenUnscanned,
                              { generation: repo.generation },
                            )}
                          </span>
                          <code>{repo.id}</code>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : !loading && !loadError ? (
                <p className="muted small">{m.repositories.noRepos}</p>
              ) : null}
            </section>
          </div>
        </aside>

        <RepositoryScansPanel
          key={selectedRepo?.id ?? 'none'}
          selectedRepo={selectedRepo}
          loadingRepositories={loading}
          health={health}
          scans={scans}
          scansLoading={scansLoading}
          scansError={scansError}
          scanPending={
            selectedRepo !== undefined && scanPendingRepoId === selectedRepo.id
          }
          scanSubmitError={scanSubmitError}
          scanNotice={scanNotice}
          pullPending={
            selectedRepo !== undefined && pullPendingRepoId === selectedRepo.id
          }
          pullNotice={pullNotice}
          pullError={pullError}
          onPullRepository={(repoId) => void handlePullRepository(repoId)}
          onQueueScan={(repoId, revision, pathPrefixes) =>
            void handleQueueScan(repoId, revision, pathPrefixes)
          }
          onReloadScans={(repoId) => void loadScans(repoId)}
        />
      </div>

      <AppStatusBar
        summary={m.repositories.statusBarSummary}
        theme={theme}
        onThemeChange={setTheme}
      />
    </div>
  );
}

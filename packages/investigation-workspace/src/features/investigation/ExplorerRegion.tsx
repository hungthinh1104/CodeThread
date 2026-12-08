import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  formatFileStatus,
  formatSymbolKind,
  useI18n,
} from '../shared/i18n/index.tsx';
import { ContextSection } from './ContextSection.tsx';
import { FileTree } from './FileTree.tsx';
import type {
  FilePage,
  ProjectContexts,
  RepositoryItem,
  SearchItem,
  SearchState,
  WorkspaceMetadata,
} from './types.ts';

export type ExplorerModel = {
  repositories: RepositoryItem[];
  selectedRepositoryId: string;
  selectedSymbolId: string | null;
  workspace: WorkspaceMetadata | null;
  projects: ProjectContexts | null;
  selectedProjectId: string;
  searchMode: 'project' | 'repository';
  searchQuery: string;
  searchEnabled: boolean;
  search: SearchState;
  searchLoading: boolean;
  searchError: string | null;
  files: FilePage | null;
  filesLoading: boolean;
  filesError: string | null;
  notice: string | null;
  error: string | null;
  errorRetryable: boolean;
  onRepositoryChange: (id: string) => void;
  onProjectChange: (id: string) => void;
  onSearchQueryChange: (value: string) => void;
  onSearchModeChange: (value: 'project' | 'repository') => void;
  onRetrySearch: () => void;
  onSearchPage: (offset: number) => void;
  onChooseSymbol: (item: SearchItem) => void;
  onRetryFiles: () => void;
  onFilesPage: (offset: number) => void;
  onChooseFile: (file: FilePage['items'][number]) => void;
  onRetryWorkspace: () => void;
};

type Props = {
  inert: boolean;
  compact: boolean;
  collapsed: boolean;
  width: number;
  onToggleCollapse: () => void;
  onResizePointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onResetWidth: () => void;
  model: ExplorerModel;
};

export function ExplorerRegion({
  inert,
  compact,
  collapsed,
  width,
  onToggleCollapse,
  onResizePointerDown,
  onResizeKeyDown,
  onResetWidth,
  model,
}: Props) {
  const { m, format } = useI18n();
  const [fileView, setFileView] = useState<'list' | 'folders'>('list');
  const { search } = model;
  return (
    <aside
      className={`region explorer${collapsed ? ' is-collapsed' : ''}`}
      aria-labelledby="explorer-heading"
      inert={inert}
    >
      <div className="region-title pane-header">
        <div className="pane-header-text">
          <h2 id="explorer-heading">{m.explorer.heading}</h2>
        </div>
        {!compact ? (
          <button
            id="explorer-collapse"
            className={`btn-ghost dock-collapse-btn${collapsed ? ' pane-rail-btn' : ''}`}
            type="button"
            aria-expanded={!collapsed}
            aria-label={
              collapsed ? m.explorer.expandTitle : m.explorer.collapseTitle
            }
            title={
              collapsed ? m.explorer.expandTitle : m.explorer.collapseTitle
            }
            onClick={onToggleCollapse}
          >
            {collapsed ? m.explorer.heading : m.common.collapse}
          </button>
        ) : null}
      </div>
      <div className="pane-body" hidden={collapsed}>
        <ContextSection
          repositories={model.repositories}
          selectedRepositoryId={model.selectedRepositoryId}
          onRepositoryChange={model.onRepositoryChange}
          workspace={model.workspace}
          projects={model.projects}
          selectedProjectId={model.selectedProjectId}
          onProjectChange={model.onProjectChange}
        />

        <section className="explorer-section" aria-labelledby="search-heading">
          <div className="search-header-row">
            <h3 id="search-heading">{m.explorer.findSymbol}</h3>
            <label className="scope-inline-label" htmlFor="search-mode">
              {m.explorer.searchScope}
            </label>
            <select
              id="search-mode"
              className="scope-inline-select"
              value={model.searchMode}
              onChange={(event) =>
                model.onSearchModeChange(
                  event.currentTarget.value as 'project' | 'repository',
                )
              }
              disabled={!model.searchEnabled}
            >
              <option value="project">{m.explorer.scopeProject}</option>
              <option value="repository">{m.explorer.scopeRepository}</option>
            </select>
          </div>
          <label className="field-label" htmlFor="symbol-query">
            {m.explorer.nameOrPath}
          </label>
          <div className="search-input-wrap">
            <input
              id="symbol-query"
              value={model.searchQuery}
              onChange={(event) =>
                model.onSearchQueryChange(event.currentTarget.value)
              }
              placeholder={m.explorer.searchPlaceholder}
              maxLength={256}
              autoComplete="off"
              disabled={!model.searchEnabled}
            />
            {model.searchEnabled && model.searchQuery.length > 0 ? (
              <button
                className="search-clear"
                type="button"
                aria-label={m.explorer.clearSearch}
                onClick={() => {
                  model.onSearchQueryChange('');
                  document.getElementById('symbol-query')?.focus();
                }}
              >
                {m.common.clear}
              </button>
            ) : null}
          </div>
          <div className="result-heading" aria-live="polite">
            {model.searchLoading
              ? m.explorer.searchingSnapshot
              : model.searchError
                ? m.explorer.searchFailed
                : !model.searchEnabled
                  ? m.explorer.selectProjectToSearch
                  : format(m.explorer.matchingSymbols, { count: search.total })}
          </div>
          {model.searchError ? (
            <div className="notice error" role="alert">
              <span>{model.searchError}</span>
              <button type="button" onClick={model.onRetrySearch}>
                {m.explorer.retrySearch}
              </button>
            </div>
          ) : null}
          {search.items.length ? (
            <ul className="result-list">
              {search.items.map((item) => {
                const isSelected = model.selectedSymbolId === item.symbol.id;
                return (
                  <li key={`${item.projectId}:${item.symbol.id}`}>
                    <button
                      className={`symbol-result${isSelected ? ' is-selected' : ''}`}
                      type="button"
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => model.onChooseSymbol(item)}
                    >
                      <span className="symbol-result-head">
                        <strong>{item.symbol.name}</strong>
                        <span
                          className="symbol-kind-pill"
                          title={item.symbol.kind}
                        >
                          {formatSymbolKind(m, item.symbol.kind)}
                        </span>
                      </span>
                      {model.searchMode === 'repository' ? (
                        <span className="symbol-project-meta">
                          {item.projectLabel}
                        </span>
                      ) : null}
                      <code>
                        {item.symbol.filePath}:{item.symbol.range.start.line}
                      </code>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : model.searchEnabled &&
            !model.searchLoading &&
            !model.searchError ? (
            <p className="muted small">{m.explorer.noSymbolsMatch}</p>
          ) : null}
          {model.searchEnabled || search.total > 0 || search.offset > 0 ? (
            <nav className="pager" aria-label={m.explorer.symbolPages}>
              <button
                type="button"
                onClick={() =>
                  model.onSearchPage(Math.max(0, search.offset - 50))
                }
                disabled={search.offset === 0 || model.searchLoading}
              >
                {m.common.previous}
              </button>
              <span>
                {search.total === 0
                  ? m.explorer.zeroResults
                  : format(m.explorer.pageRange, {
                      start: search.offset + 1,
                      end: Math.min(
                        search.offset + search.items.length,
                        search.total,
                      ),
                      total: search.total,
                    })}
              </span>
              <button
                type="button"
                onClick={() =>
                  model.onSearchPage(search.nextOffset ?? search.offset)
                }
                disabled={search.nextOffset === null || model.searchLoading}
              >
                {m.common.next}
              </button>
            </nav>
          ) : null}
        </section>

        <section className="explorer-section" aria-labelledby="files-heading">
          <div className="section-heading-row">
            <h3 id="files-heading">{m.explorer.sourceInventory}</h3>
            {model.files ? (
              <div className="file-view-switch">
                <span>
                  {format(m.explorer.filesCount, { count: model.files.total })}
                </span>
                {model.files.items.length > 0 ? (
                  <div
                    className="segmented-control"
                    role="group"
                    aria-label={m.explorer.fileViewLabel}
                  >
                    <button
                      type="button"
                      className={`segment-btn${fileView === 'list' ? ' is-active' : ''}`}
                      aria-pressed={fileView === 'list'}
                      onClick={() => setFileView('list')}
                    >
                      {m.explorer.viewList}
                    </button>
                    <button
                      type="button"
                      className={`segment-btn${fileView === 'folders' ? ' is-active' : ''}`}
                      aria-pressed={fileView === 'folders'}
                      onClick={() => setFileView('folders')}
                    >
                      {m.explorer.viewFolders}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          {model.filesLoading ? (
            <p role="status">{m.explorer.loadingFiles}</p>
          ) : null}
          {model.filesError ? (
            <div className="notice error" role="alert">
              <span>
                {model.filesError}
                {model.files ? m.explorer.showingPreviousPage : ''}
              </span>
              <button type="button" onClick={model.onRetryFiles}>
                {m.explorer.retryFiles}
              </button>
            </div>
          ) : null}
          {model.files?.items.length ? (
            fileView === 'folders' ? (
              <FileTree
                items={model.files.items}
                onChooseFile={model.onChooseFile}
                onFilterFolder={(folderPath) => {
                  model.onSearchQueryChange(folderPath);
                  document.getElementById('symbol-query')?.focus();
                }}
              />
            ) : (
              <ul className="file-list">
                {model.files.items.map((file) => (
                  <li key={file.path}>
                    <button
                      type="button"
                      onClick={() => model.onChooseFile(file)}
                    >
                      <code>{file.path}</code>
                      <span
                        className={`status-text status-${file.status}`}
                        title={file.status}
                      >
                        {formatFileStatus(m, file.status)}
                      </span>
                      {file.analysisReason ? (
                        <span>{file.analysisReason}</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : model.files && !model.files.items.length ? (
            <p className="muted small">
              No files are present in this inventory.
            </p>
          ) : null}
          {model.files ? (
            <nav className="pager" aria-label={m.explorer.filePages}>
              <button
                type="button"
                onClick={() =>
                  model.onFilesPage(Math.max(0, model.files!.offset - 50))
                }
                disabled={model.files.offset === 0 || model.filesLoading}
              >
                {m.common.previous}
              </button>
              <span>
                {model.files.total === 0
                  ? m.explorer.zeroResults
                  : format(m.explorer.pageRange, {
                      start: model.files.offset + 1,
                      end: Math.min(
                        model.files.offset + model.files.items.length,
                        model.files.total,
                      ),
                      total: model.files.total,
                    })}
              </span>
              <button
                type="button"
                onClick={() =>
                  model.onFilesPage(
                    model.files!.nextOffset ?? model.files!.offset,
                  )
                }
                disabled={model.files.nextOffset === null || model.filesLoading}
              >
                {m.common.next}
              </button>
            </nav>
          ) : null}
          <p className="muted small inventory-note">
            {m.explorer.selectSymbolPrompt}
          </p>
        </section>
        {model.notice ? (
          <p className="notice" role="status">
            {model.notice}
          </p>
        ) : null}
        {model.error ? (
          <div className="notice error" role="alert">
            <span>{model.error}</span>
            {model.errorRetryable ? (
              <button type="button" onClick={model.onRetryWorkspace}>
                {m.explorer.retryWorkspace}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {!collapsed ? (
        <div
          className="pane-resizer resizer-right"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize explorer pane"
          aria-valuenow={width}
          aria-valuemin={210}
          aria-valuemax={440}
          tabIndex={0}
          title="Drag to resize explorer (double-click to reset)"
          onPointerDown={onResizePointerDown}
          onKeyDown={onResizeKeyDown}
          onDoubleClick={onResetWidth}
        />
      ) : null}
    </aside>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { formatSymbolKind, useI18n } from '../shared/i18n/index.tsx';
import { readViewer } from './api.ts';
import { errorMessage, unwrapScoped, type ApiResponse } from './scoped-api.ts';
import type {
  CatalogPage,
  ProjectContexts,
  Scope,
  SearchItem,
  SymbolPage,
  WorkspaceMetadata,
} from './types.ts';

type Props = {
  open: boolean;
  workspace: WorkspaceMetadata | null;
  projects: ProjectContexts | null;
  scope: Scope | null;
  onClose: () => void;
  onChooseSymbol: (item: SearchItem) => void;
};

export function QuickJumpDialog({
  open,
  workspace,
  projects,
  scope,
  onClose,
  onChooseSymbol,
}: Props) {
  const { m } = useI18n();
  const c = m.comprehension;
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'project' | 'repository'>(
    scope ? 'project' : 'repository',
  );
  const [items, setItems] = useState<SearchItem[]>([]);
  const [settledKey, setSettledKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const genRef = useRef(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const requestKey = `${mode}\0${query}`;

  useEffect(() => {
    if (!open) {
      ++genRef.current;
      setLoading(false);
      setSettledKey('');
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev?.isConnected) prev.focus();
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setQuery('');
    setItems([]);
    setActiveIndex(0);
    setError(null);
    setSettledKey('');
    setMode(scope ? 'project' : 'repository');
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, scope?.projectId]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-qj-idx="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, items.length]);

  useEffect(() => {
    if (!open || !workspace || !projects) return;
    if (mode === 'project' && !scope) return;
    const gen = ++genRef.current;
    const currentKey = `${mode}\0${query}`;
    setItems([]);
    setLoading(true);
    setError(null);
    const delay = query.length > 0 ? 120 : 0;
    const timer = setTimeout(() => {
      if (gen !== genRef.current) return;
      const req =
        mode === 'repository'
          ? readViewer<CatalogPage>(workspace.scanId, 'catalog', {
              query,
              offset: 0,
            })
          : readViewer<ApiResponse<SymbolPage>>(workspace.scanId, 'symbols', {
              projectId: scope!.projectId,
              request: { query, offset: 0 },
            });
      void req
        .then((response) => {
          if (gen !== genRef.current) return;
          if (mode === 'repository') {
            const page = response as CatalogPage;
            const valid = page.items
              .filter((row) => {
                const ctx = projects.items.find((p) => p.id === row.projectId);
                return (
                  ctx?.status === 'ready' &&
                  ctx.snapshotId === row.snapshotId &&
                  row.symbol.snapshotId === row.snapshotId
                );
              })
              .slice(0, 20);
            setItems(valid);
          } else {
            const page = unwrapScoped(
              response as ApiResponse<SymbolPage>,
              scope!,
            );
            const ctx = projects.items.find((p) => p.id === scope!.projectId);
            setItems(
              page.items.slice(0, 20).map((symbol) => ({
                projectId: scope!.projectId,
                projectLabel: ctx?.label ?? scope!.projectId,
                snapshotId: page.snapshotId,
                symbol,
              })),
            );
          }
          setSettledKey(currentKey);
          setActiveIndex(0);
        })
        .catch((err: unknown) => {
          if (gen === genRef.current) setError(errorMessage(err));
        })
        .finally(() => {
          if (gen === genRef.current) setLoading(false);
        });
    }, delay);
    return () => clearTimeout(timer);
  }, [open, workspace?.scanId, projects, scope?.snapshotId, mode, query]);

  if (!open) return null;

  const isSettled = !loading && settledKey === requestKey;

  function choose(item: SearchItem) {
    previousFocusRef.current = null;
    onClose();
    onChooseSymbol(item);
  }

  return (
    <div
      className="quick-jump-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="quick-jump-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-jump-heading"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Tab' && dialogRef.current) {
            const focusables = Array.from(
              dialogRef.current.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
              ),
            );
            if (focusables.length > 0) {
              const first = focusables[0]!;
              const last = focusables[focusables.length - 1]!;
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((idx) =>
              items.length ? (idx + 1) % items.length : 0,
            );
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((idx) =>
              items.length ? (idx - 1 + items.length) % items.length : 0,
            );
          } else if (
            event.key === 'Enter' &&
            event.target === inputRef.current &&
            isSettled &&
            items[activeIndex]
          ) {
            event.preventDefault();
            choose(items[activeIndex]!);
          }
        }}
      >
        <div className="quick-jump-head">
          <h2 id="quick-jump-heading" className="sr-only">
            {c.quickJumpHeading}
          </h2>
          <input
            ref={inputRef}
            id="quick-jump-input"
            type="search"
            aria-label={c.quickJumpHeading}
            value={query}
            maxLength={256}
            autoComplete="off"
            placeholder={c.quickJumpPlaceholder}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <div
            className="segmented-control"
            role="group"
            aria-label={m.explorer.searchScope}
          >
            {scope ? (
              <button
                type="button"
                className={`segment-btn${mode === 'project' ? ' is-active' : ''}`}
                aria-pressed={mode === 'project'}
                onClick={() => setMode('project')}
              >
                {c.quickJumpScopeProject}
              </button>
            ) : null}
            <button
              type="button"
              className={`segment-btn${mode === 'repository' ? ' is-active' : ''}`}
              aria-pressed={mode === 'repository'}
              onClick={() => setMode('repository')}
            >
              {c.quickJumpScopeRepo}
            </button>
          </div>
        </div>

        <div className="quick-jump-body">
          {error ? (
            <p className="notice error" role="alert">
              {error}
            </p>
          ) : null}
          {loading ? (
            <p className="muted small quick-jump-status" role="status">
              {m.common.loading}
            </p>
          ) : items.length > 0 ? (
            <ul
              ref={listRef}
              className="quick-jump-list"
              role="listbox"
              aria-label={c.quickJumpHeading}
            >
              {items.map((item, idx) => (
                <li
                  key={`${item.projectId}:${item.symbol.id}`}
                  role="presentation"
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    data-qj-idx={idx}
                    className={`quick-jump-item${idx === activeIndex ? ' is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => choose(item)}
                  >
                    <span className="quick-jump-item-main">
                      <strong>{item.symbol.name}</strong>
                      <span className="symbol-kind-pill">
                        {formatSymbolKind(m, item.symbol.kind)}
                      </span>
                    </span>
                    <span className="quick-jump-item-meta">
                      <code>
                        {item.symbol.filePath}:{item.symbol.range.start.line}
                      </code>
                      {mode === 'repository' ? (
                        <span className="muted small">{item.projectLabel}</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : !error ? (
            <p className="muted small quick-jump-status">
              {query.trim() ? c.quickJumpNoResults : c.quickJumpEmpty}
            </p>
          ) : null}
        </div>

        <div className="quick-jump-footer">
          <span className="muted small">{c.quickJumpFooterHint}</span>
          <button
            type="button"
            className="btn-ghost small-btn"
            onClick={onClose}
          >
            {m.common.cancel}
          </button>
        </div>
      </div>
    </div>
  );
}

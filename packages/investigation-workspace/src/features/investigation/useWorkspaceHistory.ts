import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CodeSymbol } from './types.ts';

export type NavigationEntry = {
  scanId: string;
  projectId: string;
  snapshotId: string;
  root: CodeSymbol | null;
  directFilePath?: string | null;
  relationKinds: ('calls' | 'references')[];
  direction: 'outgoing' | 'incoming' | 'both';
  depth?: 1 | 2;
  selectedRelationId: string | null;
  selectedEvidenceId: string | null;
  evidenceScopedToSnapshot?: boolean;
  view: 'source' | 'trace' | 'paths' | 'tests' | 'notes';
};

export type TrailStep = {
  index: number;
  symbol: CodeSymbol;
};

type StoredEntry = {
  key: string;
  entry: NavigationEntry;
  segment: symbol;
  offset: number;
};

function buildTrail(
  entries: readonly StoredEntry[],
  cursor: number,
): TrailStep[] {
  if (cursor < 0) return [];
  const trail: TrailStep[] = [];
  for (let i = 0; i <= cursor && i < entries.length; i++) {
    const sym = entries[i]?.entry.root;
    if (!sym) continue;
    const prev = trail.at(-1);
    if (prev && prev.symbol.id === sym.id) {
      prev.index = i;
    } else {
      trail.push({ index: i, symbol: sym });
    }
  }
  return trail.slice(-8);
}

const HISTORY_LIMIT = 40;

function entryUrl(entry: NavigationEntry | null): string | undefined {
  if (typeof window !== 'undefined' && window.location.pathname !== '/')
    return undefined;
  if (!entry?.root) {
    if (entry?.directFilePath) {
      const params = new URLSearchParams({
        scanId: entry.scanId,
        projectId: entry.projectId,
        file: entry.directFilePath,
      });
      return `/?${params.toString()}`;
    }
    if (typeof window !== 'undefined' && window.location.search) {
      const current = new URLSearchParams(window.location.search);
      if (current.has('symbolId') || current.has('view') || current.has('file'))
        return '/';
    }
    return undefined;
  }
  const params = new URLSearchParams({
    scanId: entry.scanId,
    projectId: entry.projectId,
    symbolId: entry.root.id,
  });
  if (entry.view !== 'source') params.set('view', entry.view);
  return `/?${params.toString()}`;
}

function mergeHistoryState(key: string | null): Record<string, unknown> {
  const prev =
    typeof window !== 'undefined' &&
    typeof window.history.state === 'object' &&
    window.history.state !== null
      ? (window.history.state as Record<string, unknown>)
      : {};
  if (key === null) {
    const rest = { ...prev };
    delete rest.ctWorkspaceKey;
    return rest;
  }
  return { ...prev, ctWorkspaceKey: key };
}

function keyFromState(state: unknown): string | null {
  return typeof state === 'object' &&
    state !== null &&
    'ctWorkspaceKey' in state &&
    typeof state.ctWorkspaceKey === 'string'
    ? state.ctWorkspaceKey
    : null;
}

function sameEntry(left: NavigationEntry, right: NavigationEntry): boolean {
  return (
    left.scanId === right.scanId &&
    left.projectId === right.projectId &&
    left.snapshotId === right.snapshotId &&
    left.root?.id === right.root?.id &&
    (left.directFilePath ?? null) === (right.directFilePath ?? null) &&
    left.direction === right.direction &&
    (left.depth ?? 2) === (right.depth ?? 2) &&
    left.relationKinds.length === right.relationKinds.length &&
    left.relationKinds.every((kind) => right.relationKinds.includes(kind)) &&
    left.selectedRelationId === right.selectedRelationId &&
    left.selectedEvidenceId === right.selectedEvidenceId &&
    left.view === right.view
  );
}

export function useWorkspaceHistory(
  restore: (entry: NavigationEntry, accept: () => void) => Promise<void>,
) {
  const entries = useRef<StoredEntry[]>([]);
  const cursor = useRef(-1);
  const restoreSeq = useRef(0);
  const restoring = useRef(false);
  const mountedRef = useRef(true);
  const pendingMoveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [controls, setControls] = useState<{
    canBack: boolean;
    canForward: boolean;
    step: number;
    total: number;
    trail: TrailStep[];
  }>({
    canBack: false,
    canForward: false,
    step: 0,
    total: 0,
    trail: [],
  });

  function clearPendingMoveTimer() {
    if (pendingMoveTimer.current !== null) {
      clearTimeout(pendingMoveTimer.current);
      pendingMoveTimer.current = null;
    }
  }

  function updateControls() {
    setControls({
      canBack: !restoring.current && cursor.current > 0,
      canForward:
        !restoring.current &&
        cursor.current >= 0 &&
        cursor.current < entries.current.length - 1,
      step: cursor.current >= 0 ? cursor.current + 1 : 0,
      total: entries.current.length,
      trail: buildTrail(entries.current, cursor.current),
    });
  }

  function browserEntry(state: unknown) {
    return entries.current.find((item) => item.key === keyFromState(state));
  }

  function reset(entry: NavigationEntry | null, preserveUrl = false) {
    clearPendingMoveTimer();
    ++restoreSeq.current;
    restoring.current = false;
    const key = entry ? crypto.randomUUID() : null;
    entries.current =
      entry && key ? [{ key, entry, segment: Symbol(), offset: 0 }] : [];
    cursor.current = entries.current.length - 1;
    if (
      mountedRef.current &&
      window.location.pathname === '/' &&
      !(preserveUrl && !entry)
    ) {
      const url = entryUrl(entry);
      window.history.replaceState(mergeHistoryState(key), '', url);
    }
    updateControls();
  }

  function push(entry: NavigationEntry) {
    clearPendingMoveTimer();
    ++restoreSeq.current;
    restoring.current = false;
    const current = entries.current[cursor.current];
    if (current && sameEntry(current.entry, entry)) {
      updateControls();
      return;
    }
    const linked = current && browserEntry(window.history.state) === current;
    const item = {
      key: crypto.randomUUID(),
      entry,
      segment: linked ? current.segment : Symbol(),
      offset: linked ? current.offset + 1 : 0,
    };
    if (mountedRef.current && window.location.pathname === '/') {
      const url = entryUrl(entry);
      window.history.pushState(mergeHistoryState(item.key), '', url);
    }
    entries.current = [
      ...entries.current.slice(0, cursor.current + 1),
      item,
    ].slice(-HISTORY_LIMIT);
    cursor.current = entries.current.length - 1;
    updateControls();
  }

  function syncView(view: NavigationEntry['view']) {
    const current = entries.current[cursor.current];
    if (!current || current.entry.view === view) return;
    current.entry = { ...current.entry, view };
    if (mountedRef.current && window.location.pathname === '/') {
      const url = entryUrl(current.entry);
      if (url) {
        window.history.replaceState(mergeHistoryState(current.key), '', url);
      }
    }
  }

  function restoreEntry(item: StoredEntry) {
    const seq = ++restoreSeq.current;
    restoring.current = true;
    updateControls();
    void restore(item.entry, () => {
      const index = entries.current.indexOf(item);
      if (index < 0) return;
      cursor.current = index;
      updateControls();
    }).finally(() => {
      if (seq === restoreSeq.current) {
        restoring.current = false;
        updateControls();
      }
    });
  }

  function jumpTo(targetIndex: number) {
    if (restoring.current) return;
    if (targetIndex < 0 || targetIndex >= entries.current.length) return;
    if (targetIndex === cursor.current) return;
    const target = entries.current[targetIndex];
    if (!target) return;
    const browser = browserEntry(window.history.state);
    if (
      browser &&
      browser.segment === target.segment &&
      browser.offset !== target.offset
    ) {
      const seq = ++restoreSeq.current;
      restoring.current = true;
      updateControls();
      clearPendingMoveTimer();
      pendingMoveTimer.current = setTimeout(() => {
        pendingMoveTimer.current = null;
        if (seq === restoreSeq.current && restoring.current) {
          restoring.current = false;
          updateControls();
        }
      }, 1500);
      window.history.go(target.offset - browser.offset);
    } else {
      restoreEntry(target);
    }
  }

  function move(step: -1 | 1) {
    jumpTo(cursor.current + step);
  }

  const onPopState = useEffectEvent((event: PopStateEvent) => {
    clearPendingMoveTimer();
    const item = browserEntry(event.state);
    if (item) {
      restoreEntry(item);
    } else if (restoring.current) {
      restoring.current = false;
      updateControls();
    }
  });

  useEffect(() => {
    mountedRef.current = true;
    window.addEventListener('popstate', onPopState);
    return () => {
      mountedRef.current = false;
      clearPendingMoveTimer();
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  return { ...controls, reset, push, move, jumpTo, syncView };
}

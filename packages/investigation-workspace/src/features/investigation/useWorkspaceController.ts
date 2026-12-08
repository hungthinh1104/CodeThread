import { useRef } from 'react';
import {
  loadScopedDeclaration,
  openAnalyzedFile,
  restoreNavigationEntry,
} from './navigation-restore.ts';
import { hasProjectionEvidence, projectScope } from './scoped-api.ts';
import type {
  CodeSymbol,
  FilePage,
  FollowContextProjection,
  PathsProjection,
  Scope,
  SearchItem,
  SessionProjection,
} from './types.ts';
import { useExplorerData } from './useExplorerData.ts';
import { useAiNotes } from './useAiNotes.ts';
import { useInspectorFocus } from './useInspectorFocus.ts';
import { useProjectionState } from './useProjectionState.ts';
import {
  useWorkspaceHistory,
  type NavigationEntry,
} from './useWorkspaceHistory.ts';
import { useWorkspaceSession } from './useWorkspaceSession.ts';

export function useWorkspaceController() {
  const scopeRef = useRef<Scope | null>(null);
  const contextGeneration = useRef(0);
  const navigationRestoreGeneration = useRef(0);
  const selectionGeneration = useRef(0);

  const inspector = useInspectorFocus();
  const history = useWorkspaceHistory(restoreNavigation);
  const explorerRef = useRef<ReturnType<typeof useExplorerData> | null>(null);
  const projRef = useRef<ReturnType<typeof useProjectionState> | null>(null);

  function resetNavigation(entry: NavigationEntry | null) {
    ++navigationRestoreGeneration.current;
    history.reset(entry);
  }

  function pushNavigation(entry: NavigationEntry) {
    ++navigationRestoreGeneration.current;
    history.push(entry);
  }

  const ws = useWorkspaceSession({
    scopeRef,
    contextGenerationRef: contextGeneration,
    navigationRestoreGenerationRef: navigationRestoreGeneration,
    selectionGenerationRef: selectionGeneration,
    getFilterDefaults: () => ({
      relationKinds: projRef.current?.relationKinds ?? ['calls'],
      direction: projRef.current?.direction ?? 'both',
    }),
    onResetProject: (clearCatalog) => {
      projRef.current?.clearSelection();
      explorerRef.current?.resetForProject(clearCatalog);
    },
    onResetWorkspace: () => {
      explorerRef.current?.resetForWorkspace();
    },
    onUnmountInvalidate: () => {
      explorerRef.current?.invalidateAll();
      projRef.current?.invalidateProjectionReads();
    },
    onResetHistory: resetNavigation,
    onPushHistory: pushNavigation,
    onDeepLinkSymbol: async (scope, session, symbolId, view) => {
      const gen = ++selectionGeneration.current;
      await openScopedDeclaration(scope, symbolId, gen, () => {}, {
        sessionOverride: session,
        view,
        replaceHistory: true,
      });
    },
  });

  const explorer = useExplorerData({
    workspace: ws.workspace,
    projects: ws.projects,
    session: ws.session,
    selectedProjectId: ws.selectedProjectId,
    scopeRef,
    contextGenerationRef: contextGeneration,
  });
  explorerRef.current = explorer;

  const proj = useProjectionState({
    scopeRef,
    selectionGenerationRef: selectionGeneration,
    projects: ws.projects,
    resetInspector: inspector.resetInspector,
  });
  projRef.current = proj;

  const aiNotes = useAiNotes({
    scope: scopeRef.current,
    root: proj.selected,
    relationKinds: proj.relationKinds,
    direction: proj.direction,
  });

  function openScopedDeclaration(
    scope: Scope,
    symbolId: string,
    generation: number,
    reportError: (message: string | null) => void,
    options?: {
      sessionOverride?: SessionProjection;
      view?: NavigationEntry['view'];
      replaceHistory?: boolean;
    },
  ): Promise<boolean> {
    const contextAtStart = contextGeneration.current;
    const activeProj = projRef.current;
    const targetView = options?.view ?? 'source';
    return loadScopedDeclaration({
      scope,
      symbolId,
      currentScope: scopeRef.current,
      currentSession: options?.sessionOverride ?? ws.session,
      relationKinds: activeProj?.relationKinds ?? ['calls'],
      direction: activeProj?.direction ?? 'both',
      isCurrent: () =>
        generation === selectionGeneration.current &&
        contextAtStart === contextGeneration.current,
      reportError,
      onCommit: ({
        scope: nextScope,
        changesProject,
        destination,
        root,
        projection,
        declaration,
      }) => {
        const currentProj = projRef.current;
        if (!currentProj) return;
        if (changesProject) {
          ws.resetProject(nextScope.projectId);
          scopeRef.current = nextScope;
          ws.setSession(destination);
        } else {
          currentProj.clearSelection();
        }
        currentProj.setSelected(root);
        currentProj.setActiveView(targetView);
        currentProj.setGraph(projection);
        currentProj.setEvidence(declaration);
        currentProj.requestedEvidenceId.current = root.declarationEvidenceId;
        const entry: NavigationEntry = {
          ...nextScope,
          root,
          relationKinds: currentProj.relationKinds,
          direction: currentProj.direction,
          selectedRelationId: null,
          selectedEvidenceId: root.declarationEvidenceId,
          view: targetView,
        };
        if (options?.replaceHistory) resetNavigation(entry);
        else pushNavigation(entry);
      },
    });
  }

  function selectInActiveScope(
    symbol: CodeSymbol,
    scope: Scope,
    generation: number,
    alwaysFocus: boolean,
  ) {
    ws.reportWorkspaceError(null);
    ws.setWorkspaceNotice(null);
    proj.setSelected(symbol);
    proj.clearContextSearch();
    proj.setActiveView('source');
    pushNavigation({
      ...scope,
      root: symbol,
      relationKinds: proj.relationKinds,
      direction: proj.direction,
      selectedRelationId: null,
      selectedEvidenceId: symbol.declarationEvidenceId,
      view: 'source',
    });
    void proj.loadGraph(symbol, scope, proj.relationKinds, proj.direction);
    void proj.loadEvidence(symbol.declarationEvidenceId, scope);
    inspector.focusSelectedDeclaration(
      () => generation === selectionGeneration.current,
      alwaysFocus,
    );
  }

  async function chooseSymbol(item: SearchItem) {
    const generation = ++selectionGeneration.current;
    const active = scopeRef.current;
    const scope =
      active?.projectId === item.projectId
        ? active
        : projectScope(item.projectId, ws.workspace, ws.projects);
    if (
      !scope ||
      scope.projectId !== item.projectId ||
      scope.snapshotId !== item.snapshotId ||
      item.symbol.snapshotId !== item.snapshotId
    ) {
      ws.reportWorkspaceError(
        'The selected symbol does not match the active snapshot identity.',
      );
      return;
    }
    if (scope !== active) {
      if (
        await openScopedDeclaration(
          scope,
          item.symbol.id,
          generation,
          ws.reportWorkspaceError,
        )
      )
        inspector.focusSelectedDeclaration(
          () => generation === selectionGeneration.current,
        );
      return;
    }
    selectInActiveScope(item.symbol, scope, generation, false);
  }

  async function chooseFile(file: FilePage['items'][number]) {
    const generation = ++selectionGeneration.current;
    await openAnalyzedFile({
      file,
      projects: ws.projects,
      getScope: () => scopeRef.current,
      isCurrent: () => generation === selectionGeneration.current,
      selectProject: async (id) => (await ws.selectProject(id))?.scope ?? null,
      filterByFilePath: explorer.filterByFilePath,
      selectSymbol: (sym, scope) =>
        selectInActiveScope(sym, scope, generation, false),
      setNotice: ws.setWorkspaceNotice,
      reportError: ws.reportWorkspaceError,
    });
  }

  function followSymbol(symbol: CodeSymbol) {
    const generation = ++selectionGeneration.current;
    const scope = scopeRef.current;
    if (!scope || symbol.snapshotId !== scope.snapshotId) {
      ws.reportWorkspaceError(
        'The target is not part of the active immutable snapshot.',
      );
      return;
    }
    selectInActiveScope(symbol, scope, generation, true);
  }

  async function chooseEvidence(
    id: string,
    trigger: HTMLElement | null,
    relationId: string | null = null,
    verifiedFromPath = false,
  ) {
    const scope = scopeRef.current;
    if (
      !scope ||
      (!verifiedFromPath &&
        !hasProjectionEvidence(id, proj.graph, proj.selected))
    ) {
      ws.reportWorkspaceError(
        'Evidence selection is not present in the current validated projection.',
      );
      return;
    }
    ++selectionGeneration.current;
    inspector.revealInspector(trigger);
    pushNavigation({
      ...scope,
      root: proj.selected,
      relationKinds: proj.relationKinds,
      direction: proj.direction,
      selectedRelationId: relationId,
      selectedEvidenceId: id,
      evidenceScopedToSnapshot: verifiedFromPath,
      view: proj.activeView,
    });
    await proj.loadEvidence(id, scope, relationId);
  }

  async function chooseContextCandidate(
    candidate: FollowContextProjection['candidates'][number],
  ) {
    const generation = ++selectionGeneration.current;
    const scope = projectScope(candidate.projectId, ws.workspace, ws.projects);
    if (!scope || scope.snapshotId !== candidate.snapshotId) {
      proj.setContextSearchMessage(
        'The destination context is no longer ready or its snapshot identity changed.',
      );
      return;
    }
    await openScopedDeclaration(
      scope,
      candidate.symbolId,
      generation,
      proj.setContextSearchMessage,
    );
  }

  function changeFilters(
    kinds: ('calls' | 'references')[],
    newDirection = proj.direction,
    newDepth: 1 | 2 = proj.depth,
  ) {
    if (!kinds.length) return;
    ++selectionGeneration.current;
    proj.setRelationKinds(kinds);
    proj.setDirection(newDirection);
    proj.setDepth(newDepth);
    const scope = scopeRef.current;
    const root = proj.selected;
    if (!scope || !root) return;
    const keepDeclaration =
      proj.requestedEvidenceId.current === root.declarationEvidenceId;
    const targetView = proj.activeView === 'paths' ? 'paths' : 'trace';
    proj.setActiveView(targetView);
    pushNavigation({
      ...scope,
      root,
      relationKinds: kinds,
      direction: newDirection,
      selectedRelationId: null,
      selectedEvidenceId: keepDeclaration ? root.declarationEvidenceId : null,
      view: targetView,
    });
    void proj.loadGraph(root, scope, kinds, newDirection, {
      preserveDeclarationEvidence: true,
      depth: newDepth,
    });
  }

  function showProjectMap() {
    ++selectionGeneration.current;
    proj.clearSelection();
    if (scopeRef.current) {
      pushNavigation({
        ...scopeRef.current,
        root: null,
        relationKinds: proj.relationKinds,
        direction: proj.direction,
        selectedRelationId: null,
        selectedEvidenceId: null,
        view: 'source',
      });
    }
  }

  async function restoreNavigation(entry: NavigationEntry, accept: () => void) {
    const selection = ++selectionGeneration.current;
    const generation = ++navigationRestoreGeneration.current;
    await restoreNavigationEntry({
      entry,
      workspace: ws.workspace,
      projects: ws.projects,
      currentScope: scopeRef.current,
      currentSession: ws.session,
      isCurrent: () =>
        generation === navigationRestoreGeneration.current &&
        selection === selectionGeneration.current,
      invalidateProjectionReads: proj.invalidateProjectionReads,
      reportError: ws.reportWorkspaceError,
      onCommit: ({ scope, changesProject, destination, root, projection }) => {
        if (changesProject) {
          ws.resetProject(scope.projectId);
          scopeRef.current = scope;
          ws.setSession(destination);
        } else {
          proj.clearSelection();
        }
        proj.setRelationKinds(entry.relationKinds);
        proj.setDirection(entry.direction);
        proj.setSelected(root);
        proj.setActiveView(entry.view);
        proj.setGraph(projection);
        accept();
      },
      onLoadEvidence: (id, scope, relationId) => {
        void proj.loadEvidence(id, scope, relationId);
      },
    });
  }

  return {
    history,
    inspector,
    workspace: ws.workspace,
    sessionExpired: ws.sessionExpired,
    explorerModel: {
      repositories: ws.repositories,
      selectedRepositoryId: ws.selectedRepositoryId,
      selectedSymbolId: proj.selected?.id ?? null,
      workspace: ws.workspace,
      projects: ws.projects,
      selectedProjectId: ws.selectedProjectId,
      searchMode: explorer.searchMode,
      searchQuery: explorer.searchQuery,
      searchEnabled: Boolean(ws.workspace && ws.session),
      search: explorer.search,
      searchLoading: explorer.searchLoading,
      searchError: explorer.searchError,
      files: explorer.files,
      filesLoading: explorer.filesLoading,
      filesError: explorer.filesError?.message ?? null,
      notice: ws.workspaceNotice,
      error: ws.workspaceError,
      errorRetryable: ws.workspaceRetryable,
      onRepositoryChange: (id: string) => void ws.chooseRepository(id),
      onProjectChange: (id: string) => {
        ++selectionGeneration.current;
        void ws.selectProject(id);
      },
      onSearchQueryChange: explorer.updateSearchQuery,
      onSearchModeChange: explorer.updateSearchMode,
      onRetrySearch: explorer.retrySearch,
      onSearchPage: explorer.chooseSearchPage,
      onChooseSymbol: (item: SearchItem) => void chooseSymbol(item),
      onRetryFiles: explorer.retryFiles,
      onFilesPage: (offset: number) => void explorer.chooseFilesPage(offset),
      onChooseFile: (file: FilePage['items'][number]) => void chooseFile(file),
      onRetryWorkspace: () => void ws.retryWorkspace(),
    },
    mainModel: {
      scope: scopeRef.current,
      selected: proj.selected,
      evidence: proj.evidence,
      evidenceLoading: proj.evidenceLoading,
      evidenceError: proj.evidenceError,
      graph: proj.graph,
      graphLoading: proj.graphLoading,
      graphError: proj.graphError,
      session: ws.session,
      projectCount: ws.projects?.items.length ?? 0,
      activeView: proj.activeView,
      relationKinds: proj.relationKinds,
      direction: proj.direction,
      depth: proj.depth,
      trail: history.trail,
      selectedRelationId: proj.selectedRelationId,
      contextCandidates: proj.contextCandidates,
      contextSearchLoading: proj.contextSearchLoading,
      contextSearchMessage: proj.contextSearchMessage,
      onViewChange: (view: NavigationEntry['view']) => {
        proj.chooseView(view);
        history.syncView(view);
      },
      onRelationKindsChange: changeFilters,
      onDirectionChange: (value: 'outgoing' | 'incoming' | 'both') =>
        changeFilters(proj.relationKinds, value),
      onDepthChange: (value: 1 | 2) =>
        changeFilters(proj.relationKinds, proj.direction, value),
      onJumpTrail: history.jumpTo,
      onShowProjectMap: showProjectMap,
      onFilterModule: (directory: string) => {
        explorer.updateSearchQuery(directory);
        document.getElementById('symbol-query')?.focus();
      },
      onSelectEvidence: (
        id: string,
        trigger: HTMLElement | null,
        relationId?: string,
        verifiedFromPath?: boolean,
      ) =>
        void chooseEvidence(id, trigger, relationId ?? null, verifiedFromPath),
      onFollowSymbol: followSymbol,
      onRetryGraph: proj.retryGraph,
      onRetryEvidence: proj.readDeclarationEvidence,
      onFindContexts: () => void proj.findMatchingContexts(),
      onChooseContext: (
        candidate: FollowContextProjection['candidates'][number],
      ) => void chooseContextCandidate(candidate),
      ai: {
        ...aiNotes,
        onExplainPath: (
          target: CodeSymbol,
          depth: number,
          projection: PathsProjection,
        ) => {
          proj.chooseView('notes');
          aiNotes.onExplainPath(target, depth, projection);
        },
      },
    },
    inspectorModel: {
      item: proj.evidence,
      evidenceRole: proj.evidenceRole,
      loading: proj.evidenceLoading,
      error: proj.evidenceError,
      onRetry: proj.retryEvidence,
    },
  };
}

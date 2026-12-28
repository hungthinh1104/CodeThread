import { useRef } from 'react';
import { useI18n } from '../shared/i18n/index.tsx';
import { buildWorkspaceModels } from './build-workspace-models.ts';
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
  const { m } = useI18n();
  const scopeRef = useRef<Scope | null>(null);
  const contextGeneration = useRef(0);
  const navigationRestoreGeneration = useRef(0);
  const selectionGeneration = useRef(0);

  const inspector = useInspectorFocus();
  const history = useWorkspaceHistory(restoreNavigation);
  const explorerRef = useRef<ReturnType<typeof useExplorerData> | null>(null);
  const projRef = useRef<ReturnType<typeof useProjectionState> | null>(null);
  const aiNotesRef = useRef<ReturnType<typeof useAiNotes> | null>(null);
  const aiEnabledRef = useRef(false);

  function resetNavigation(entry: NavigationEntry | null, preserveUrl = false) {
    ++navigationRestoreGeneration.current;
    history.reset(entry, preserveUrl);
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
      depth: projRef.current?.depth ?? 2,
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
      let safeView = view;
      if (view === 'notes') {
        const status = await aiNotesRef.current?.waitForAiStatus();
        if (gen !== selectionGeneration.current) return;
        safeView = status?.enabled ? 'notes' : 'source';
      }
      const ok = await openScopedDeclaration(scope, symbolId, gen, () => {}, {
        sessionOverride: session,
        view: safeView,
        replaceHistory: true,
      });
      if (!ok && gen === selectionGeneration.current) {
        ws.setWorkspaceNotice(m.comprehension.deepLinkMissingNotice);
      }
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
  aiNotesRef.current = aiNotes;
  aiEnabledRef.current = aiNotes.aiStatus.enabled;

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
      depth: activeProj?.depth ?? 2,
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
        currentProj.setSelectedFilePath(null);
        currentProj.setSelected(root);
        currentProj.setActiveView(targetView);
        currentProj.setGraph(projection);
        currentProj.setEvidence(declaration);
        currentProj.setDeclarationEvidence(declaration);
        currentProj.requestedEvidenceId.current = root.declarationEvidenceId;
        const entry: NavigationEntry = {
          ...nextScope,
          root,
          relationKinds: currentProj.relationKinds,
          direction: currentProj.direction,
          depth: currentProj.depth,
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
    proj.setSelectedFilePath(null);
    proj.setSelected(symbol);
    proj.clearContextSearch();
    proj.setActiveView('source');
    pushNavigation({
      ...scope,
      root: symbol,
      relationKinds: proj.relationKinds,
      direction: proj.direction,
      depth: proj.depth,
      selectedRelationId: null,
      selectedEvidenceId: symbol.declarationEvidenceId,
      view: 'source',
    });
    void proj.loadGraph(symbol, scope, proj.relationKinds, proj.direction);
    void proj.loadEvidence(symbol.declarationEvidenceId, scope, null, true);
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
      openDirectFile: (filePath, scope) => {
        proj.clearSelection();
        proj.setSelectedFilePath(filePath);
        proj.setActiveView('source');
        ws.setWorkspaceNotice(null);
        pushNavigation({
          ...scope,
          root: null,
          directFilePath: filePath,
          relationKinds: proj.relationKinds,
          direction: proj.direction,
          depth: proj.depth,
          selectedRelationId: null,
          selectedEvidenceId: null,
          view: 'source',
        });
      },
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
      depth: proj.depth,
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
      depth: newDepth,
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
        depth: proj.depth,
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
        proj.setDepth(entry.depth ?? 2);
        proj.setSelected(root);
        proj.setSelectedFilePath(root ? null : (entry.directFilePath ?? null));
        const restoredView =
          entry.view === 'notes' && !aiEnabledRef.current
            ? 'source'
            : entry.view;
        proj.setActiveView(restoredView);
        proj.setGraph(projection);
        if (
          root &&
          restoredView === 'source' &&
          entry.selectedEvidenceId !== root.declarationEvidenceId
        ) {
          void proj.loadDeclarationEvidence(root.declarationEvidenceId, scope);
        }
        accept();
      },
      onLoadEvidence: (id, scope, relationId) => {
        const isDeclaration =
          relationId === null && id === entry.root?.declarationEvidenceId;
        void proj.loadEvidence(id, scope, relationId, isDeclaration);
      },
    });
  }

  return buildWorkspaceModels({
    ws,
    explorer,
    proj,
    aiNotes,
    history,
    inspector,
    scope: scopeRef.current,
    onProjectChange: (id) => {
      ++selectionGeneration.current;
      void ws.selectProject(id);
    },
    onChooseSymbol: (item) => void chooseSymbol(item),
    onChooseFile: (file) => void chooseFile(file),
    onChangeFilters: changeFilters,
    onShowProjectMap: showProjectMap,
    onChooseEvidence: (id, trigger, relationId, verifiedFromPath) =>
      void chooseEvidence(id, trigger, relationId, verifiedFromPath),
    onFollowSymbol: followSymbol,
    onChooseContext: (candidate) => void chooseContextCandidate(candidate),
  });
}

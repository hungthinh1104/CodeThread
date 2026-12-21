import type {
  CodeSymbol,
  FilePage,
  FollowContextProjection,
  PathsProjection,
  Scope,
  SearchItem,
} from './types.ts';
import type { useAiNotes } from './useAiNotes.ts';
import type { useExplorerData } from './useExplorerData.ts';
import type { useInspectorFocus } from './useInspectorFocus.ts';
import type { useProjectionState } from './useProjectionState.ts';
import type {
  NavigationEntry,
  useWorkspaceHistory,
} from './useWorkspaceHistory.ts';
import type { useWorkspaceSession } from './useWorkspaceSession.ts';

type Input = {
  ws: ReturnType<typeof useWorkspaceSession>;
  explorer: ReturnType<typeof useExplorerData>;
  proj: ReturnType<typeof useProjectionState>;
  aiNotes: ReturnType<typeof useAiNotes>;
  history: ReturnType<typeof useWorkspaceHistory>;
  inspector: ReturnType<typeof useInspectorFocus>;
  scope: Scope | null;
  onProjectChange: (id: string) => void;
  onChooseSymbol: (item: SearchItem) => void;
  onChooseFile: (file: FilePage['items'][number]) => void;
  onChangeFilters: (
    kinds: ('calls' | 'references')[],
    direction?: 'outgoing' | 'incoming' | 'both',
    depth?: 1 | 2,
  ) => void;
  onShowProjectMap: () => void;
  onChooseEvidence: (
    id: string,
    trigger: HTMLElement | null,
    relationId: string | null,
    verifiedFromPath?: boolean,
  ) => void;
  onFollowSymbol: (symbol: CodeSymbol) => void;
  onChooseContext: (
    candidate: FollowContextProjection['candidates'][number],
  ) => void;
};

export function buildWorkspaceModels(input: Input) {
  const { ws, explorer, proj, aiNotes, history, inspector } = input;
  return {
    history,
    inspector,
    workspace: ws.workspace,
    sessionExpired: ws.sessionExpired,
    onReconnectSession: () => void ws.reconnectSession(),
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
      onProjectChange: input.onProjectChange,
      onSearchQueryChange: explorer.updateSearchQuery,
      onSearchModeChange: explorer.updateSearchMode,
      onRetrySearch: explorer.retrySearch,
      onSearchPage: explorer.chooseSearchPage,
      onChooseSymbol: input.onChooseSymbol,
      onRetryFiles: explorer.retryFiles,
      onFilesPage: (offset: number) => void explorer.chooseFilesPage(offset),
      onChooseFile: input.onChooseFile,
      onRetryWorkspace: () => void ws.retryWorkspace(),
    },
    mainModel: {
      scope: input.scope,
      selected: proj.selected,
      selectedFilePath: proj.selectedFilePath,
      evidence: proj.declarationEvidence,
      evidenceLoading: proj.declarationEvidenceLoading,
      evidenceError: proj.declarationEvidenceError,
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
      onRelationKindsChange: input.onChangeFilters,
      onDirectionChange: (value: 'outgoing' | 'incoming' | 'both') =>
        input.onChangeFilters(proj.relationKinds, value),
      onDepthChange: (value: 1 | 2) =>
        input.onChangeFilters(proj.relationKinds, proj.direction, value),
      onJumpTrail: history.jumpTo,
      onShowProjectMap: input.onShowProjectMap,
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
        input.onChooseEvidence(
          id,
          trigger,
          relationId ?? null,
          verifiedFromPath,
        ),
      onFollowSymbol: input.onFollowSymbol,
      onRetryGraph: proj.retryGraph,
      onRetryEvidence: proj.readDeclarationEvidence,
      onFindContexts: () => void proj.findMatchingContexts(),
      onChooseContext: input.onChooseContext,
      ai: {
        ...aiNotes,
        onExplainPath: (
          target: CodeSymbol,
          depth: number,
          projection: PathsProjection,
        ) => {
          proj.chooseView('notes');
          history.syncView('notes');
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

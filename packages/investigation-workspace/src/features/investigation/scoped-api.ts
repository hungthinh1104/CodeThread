import { ApiFailure, readViewer } from './api.ts';
import type {
  CodeSymbol,
  EvidenceProjection,
  FollowContextProjection,
  GraphProjection,
  PathsProjection,
  ProjectContexts,
  Scope,
  SearchState,
  SessionProjection,
  SymbolPage,
  WorkspaceMetadata,
} from './types.ts';
import type { NavigationEntry } from './useWorkspaceHistory.ts';

export type ApiResponse<T> = T | { projectId: string; result: T };

export function emptySearchState(): SearchState {
  return { items: [], offset: 0, total: 0, nextOffset: null };
}

export function scopedSnapshotId(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  if ('snapshotId' in value && typeof value.snapshotId === 'string')
    return value.snapshotId;
  if (
    'meta' in value &&
    typeof value.meta === 'object' &&
    value.meta !== null
  ) {
    const meta = value.meta;
    return 'snapshotId' in meta && typeof meta.snapshotId === 'string'
      ? meta.snapshotId
      : null;
  }
  if (
    'graph' in value &&
    typeof value.graph === 'object' &&
    value.graph !== null
  )
    return scopedSnapshotId(value.graph);
  return null;
}

export function unwrapScoped<T>(value: ApiResponse<T>, scope: Scope): T {
  let result: T;
  if (typeof value === 'object' && value !== null && 'result' in value) {
    if (value.projectId !== scope.projectId)
      throw new ApiFailure(502, {
        error: {
          code: 'WORKSPACE_CONTEXT_MISMATCH',
          message: 'The local snapshot response belongs to another project.',
        },
      });
    result = value.result as T;
  } else if (
    typeof value === 'object' &&
    value !== null &&
    'projectId' in value &&
    value.projectId === scope.projectId
  ) {
    result = value as T;
  } else {
    throw new ApiFailure(502, {
      error: {
        code: 'WORKSPACE_SCOPE_MISSING',
        message: 'The local snapshot response omitted project identity.',
      },
    });
  }
  if (scopedSnapshotId(result) !== scope.snapshotId)
    throw new ApiFailure(502, {
      error: {
        code: 'WORKSPACE_SNAPSHOT_MISMATCH',
        message:
          'The local snapshot response did not match the active snapshot.',
      },
    });
  return result;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiFailure) return `${error.code}: ${error.message}`;
  return 'The local Investigation Workspace request failed.';
}

export function hasProjectionEvidence(
  id: string,
  graph: GraphProjection | null,
  selected: CodeSymbol | null,
): boolean {
  return Boolean(
    selected?.declarationEvidenceId === id ||
    graph?.graph.evidenceRefs.some((item) => item.id === id) ||
    graph?.unknowns.items.some((item) => item.evidenceId === id),
  );
}

export function evidenceId(item: EvidenceProjection['items'][number]): string {
  return item.status === 'available' ? item.evidence.id : item.evidenceId;
}

export function projectScope(
  projectId: string,
  workspace: WorkspaceMetadata | null,
  projects: ProjectContexts | null,
): Scope | null {
  const project = projects?.items.find((item) => item.id === projectId);
  if (!workspace || project?.status !== 'ready' || !project.snapshotId)
    return null;
  return {
    scanId: workspace.scanId,
    projectId,
    snapshotId: project.snapshotId,
  };
}

export function resolveFileProjectId(
  fileProjectIds: readonly string[],
  activeProjectId: string | undefined,
  projects: ProjectContexts | null,
): string | undefined {
  const isReady = (id: string) =>
    projects?.items.some(
      (item) => item.id === id && item.status === 'ready' && item.snapshotId,
    ) ?? false;
  if (
    activeProjectId &&
    fileProjectIds.includes(activeProjectId) &&
    isReady(activeProjectId)
  ) {
    return activeProjectId;
  }
  return fileProjectIds.find(isReady);
}

export function selectInitialProject(
  result: ProjectContexts,
  preferredProjectId?: string | null,
) {
  const ready = result.items.filter(
    (item) => item.status === 'ready' && item.snapshotId !== null,
  );
  // Prefer the shallowest explicit tsconfig context over nested sub-projects,
  // while never letting the fallback Default context override a real tsconfig
  // or overriding an explicit backendInitial Default context.
  const depthOf = (label: string) => label.split('/').length;
  const isDefaultContext = (label: string) =>
    label.startsWith('Default context');
  const explicitConfigs = ready.filter((item) => !isDefaultContext(item.label));
  const shallowestExplicit = explicitConfigs.reduce<
    (typeof ready)[number] | undefined
  >(
    (best, item) =>
      !best || depthOf(item.label) < depthOf(best.label) ? item : best,
    undefined,
  );
  const backendInitial = ready.find(
    (item) => item.id === result.initialProjectId,
  );
  return (
    (preferredProjectId
      ? ready.find((item) => item.id === preferredProjectId)
      : undefined) ??
    (backendInitial &&
    (!shallowestExplicit ||
      isDefaultContext(backendInitial.label) ||
      depthOf(backendInitial.label) <= depthOf(shallowestExplicit.label))
      ? backendInitial
      : shallowestExplicit) ??
    ready[0]
  );
}

export function parseWorkspaceDeepLink(search: string): {
  deepScanId: string | null;
  deepProjectId: string | null;
  deepSymbol: { id: string; view: NavigationEntry['view'] } | null;
} {
  const params = new URLSearchParams(search);
  const rawScanId = params.get('scanId');
  const deepProjectId = params.get('projectId');
  const rawSymbolId = params.get('symbolId');
  const rawView = params.get('view');
  const deepView: NavigationEntry['view'] =
    rawView === 'trace' ||
    rawView === 'paths' ||
    rawView === 'tests' ||
    rawView === 'notes'
      ? rawView
      : 'source';
  const deepSymbol =
    rawSymbolId && /^[a-z0-9:_-]{3,128}$/i.test(rawSymbolId)
      ? { id: rawSymbolId, view: deepView }
      : null;
  const deepScanId =
    rawScanId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      rawScanId,
    )
      ? rawScanId
      : null;
  return { deepScanId, deepProjectId, deepSymbol };
}

export async function readSession(scope: Scope): Promise<SessionProjection> {
  return unwrapScoped(
    await readViewer<ApiResponse<SessionProjection>>(scope.scanId, 'session', {
      projectId: scope.projectId,
      request: {},
    }),
    scope,
  );
}

export async function readGraph(
  symbolId: string,
  scope: Scope,
  kinds: NavigationEntry['relationKinds'],
  direction: NavigationEntry['direction'],
  depth: 1 | 2 = 2,
): Promise<GraphProjection> {
  return unwrapScoped(
    await readViewer<ApiResponse<GraphProjection>>(scope.scanId, 'neighbors', {
      projectId: scope.projectId,
      request: {
        snapshotId: scope.snapshotId,
        symbolId,
        direction,
        relationKinds: kinds,
        depth,
        nodeLimit: 50,
      },
    }),
    scope,
  );
}

export async function readEvidence(id: string, scope: Scope) {
  const response = await readViewer<ApiResponse<EvidenceProjection>>(
    scope.scanId,
    'evidence',
    {
      projectId: scope.projectId,
      request: { snapshotId: scope.snapshotId, evidenceIds: [id] },
    },
  );
  const item = unwrapScoped(response, scope).items.find(
    (candidate) => evidenceId(candidate) === id,
  );
  if (!item)
    throw new ApiFailure(502, {
      error: {
        code: 'WORKSPACE_EVIDENCE_MISSING',
        message:
          'The validated evidence response omitted the requested identity.',
      },
    });
  return item;
}

export async function readFollowContexts(
  symbolId: string,
  scope: Scope,
): Promise<FollowContextProjection> {
  const response = await readViewer<ApiResponse<FollowContextProjection>>(
    scope.scanId,
    'follow-context',
    {
      projectId: scope.projectId,
      request: { snapshotId: scope.snapshotId, symbolId },
    },
  );
  return unwrapScoped(response, scope);
}

export async function readFirstFileSymbol(
  filePath: string,
  scope: Scope,
): Promise<CodeSymbol | null> {
  const response = await readViewer<ApiResponse<SymbolPage>>(
    scope.scanId,
    'symbols',
    {
      projectId: scope.projectId,
      request: {
        query: filePath.length > 256 ? filePath.slice(-256) : filePath,
        offset: 0,
      },
    },
  );
  const page = unwrapScoped(response, scope);
  return page.items.find((sym) => sym.filePath === filePath) ?? null;
}

export async function readSymbolPaths(
  fromSymbolId: string,
  toSymbolId: string,
  scope: Scope,
  relationKinds: ('calls' | 'references')[],
  depth: number,
): Promise<PathsProjection> {
  const response = await readViewer<ApiResponse<PathsProjection>>(
    scope.scanId,
    'paths',
    {
      projectId: scope.projectId,
      request: {
        snapshotId: scope.snapshotId,
        fromSymbolId,
        toSymbolId,
        relationKinds,
        depth,
        nodeLimit: 200,
        pathLimit: 20,
      },
    },
  );
  return unwrapScoped(response, scope);
}

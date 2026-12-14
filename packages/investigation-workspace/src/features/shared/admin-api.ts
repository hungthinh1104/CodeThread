import { ApiFailure } from '../investigation/api.ts';
import type { ApiErrorBody, RepositoryItem } from '../investigation/types.ts';

export type HealthStatus = {
  api: 'ready';
  database: 'ready' | 'unavailable';
  worker: 'ready' | 'unavailable';
  ready: boolean;
};

export type ScanState =
  'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export type ActivationResult = 'activated' | 'stale' | 'not_eligible' | null;

export type ScanRecord = {
  id: string;
  repository_id: string;
  generation: string;
  state: ScanState;
  attempt: number;
  revision_selector: string;
  path_prefixes?: string[] | null;
  git_commit_oid: string | null;
  git_tree_oid: string | null;
  activation_result: ActivationResult;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

export type ScanProjectStatus =
  'ready' | 'solution' | 'invalid' | 'unsupported' | 'failed' | 'not_analyzed';

export type ScanProjectRecord = {
  project_id: string;
  project_label: string;
  status: ScanProjectStatus;
  snapshot_id: string | null;
  diagnostics: Array<{ code: string; message: string; path?: string }>;
};

export type ScanFilesPage = {
  items: Array<{
    path: string;
    content_hash: string;
    git_blob_oid: string;
    git_mode: '100644' | '100755';
  }>;
  total: number;
  nextOffset: number | null;
};

async function requestReadJson<T>(
  input: string,
  acceptStatus: number[] = [],
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiFailure(0, {
      error: {
        code: 'WORKSPACE_UNAVAILABLE',
        message: 'The local workspace is unavailable.',
      },
    });
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ApiFailure(response.status, undefined);
  }
  const ok = response.ok || acceptStatus.includes(response.status);
  if (!ok) {
    const body =
      typeof value === 'object' &&
      value !== null &&
      'error' in value &&
      typeof value.error === 'object' &&
      value.error !== null &&
      'code' in value.error &&
      'message' in value.error
        ? (value as ApiErrorBody)
        : undefined;
    throw new ApiFailure(response.status, body);
  }
  return value as T;
}

export function readHealth(): Promise<HealthStatus> {
  return requestReadJson<HealthStatus>('/api/health', [503]);
}

export function listAdminRepositories(): Promise<{ items: RepositoryItem[] }> {
  return requestReadJson<{ items: RepositoryItem[] }>('/api/repositories');
}

export function readRepositoryDetail(
  repositoryId: string,
): Promise<{ repository: RepositoryItem }> {
  return requestReadJson<{ repository: RepositoryItem }>(
    `/api/repositories/${encodeURIComponent(repositoryId)}`,
  );
}

export function readRepositoryScans(
  repositoryId: string,
): Promise<{ items: ScanRecord[] }> {
  return requestReadJson<{ items: ScanRecord[] }>(
    `/api/repositories/${encodeURIComponent(repositoryId)}/scans`,
  );
}

export function readScanDetail(scanId: string): Promise<{ scan: ScanRecord }> {
  return requestReadJson<{ scan: ScanRecord }>(
    `/api/scans/${encodeURIComponent(scanId)}`,
  );
}

export function readScanProjects(
  scanId: string,
): Promise<{ items: ScanProjectRecord[] }> {
  return requestReadJson<{ items: ScanProjectRecord[] }>(
    `/api/scans/${encodeURIComponent(scanId)}/projects`,
  );
}

export function readScanFiles(
  scanId: string,
  offset: number,
): Promise<ScanFilesPage> {
  return requestReadJson<ScanFilesPage>(
    `/api/scans/${encodeURIComponent(scanId)}/files?offset=${offset}`,
  );
}

async function requestMutationJson<T>(
  input: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    const init: RequestInit = {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
    };
    if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    response = await fetch(input, init);
  } catch {
    throw new ApiFailure(0, {
      error: {
        code: 'WORKSPACE_UNAVAILABLE',
        message: 'The local workspace is unavailable.',
      },
    });
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ApiFailure(response.status, undefined);
  }
  if (!response.ok) {
    const errBody =
      typeof value === 'object' &&
      value !== null &&
      'error' in value &&
      typeof value.error === 'object' &&
      value.error !== null &&
      'code' in value.error &&
      'message' in value.error
        ? (value as ApiErrorBody)
        : undefined;
    throw new ApiFailure(response.status, errBody);
  }
  return value as T;
}

export function registerAdminRepository(
  locator: string,
): Promise<{ repository: RepositoryItem }> {
  return requestMutationJson<{ repository: RepositoryItem }>(
    '/api/repositories',
    { locator },
  );
}

export function cloneAdminRepository(
  remoteUrl: string,
  name?: string,
): Promise<{ repository: RepositoryItem; commitId: string }> {
  return requestMutationJson<{ repository: RepositoryItem; commitId: string }>(
    '/api/repositories/clone',
    { remoteUrl, ...(name?.trim() ? { name: name.trim() } : {}) },
  );
}

export type PullRepositoryResult = {
  repositoryId: string;
  headBefore: string;
  headAfter: string;
  remoteHead: string;
  updated: boolean;
  fastForwarded: boolean;
};

export function pullAdminRepository(
  repositoryId: string,
): Promise<{ pull: PullRepositoryResult }> {
  return requestMutationJson<{ pull: PullRepositoryResult }>(
    `/api/repositories/${encodeURIComponent(repositoryId)}/pull`,
  );
}

export function queueRepositoryScan(
  repositoryId: string,
  revision: string,
  pathPrefixes?: readonly string[],
): Promise<{
  scan: { id: string; repositoryId: string; state: ScanState; reused: boolean };
}> {
  return requestMutationJson(
    `/api/repositories/${encodeURIComponent(repositoryId)}/scans`,
    {
      revision,
      ...(pathPrefixes && pathPrefixes.length > 0 ? { pathPrefixes } : {}),
    },
  );
}

export function cancelAdminScan(
  scanId: string,
): Promise<{ scan: { id: string; state: 'cancelled' } }> {
  return requestMutationJson(`/api/scans/${encodeURIComponent(scanId)}/cancel`);
}

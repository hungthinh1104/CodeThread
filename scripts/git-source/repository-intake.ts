import { analysisResourceLimits, isSnapshotPath } from '@codethread/code-model';
import { PROJECT_LIMITS } from '@codethread/symbol-indexer';
import { openRepository } from './repository.ts';
import { createTreeStore } from './tree-store.ts';
import { compareGitPaths } from './tree.ts';
import { supportedPath } from './inventory-query.ts';
import { GitSourceError } from './types.ts';
import type { GitSourceRequest } from './types.ts';
import {
  acquireRepositoryMetadata,
  materializePinnedInput,
} from './repository-metadata.ts';
import type { PinnedEntry, PinnedInput } from './repository-metadata.ts';

export type GitRepositoryRequest = Omit<GitSourceRequest, 'selectedPaths'> & {
  /** Explicit directory/file prefixes for bounded subsystem analysis on mega-repos. */
  pathPrefixes?: readonly string[];
};

const MAX_TREES = 8192;
const MAX_TREE_ENTRIES = 100000;
const MAX_TREE_VISITS = 16384;
const MAX_PATH_COMPONENTS = 64;
const MAX_SCOPED_PREFIXES = 64;

function normalizePathPrefixes(
  raw: readonly string[] | undefined,
): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > MAX_SCOPED_PREFIXES
  )
    throw new GitSourceError(
      'INVALID_SELECTION',
      'Scoped repository intake requires 1 to 64 valid path prefixes.',
    );
  const normalized = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string')
      throw new GitSourceError(
        'INVALID_SELECTION',
        'Path prefix must be a string.',
      );
    const cleaned = entry.replace(/\/+$/, '');
    if (!cleaned || !isSnapshotPath(cleaned))
      throw new GitSourceError(
        'INVALID_SELECTION',
        `Invalid repository path prefix: ${entry}`,
      );
    normalized.add(cleaned);
  }
  return Object.freeze([...normalized].sort(compareGitPaths));
}

function matchesPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) => path === prefix || path.startsWith(prefix + '/'),
  );
}

function shouldDescendDirectory(
  dirPath: string,
  prefixes: readonly string[],
): boolean {
  return prefixes.some(
    (prefix) =>
      dirPath === prefix ||
      dirPath.startsWith(prefix + '/') ||
      prefix.startsWith(dirPath + '/'),
  );
}

export async function acquireGitRepository(
  request: GitRepositoryRequest,
  sessionCheckpoint: () => void = () => {},
  hooks: {
    onPinned?: (pin: {
      commitId: string;
      rootTreeId: string;
      objectFormat: 'sha1' | 'sha256';
    }) => Promise<void> | void;
    onFilesAcquired?: (
      files: readonly PinnedInput[],
      sourcePaths: readonly string[],
    ) => Promise<void> | void;
  } = {},
) {
  const started = performance.now(),
    limits = analysisResourceLimits('repository');
  const scopedPrefixes = normalizePathPrefixes(request.pathPrefixes);
  const repository = await openRepository(request, [], {
    deadlineMs: limits.maxDeadlineMs,
    metadataBytes: 16 * 1024 * 1024,
    objectBytes: 1024 * 1024,
    blobBytes: limits.maxTotalBytes + PROJECT_LIMITS.maxMetadataBytes,
  });
  await hooks.onPinned?.({
    commitId: repository.commitId,
    rootTreeId: repository.rootTreeId,
    objectFormat: repository.objectFormat,
  });
  const checkpoint = () => {
    repository.reader.checkpoint();
    sessionCheckpoint();
  };
  const trees = createTreeStore(repository.reader, repository.objectFormat, {
    trees: MAX_TREES,
    treeEntries: MAX_TREE_ENTRIES,
    objectBytes: 1024 * 1024,
  });
  const pending = [{ path: '', oid: repository.rootTreeId, depth: 0 }];
  const entries = new Map<string, PinnedEntry>();
  const sources: PinnedEntry[] = [],
    excluded: { path: string; reason: 'symlink' | 'gitlink' }[] = [];
  const folded = new Set<string>();
  let visitedEntries = 0;
  for (let offset = 0; offset < pending.length;) {
    checkpoint();
    const batch = pending.slice(offset, offset + 32);
    await trees.load(batch.map((entry) => entry.oid));
    offset += batch.length;
    for (const current of batch)
      for (const entry of trees.get(current.oid)!) {
        if (++visitedEntries > MAX_TREE_ENTRIES)
          throw new GitSourceError(
            'RESOURCE_LIMIT',
            'Repository inventory exceeds its path-entry limit.',
          );
        if ((visitedEntries & 0xff) === 0) sessionCheckpoint();
        const isTree = entry.mode === '40000' || entry.mode === '040000';
        const isSpecial = entry.mode === '120000' || entry.mode === '160000';
        let name: string;
        try {
          name = new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true,
          }).decode(entry.name);
        } catch {
          if (scopedPrefixes && !matchesPrefix(current.path, scopedPrefixes))
            continue;
          throw new GitSourceError(
            'SOURCE_INVENTORY_INCOMPLETE',
            'A committed path has invalid UTF-8.',
          );
        }
        const path = current.path ? current.path + '/' + name : name;
        if (isTree) {
          if (scopedPrefixes && !shouldDescendDirectory(path, scopedPrefixes))
            continue;
          if (!supportedPath(path) || current.depth + 1 > MAX_PATH_COMPONENTS)
            throw new GitSourceError(
              'SOURCE_INVENTORY_INCOMPLETE',
              'A committed path is outside the supported inventory boundary.',
            );
          if (pending.length >= MAX_TREE_VISITS)
            throw new GitSourceError(
              'RESOURCE_LIMIT',
              'Repository inventory exceeds its tree-visit limit.',
            );
          pending.push({ path, oid: entry.oid, depth: current.depth + 1 });
        } else if (isSpecial) {
          if (scopedPrefixes && !matchesPrefix(path, scopedPrefixes)) continue;
          if (!supportedPath(path) || current.depth + 1 > MAX_PATH_COMPONENTS)
            throw new GitSourceError(
              'SOURCE_INVENTORY_INCOMPLETE',
              'A committed path is outside the supported inventory boundary.',
            );
          if (excluded.length >= limits.maxFiles)
            throw new GitSourceError(
              'RESOURCE_LIMIT',
              'Too many excluded nonregular entries.',
            );
          excluded.push({
            path,
            reason: entry.mode === '120000' ? 'symlink' : 'gitlink',
          });
        } else {
          const inScope =
            !scopedPrefixes || matchesPrefix(path, scopedPrefixes);
          const isMetadataFile =
            /(?:^|\/)(?:tsconfig(?:\.[^/]*)?\.json|package\.json|pnpm-workspace\.yaml)$/.test(
              path,
            );
          if (scopedPrefixes && !inScope && !isMetadataFile) continue;
          if (!supportedPath(path) || current.depth + 1 > MAX_PATH_COMPONENTS)
            throw new GitSourceError(
              'SOURCE_INVENTORY_INCOMPLETE',
              'A committed path is outside the supported inventory boundary.',
            );
          if (
            entries.has(path) ||
            (inScope && path.endsWith('.ts') && folded.has(path.toLowerCase()))
          )
            throw new GitSourceError(
              'INVALID_SELECTION',
              'Repository paths collide by case or identity.',
            );
          if (inScope && path.endsWith('.ts')) folded.add(path.toLowerCase());
          const item = { path, oid: entry.oid, mode: entry.mode };
          entries.set(path, item);
          if (inScope && path.endsWith('.ts')) {
            if (sources.length >= limits.maxFiles)
              throw new GitSourceError(
                'RESOURCE_LIMIT',
                scopedPrefixes
                  ? `Scoped selection exceeds ${limits.maxFiles} TypeScript files.`
                  : 'Whole-repository selection exceeds 1000 TypeScript files.',
              );
            sources.push(item);
          }
        }
      }
  }
  if (!sources.length)
    throw new GitSourceError(
      'INVALID_SELECTION',
      scopedPrefixes
        ? 'The scoped repository prefixes contain no regular .ts source.'
        : 'The pinned repository has no regular .ts source.',
    );
  checkpoint();
  sources.sort((a, b) => compareGitPaths(a.path, b.path));
  const resolveTreeEntry = scopedPrefixes
    ? async (targetPath: string): Promise<PinnedEntry | undefined> => {
        const parts = targetPath.split('/');
        if (parts.length === 0 || parts.length > MAX_PATH_COMPONENTS)
          return undefined;
        let treeOid = repository.rootTreeId;
        const decoder = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        });
        for (let i = 0; i < parts.length; i += 1) {
          checkpoint();
          if (!trees.has(treeOid)) await trees.load([treeOid]);
          const list = trees.get(treeOid);
          if (!list) return undefined;
          const segment = parts[i]!;
          const match = list.find((item) => {
            try {
              return decoder.decode(item.name) === segment;
            } catch {
              return false;
            }
          });
          if (!match) return undefined;
          if (i === parts.length - 1) {
            if (match.mode === '100644' || match.mode === '100755')
              return { path: targetPath, oid: match.oid, mode: match.mode };
            return undefined;
          }
          if (match.mode !== '40000' && match.mode !== '040000')
            return undefined;
          treeOid = match.oid;
        }
        return undefined;
      }
    : undefined;
  const metadata = await acquireRepositoryMetadata(
    entries,
    repository.reader,
    sources.map((entry) => entry.path),
    {
      pruneToActiveDirs: scopedPrefixes !== undefined,
      ...(resolveTreeEntry ? { resolveEntry: resolveTreeEntry } : {}),
    },
  );
  checkpoint();
  const blobs = await repository.reader.readObjects(
    sources.map((entry) => entry.oid),
    'blob',
    limits.maxFileBytes,
  );
  checkpoint();
  const sourceBytes = sources.reduce(
    (count, entry) => count + blobs.get(entry.oid)!.size,
    0,
  );
  if (sourceBytes > limits.maxTotalBytes)
    throw new GitSourceError(
      'RESOURCE_LIMIT',
      scopedPrefixes
        ? 'Scoped source selection exceeds 32 MiB.'
        : 'Whole-repository source exceeds 32 MiB.',
    );
  const files = Object.freeze(
    sources.map((entry) =>
      materializePinnedInput(entry, blobs.get(entry.oid)!.bytes),
    ),
  );
  checkpoint();
  const inputs = [...files, ...metadata].sort((a, b) =>
    compareGitPaths(a.path, b.path),
  );
  if (new Set(inputs.map((file) => file.path)).size !== inputs.length)
    throw new GitSourceError(
      'SOURCE_INVENTORY_INCOMPLETE',
      'Pinned source and metadata paths overlap.',
    );
  await hooks.onFilesAcquired?.(
    inputs,
    files.map((file) => file.path),
  );
  checkpoint();
  return Object.freeze({
    repositoryId: repository.repositoryId,
    commitId: repository.commitId,
    rootTreeId: repository.rootTreeId,
    objectFormat: repository.objectFormat,
    files,
    metadata,
    inventory: Object.freeze({
      complete: scopedPrefixes === undefined,
      ...(scopedPrefixes ? { scopedPrefixes } : {}),
      sourceFiles: files.length,
      sourceBytes,
      metadataFiles: metadata.length,
      excluded: Object.freeze(
        excluded.sort((a, b) => compareGitPaths(a.path, b.path)),
      ),
    }),
    statistics: repository.statistics(),
    durationMs: performance.now() - started,
  });
}

export type AcquiredGitRepository = Awaited<
  ReturnType<typeof acquireGitRepository>
>;

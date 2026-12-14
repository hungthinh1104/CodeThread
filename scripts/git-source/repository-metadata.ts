import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { isSnapshotPath } from '@codethread/code-model';
import { PROJECT_LIMITS } from '@codethread/symbol-indexer';
import type { ProjectEnvironment } from '@codethread/symbol-indexer';
import type { GitObjectReader } from './objects.ts';
import { GitSourceError } from './types.ts';
import { compareGitPaths } from './tree.ts';

export interface PinnedEntry {
  path: string;
  oid: string;
  mode: '100644' | '100755';
}
export type PinnedInput = ProjectEnvironment['files'][number] & {
  blobId: string;
  mode: '100644' | '100755';
};

const MAX_CONFIG_RELATIONS = 32;
const MAX_CONFIG_PATH_LENGTH = 1024;

export function materializePinnedInput(
  entry: PinnedEntry,
  bytes: Uint8Array,
): PinnedInput {
  return {
    path: entry.path,
    bytes: Uint8Array.from(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    blobId: entry.oid,
    mode: entry.mode,
  };
}

function relatedConfigurations(
  entry: PinnedEntry,
  bytes: Uint8Array,
): string[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new GitSourceError(
      'INVALID_SELECTION',
      'Pinned metadata is not valid UTF-8.',
    );
  }
  const raw = ts.parseConfigFileTextToJson(entry.path, text).config as
    Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return [];
  const related: string[] = [];
  const extensions =
    typeof raw.extends === 'string'
      ? [raw.extends]
      : Array.isArray(raw.extends)
        ? raw.extends
        : [];
  const references = Array.isArray(raw.references) ? raw.references : [];
  if (
    extensions.length > MAX_CONFIG_RELATIONS ||
    references.length > MAX_CONFIG_RELATIONS
  )
    return [];
  for (const value of extensions)
    if (
      typeof value === 'string' &&
      value.length <= MAX_CONFIG_PATH_LENGTH &&
      !value.includes('\\') &&
      /^\.\.?\//.test(value)
    ) {
      const path = posix.normalize(
        posix.join(posix.dirname(entry.path), value),
      );
      const candidate = path.endsWith('.json') ? path : path + '.json';
      if (candidate.endsWith('.json') && isSnapshotPath(candidate))
        related.push(candidate);
    }
  if (Array.isArray(raw.references))
    for (const reference of raw.references) {
      const value = (reference as { path?: unknown })?.path;
      if (
        typeof value !== 'string' ||
        value.length > MAX_CONFIG_PATH_LENGTH ||
        value.includes('\\') ||
        value.startsWith('/')
      )
        continue;
      const path = posix
        .normalize(posix.join(posix.dirname(entry.path), value))
        .replace(/\/+$/, '');
      const candidate = path.endsWith('.json')
        ? path
        : posix.join(path, 'tsconfig.json');
      if (candidate.endsWith('.json') && isSnapshotPath(candidate))
        related.push(candidate);
    }
  return related;
}

function activeSourceDirectories(sourcePaths: readonly string[]): Set<string> {
  const dirs = new Set<string>(['']);
  for (const filePath of sourcePaths) {
    let dir = posix.dirname(filePath);
    while (dir && dir !== '.' && !dirs.has(dir)) {
      dirs.add(dir);
      dir = posix.dirname(dir);
    }
  }
  return dirs;
}

const METADATA_PATTERN =
  /(?:^|\/)(?:tsconfig(?:\.[^/]*)?\.json|package\.json|pnpm-workspace\.yaml)$/;
const METADATA_PRUNE_THRESHOLD = 256;

/** Acquire only compiler/workspace metadata and its pinned relative configuration closure. */
export async function acquireRepositoryMetadata(
  entries: ReadonlyMap<string, PinnedEntry>,
  reader: GitObjectReader,
  sourcePaths?: readonly string[],
  options: {
    pruneToActiveDirs?: boolean;
    resolveEntry?: (path: string) => Promise<PinnedEntry | undefined>;
  } = {},
): Promise<readonly PinnedInput[]> {
  const knownEntries = new Map<string, PinnedEntry>(entries);
  const allMetadata = [...knownEntries.keys()].filter((path) =>
    METADATA_PATTERN.test(path),
  );
  const shouldPrune =
    sourcePaths !== undefined &&
    (options.pruneToActiveDirs === true ||
      allMetadata.length > METADATA_PRUNE_THRESHOLD);
  const activeDirs = shouldPrune
    ? activeSourceDirectories(sourcePaths)
    : undefined;
  const requested = new Set(
    allMetadata.filter((path) => {
      if (!activeDirs) return true;
      const dir = posix.dirname(path);
      return (
        dir === '.' ||
        activeDirs.has(dir) ||
        posix.basename(path) === 'pnpm-workspace.yaml'
      );
    }),
  );
  const collected = new Map<string, PinnedInput>();
  let totalBytes = 0;
  while (collected.size < requested.size) {
    if (requested.size > PROJECT_LIMITS.maxMetadataFiles)
      throw new GitSourceError(
        'RESOURCE_LIMIT',
        'Repository compiler metadata exceeds its file limit.',
      );
    const pending = [...requested]
      .filter((path) => !collected.has(path))
      .sort(compareGitPaths);
    const batch = await reader.readObjects(
      pending.map((path) => knownEntries.get(path)!.oid),
      'blob',
      1024 * 1024,
    );
    for (const path of pending) {
      const entry = knownEntries.get(path)!,
        bytes = batch.get(entry.oid)!.bytes;
      totalBytes += bytes.length;
      if (totalBytes > PROJECT_LIMITS.maxMetadataBytes)
        throw new GitSourceError(
          'RESOURCE_LIMIT',
          'Repository compiler metadata exceeds its byte limit.',
        );
      collected.set(path, materializePinnedInput(entry, bytes));
      if (path.endsWith('.json') && posix.basename(path) !== 'package.json')
        for (const related of relatedConfigurations(entry, bytes)) {
          let target = knownEntries.get(related);
          if (!target && options.resolveEntry) {
            target = await options.resolveEntry(related);
            if (target) knownEntries.set(related, target);
          }
          if (target) requested.add(related);
        }
    }
  }
  return Object.freeze(
    [...collected.values()].sort((a, b) => compareGitPaths(a.path, b.path)),
  );
}

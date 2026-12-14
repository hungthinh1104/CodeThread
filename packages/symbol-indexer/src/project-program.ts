import ts from 'typescript';
import { AnalysisError } from './analysis-types.js';
import type { PreparedFile } from './analysis-types.js';
import { hash } from './identity.js';
import {
  createProjectFilesystem,
  PROJECT_SOURCE_ROOT,
  PROJECT_LIBRARY_ROOT,
} from './project-filesystem.js';
import { parseProjectConfig } from './project-config.js';
import { prepareProjectEnvironment } from './project-input.js';
import { libraries } from './compiler-libraries.js';
import { analyzerBuildHash } from './analyzer-build.js';
import type {
  SessionAnalyzeRequest,
  SessionInitInput,
  WorkerInput,
} from './protocol.js';

const defaultOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: ts.ModuleDetectionKind.Force,
  strict: true,
  noEmit: true,
  allowJs: false,
  types: [],
  lib: ['lib.es2023.d.ts'],
};
function decode(file: PreparedFile) {
  const bytes = Buffer.from(file.base64, 'base64');
  if (bytes.length !== file.byteLength || hash(bytes) !== file.sha256)
    throw new AnalysisError('HASH_MISMATCH', 'Worker source identity mismatch');
  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  return { path: file.path, bytes, sha256: file.sha256, text };
}

/** One compiler program per context; project source redirects never emit or read disk outputs. */
export function buildCompilerProgram(input: WorkerInput) {
  const sources = input.files.map(decode),
    metadata = input.project?.metadata.map(decode) ?? [];
  const project = input.project;
  const workspaces = project
    ? prepareProjectEnvironment({
        files: [],
        metadata,
        workspacePackages: project.workspacePackages,
      }).workspacePackages
    : [];
  const initial = createProjectFilesystem(
    [...sources, ...metadata],
    workspaces,
  );
  const configured = project?.configPath
    ? parseProjectConfig(initial, project.configPath)
    : undefined;
  if (configured && (configured.diagnostics.length || !configured.parsed))
    throw new AnalysisError(
      'INVALID_COMPILER_OPTIONS',
      'Pinned project configuration is invalid',
    );
  const options = configured?.parsed?.options ?? defaultOptions;
  const roots = project
    ? project.rootPaths.map((path) => PROJECT_SOURCE_ROOT + '/' + path)
    : sources.map((file) => PROJECT_SOURCE_ROOT + '/' + file.path);
  const pinned = libraries(options.lib ?? [ts.getDefaultLibFileName(options)]);
  const filesystem = createProjectFilesystem(
    [...sources, ...metadata],
    workspaces,
    pinned.files,
  );
  const defaultLibrary = () =>
    PROJECT_LIBRARY_ROOT + '/' + ts.getDefaultLibFileName(options);
  let program: ts.Program;
  let dispose = () => {};
  if (project) {
    const cache = new Map<string, ts.ParsedCommandLine | undefined>();
    const getParsedCommandLine = (path: string) => {
      if (!cache.has(path))
        cache.set(path, parseProjectConfig(filesystem, path).parsed);
      return cache.get(path);
    };
    // TypeScript 6.0.3 forwards this documented watch-host hook to its compiler host.
    const host: ts.LanguageServiceHost &
      Pick<
        ts.WatchCompilerHost<ts.BuilderProgram>,
        'useSourceOfProjectReferenceRedirect'
      > = {
      ...filesystem.host,
      getCompilationSettings: () => ({ ...options, noEmit: true }),
      useCaseSensitiveFileNames: () => true,
      getScriptFileNames: () => roots,
      getScriptVersion: () => '1',
      getScriptSnapshot(path) {
        const text = filesystem.host.readFile(path);
        return text === undefined
          ? undefined
          : ts.ScriptSnapshot.fromString(text);
      },
      getDefaultLibFileName: defaultLibrary,
      readDirectory: (path, extensions, excludes, includes, depth) => [
        ...filesystem.host.readDirectory(
          path,
          extensions ?? ['.ts'],
          excludes,
          includes ?? ['**/*'],
          depth,
        ),
      ],
      getProjectReferences: () =>
        configured?.parsed?.projectReferences ??
        project.referencePaths.map((path) => ({
          path: PROJECT_SOURCE_ROOT + '/' + path,
        })),
      getParsedCommandLine,
      useSourceOfProjectReferenceRedirect: () => true,
    };
    const service = ts.createLanguageService(host);
    const result = service.getProgram();
    if (!result)
      throw new AnalysisError(
        'ANALYSIS_FAILED',
        'Project compiler returned no program',
      );
    program = result;
    dispose = () => service.dispose();
  } else {
    const host: ts.CompilerHost = {
      ...filesystem.host,
      getSourceFile(path, languageVersion) {
        const text = filesystem.host.readFile(path);
        return text === undefined
          ? undefined
          : ts.createSourceFile(path, text, languageVersion, true);
      },
      getCanonicalFileName: (path) => path,
      readDirectory: (path, extensions, excludes, includes, depth) => [
        ...filesystem.host.readDirectory(
          path,
          extensions,
          excludes,
          includes,
          depth,
        ),
      ],
      useCaseSensitiveFileNames: () => true,
      getDefaultLibFileName: defaultLibrary,
      getDefaultLibLocation: () => PROJECT_LIBRARY_ROOT,
      getNewLine: () => '\n',
      writeFile: () => {
        throw new Error('Compiler emission is disabled');
      },
      resolveModuleNames(names, containingFile) {
        return names.map((name) => {
          if (!/^\.\.?\//.test(name) || name.includes('\\')) return undefined;
          const result = ts.resolveModuleName(
            name,
            containingFile,
            options,
            host,
          ).resolvedModule;
          return result &&
            result.resolvedFileName.startsWith(PROJECT_SOURCE_ROOT + '/') &&
            filesystem.files.has(result.resolvedFileName)
            ? result
            : undefined;
        });
      },
    };
    program = ts.createProgram(roots, options, host);
  }
  return { program, buildHash: pinned.buildHash, dispose };
}

export interface SessionProgramCache {
  readonly buildHash: string;
  readonly files: readonly PreparedFile[];
  buildContextProgram(request: SessionAnalyzeRequest): {
    program: ts.Program;
    buildHash: string;
    dispose: () => void;
  };
  dispose(): void;
}

/** Reuses verified source/metadata decoding, compiler libs, and parsed ASTs across one repository session. */
export function createSessionProgramCache(
  init: SessionInitInput,
): SessionProgramCache {
  const sources = init.files.map((file) => {
    const decoded = decode(file);
    return { path: decoded.path, text: decoded.text };
  });
  const metadata = init.metadata.map(decode);
  const workspaces = prepareProjectEnvironment({
    files: [],
    metadata,
    workspacePackages: init.workspacePackages,
  }).workspacePackages;
  const metadataText = metadata.map((file) => ({
    path: file.path,
    text: file.text,
  }));
  const allInputs = [...sources, ...metadataText];
  const fileHeaders: readonly PreparedFile[] = init.files.map((file) => ({
    path: file.path,
    sha256: file.sha256,
    byteLength: file.byteLength,
    base64: '',
  }));
  const baseFs = createProjectFilesystem(allInputs, workspaces);
  const buildHash = analyzerBuildHash();
  const snapshots = new Map<string, ts.IScriptSnapshot>();
  for (const [path, text] of baseFs.files) {
    snapshots.set(path, ts.ScriptSnapshot.fromString(text));
  }
  const libCache = new Map<
    string,
    {
      filesystem: ReturnType<typeof createProjectFilesystem>;
      snapshots: Map<string, ts.IScriptSnapshot>;
    }
  >();
  const configCache = new Map<string, ReturnType<typeof parseProjectConfig>>();
  const registry = ts.createDocumentRegistry(true, PROJECT_SOURCE_ROOT);
  let retainedService: ts.LanguageService | undefined;

  function getLibraries(requested: readonly string[]) {
    const key = [...requested].sort().join('\0');
    let cached = libCache.get(key);
    if (!cached) {
      const loaded = libraries(requested, buildHash);
      const libSnapshots = new Map<string, ts.IScriptSnapshot>();
      for (const [path, text] of loaded.files) {
        libSnapshots.set(path, ts.ScriptSnapshot.fromString(text));
      }
      const filesystem = createProjectFilesystem(
        allInputs,
        workspaces,
        loaded.files,
      );
      cached = { filesystem, snapshots: libSnapshots };
      libCache.set(key, cached);
    }
    return cached;
  }

  function getConfig(configPath: string) {
    let cached = configCache.get(configPath);
    if (!cached) {
      cached = parseProjectConfig(baseFs, configPath);
      configCache.set(configPath, cached);
    }
    return cached;
  }

  return {
    buildHash,
    files: fileHeaders,
    buildContextProgram(request: SessionAnalyzeRequest) {
      const configured = request.configPath
        ? getConfig(request.configPath)
        : undefined;
      if (configured && (configured.diagnostics.length || !configured.parsed))
        throw new AnalysisError(
          'INVALID_COMPILER_OPTIONS',
          'Pinned project configuration is invalid',
        );
      const options = configured?.parsed?.options ?? defaultOptions;
      const roots = request.rootPaths.map(
        (path) => PROJECT_SOURCE_ROOT + '/' + path,
      );
      const requestedLibs = options.lib ?? [ts.getDefaultLibFileName(options)];
      const pinned = getLibraries(requestedLibs);
      const filesystem = pinned.filesystem;
      const defaultLibrary = () =>
        PROJECT_LIBRARY_ROOT + '/' + ts.getDefaultLibFileName(options);
      const parsedRefCache = new Map<
        string,
        ts.ParsedCommandLine | undefined
      >();
      const getParsedCommandLine = (path: string) => {
        if (!parsedRefCache.has(path)) {
          const normalized = path.startsWith(PROJECT_SOURCE_ROOT + '/')
            ? path.slice(PROJECT_SOURCE_ROOT.length + 1)
            : path;
          parsedRefCache.set(
            path,
            configCache.has(normalized)
              ? configCache.get(normalized)!.parsed
              : parseProjectConfig(filesystem, path).parsed,
          );
        }
        return parsedRefCache.get(path);
      };
      const host: ts.LanguageServiceHost &
        Pick<
          ts.WatchCompilerHost<ts.BuilderProgram>,
          'useSourceOfProjectReferenceRedirect'
        > = {
        ...filesystem.host,
        getCompilationSettings: () => ({ ...options, noEmit: true }),
        useCaseSensitiveFileNames: () => true,
        getScriptFileNames: () => roots,
        getScriptVersion: () => '1',
        getScriptSnapshot(path) {
          const canonical = filesystem.canonical(path);
          const cached =
            snapshots.get(canonical) ?? pinned.snapshots.get(canonical);
          if (cached) return cached;
          const text = filesystem.host.readFile(path);
          return text === undefined
            ? undefined
            : ts.ScriptSnapshot.fromString(text);
        },
        getDefaultLibFileName: defaultLibrary,
        readDirectory: (path, extensions, excludes, includes, depth) => [
          ...filesystem.host.readDirectory(
            path,
            extensions ?? ['.ts'],
            excludes,
            includes ?? ['**/*'],
            depth,
          ),
        ],
        getProjectReferences: () =>
          configured?.parsed?.projectReferences ??
          request.referencePaths.map((path) => ({
            path: PROJECT_SOURCE_ROOT + '/' + path,
          })),
        getParsedCommandLine,
        useSourceOfProjectReferenceRedirect: () => true,
      };
      const service = ts.createLanguageService(host, registry);
      const program = service.getProgram();
      if (retainedService) {
        retainedService.dispose();
        retainedService = undefined;
      }
      if (!program) {
        service.dispose();
        throw new AnalysisError(
          'ANALYSIS_FAILED',
          'Project compiler returned no program',
        );
      }
      // Keep this service alive until the next context acquires shared ASTs from the registry.
      retainedService = service;
      return { program, buildHash, dispose: () => {} };
    },
    dispose() {
      if (retainedService) {
        retainedService.dispose();
        retainedService = undefined;
      }
    },
  };
}

import { getHeapStatistics } from 'node:v8';
import { analysisResourceLimits } from '@codethread/code-model';
import type { AnalysisFacts } from '@codethread/code-model';
import type {
  SessionAnalyzeRequest,
  SessionInitInput,
  SessionWorkerMessage,
  SessionWorkerResponse,
  WorkerInput,
  WorkerOutput,
} from './protocol.js';
import { ANALYZER_VERSION, AnalysisError } from './analysis-types.js';
import { identity } from './identity.js';
import { extractFacts } from './extract.js';
import {
  buildCompilerProgram,
  createSessionProgramCache,
} from './project-program.js';
import type { SessionProgramCache } from './project-program.js';
import { PROJECT_SOURCE_ROOT } from './project-filesystem.js';

const sourceRoot = PROJECT_SOURCE_ROOT + '/';
const now = () => Number(process.hrtime.bigint()) / 1_000_000;

function analyzeCompiled(
  compiled: {
    program: import('typescript').Program;
    buildHash: string;
    dispose: () => void;
  },
  compilerMs: number,
  params: {
    resourceProfile: WorkerInput['resourceProfile'];
    repositoryId: string;
    sourceFingerprint: string;
    configurationHash: string;
    files: readonly WorkerInput['files'][number][];
    isProject: boolean;
  },
): WorkerOutput {
  const limits = analysisResourceLimits(params.resourceProfile);
  try {
    const program = compiled.program;
    const contextErrors = [
      ...program.getOptionsDiagnostics(),
      ...program.getGlobalDiagnostics(),
    ];
    if (!params.isProject && contextErrors.length)
      return {
        ok: false,
        code: 'COMPILER_INTEGRITY',
        message: 'The pinned compiler environment is incomplete',
      };
    const syntax = program.getSyntacticDiagnostics();
    if (syntax.length) {
      const sourcePath = syntax
        .find((item) => item.file?.fileName.startsWith(sourceRoot))
        ?.file?.fileName.slice(sourceRoot.length);
      return {
        ok: false,
        code: 'MALFORMED_SOURCE',
        message: 'A source file contains invalid TypeScript syntax',
        ...(sourcePath === undefined ? {} : { sourcePath }),
      };
    }
    const programFiles = new Set(
      program.getSourceFiles().map((file) => file.fileName),
    );
    const admitted = params.isProject
      ? params.files.filter((file) => programFiles.has(sourceRoot + file.path))
      : params.files;
    const identityParts = {
      repositoryId: params.repositoryId,
      sourceFingerprint: params.sourceFingerprint,
      analyzerVersion: ANALYZER_VERSION,
      analyzerBuildHash: compiled.buildHash,
      configurationHash: params.configurationHash,
    };
    const snapshotId = identity('snapshot', identityParts);
    const facts: AnalysisFacts = {
      snapshotId,
      identity: identityParts,
      files: admitted.map((file) => ({
        snapshotId,
        id: identity('file', [snapshotId, file.path]),
        path: file.path,
        contentHash: file.sha256,
        byteLength: file.byteLength,
      })),
      symbols: [],
      relations: [],
      evidenceRefs: [],
      diagnostics: [],
      observations: [],
      coverageByCapability: {
        'declarations.v1': 'not_analyzed',
        'relationships.v1': 'not_analyzed',
        'imports.v1': 'not_analyzed',
        'references.v1': 'not_analyzed',
        'test_behavior.v1': 'not_analyzed',
      },
      counts: {
        files: admitted.length,
        declarations: 0,
        callSites: 0,
        exact: 0,
        unresolved: 0,
        ambiguous: 0,
        unsupported: 0,
        notAnalyzedInputs: admitted.length,
      },
    };

    const extractionStarted = now();
    const result = extractFacts(
      program,
      facts,
      sourceRoot,
      limits,
      params.isProject,
    );
    if (result.ok)
      return {
        ...result,
        phaseTimings: {
          compilerMs,
          extractionMs: now() - extractionStarted,
        },
        ...(params.isProject
          ? {
              contextDiagnostics: contextErrors
                .slice(0, 100)
                .map((item) => ({
                  code: 'TS_' + item.code,
                  message:
                    'TypeScript project context diagnostic ' + item.code + '.',
                }))
                .concat(result.contextDiagnostics ?? []),
            }
          : {}),
      };
    return result;
  } finally {
    compiled.dispose();
  }
}

function analyze(input: WorkerInput): WorkerOutput {
  const limits = analysisResourceLimits(input.resourceProfile);
  if (
    getHeapStatistics().heap_size_limit > input.heapLimitBytes ||
    input.heapLimitBytes > limits.maxHeapMiB * 1024 * 1024
  )
    return {
      ok: false,
      code: 'RESOURCE_LIMIT',
      message: 'V8 heap exceeds the configured limit',
    };
  const compilerStarted = now();
  const compiled = buildCompilerProgram(input);
  const compilerMs = now() - compilerStarted;
  return analyzeCompiled(compiled, compilerMs, {
    resourceProfile: input.resourceProfile,
    repositoryId: input.repositoryId,
    sourceFingerprint: input.sourceFingerprint,
    configurationHash: input.configurationHash,
    files: input.files,
    isProject: !!input.project,
  });
}

function toFailure(error: unknown): Extract<WorkerOutput, { ok: false }> {
  return error instanceof AnalysisError
    ? {
        ok: false,
        code: error.code,
        message: error.message,
        ...(error.sourcePath === undefined
          ? {}
          : { sourcePath: error.sourcePath }),
      }
    : {
        ok: false,
        code: 'ANALYSIS_FAILED',
        message: 'The compiler failed without producing a result',
      };
}

function runSessionLoop(): void {
  const maxRequestBytes = analysisResourceLimits('repository').maxRequestBytes;
  let buffer = '',
    lineBytes = 0;
  let initMeta:
    | Pick<
        SessionInitInput,
        'resourceProfile' | 'repositoryId' | 'sourceFingerprint'
      >
    | undefined;
  let cache: SessionProgramCache | undefined;

  const writeResponse = (response: SessionWorkerResponse) => {
    process.stdout.write(JSON.stringify(response) + '\n');
  };

  const handleLine = (line: string) => {
    if (!line) return;
    let message: SessionWorkerMessage;
    try {
      message = JSON.parse(line) as SessionWorkerMessage;
    } catch {
      writeResponse({
        type: 'init',
        ok: false,
        code: 'ANALYSIS_FAILED',
        message: 'Invalid session request',
      });
      process.exit(1);
    }
    if (message.type === 'close') {
      cache?.dispose();
      process.exit(0);
    }
    if (message.type === 'init') {
      try {
        const limits = analysisResourceLimits(message.resourceProfile);
        if (
          getHeapStatistics().heap_size_limit > message.heapLimitBytes ||
          message.heapLimitBytes > limits.maxHeapMiB * 1024 * 1024
        ) {
          writeResponse({
            type: 'init',
            ok: false,
            code: 'RESOURCE_LIMIT',
            message: 'V8 heap exceeds the configured limit',
          });
          process.exit(0);
        }
        cache?.dispose();
        cache = createSessionProgramCache(message);
        initMeta = {
          resourceProfile: message.resourceProfile,
          repositoryId: message.repositoryId,
          sourceFingerprint: message.sourceFingerprint,
        };
        if (cache.buildHash !== message.analyzerBuildHash) {
          writeResponse({
            type: 'init',
            ok: false,
            code: 'ANALYZER_BUILD_MISMATCH',
            message: 'Analyzer build identity did not match worker',
          });
          process.exit(0);
        }
        writeResponse({ type: 'init', ok: true });
      } catch (error) {
        const failure = toFailure(error);
        writeResponse({ type: 'init', ...failure });
        process.exit(0);
      }
      return;
    }
    if (message.type === 'analyze') {
      const req: SessionAnalyzeRequest = message;
      if (!cache || !initMeta) {
        writeResponse({
          type: 'result',
          id: req.id,
          output: {
            ok: false,
            code: 'ANALYSIS_FAILED',
            message: 'Session worker was not initialized',
          },
        });
        return;
      }
      try {
        const compilerStarted = now();
        const compiled = cache.buildContextProgram(req);
        const compilerMs = now() - compilerStarted;
        const result = analyzeCompiled(compiled, compilerMs, {
          resourceProfile: initMeta.resourceProfile,
          repositoryId: initMeta.repositoryId,
          sourceFingerprint: initMeta.sourceFingerprint,
          configurationHash: req.configurationHash,
          files: cache.files,
          isProject: true,
        });
        const peakRssBytes = process.resourceUsage().maxRSS * 1024;
        writeResponse({
          type: 'result',
          id: req.id,
          output: result.ok
            ? { ...result, workerPeakRssBytes: peakRssBytes }
            : result,
        });
      } catch (error) {
        writeResponse({
          type: 'result',
          id: req.id,
          output: toFailure(error),
        });
      }
    }
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    lineBytes += Buffer.byteLength(chunk);
    if (lineBytes > maxRequestBytes) process.exit(2);
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      lineBytes = Buffer.byteLength(buffer);
      handleLine(line);
      index = buffer.indexOf('\n');
    }
  });
  process.stdin.on('end', () => {
    if (buffer.trim()) handleLine(buffer.trim());
    cache?.dispose();
  });
}

if (process.argv.includes('--session')) {
  runSessionLoop();
} else {
  let request = '',
    requestBytes = 0;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    requestBytes += Buffer.byteLength(chunk);
    if (requestBytes > analysisResourceLimits('repository').maxRequestBytes)
      process.exit(2);
    request += chunk;
  });
  process.stdin.on('end', () => {
    try {
      const input = JSON.parse(request) as WorkerInput;
      if (
        requestBytes >
        analysisResourceLimits(input.resourceProfile).maxRequestBytes
      )
        throw new AnalysisError(
          'RESOURCE_LIMIT',
          'Compiler request exceeds its profile',
        );
      const result = analyze(input);
      const encoded = JSON.stringify(result);
      const peakRssBytes = process.resourceUsage().maxRSS * 1024;
      const suffix = ',"workerPeakRssBytes":' + peakRssBytes + '}';
      process.stdout.write(result.ok ? encoded.slice(0, -1) + suffix : encoded);
    } catch (error) {
      process.stdout.write(JSON.stringify(toFailure(error)));
    }
  });
}

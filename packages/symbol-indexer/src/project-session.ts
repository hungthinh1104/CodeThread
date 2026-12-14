import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  analysisResourceLimits,
  createSourcePositionIndex,
  idSchema,
} from '@codethread/code-model';
import type {
  AnalysisFacts,
  SourcePositionIndex,
  VerifiedSourceReader,
} from '@codethread/code-model';
import { ANALYZER_VERSION, AnalysisError } from './analysis-types.js';
import type {
  AnalysisErrorCode,
  AnalysisSnapshot,
  PreparedFile,
} from './analysis-types.js';
import { analyzerBuildHash } from './analyzer-build.js';
import { prepareProjectEnvironment } from './project-input.js';
import { planRepositoryProjects } from './project-plan.js';
import type {
  ProjectAnalysisSession,
  ProjectAnalysisSessionInput,
  RepositoryProject,
} from './project-types.js';
import type {
  SessionInitInput,
  SessionWorkerResponse,
  WorkerInput,
  WorkerOutput,
} from './protocol.js';
import { workerEnvironment } from './run-worker.js';
import { verifyFacts } from './verify.js';

const VALID_ERROR_CODES = new Set<AnalysisErrorCode>([
  'INVALID_MANIFEST',
  'HASH_MISMATCH',
  'INVALID_ENCODING',
  'INVALID_COMPILER_OPTIONS',
  'RESOURCE_LIMIT',
  'ANALYSIS_TIMEOUT',
  'ANALYSIS_FAILED',
  'MALFORMED_SOURCE',
  'COMPILER_INTEGRITY',
  'ANALYZER_BUILD_MISMATCH',
  'CANCELLED',
]);

function coerceError(output: {
  code: unknown;
  message: unknown;
  sourcePath?: string;
}): AnalysisError {
  const code =
    typeof output.code === 'string' &&
    VALID_ERROR_CODES.has(output.code as AnalysisErrorCode)
      ? (output.code as AnalysisErrorCode)
      : 'ANALYSIS_FAILED';
  const message =
    typeof output.message === 'string' && output.message.length > 0
      ? output.message.slice(0, 512)
      : 'Analysis process failed';
  return new AnalysisError(code, message, output.sourcePath);
}

function freeze(value: unknown): void {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
}

interface LazySource {
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly positions: SourcePositionIndex;
}

function makeLazySource(bytes: Uint8Array, text: string): LazySource {
  let cached: SourcePositionIndex | undefined;
  return {
    bytes,
    text,
    get positions() {
      return (cached ??= createSourcePositionIndex(text));
    },
  };
}

function createSourceReader(
  facts: AnalysisFacts,
  sources: ReadonlyMap<string, LazySource>,
): VerifiedSourceReader {
  const byId = new Map(
    facts.evidenceRefs.map((evidence) => [evidence.id, evidence]),
  );
  const files = new Map(facts.files.map((file) => [file.id, file]));
  return Object.freeze({
    readFile(fileId: string) {
      const file = files.get(fileId.toLowerCase());
      const retained = file && sources.get(file.path);
      return retained ? Uint8Array.from(retained.bytes) : null;
    },
    readEvidence(evidenceId: string) {
      const evidence = byId.get(evidenceId.toLowerCase());
      const unavailable = (
        code:
          | 'EVIDENCE_NOT_FOUND'
          | 'SOURCE_UNAVAILABLE'
          | 'HASH_MISMATCH'
          | 'INVALID_ENCODING'
          | 'EVIDENCE_TOO_LARGE',
      ) => ({
        status: 'unavailable' as const,
        snapshotId: facts.snapshotId,
        evidenceId,
        code,
      });
      if (!evidence) return unavailable('EVIDENCE_NOT_FOUND');
      const file = files.get(evidence.fileId);
      const source = file && sources.get(file.path);
      if (!file || !source) return unavailable('SOURCE_UNAVAILABLE');
      if (
        file.contentHash !== evidence.contentHash ||
        createHash('sha256').update(source.bytes).digest('hex') !==
          evidence.contentHash
      )
        return unavailable('HASH_MISMATCH');
      if (!source.positions.validateRange(evidence.range))
        return unavailable('SOURCE_UNAVAILABLE');
      if (evidence.range.end.offset - evidence.range.start.offset > 65536)
        return unavailable('EVIDENCE_TOO_LARGE');
      return {
        status: 'available' as const,
        evidence,
        filePath: file.path,
        text: source.text.slice(
          evidence.range.start.offset,
          evidence.range.end.offset,
        ),
      };
    },
  });
}

interface PendingRequest {
  resolve: (value: { response: SessionWorkerResponse; bytes: number }) => void;
  reject: (error: AnalysisError) => void;
  cleanup: () => void;
}

/**
 * Reusable single-repository worker session.
 * Verifies pinned inputs once, reuses parsed TypeScript ASTs across project contexts,
 * and enforces per-context bounds and cancellation while preserving snapshot isolation.
 */
export function createProjectAnalysisSession(
  input: ProjectAnalysisSessionInput,
): ProjectAnalysisSession {
  const prepStarted = Date.now();
  const limits = analysisResourceLimits('repository');
  if (!idSchema.safeParse(input.repositoryId).success)
    throw new AnalysisError('INVALID_MANIFEST', 'Invalid repository identity');
  const heapLimitMiB = input.heapLimitMiB ?? limits.maxHeapMiB;
  if (
    !Number.isInteger(heapLimitMiB) ||
    heapLimitMiB < 16 ||
    heapLimitMiB > limits.maxHeapMiB
  )
    throw new AnalysisError(
      'INVALID_MANIFEST',
      'Invalid analysis heap ceiling',
    );
  const repositoryId = idSchema.parse(input.repositoryId);
  const prepared = prepareProjectEnvironment(input);
  const plan = input.plan ?? planRepositoryProjects(input);
  const buildHash = analyzerBuildHash();
  const preparedFiles: PreparedFile[] = [];
  const sources = new Map<string, LazySource>();
  for (const file of prepared.files) {
    preparedFiles.push({
      path: file.path,
      sha256: file.sha256,
      byteLength: file.bytes.byteLength,
      base64: Buffer.from(file.bytes).toString('base64'),
    });
    sources.set(file.path, makeLazySource(file.bytes, file.text));
  }
  const preparedMetadata: PreparedFile[] = prepared.metadata.map((file) => ({
    path: file.path,
    sha256: file.sha256,
    byteLength: file.bytes.byteLength,
    base64: Buffer.from(file.bytes).toString('base64'),
  }));
  const sha = (value: string) =>
    createHash('sha256').update(value).digest('hex');
  const sourceFingerprint = sha(
    JSON.stringify({
      version: 1,
      files: preparedFiles.map(({ path, sha256, byteLength }) => ({
        path,
        sha256,
        byteLength,
      })),
    }),
  );
  const metadataDigestEntries = preparedMetadata.map(({ path, sha256 }) => ({
    path,
    sha256,
  }));
  const initMessage: SessionInitInput = {
    type: 'init',
    resourceProfile: 'repository',
    heapLimitBytes: heapLimitMiB * 1024 * 1024,
    repositoryId,
    sourceFingerprint,
    analyzerBuildHash: buildHash,
    files: preparedFiles,
    metadata: preparedMetadata,
    workspacePackages: prepared.workspacePackages,
  };
  const initPayload = JSON.stringify(initMessage) + '\n';
  const sessionPrepMs = Date.now() - prepStarted;
  let prepReported = false;

  let child: ChildProcessWithoutNullStreams | undefined;
  let stdoutChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderr = '';
  let pending: PendingRequest | undefined;
  let closed = false;
  let nextRequestId = 1;
  let requestChain: Promise<void> = Promise.resolve();

  function killChild() {
    if (!child) return;
    const current = child;
    child = undefined;
    stdoutChunks = [];
    stdoutBytes = 0;
    stderr = '';
    try {
      current.kill('SIGKILL');
    } catch {
      // Child already exited.
    }
  }

  function failPending(error: AnalysisError) {
    const current = pending;
    if (!current) return;
    pending = undefined;
    current.cleanup();
    current.reject(error);
  }

  function deliverLine(line: Buffer) {
    const current = pending;
    if (!current) return;
    pending = undefined;
    current.cleanup();
    try {
      const response = JSON.parse(
        line.toString('utf8'),
      ) as SessionWorkerResponse;
      current.resolve({ response, bytes: line.length });
    } catch {
      killChild();
      current.reject(
        new AnalysisError(
          'ANALYSIS_FAILED',
          'Invalid analysis process response',
        ),
      );
    }
  }

  function startChild(): ChildProcessWithoutNullStreams {
    const env = workerEnvironment();
    const semiSpace = heapLimitMiB >= 64 ? 8 : 1;
    const oldSpace = heapLimitMiB - 3 * semiSpace;
    const proc = spawn(
      process.execPath,
      [
        `--max-old-space-size=${oldSpace}`,
        `--max-semi-space-size=${semiSpace}`,
        fileURLToPath(new URL('./worker.js', import.meta.url)),
        '--session',
      ],
      { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    stdoutChunks = [];
    stdoutBytes = 0;
    stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      if (child !== proc) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > limits.maxResponseBytes) {
        killChild();
        failPending(
          new AnalysisError(
            'RESOURCE_LIMIT',
            'Analysis result exceeded the IPC limit',
          ),
        );
        return;
      }
      let offset = 0;
      let newline = chunk.indexOf(0x0a, offset);
      if (newline === -1) {
        stdoutChunks.push(chunk);
        return;
      }
      while (newline !== -1 && child === proc) {
        const segment = chunk.subarray(offset, newline);
        const line =
          stdoutChunks.length > 0
            ? Buffer.concat([...stdoutChunks, segment])
            : segment;
        stdoutChunks = [];
        offset = newline + 1;
        stdoutBytes = chunk.length - offset;
        deliverLine(line);
        newline = chunk.indexOf(0x0a, offset);
      }
      if (child === proc && offset < chunk.length) {
        const rest = chunk.subarray(offset);
        stdoutChunks = [rest];
        stdoutBytes = rest.length;
      } else if (child === proc) {
        stdoutChunks = [];
        stdoutBytes = 0;
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192)
        stderr += chunk.toString('utf8').slice(0, 8192 - stderr.length);
    });
    proc.stdin.on('error', () => {
      // Child may exit before consuming input.
    });
    proc.on('error', () => {
      if (child !== proc) return;
      killChild();
      failPending(
        new AnalysisError(
          'ANALYSIS_FAILED',
          'Unable to start the analysis process',
        ),
      );
    });
    proc.on('close', (code) => {
      if (child !== proc) return;
      const errText = stderr;
      child = undefined;
      stdoutChunks = [];
      stdoutBytes = 0;
      stderr = '';
      if (pending) {
        failPending(
          new AnalysisError(
            /heap out of memory|allocation failed/i.test(errText)
              ? 'RESOURCE_LIMIT'
              : code === 2
                ? 'RESOURCE_LIMIT'
                : 'ANALYSIS_FAILED',
            'Analysis process terminated',
          ),
        );
      }
    });
    child = proc;
    return proc;
  }

  function sendAndWait(
    proc: ChildProcessWithoutNullStreams,
    payload: string,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<{ response: SessionWorkerResponse; bytes: number }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new AnalysisError('CANCELLED', 'Analysis cancelled'));
        return;
      }
      if (remainingMs <= 0) {
        reject(
          new AnalysisError('ANALYSIS_TIMEOUT', 'Analysis deadline exceeded'),
        );
        return;
      }
      if (Buffer.byteLength(payload) > limits.maxRequestBytes) {
        reject(
          new AnalysisError(
            'RESOURCE_LIMIT',
            'Analysis request exceeded the IPC limit',
          ),
        );
        return;
      }
      const onAbort = () => {
        killChild();
        failPending(new AnalysisError('CANCELLED', 'Analysis cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        killChild();
        failPending(
          new AnalysisError('ANALYSIS_TIMEOUT', 'Analysis deadline exceeded'),
        );
      }, remainingMs);
      pending = {
        resolve,
        reject,
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      proc.stdin.write(payload);
    });
  }

  async function ensureWorker(
    deadlineAt: number,
    signal?: AbortSignal,
  ): Promise<ChildProcessWithoutNullStreams> {
    if (child) return child;
    const proc = startChild();
    const remaining = Math.floor(deadlineAt - performance.now());
    const { response } = await sendAndWait(
      proc,
      initPayload,
      remaining,
      signal,
    );
    if (response.type !== 'init' || !response.ok) {
      killChild();
      if (response.type === 'init' && !response.ok) throw coerceError(response);
      throw new AnalysisError(
        'ANALYSIS_FAILED',
        'Session worker failed initialization',
      );
    }
    return proc;
  }

  return Object.freeze({
    plan,
    repositoryId,
    async analyzeContext(
      context: RepositoryProject,
      deadlineAt: number,
      signal?: AbortSignal,
    ): Promise<AnalysisSnapshot> {
      if (closed)
        throw new AnalysisError(
          'ANALYSIS_FAILED',
          'Project analysis session is closed',
        );
      if (signal?.aborted)
        throw new AnalysisError('CANCELLED', 'Analysis cancelled');
      const started = Date.now();
      const remainingBefore = Math.floor(deadlineAt - performance.now());
      if (remainingBefore < 1)
        throw new AnalysisError(
          'ANALYSIS_TIMEOUT',
          'Project analysis deadline exceeded',
        );
      const configurationHash = sha(
        JSON.stringify({
          profile: 'ct-project-context-v1',
          configPath: context.configPath,
          rootPaths: context.rootPaths,
          referencePaths: context.referencePaths,
          metadata: metadataDigestEntries,
          workspacePackages: prepared.workspacePackages,
        }),
      );
      const inputPreparationMs = prepReported ? 0 : sessionPrepMs;
      prepReported = true;
      const workerStarted = Date.now();
      const runExclusive = <T>(work: () => Promise<T>): Promise<T> => {
        const next = requestChain.then(work, work);
        requestChain = next.then(
          () => {},
          () => {},
        );
        return next;
      };
      const {
        response,
        bytes: outputBytes,
        requestId,
      } = await runExclusive(async () => {
        if (closed)
          throw new AnalysisError(
            'ANALYSIS_FAILED',
            'Project analysis session is closed',
          );
        if (signal?.aborted)
          throw new AnalysisError('CANCELLED', 'Analysis cancelled');
        const proc = await ensureWorker(deadlineAt, signal);
        const id = nextRequestId++;
        const remaining = Math.floor(deadlineAt - performance.now());
        const payload =
          JSON.stringify({
            type: 'analyze',
            id,
            configurationHash,
            configPath: context.configPath,
            rootPaths: [...context.rootPaths],
            referencePaths: [...context.referencePaths],
          }) + '\n';
        const waited = await sendAndWait(proc, payload, remaining, signal);
        return { ...waited, requestId: id };
      });
      if (response.type !== 'result' || response.id !== requestId) {
        killChild();
        throw new AnalysisError(
          'ANALYSIS_FAILED',
          'Unexpected session worker response',
        );
      }
      const output: WorkerOutput = response.output;
      if (
        !output ||
        typeof output !== 'object' ||
        typeof output.ok !== 'boolean'
      )
        throw new AnalysisError(
          'ANALYSIS_FAILED',
          'Invalid analysis process response',
        );
      if (!output.ok) {
        if (output.sourcePath !== undefined && !sources.has(output.sourcePath))
          throw new AnalysisError(
            'ANALYSIS_FAILED',
            'Analysis process returned an unknown source path',
          );
        throw coerceError(output);
      }
      const workerElapsedMs = Date.now() - workerStarted;
      const phaseTimings = output.phaseTimings;
      if (
        !phaseTimings ||
        !Number.isFinite(phaseTimings.compilerMs) ||
        phaseTimings.compilerMs < 0 ||
        !Number.isFinite(phaseTimings.extractionMs) ||
        phaseTimings.extractionMs < 0 ||
        phaseTimings.compilerMs + phaseTimings.extractionMs >
          workerElapsedMs + 1000
      )
        throw new AnalysisError(
          'ANALYSIS_FAILED',
          'Analysis process returned invalid phase timings',
        );
      const facts = output.facts;
      if (
        facts?.identity?.analyzerBuildHash !== buildHash ||
        facts?.identity?.analyzerVersion !== ANALYZER_VERSION
      )
        throw new AnalysisError(
          'ANALYZER_BUILD_MISMATCH',
          'Analyzer build identity changed or did not match the worker result',
        );
      const verifyInput: WorkerInput = {
        resourceProfile: 'repository',
        heapLimitBytes: heapLimitMiB * 1024 * 1024,
        repositoryId,
        sourceFingerprint,
        analyzerBuildHash: buildHash,
        configurationHash,
        files: preparedFiles,
        project: {
          configPath: context.configPath,
          rootPaths: [...context.rootPaths],
          referencePaths: [...context.referencePaths],
          metadata: preparedMetadata,
          workspacePackages: prepared.workspacePackages,
        },
      };
      const factValidationStarted = Date.now();
      try {
        verifyFacts(facts, verifyInput, sources);
      } catch {
        throw new AnalysisError(
          'ANALYSIS_FAILED',
          'Analysis facts failed source or identity verification',
        );
      }
      const factValidationMs = Date.now() - factValidationStarted;
      if (signal?.aborted)
        throw new AnalysisError('CANCELLED', 'Analysis cancelled');
      if (performance.now() >= deadlineAt)
        throw new AnalysisError(
          'ANALYSIS_TIMEOUT',
          'Project analysis deadline exceeded',
        );
      freeze(facts);
      const source = createSourceReader(facts, sources);
      return Object.freeze({
        facts,
        source,
        resourceProfile: 'repository',
        execution: Object.freeze({
          ipcBytes: outputBytes,
          elapsedMs: Date.now() - started,
          inputPreparationMs,
          workerElapsedMs,
          compilerMs: phaseTimings.compilerMs,
          extractionMs: phaseTimings.extractionMs,
          factValidationMs,
          workerPeakRssBytes:
            typeof output.workerPeakRssBytes === 'number' &&
            Number.isSafeInteger(output.workerPeakRssBytes) &&
            output.workerPeakRssBytes > 0
              ? output.workerPeakRssBytes
              : null,
        }),
        contextDiagnostics: Object.freeze([
          ...context.diagnostics,
          ...(output.contextDiagnostics ?? []),
        ]),
      });
    },
    close() {
      if (closed) return;
      closed = true;
      failPending(
        new AnalysisError('CANCELLED', 'Analysis session was closed'),
      );
      if (child) {
        try {
          child.stdin.end(JSON.stringify({ type: 'close' }) + '\n');
        } catch {
          // Ignore write errors on shutdown.
        }
        killChild();
      }
    },
  });
}

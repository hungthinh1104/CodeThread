import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { resolveGitExecutable } from './process.ts';
import {
  assertPublicRemoteHost,
  sanitizeGitErrorDetail,
  validateGitRemoteUrl,
} from './remote-url.ts';
import { GitSourceError } from './types.ts';

export { validateGitRemoteUrl } from './remote-url.ts';

const DEFAULT_REMOTE_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const KILL_ESCALATION_MS = 1_500;
const KILL_SETTLE_CAP_MS = 3_000;
const HOOKS_DISABLED_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null';

export function sanitizeCloneDirectoryName(
  remoteUrl: URL,
  customName?: string,
): string {
  const source =
    customName?.trim() ||
    remoteUrl.pathname
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean)
      .slice(-2)
      .join('-');
  const cleaned = source
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new GitSourceError(
      'INVALID_SELECTION',
      'Could not derive a safe local folder name for the repository.',
    );
  }
  return cleaned;
}

function remoteGitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'] ?? '',
    LANG: 'C',
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: HOOKS_DISABLED_PATH,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_LFS_SKIP_SMUDGE: '1',
  };
  for (const key of [
    'SYSTEMROOT',
    'WINDIR',
    'TEMP',
    'TMP',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
  ]) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
}

function runRemoteGit(
  executable: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  redactPaths: readonly string[] = [],
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new GitSourceError('CANCELLED', 'Git operation cancelled.'));
      return;
    }
    const child = spawn(executable, [...args], {
      cwd,
      env: remoteGitEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutLen = 0;
    let stderrLen = 0;
    let settled = false;
    let pendingErr: GitSourceError | null = null;
    let escalationTimer: ReturnType<typeof setTimeout> | undefined;
    let settleCapTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (escalationTimer) clearTimeout(escalationTimer);
      if (settleCapTimer) clearTimeout(settleCapTimer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else
        resolvePromise({
          stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
          stderr: Buffer.concat(stderrChunks).toString('utf8').trim(),
        });
    };
    const terminateAndSettle = (error: GitSourceError) => {
      if (settled || pendingErr) return;
      pendingErr = error;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {
        // Process already exited.
      }
      escalationTimer = setTimeout(() => {
        if (!settled && child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore kill race.
          }
        }
      }, KILL_ESCALATION_MS);
      settleCapTimer = setTimeout(() => {
        finish(error);
      }, KILL_SETTLE_CAP_MS);
    };
    const onAbort = () => {
      terminateAndSettle(
        new GitSourceError('CANCELLED', 'Git operation cancelled.'),
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      terminateAndSettle(
        new GitSourceError('GIT_TIMEOUT', 'Remote Git operation timed out.'),
      );
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutLen + chunk.length <= MAX_OUTPUT_BYTES) {
        stdoutChunks.push(chunk);
        stdoutLen += chunk.length;
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrLen + chunk.length <= MAX_OUTPUT_BYTES) {
        stderrChunks.push(chunk);
        stderrLen += chunk.length;
      }
    });
    child.on('error', () => {
      finish(
        pendingErr ??
          new GitSourceError('GIT_UNAVAILABLE', 'Failed to invoke native Git.'),
      );
    });
    child.on('close', (code) => {
      if (pendingErr) {
        finish(pendingErr);
        return;
      }
      if (code === 0) finish();
      else {
        const detail = sanitizeGitErrorDetail(
          Buffer.concat(stderrChunks).toString('utf8'),
          [cwd, ...redactPaths],
        );
        finish(
          new GitSourceError(
            'GIT_FAILED',
            detail
              ? `Git remote command failed: ${detail}`
              : 'Git remote command failed.',
          ),
        );
      }
    });
  });
}

function assertInsideRoot(root: string, candidate: string): void {
  const remainder = relative(root, candidate);
  if (
    !isAbsolute(root) ||
    remainder === '' ||
    remainder === '..' ||
    remainder.startsWith('..' + sep) ||
    isAbsolute(remainder)
  ) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Target folder is outside the configured allowed repository root.',
    );
  }
}

async function reserveCloneDirectory(
  root: string,
  slug: string,
  explicitName: boolean,
): Promise<string> {
  const attempts = explicitName ? 1 : 8;
  for (let i = 0; i < attempts; i += 1) {
    const candidateName =
      i === 0 ? slug : `${slug}-${randomBytes(4).toString('hex')}`;
    const candidate = resolve(root, candidateName);
    assertInsideRoot(root, candidate);
    try {
      await mkdir(candidate);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
        if (explicitName) {
          throw new GitSourceError(
            'INVALID_SELECTION',
            `Folder "${slug}" already exists inside the repository root.`,
          );
        }
        continue;
      }
      throw new GitSourceError(
        'GIT_FAILED',
        'Unable to allocate repository directory inside the allowed root.',
      );
    }
  }
  throw new GitSourceError(
    'GIT_FAILED',
    'Unable to allocate a unique repository directory inside the allowed root.',
  );
}

export async function cloneRemoteRepository(options: {
  remoteUrl: string;
  allowedRoot: string;
  name?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test-only escape hatch for local bare git repositories. */
  allowLocalRemoteForTests?: boolean;
}): Promise<{ locator: string; remoteUrl: string; commitId: string }> {
  let root: string;
  try {
    root = await realpath(options.allowedRoot);
  } catch {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Configured allowed repository root does not exist on disk.',
    );
  }
  const validatedUrl = options.allowLocalRemoteForTests
    ? null
    : validateGitRemoteUrl(options.remoteUrl);
  const remoteArg = validatedUrl ? validatedUrl.href : options.remoteUrl.trim();
  const slug = validatedUrl
    ? sanitizeCloneDirectoryName(validatedUrl, options.name)
    : sanitizeCloneDirectoryName(
        new URL('https://example.invalid/' + (options.name ?? 'repo')),
        options.name,
      );
  if (validatedUrl) await assertPublicRemoteHost(validatedUrl);

  const targetDir = await reserveCloneDirectory(
    root,
    slug,
    Boolean(options.name),
  );
  const git = await resolveGitExecutable(root);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
  const protocolFlags = options.allowLocalRemoteForTests
    ? []
    : [
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'http.followRedirects=false',
      ];

  try {
    await runRemoteGit(
      git,
      [
        '-c',
        `core.hooksPath=${HOOKS_DISABLED_PATH}`,
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.symlinks=false',
        ...protocolFlags,
        'clone',
        '--depth',
        '1',
        '--no-checkout',
        '--no-tags',
        '--',
        remoteArg,
        targetDir,
      ],
      root,
      timeoutMs,
      options.signal,
      [root, targetDir],
    );

    const locator = await realpath(targetDir);
    assertInsideRoot(root, locator);
    const { stdout: commitId } = await runRemoteGit(
      git,
      ['-C', locator, 'rev-parse', '--verify', 'HEAD'],
      locator,
      10_000,
      options.signal,
      [root, locator],
    );
    if (!/^[0-9a-f]{40,64}$/.test(commitId)) {
      throw new GitSourceError(
        'GIT_FAILED',
        'Cloned repository does not have a valid HEAD commit.',
      );
    }
    return { locator, remoteUrl: remoteArg, commitId };
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function pullLocalRepository(options: {
  repositoryPath: string;
  allowedRoot: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  allowLocalRemoteForTests?: boolean;
}): Promise<{
  headBefore: string;
  headAfter: string;
  remoteHead: string;
  updated: boolean;
  fastForwarded: boolean;
}> {
  let root: string;
  let locator: string;
  try {
    root = await realpath(options.allowedRoot);
    locator = await realpath(options.repositoryPath);
  } catch {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Repository path does not exist on disk.',
    );
  }
  assertInsideRoot(root, locator);

  const git = await resolveGitExecutable(locator);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
  const redactPaths = [root, locator];
  const { stdout: originUrl } = await runRemoteGit(
    git,
    ['-C', locator, 'remote', 'get-url', 'origin'],
    locator,
    10_000,
    options.signal,
    redactPaths,
  );
  if (!options.allowLocalRemoteForTests) {
    const validatedOrigin = validateGitRemoteUrl(originUrl);
    await assertPublicRemoteHost(validatedOrigin);
  }
  const { stdout: headBefore } = await runRemoteGit(
    git,
    ['-C', locator, 'rev-parse', '--verify', 'HEAD'],
    locator,
    10_000,
    options.signal,
    redactPaths,
  );
  const protocolFlags = options.allowLocalRemoteForTests
    ? []
    : [
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'http.followRedirects=false',
      ];
  let isShallow: boolean;
  try {
    const shallowCheck = await runRemoteGit(
      git,
      ['-C', locator, 'rev-parse', '--is-shallow-repository'],
      locator,
      5_000,
      options.signal,
      redactPaths,
    );
    isShallow = shallowCheck.stdout === 'true';
  } catch {
    isShallow = false;
  }
  await runRemoteGit(
    git,
    [
      '-C',
      locator,
      '-c',
      `core.hooksPath=${HOOKS_DISABLED_PATH}`,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.symlinks=false',
      ...protocolFlags,
      'fetch',
      ...(isShallow ? ['--depth', '1'] : []),
      '--no-tags',
      '--prune',
      'origin',
    ],
    locator,
    timeoutMs,
    options.signal,
    redactPaths,
  );
  let headBranch: string | null = null;
  try {
    const sym = await runRemoteGit(
      git,
      ['-C', locator, 'symbolic-ref', '-q', '--short', 'HEAD'],
      locator,
      5_000,
      options.signal,
    );
    if (sym.stdout) headBranch = sym.stdout;
  } catch {
    headBranch = null;
  }
  const candidateRefs = [
    '@{upstream}',
    ...(headBranch ? [`refs/remotes/origin/${headBranch}`] : []),
    'refs/remotes/origin/HEAD',
    'FETCH_HEAD',
  ];
  let remoteHead = '';
  for (const ref of candidateRefs) {
    try {
      const resolved = await runRemoteGit(
        git,
        ['-C', locator, 'rev-parse', '--verify', ref],
        locator,
        5_000,
        options.signal,
      );
      if (resolved.stdout) {
        remoteHead = resolved.stdout;
        break;
      }
    } catch {
      // Try next tracking candidate.
    }
  }
  if (!remoteHead) {
    throw new GitSourceError(
      'GIT_FAILED',
      'Unable to resolve fetched remote commit.',
    );
  }

  // Only advance HEAD ref automatically on managed no-checkout clones (zero working-tree files besides .git).
  const dirEntries = await readdir(locator);
  const hasWorkingTreeFiles = dirEntries.some((entry) => entry !== '.git');
  let headAfter = headBefore;
  let fastForwarded = false;
  if (!hasWorkingTreeFiles && remoteHead !== headBefore) {
    let headRef = 'HEAD';
    try {
      const sym = await runRemoteGit(
        git,
        ['-C', locator, 'symbolic-ref', '-q', 'HEAD'],
        locator,
        5_000,
        options.signal,
      );
      if (sym.stdout.startsWith('refs/heads/')) headRef = sym.stdout;
    } catch {
      // Detached HEAD — update HEAD directly.
    }
    await runRemoteGit(
      git,
      ['-C', locator, 'update-ref', headRef, remoteHead],
      locator,
      5_000,
      options.signal,
    );
    headAfter = remoteHead;
    fastForwarded = true;
  }

  return {
    headBefore,
    headAfter,
    remoteHead,
    updated: remoteHead !== headBefore,
    fastForwarded,
  };
}

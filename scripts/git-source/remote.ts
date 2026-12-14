import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { resolveGitExecutable } from './process.ts';
import { GitSourceError } from './types.ts';

const DEFAULT_REMOTE_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const HOOKS_DISABLED_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null';

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  )
    return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    )
      return true;
  }
  if (
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:') ||
    host.startsWith('::ffff:127.') ||
    host.startsWith('::ffff:10.') ||
    host.startsWith('::ffff:192.168.') ||
    host.startsWith('::ffff:169.254.')
  )
    return true;
  return false;
}

export function validateGitRemoteUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 2048 ||
    trimmed.startsWith('-') ||
    /[\s\p{Cc}]/u.test(trimmed)
  ) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git URL must be a valid HTTPS URL without whitespace or option prefixes.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git URL is not a valid URL.',
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Only HTTPS remote Git URLs are permitted.',
    );
  }
  if (parsed.username || parsed.password) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Embedded credentials in remote Git URLs are not permitted.',
    );
  }
  if (!parsed.hostname || isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Loopback and private-network remote Git hosts are not permitted.',
    );
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new GitSourceError(
      'INVALID_REPOSITORY',
      'Remote Git URL must include a repository path.',
    );
  }
  return parsed;
}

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
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else
        resolvePromise({
          stdout: Buffer.concat(stdoutChunks).toString('utf8').trim(),
          stderr: Buffer.concat(stderrChunks).toString('utf8').trim(),
        });
    };
    const onAbort = () => {
      child.kill('SIGTERM');
      finish(new GitSourceError('CANCELLED', 'Git operation cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(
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
        new GitSourceError('GIT_UNAVAILABLE', 'Failed to invoke native Git.'),
      );
    });
    child.on('close', (code) => {
      if (code === 0) finish();
      else {
        const detail = Buffer.concat(stderrChunks)
          .toString('utf8')
          .replace(/[\r\n]+/g, ' ')
          .trim()
          .slice(0, 240);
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

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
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
  const root = await realpath(options.allowedRoot);
  const remoteArg = options.allowLocalRemoteForTests
    ? options.remoteUrl.trim()
    : validateGitRemoteUrl(options.remoteUrl).href;
  const slug = options.allowLocalRemoteForTests
    ? sanitizeCloneDirectoryName(
        new URL('https://example.invalid/' + (options.name ?? 'repo')),
        options.name,
      )
    : sanitizeCloneDirectoryName(new URL(remoteArg), options.name);

  let targetDir = resolve(root, slug);
  if (await pathExists(targetDir)) {
    if (options.name) {
      throw new GitSourceError(
        'INVALID_SELECTION',
        `Folder "${slug}" already exists inside the repository root.`,
      );
    }
    targetDir = resolve(root, `${slug}-${randomBytes(2).toString('hex')}`);
  }
  assertInsideRoot(root, targetDir);

  const git = await resolveGitExecutable(root);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
  const protocolFlags = options.allowLocalRemoteForTests
    ? []
    : ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always'];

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
  );

  const locator = await realpath(targetDir);
  assertInsideRoot(root, locator);
  const { stdout: commitId } = await runRemoteGit(
    git,
    ['-C', locator, 'rev-parse', '--verify', 'HEAD'],
    locator,
    10_000,
    options.signal,
  );
  if (!/^[0-9a-f]{40,64}$/.test(commitId)) {
    throw new GitSourceError(
      'GIT_FAILED',
      'Cloned repository does not have a valid HEAD commit.',
    );
  }
  return { locator, remoteUrl: remoteArg, commitId };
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
  const root = await realpath(options.allowedRoot);
  const locator = await realpath(options.repositoryPath);
  assertInsideRoot(root, locator);

  const git = await resolveGitExecutable(locator);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
  const { stdout: originUrl } = await runRemoteGit(
    git,
    ['-C', locator, 'remote', 'get-url', 'origin'],
    locator,
    10_000,
    options.signal,
  );
  if (!options.allowLocalRemoteForTests) {
    validateGitRemoteUrl(originUrl);
  }
  const { stdout: headBefore } = await runRemoteGit(
    git,
    ['-C', locator, 'rev-parse', '--verify', 'HEAD'],
    locator,
    10_000,
    options.signal,
  );
  const protocolFlags = options.allowLocalRemoteForTests
    ? []
    : ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always'];
  let isShallow: boolean;
  try {
    const shallowCheck = await runRemoteGit(
      git,
      ['-C', locator, 'rev-parse', '--is-shallow-repository'],
      locator,
      5_000,
      options.signal,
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

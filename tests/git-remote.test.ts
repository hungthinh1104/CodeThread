import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cloneRemoteRepository,
  pullLocalRepository,
  sanitizeCloneDirectoryName,
  validateGitRemoteUrl,
} from '../scripts/git-source/remote.ts';
import { acquireGitRepository } from '../scripts/git-source/repository-intake.ts';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

describe('safe Git remote URL validation & folder naming', () => {
  it('accepts public HTTPS URLs and rejects unsafe schemes, SSRF hosts, options, and credentials', () => {
    expect(
      validateGitRemoteUrl('https://github.com/excalidraw/excalidraw.git').href,
    ).toBe('https://github.com/excalidraw/excalidraw.git');

    for (const unsafe of [
      'http://github.com/a/b.git',
      'file:///etc/passwd',
      'ssh://git@github.com/a/b.git',
      'ext::sh -c id',
      '--upload-pack=evil',
      'https://user:token@github.com/a/b.git',
      'https://127.0.0.1/a/b.git',
      'https://localhost/a/b.git',
      'https://169.254.169.254/latest/meta-data',
      'https://192.168.1.10/a/b.git',
      'https://10.0.0.5/a/b.git',
      'https://[::1]/a/b.git',
      'https://github.com/',
    ]) {
      expect(() => validateGitRemoteUrl(unsafe), unsafe).toThrow();
    }
  });

  it('derives clean safe folder names inside allowed root', () => {
    const url = new URL('https://github.com/excalidraw/excalidraw.git');
    expect(sanitizeCloneDirectoryName(url)).toBe('excalidraw-excalidraw');
    expect(sanitizeCloneDirectoryName(url, 'my_custom.repo')).toBe(
      'my_custom.repo',
    );
    expect(() => sanitizeCloneDirectoryName(url, '..')).toThrow();
  });
});

describe('managed no-checkout clone and pull workflow', () => {
  it('clones without working-tree checkout, pulls new commits cleanly, and acquires pinned .ts blobs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ct-remote-test-'));
    tempDirs.push(root);
    const bareOrigin = join(root, 'origin.git');
    const seedWork = join(root, 'seed');
    const allowedRoot = join(root, 'allowed');
    await Promise.all([mkdir(bareOrigin), mkdir(seedWork), mkdir(allowedRoot)]);

    await git(bareOrigin, ['init', '--bare']);
    await git(seedWork, ['init']);
    await git(seedWork, ['config', 'user.name', 'CodeThread Test']);
    await git(seedWork, ['config', 'user.email', 'test@example.invalid']);
    await mkdir(join(seedWork, 'src'), { recursive: true });
    await writeFile(
      join(seedWork, 'src', 'a.ts'),
      'export function alpha() { return 1; }\n',
    );
    await git(seedWork, ['add', '.']);
    await git(seedWork, ['commit', '-m', 'initial']);
    await git(seedWork, ['remote', 'add', 'origin', bareOrigin]);
    const branch = await git(seedWork, ['rev-parse', '--abbrev-ref', 'HEAD']);
    await git(seedWork, ['push', '-u', 'origin', branch]);
    const commit1 = await git(seedWork, ['rev-parse', 'HEAD']);

    const cloned = await cloneRemoteRepository({
      remoteUrl: bareOrigin,
      allowedRoot,
      name: 'demo-repo',
      allowLocalRemoteForTests: true,
    });
    expect(cloned.commitId).toBe(commit1);
    expect(await readdir(cloned.locator)).toEqual(['.git']);

    const repoId = '77777777-7777-4777-8777-777777777777';
    const acquired1 = await acquireGitRepository({
      repositoryId: repoId,
      repositoryPath: cloned.locator,
      revision: 'HEAD',
    });
    expect(acquired1.files.map((f) => f.path)).toEqual(['src/a.ts']);

    // Commit a second file to origin and pull cleanly.
    await writeFile(
      join(seedWork, 'src', 'b.ts'),
      'export function beta() { return 2; }\n',
    );
    await git(seedWork, ['add', '.']);
    await git(seedWork, ['commit', '-m', 'second']);
    await git(seedWork, ['push', 'origin', branch]);
    const commit2 = await git(seedWork, ['rev-parse', 'HEAD']);

    const pulled = await pullLocalRepository({
      repositoryPath: cloned.locator,
      allowedRoot,
      allowLocalRemoteForTests: true,
    });
    expect(pulled).toEqual({
      headBefore: commit1,
      headAfter: commit2,
      remoteHead: commit2,
      updated: true,
      fastForwarded: true,
    });
    expect(await readdir(cloned.locator)).toEqual(['.git']);

    const acquired2 = await acquireGitRepository({
      repositoryId: repoId,
      repositoryPath: cloned.locator,
      revision: 'HEAD',
    });
    expect(acquired2.files.map((f) => f.path)).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);

    const secondPull = await pullLocalRepository({
      repositoryPath: cloned.locator,
      allowedRoot,
      allowLocalRemoteForTests: true,
    });
    expect(secondPull.updated).toBe(false);
    expect(secondPull.fastForwarded).toBe(false);
  }, 30_000);

  it('preserves full history when pulling a non-shallow repo and resolves ancestor/referenced tsconfig on scoped scans', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ct-remote-full-'));
    tempDirs.push(root);
    const bareOrigin = join(root, 'origin.git');
    const allowedRoot = join(root, 'allowed');
    const localRepo = join(allowedRoot, 'full-repo');
    await Promise.all([mkdir(bareOrigin), mkdir(allowedRoot)]);

    await git(bareOrigin, ['init', '--bare']);
    await git(allowedRoot, ['clone', bareOrigin, localRepo]);
    await git(localRepo, ['config', 'user.name', 'CodeThread Test']);
    await git(localRepo, ['config', 'user.email', 'test@example.invalid']);
    await mkdir(join(localRepo, 'packages', 'app', 'src'), { recursive: true });
    await mkdir(join(localRepo, 'packages', 'shared'), { recursive: true });
    await writeFile(
      join(localRepo, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    await writeFile(
      join(localRepo, 'packages', 'shared', 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { composite: true } }),
    );
    await writeFile(
      join(localRepo, 'packages', 'app', 'tsconfig.json'),
      JSON.stringify({
        extends: '../../tsconfig.base.json',
        references: [{ path: '../shared' }],
      }),
    );
    await writeFile(
      join(localRepo, 'packages', 'app', 'src', 'main.ts'),
      'export function run() { return 42; }\n',
    );
    await git(localRepo, ['add', '.']);
    await git(localRepo, ['commit', '-m', 'first']);
    const branch = await git(localRepo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    await git(localRepo, ['push', '-u', 'origin', branch]);

    await writeFile(
      join(localRepo, 'packages', 'app', 'src', 'extra.ts'),
      'export const extra = 1;\n',
    );
    await git(localRepo, ['add', '.']);
    await git(localRepo, ['commit', '-m', 'second']);
    await git(localRepo, ['push', 'origin', branch]);

    // Pull on full (non-shallow) repo must keep full history (never turn shallow)
    const pulled = await pullLocalRepository({
      repositoryPath: localRepo,
      allowedRoot,
      allowLocalRemoteForTests: true,
    });
    expect(pulled.updated).toBe(false);
    expect(pulled.fastForwarded).toBe(false);
    expect(await git(localRepo, ['rev-parse', '--is-shallow-repository'])).toBe(
      'false',
    );

    // Scoped intake on packages/app must still pull referenced sibling/root tsconfigs
    const acquired = await acquireGitRepository({
      repositoryId: '88888888-8888-4888-8888-888888888888',
      repositoryPath: localRepo,
      revision: 'HEAD',
      pathPrefixes: ['packages/app'],
    });
    const metadataPaths = acquired.metadata.map((m) => m.path);
    expect(metadataPaths).toContain('packages/app/tsconfig.json');
    expect(metadataPaths).toContain('tsconfig.base.json');
    expect(metadataPaths).toContain('packages/shared/tsconfig.json');
  }, 30_000);
});

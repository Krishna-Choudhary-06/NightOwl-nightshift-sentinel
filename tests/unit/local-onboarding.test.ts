import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectLocalRepository } from '../../src/services/git-repo-inspector.js';
import { LocalFolderBrowser } from '../../src/services/local-folder-browser.js';
import { RepositoryRegistry } from '../../src/services/repository-registry.js';

function initGitRepo(dir: string, originUrl?: string) {
  execFileSync('git', ['init', '-b', 'main', dir], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'NightOwl Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.invalid'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# test\n');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'], { stdio: 'ignore' });
  if (originUrl) {
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', originUrl], { stdio: 'ignore' });
  }
}

describe('Local Folder Browser & Local Repository Validation', () => {
  let allowedRoot: string;
  let outsideRoot: string;
  let registryPath: string;

  beforeEach(() => {
    allowedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-allowed-'));
    outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-outside-'));
    registryPath = path.join(allowedRoot, 'repositories.json');
  });

  afterEach(() => {
    fs.rmSync(allowedRoot, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  });

  test('1. Validates Git repo with origin remote', () => {
    const repoDir = path.join(allowedRoot, 'repo-with-origin');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir, 'https://github.com/acme/repair-test.git');

    const result = inspectLocalRepository(repoDir, [allowedRoot]);
    expect(result.name).toBe('repo-with-origin');
    expect(result.defaultBranch).toBe('main');
    expect(result.remoteUrl).toBe('https://github.com/acme/repair-test.git');
    expect(result.githubOwnerRepo).toBe('acme/repair-test');
    expect(result.publishingEnabled).toBe(true);
    expect(result.isDirty).toBe(false);
  });

  test('2. Validates Git repo without origin remote and disables publishing', () => {
    const repoDir = path.join(allowedRoot, 'repo-no-origin');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);

    const result = inspectLocalRepository(repoDir, [allowedRoot]);
    expect(result.remoteUrl).toBeNull();
    expect(result.hasOriginRemote).toBe(false);
    expect(result.publishingEnabled).toBe(false);
    expect(result.warnings.some(w => w.includes('No "origin" Git remote'))).toBe(true);
  });

  test('3. Rejects non-Git folder', () => {
    const plainDir = path.join(allowedRoot, 'not-a-repo');
    fs.mkdirSync(plainDir);

    expect(() => inspectLocalRepository(plainDir, [allowedRoot])).toThrow(/not a valid Git repository/);
  });

  test('4. Resolves nested folder inside a Git repository to repo root', () => {
    const repoDir = path.join(allowedRoot, 'nested-repo');
    const nestedDir = path.join(repoDir, 'packages', 'app');
    fs.mkdirSync(nestedDir, { recursive: true });
    initGitRepo(repoDir, 'https://github.com/acme/nested.git');

    const result = inspectLocalRepository(nestedDir, [allowedRoot]);
    const expectedRoot = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(repoDir) : fs.realpathSync(repoDir);
    expect(result.repoRoot.toLowerCase()).toBe(expectedRoot.toLowerCase());
    expect(result.githubOwnerRepo).toBe('acme/nested');
  });

  test('5. Detects dirty working tree without discarding changes', () => {
    const repoDir = path.join(allowedRoot, 'dirty-repo');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);
    const dirtyFile = path.join(repoDir, 'uncommitted.txt');
    fs.writeFileSync(dirtyFile, 'keep me');

    const result = inspectLocalRepository(repoDir, [allowedRoot]);
    expect(result.isDirty).toBe(true);
    expect(result.dirtyFiles.length).toBe(1);
    expect(result.warnings.some(w => w.includes('uncommitted change'))).toBe(true);
    expect(fs.readFileSync(dirtyFile, 'utf8')).toBe('keep me');
  });

  test('6 & 7. Rejects paths outside allowedRoots and path traversal attempts', () => {
    const browser = new LocalFolderBrowser([allowedRoot]);
    expect(() => browser.listFolders(outsideRoot)).toThrow(/Security violation/);

    const traversal = path.join(allowedRoot, '..', path.basename(outsideRoot));
    expect(() => browser.listFolders(traversal)).toThrow(/Security violation/);
  });

  test('8. Rejects symbolic link / junction escaping allowedRoots', () => {
    const linkPath = path.join(allowedRoot, 'escape-link');
    const browser = new LocalFolderBrowser([allowedRoot]);

    try {
      fs.symlinkSync(outsideRoot, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      expect(() => browser.listFolders(linkPath)).toThrow(/Security violation/);
      const listing = browser.listFolders(allowedRoot);
      expect(listing.folders.some(f => f.name === 'escape-link')).toBe(false);
    } catch (err: any) {
      // Windows sandbox may forbid creating junctions with EPERM; verify realpath escape check directly
      if (err?.code === 'EPERM') {
        fs.mkdirSync(linkPath);
        const spy = jest.spyOn(fs.realpathSync, 'native').mockImplementation((p: any) => {
          if (String(p).includes('escape-link')) return outsideRoot;
          return String(p);
        });
        try {
          expect(() => browser.listFolders(linkPath)).toThrow(/Security violation/);
        } finally {
          spy.mockRestore();
        }
      } else {
        throw err;
      }
    }
  });

  test('9. Prevents duplicate repository registration & migrates legacy records', async () => {
    const repoDir = path.join(allowedRoot, 'dup-repo');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir, 'https://github.com/acme/dup.git');

    const registry = new RepositoryRegistry(registryPath, [allowedRoot]);
    await registry.init();
    await registry.registerUnifiedRepository({
      name: 'dup-repo',
      sourceType: 'local',
      localPath: repoDir,
      remoteUrl: 'https://github.com/acme/dup.git',
    });

    await expect(
      registry.registerUnifiedRepository({
        name: 'dup-repo-2',
        sourceType: 'local',
        localPath: repoDir,
        remoteUrl: 'https://github.com/acme/dup.git',
      })
    ).rejects.toThrow(/Duplicate repository registration/);

    // Legacy migration & restart persistence
    const legacyPath = path.join(allowedRoot, 'legacy-repositories.json');
    fs.writeFileSync(
      legacyPath,
      JSON.stringify([{ id: 'legacy123456', name: 'legacy', localPath: repoDir, remoteUrl: 'https://github.com/acme/dup.git', branch: 'main', registeredAt: '2026-01-01T00:00:00.000Z' }])
    );
    const reloaded = new RepositoryRegistry(legacyPath, [allowedRoot]);
    await reloaded.init();
    const migrated = reloaded.getRepository('legacy123456');
    expect(migrated).toBeDefined();
    expect(migrated?.sourceType).toBe('local');
    expect(migrated?.githubOwnerRepo).toBe('acme/dup');
  });
});

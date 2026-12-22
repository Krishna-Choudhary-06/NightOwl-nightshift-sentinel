import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RepositoryRegistry } from '../../src/services/repository-registry.js';

describe('RepositoryRegistry Service', () => {
  let tempDir: string;
  let registryPath: string;
  let allowedRoot: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nightowl-reg-test-'));
    registryPath = path.join(tempDir, 'repositories.json');
    allowedRoot = mkdtempSync(path.join(os.tmpdir(), 'nightowl-allowed-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    rmSync(allowedRoot, { recursive: true, force: true });
  });

  test('registers and retrieves valid repository within allowed root', async () => {
    const registry = new RepositoryRegistry(registryPath, [allowedRoot]);
    await registry.init();

    const subRepo = mkdtempSync(path.join(allowedRoot, 'my-repo-'));
    const repo = await registry.registerRepository('test-repo', subRepo, 'https://github.com/example/repo.git');

    expect(repo.name).toBe('test-repo');
    expect(repo.localPath).toBe(path.resolve(subRepo));

    const listed = registry.listRepositories();
    expect(listed.length).toBe(1);
    expect(listed[0].id).toBe(repo.id);
  });

  test('rejects repository registration outside allowed root', async () => {
    const registry = new RepositoryRegistry(registryPath, [allowedRoot]);
    await registry.init();

    const outsideRepo = mkdtempSync(path.join(os.tmpdir(), 'outside-repo-'));
    try {
      await expect(
        registry.registerRepository('bad-repo', outsideRepo, 'https://github.com/example/bad.git')
      ).rejects.toThrow(/Security violation/);
    } finally {
      rmSync(outsideRepo, { recursive: true, force: true });
    }
  });
});

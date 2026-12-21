import { execFileSync } from 'node:child_process';
import { GitRunner } from '../../src/integrations/git.runner.js';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('worktree creation and file detection', () => {
  const repositoryPath = mkdtempSync(path.join(os.tmpdir(), 'nightowl-worktree-test-'));
  const branchName = 'test-repair-branch';
  const worktreeDir = 'tmp-worktree';

  try {
    execFileSync('git', ['init', '-b', 'main', repositoryPath], { stdio: 'ignore' });
    execFileSync('git', ['-C', repositoryPath, 'config', 'user.name', 'NightOwl Tests']);
    execFileSync('git', ['-C', repositoryPath, 'config', 'user.email', 'nightowl-tests@example.invalid']);
    writeFileSync(path.join(repositoryPath, 'README.md'), 'test fixture\n');
    execFileSync('git', ['-C', repositoryPath, 'add', '.']);
    execFileSync('git', ['-C', repositoryPath, 'commit', '-m', 'test fixture'], { stdio: 'ignore' });

    const runner = new GitRunner(repositoryPath);
    const fullPath = runner.createWorktree(branchName, worktreeDir);
    expect(existsSync(fullPath)).toBe(true);

    // Create a dummy file
    writeFileSync(path.join(fullPath, 'test.txt'), 'hello');

    const changed = runner.getChangedFiles(fullPath);
    expect(changed).toContain('test.txt');

    runner.cleanupWorktree(worktreeDir, branchName);
    expect(existsSync(fullPath)).toBe(false);
  } finally {
    rmSync(repositoryPath, { recursive: true, force: true });
  }
});

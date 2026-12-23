import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { GitRunner } from '../../src/integrations/git.runner.js';

test('worktree creation does not switch the base checkout and finds changed files', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nightowl-git-test-'));
  const repositoryPath = path.join(tempRoot, 'repo');
  const worktreePath = path.join(tempRoot, 'repair-worktree');
  const branchName = `test-repair-${randomUUID()}`;
  const runner = new GitRunner(repositoryPath);

  try {
    execFileSync('git', ['init', '-b', 'main', repositoryPath], { stdio: 'ignore' });
    execFileSync('git', ['-C', repositoryPath, 'config', 'user.name', 'NightOwl Tests']);
    execFileSync('git', ['-C', repositoryPath, 'config', 'user.email', 'nightowl-tests@example.invalid']);
    writeFileSync(path.join(repositoryPath, 'README.md'), 'test repository\n');
    execFileSync('git', ['-C', repositoryPath, 'add', 'README.md']);
    execFileSync('git', ['-C', repositoryPath, 'commit', '-m', 'test fixture']);

    const baseBranchBefore = execFileSync('git', ['-C', repositoryPath, 'branch', '--show-current'], {
      encoding: 'utf8',
    }).trim();
    const baseShaBefore = runner.getCommitSha('main');
    const fullPath = runner.createWorktree(branchName, worktreePath, 'main');

    expect(existsSync(fullPath)).toBe(true);
    expect(execFileSync('git', ['-C', repositoryPath, 'branch', '--show-current'], {
      encoding: 'utf8',
    }).trim()).toBe(baseBranchBefore);

    const changedFile = path.join(fullPath, 'test.txt');
    writeFileSync(changedFile, 'hello');
    expect(runner.getChangedFiles(fullPath)).toContain('test.txt');
    expect(runner.hasWorkingTreeChanges()).toBe(false);
    expect(runner.getCommitSha('main')).toBe(baseShaBefore);

    unlinkSync(changedFile);
    runner.cleanupWorktree(worktreePath, branchName);
    expect(existsSync(fullPath)).toBe(false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

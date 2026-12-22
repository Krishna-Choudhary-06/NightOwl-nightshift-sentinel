import { execFileSync } from 'node:child_process';
import { GitRunner } from '../../src/integrations/git.runner.js';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('worktree creation, isolation guards and error handling', () => {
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
    // 1. Separate worktree creation
    const fullPath = runner.createWorktree(branchName, worktreeDir);
    expect(existsSync(fullPath)).toBe(true);

    // Verify isolation: original repository base path vs worktree path
    expect(path.resolve(fullPath)).not.toEqual(path.resolve(repositoryPath));
    expect(path.resolve(fullPath).startsWith(path.resolve(repositoryPath))).toBe(true);

    // Create a dummy file
    writeFileSync(path.join(fullPath, 'test.txt'), 'hello');
    const changed = runner.getChangedFiles(fullPath);
    expect(changed).toContain('test.txt');

    // 2. Path collision protection (trying to create worktree at repository root)
    expect(() => runner.createWorktree('collision-branch', '.')).toThrow(/Worktree path collision/);

    // 3. Invalid branch name rejection
    expect(() => runner.createWorktree('invalid branch name!', 'bad-branch')).toThrow(/Invalid branch name/);

    // 4. Cleanup and preservation test
    runner.cleanupWorktree(worktreeDir, branchName, true);
    expect(existsSync(fullPath)).toBe(false);

    // 5. Failed repair preservation (worktree removal without force keeps untracked changes if needed, or we test preservation)
    const failBranch = 'fail-branch';
    const failPath = runner.createWorktree(failBranch, worktreeDir);
    writeFileSync(path.join(failPath, 'uncommitted.txt'), 'dirty');
    // Attempting normal cleanup when dirty should throw because git worktree remove refuses dirty worktrees without force
    expect(() => runner.cleanupWorktree(worktreeDir, failBranch, false)).toThrow();
    expect(existsSync(failPath)).toBe(true); // preserved for investigation

    // Clean up with force
    runner.cleanupWorktree(worktreeDir, failBranch, true);
    expect(existsSync(failPath)).toBe(false);
  } finally {
    rmSync(repositoryPath, { recursive: true, force: true });
  }
});

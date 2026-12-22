import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { WorktreeManager } from '../../src/services/worktree-manager.js';

describe('WorktreeManager Integration Tests', () => {
  let testRepoPath: string;
  let managedRoot: string;
  let manager: WorktreeManager;

  beforeEach(() => {
    testRepoPath = mkdtempSync(path.join(os.tmpdir(), 'nightowl-test-repo-'));
    managedRoot = mkdtempSync(path.join(os.tmpdir(), 'nightowl-managed-'));
    manager = new WorktreeManager(managedRoot);

    // Initialize temporary git repo
    execFileSync('git', ['init', '-b', 'main', testRepoPath], { stdio: 'ignore' });
    execFileSync('git', ['-C', testRepoPath, 'config', 'user.name', 'NightOwl Worktree Tests']);
    execFileSync('git', ['-C', testRepoPath, 'config', 'user.email', 'tests@example.invalid']);
    writeFileSync(path.join(testRepoPath, 'README.md'), 'initial\n');
    execFileSync('git', ['-C', testRepoPath, 'add', '.']);
    execFileSync('git', ['-C', testRepoPath, 'commit', '-m', 'initial commit'], { stdio: 'ignore' });
  });

  afterEach(() => {
    rmSync(testRepoPath, { recursive: true, force: true });
    rmSync(managedRoot, { recursive: true, force: true });
  });

  test('creates and cleans up linked worktree safely', () => {
    const branchName = 'repair-feature-1';
    const worktreePath = manager.createWorktree(testRepoPath, branchName);

    expect(existsSync(worktreePath)).toBe(true);
    expect(worktreePath.startsWith(managedRoot)).toBe(true);

    // Make change inside worktree
    writeFileSync(path.join(worktreePath, 'change.txt'), 'isolated fix\n');
    expect(manager.isWorktreeDirty(worktreePath)).toBe(true);

    // Cleanup with force (since dirty)
    manager.cleanupWorktree(testRepoPath, worktreePath, branchName, true);
    expect(existsSync(worktreePath)).toBe(false);
  });

  test('refuses to remove dirty worktree without force', () => {
    const branchName = 'repair-feature-2';
    const worktreePath = manager.createWorktree(testRepoPath, branchName);

    writeFileSync(path.join(worktreePath, 'dirty.txt'), 'uncommitted\n');

    expect(() => manager.cleanupWorktree(testRepoPath, worktreePath, branchName, false)).toThrow(/Refusing to remove worktree/);
    expect(existsSync(worktreePath)).toBe(true); // preserved

    // Force cleanup
    manager.cleanupWorktree(testRepoPath, worktreePath, branchName, true);
    expect(existsSync(worktreePath)).toBe(false);
  });
});

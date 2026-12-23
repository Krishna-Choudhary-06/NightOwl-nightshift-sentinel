import { execFileSync } from 'node:child_process';
import { logger } from '../logging/run-logger.js';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

export interface WorktreeOptions {
  baseCommitSha?: string;
}

export class WorktreeManager {
  private managedRoot: string;

  constructor(managedRoot: string = path.resolve(os.tmpdir(), 'nightowl-managed-worktrees')) {
    this.managedRoot = path.resolve(managedRoot);
    if (!fs.existsSync(this.managedRoot)) {
      fs.mkdirSync(this.managedRoot, { recursive: true });
    }
  }

  createWorktree(repoPath: string, branchName: string, options: WorktreeOptions = {}): string {
    const resolvedRepo = path.resolve(repoPath);
    if (!fs.existsSync(resolvedRepo)) {
      throw new Error(`Repository path does not exist: ${resolvedRepo}`);
    }

    if (!/^[a-zA-Z0-9_\-\/]+$/.test(branchName) || branchName.startsWith('-')) {
      throw new Error(`Invalid branch name: ${branchName}`);
    }

    try {
      execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: resolvedRepo, stdio: 'ignore' });
    } catch (e) {
      throw new Error(`Path is not a valid git repository: ${resolvedRepo}`);
    }

    const worktreeId = `${path.basename(resolvedRepo)}-${branchName}-${Date.now()}`;
    const worktreePath = path.resolve(this.managedRoot, worktreeId);

    const args = ['worktree', 'add', '-b', branchName, worktreePath];
    if (options.baseCommitSha) {
      args.push(options.baseCommitSha);
    }

    logger.info(`Creating managed worktree at ${worktreePath} for branch ${branchName} from repo ${resolvedRepo}`);
    execFileSync('git', args, { cwd: resolvedRepo });

    return worktreePath;
  }

  isWorktreeDirty(worktreePath: string): boolean {
    try {
      const output = execFileSync('git', ['status', '--porcelain'], {
        cwd: worktreePath,
        encoding: 'utf8',
      }).trim();
      return output.length > 0;
    } catch (e) {
      return false;
    }
  }

  cleanupWorktree(repoPath: string, worktreePath: string, branchName: string, force: boolean = false): void {
    const resolvedRepo = path.resolve(repoPath);
    const resolvedWorktree = path.resolve(worktreePath);

    const relativeWorktree = path.relative(this.managedRoot, resolvedWorktree);
    if (relativeWorktree === '..' || relativeWorktree.startsWith(`..${path.sep}`) || path.isAbsolute(relativeWorktree)) {
      throw new Error(`Security violation: Worktree path ${resolvedWorktree} is outside managed root.`);
    }

    if (!force && this.isWorktreeDirty(resolvedWorktree)) {
      throw new Error(`Refusing to remove worktree with uncommitted/dirty changes at ${resolvedWorktree} without force.`);
    }

    logger.info(`Cleaning up worktree at ${resolvedWorktree} (force: ${force})`);
    const args = ['worktree', 'remove'];
    if (force) {
      args.push('--force');
    }
    args.push(resolvedWorktree);

    execFileSync('git', args, { cwd: resolvedRepo });
    try {
      execFileSync('git', ['branch', '-d', branchName], { cwd: resolvedRepo });
    } catch (e) {
      // ignore
    }
  }
}

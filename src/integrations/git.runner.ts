import { execFileSync, execSync } from 'child_process';
import { logger } from '../logging/run-logger.js';
import path from 'path';
import fs from 'fs';

export class GitRunner {
  private baseDir: string;

  constructor(baseDir: string = process.cwd()) {
    const resolvedBase = path.resolve(baseDir);
    const resolvedCwd = path.resolve(process.cwd());
    if (resolvedBase === resolvedCwd && process.env.NODE_ENV === 'production') {
      throw new Error(`Critical Isolation Violation: GitRunner baseDir (${resolvedBase}) cannot be identical to the original working process cwd (${resolvedCwd}).`);
    }
    this.baseDir = resolvedBase;
  }

  createWorktree(branchName: string, pathName: string): string {
    if (!/^[a-zA-Z0-9_\-\/]+$/.test(branchName) || branchName.startsWith('-')) {
      throw new Error(`Invalid branch name: ${branchName}`);
    }
    const fullPath = path.resolve(this.baseDir, pathName);
    const resolvedBase = path.resolve(this.baseDir);
    const resolvedFullPath = path.resolve(fullPath);

    if (resolvedFullPath === resolvedBase) {
      throw new Error('Worktree path collision: worktree path cannot be the repository root base directory.');
    }
    if (!resolvedFullPath.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Worktree path must be inside base directory: ${resolvedBase}`);
    }

    logger.info(`Creating isolated worktree at ${resolvedFullPath} for branch ${branchName}`);
    execFileSync('git', ['worktree', 'add', '-b', branchName, resolvedFullPath], { cwd: resolvedBase });
    
    return resolvedFullPath;
  }

  getChangedFiles(worktreePath: string): string[] {
    const output = execSync('git status --porcelain', { cwd: worktreePath }).toString();
    return output.split('\n').filter(line => line.trim() !== '').map(line => line.substring(3));
  }

  cleanupWorktree(pathName: string, branchName: string, force: boolean = false): void {
    const fullPath = path.resolve(this.baseDir, pathName);
    logger.info(`Cleaning up worktree at ${fullPath} (force: ${force})`);
    
    const args = ['worktree', 'remove'];
    if (force) {
      args.push('--force');
    }
    args.push(fullPath);

    execFileSync('git', args, { cwd: this.baseDir });
    try {
      execFileSync('git', ['branch', '-d', branchName], { cwd: this.baseDir });
    } catch (e) {
      // ignore
    }
  }
}

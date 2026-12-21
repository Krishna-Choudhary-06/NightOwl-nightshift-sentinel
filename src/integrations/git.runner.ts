import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';

export class GitRunner {
  constructor(private readonly baseDir: string = process.cwd()) {}

  getCommitSha(ref: string = 'HEAD'): string {
    return execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim();
  }

  getRepositoryRoot(): string {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim();
  }

  getCurrentBranch(): string {
    return execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim();
  }

  hasWorkingTreeChanges(): boolean {
    return execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim().length > 0;
  }

  createWorktree(branchName: string, pathName: string, baseRef: string = 'HEAD'): string {
    const fullPath = path.resolve(this.baseDir, pathName);
    execFileSync('git', ['check-ref-format', '--branch', branchName], { cwd: this.baseDir });
    execFileSync('git', ['rev-parse', '--verify', `${baseRef}^{commit}`], { cwd: this.baseDir });

    logger.info(`Creating isolated worktree for branch ${branchName}`);
    execFileSync('git', ['worktree', 'add', '--quiet', '-b', branchName, fullPath, baseRef], {
      cwd: this.baseDir,
      stdio: 'pipe',
    });

    return fullPath;
  }

  getChangedFiles(worktreePath: string): string[] {
    const output = execFileSync('git', ['status', '--porcelain'], {
      cwd: worktreePath,
      encoding: 'utf8',
    });
    return output
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.slice(3));
  }

  cleanupWorktree(pathName: string, branchName: string): void {
    const fullPath = path.resolve(this.baseDir, pathName);
    logger.info(`Removing clean worktree for branch ${branchName}`);
    execFileSync('git', ['worktree', 'remove', fullPath], { cwd: this.baseDir });
    execFileSync('git', ['branch', '-d', branchName], { cwd: this.baseDir });
  }
}

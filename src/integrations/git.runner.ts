import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';
import { resolveGitExecutable } from '../services/exec-resolver.js';

export class GitRunner {
  constructor(private readonly baseDir: string = process.cwd()) {}

  getCommitSha(ref: string = 'HEAD'): string {
    return execFileSync(resolveGitExecutable(), ['rev-parse', '--verify', `${ref}^{commit}`], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim();
  }

  getRepositoryRoot(): string {
    return execFileSync(resolveGitExecutable(), ['rev-parse', '--show-toplevel'], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim();
  }

  getCurrentBranch(): string {
    return execFileSync(resolveGitExecutable(), ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim();
  }

  hasWorkingTreeChanges(): boolean {
    return execFileSync(resolveGitExecutable(), ['status', '--porcelain', '--untracked-files=all'], {
      cwd: this.baseDir,
      encoding: 'utf8',
    }).trim().length > 0;
  }

  createWorktree(branchName: string, pathName: string, baseRef: string = 'HEAD'): string {
    const gitBin = resolveGitExecutable();
    const fullPath = path.resolve(this.baseDir, pathName);
    execFileSync(gitBin, ['check-ref-format', '--branch', branchName], { cwd: this.baseDir });
    execFileSync(gitBin, ['rev-parse', '--verify', `${baseRef}^{commit}`], { cwd: this.baseDir });

    logger.info(`Creating isolated worktree for branch ${branchName}`);
    execFileSync(gitBin, ['worktree', 'add', '--quiet', '-b', branchName, fullPath, baseRef], {
      cwd: this.baseDir,
      stdio: 'pipe',
    });

    return fullPath;
  }

  getChangedFiles(worktreePath: string): string[] {
    const output = execFileSync(resolveGitExecutable(), ['status', '--porcelain'], {
      cwd: worktreePath,
      encoding: 'utf8',
    });
    return output
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.slice(3));
  }

  cleanupWorktree(pathName: string, branchName: string, force: boolean = false): void {
    const gitBin = resolveGitExecutable();
    const fullPath = path.resolve(this.baseDir, pathName);
    logger.info(`Removing clean worktree for branch ${branchName}`);
    const removeArgs = force ? ['worktree', 'remove', '--force', fullPath] : ['worktree', 'remove', fullPath];
    const branchArgs = force ? ['branch', '-D', branchName] : ['branch', '-d', branchName];
    execFileSync(gitBin, removeArgs, { cwd: this.baseDir });
    execFileSync(gitBin, branchArgs, { cwd: this.baseDir });
  }
}

import { execFileSync, execSync } from 'child_process';
import { logger } from '../logging/run-logger.js';
import path from 'path';
import fs from 'fs';

export class GitRunner {
  private baseDir: string;

  constructor(baseDir: string = process.cwd()) {
    this.baseDir = baseDir;
  }

  createWorktree(branchName: string, pathName: string): string {
    const fullPath = path.resolve(this.baseDir, pathName);
    logger.info(`Creating worktree at ${fullPath} for branch ${branchName}`);
    
    execFileSync('git', ['worktree', 'add', '-b', branchName, fullPath], { cwd: this.baseDir });
    
    return fullPath;
  }

  getChangedFiles(worktreePath: string): string[] {
    const output = execSync('git status --porcelain', { cwd: worktreePath }).toString();
    return output.split('\n').filter(line => line.trim() !== '').map(line => line.substring(3));
  }

  cleanupWorktree(pathName: string, branchName: string): void {
    const fullPath = path.resolve(this.baseDir, pathName);
    logger.info(`Cleaning up worktree at ${fullPath}`);
    
    execFileSync('git', ['worktree', 'remove', '--force', fullPath], { cwd: this.baseDir });
    execFileSync('git', ['branch', '-d', branchName], { cwd: this.baseDir });
  }
}

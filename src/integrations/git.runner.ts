import { execSync } from 'child_process';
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
    
    // Create new branch from current HEAD
    execSync(`git checkout -b ${branchName}`, { cwd: this.baseDir });
    execSync(`git worktree add ${fullPath} ${branchName}`, { cwd: this.baseDir });
    
    return fullPath;
  }

  getChangedFiles(worktreePath: string): string[] {
    const output = execSync('git status --porcelain', { cwd: worktreePath }).toString();
    return output.split('\n').filter(line => line.trim() !== '').map(line => line.substring(3));
  }

  cleanupWorktree(pathName: string, branchName: string): void {
    const fullPath = path.resolve(this.baseDir, pathName);
    logger.info(`Cleaning up worktree at ${fullPath}`);
    
    execSync(`git worktree remove ${fullPath}`, { cwd: this.baseDir });
    execSync(`git branch -d ${branchName}`, { cwd: this.baseDir });
  }
}

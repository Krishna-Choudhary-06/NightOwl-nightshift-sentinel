import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';
import { resolveGitExecutable } from './exec-resolver.js';

export interface PublicationResult {
  published: boolean;
  branchName: string;
  githubUrl?: string;
  reason?: string;
}

export class GitHubPublisher {
  async publish(worktreePath: string, branchName: string, approvedFiles: string[]): Promise<PublicationResult> {
    logger.info(`Publishing branch ${branchName} from ${worktreePath}`);
    const gitBin = resolveGitExecutable();

    try {
      // 0. Validate branch
      if (branchName === 'main' || branchName === 'master') {
        throw new Error(`Refusing to publish to protected branch: ${branchName}`);
      }

      const resolvedWorktree = path.resolve(worktreePath);
      for (const file of approvedFiles) {
        if (path.isAbsolute(file)) {
          throw new Error(`Approved file must be repository-relative: ${file}`);
        }
        const resolvedFile = path.resolve(resolvedWorktree, file);
        const relativeFile = path.relative(resolvedWorktree, resolvedFile);
        if (relativeFile === '..' || relativeFile.startsWith(`..${path.sep}`) || path.isAbsolute(relativeFile)) {
          throw new Error(`Approved file is outside the worktree: ${file}`);
        }
      }

      // 1. Stage only approved files
      for (const file of approvedFiles) {
        const fullPath = path.resolve(resolvedWorktree, file);
        logger.info(`Staging ${fullPath}`);
        const relativePath = path.relative(resolvedWorktree, fullPath);
        logger.info(`Running: git add -f ${relativePath}`);
        if (!fs.existsSync(fullPath)) {
          logger.error(`File does not exist: ${fullPath}`);
          continue;
        }
        execFileSync(gitBin, ['add', '-f', relativePath], { cwd: resolvedWorktree });
      }

      // 2. Commit
      try {
        execFileSync(gitBin, ['commit', '-m', `fix: automated repair for ${branchName}`], {
          cwd: resolvedWorktree,
          shell: false,
        });
      } catch (e: any) {
        const combined = `${e?.message || ''}\n${e?.stdout?.toString() || ''}\n${e?.stderr?.toString() || ''}`;
        if (!combined.includes('nothing to commit')) throw e;
        logger.info('No uncommitted changes to commit (already committed on branch).');
      }

      // 3. Push to remote (fail closed if push fails)
      execFileSync(gitBin, ['push', 'origin', branchName], {
        cwd: resolvedWorktree,
        shell: false,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      logger.info(`Successfully pushed branch ${branchName} to origin`);

      let githubUrl = `https://github.com/org/repo/tree/${branchName}`;
      try {
        const remoteUrl = execFileSync(gitBin, ['remote', 'get-url', 'origin'], {
          cwd: resolvedWorktree,
          encoding: 'utf8',
        }).trim();
        const m = remoteUrl.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
        if (m) {
          githubUrl = `https://github.com/${m[1]}/tree/${branchName}`;
        }
      } catch {
        // fallback to default URL
      }

      return {
        published: true,
        branchName,
        githubUrl
      };
    } catch (e: any) {
      logger.error(`Publication failed: ${e.message}`);
      return { published: false, branchName, reason: `Publication failed: ${e.message}` };
    }
  }
}

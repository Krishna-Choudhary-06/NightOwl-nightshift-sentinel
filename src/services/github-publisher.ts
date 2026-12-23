import { execFileSync } from 'child_process';
import { logger } from '../logging/run-logger.js';
import path from 'path';
import fs from 'fs';

export interface PublicationResult {
  published: boolean;
  branchName: string;
  githubUrl?: string;
  reason?: string;
}

export class GitHubPublisher {
  async publish(worktreePath: string, branchName: string, approvedFiles: string[]): Promise<PublicationResult> {
    logger.info(`Publishing branch ${branchName} from ${worktreePath}`);

    try {
      // 0. Validate branch
      if (branchName === 'main' || branchName === 'master') {
        throw new Error(`Refusing to publish to protected branch: ${branchName}`);
      }

      // 1. Stage only approved files
      for (const file of approvedFiles) {
        const fullPath = path.resolve(worktreePath, file);
        logger.info(`Staging ${fullPath}`);
        // Ensure relative to worktree
        const relativePath = path.relative(worktreePath, fullPath);
        // Explicitly force add to ensure staging
        logger.info(`Running: git add -f ${relativePath}`);
        // DEBUG: check file exists
        if (!fs.existsSync(fullPath)) {
            logger.error(`File does not exist: ${fullPath}`);
            continue;
        }
        execFileSync('git', ['add', '-f', relativePath], { cwd: worktreePath });
      }

      // 2. Commit
      try {
        execFileSync('git', ['commit', '-m', `fix: automated repair for ${branchName}`], { cwd: worktreePath, shell: false });
      } catch (e: any) {
        const combined = `${e?.message || ''}\n${e?.stdout?.toString() || ''}\n${e?.stderr?.toString() || ''}`;
        if (!combined.includes('nothing to commit')) throw e;
        logger.info('No uncommitted changes to commit (already committed on branch).');
      }

      // 3. Push to remote (fail closed if push fails)
      execFileSync('git', ['push', 'origin', branchName], {
        cwd: worktreePath,
        shell: false,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      logger.info(`Successfully pushed branch ${branchName} to origin`);

      let githubUrl = `https://github.com/org/repo/tree/${branchName}`;
      try {
        const remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], {
          cwd: worktreePath,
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

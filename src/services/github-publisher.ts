import { execFileSync } from 'child_process';
import { logger } from '../logging/run-logger.js';
import path from 'path';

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
        execFileSync('git', ['add', file], { cwd: worktreePath });
      }

      // 2. Commit
      execFileSync('git', ['commit', '-m', `fix: automated repair for ${branchName}`], { cwd: worktreePath });

      // 3. Push to remote (mocked/controlled environment)
      // In a real scenario, this would be: execFileSync('git', ['push', 'origin', branchName], ...);
      // For Milestone 4, log the intent to push instead.
      logger.info(`Simulating push to origin for branch ${branchName}`);
      
      return {
        published: true,
        branchName,
        githubUrl: `https://github.com/org/repo/tree/${branchName}`
      };
    } catch (e: any) {
      return { published: false, branchName, reason: `Publication failed: ${e.message}` };
    }
  }
}

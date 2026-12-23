import path from 'node:path';
import { GitRunner } from '../integrations/git.runner.js';

export function assertLiveSmokeTarget(
  targetRepositoryPath: string,
  applicationRepositoryPath: string,
  defaultBranch: string,
): void {
  const targetGit = new GitRunner(path.resolve(targetRepositoryPath));
  const applicationGit = new GitRunner(path.resolve(applicationRepositoryPath));
  const targetRoot = normalizeRoot(targetGit.getRepositoryRoot());
  const applicationRoot = normalizeRoot(applicationGit.getRepositoryRoot());

  if (targetRoot === applicationRoot) {
    throw new Error('Live smoke mode requires a separate target repository, not the NightOwl checkout.');
  }
  if (targetGit.getCurrentBranch() !== defaultBranch) {
    throw new Error(`Live smoke target must be checked out on DEFAULT_BRANCH (${defaultBranch}).`);
  }
  if (targetGit.hasWorkingTreeChanges()) {
    throw new Error('Live smoke target must have a clean working tree, including untracked files.');
  }

  const headSha = targetGit.getCommitSha('HEAD');
  const baseSha = targetGit.getCommitSha(defaultBranch);
  if (headSha !== baseSha) {
    throw new Error('Live smoke target HEAD must match DEFAULT_BRANCH before starting.');
  }
}

function normalizeRoot(repositoryPath: string): string {
  const normalized = path.resolve(repositoryPath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

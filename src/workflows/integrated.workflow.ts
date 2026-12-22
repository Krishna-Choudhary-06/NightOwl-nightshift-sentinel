import { AgentWorkflowRunner } from '@future-agi/omega-core/workflow';
import { logger } from '../logging/run-logger.js';
import { RepositoryRegistry } from '../services/repository-registry.js';
import { SonarClient } from '../integrations/sonar.client.js';
import { IssuePolicy } from '../safety/issue-policy.js';
import { ScoutContract as ScoutAgent } from '../agents/scout.agent.js';
import { WorktreeManager } from '../services/worktree-manager.js';
import { RepairLedger } from '../state/repair-ledger.js';
import { TirionRunner } from '../integrations/tirion.runner.js';
import { VerifierContract as VerifierAgent } from '../agents/verifier.agent.js';
import { VerificationService } from '../services/verification-service.js';
import { GitHubPublisher } from '../services/github-publisher.js';
import path from 'path';

export const NightlyWorkflow = new AgentWorkflowRunner({
  agents: [
    {
      id: 'scout',
      name: 'ScoutAgent',
      instructions: 'You are a Scout agent that reads SonarQube issues.',
      model: 'gemini-3.5-flash',
    },
    {
      id: 'fixer',
      name: 'FixerAgent',
      instructions: 'You are a Fixer agent that applies patches.',
      model: 'gemini-3.5-flash',
    },
    {
      id: 'verifier',
      name: 'VerifierAgent',
      instructions: 'You are a Verifier agent that checks test results.',
      model: 'gemini-3.5-flash',
    },
  ],
});

export const runAutonomousRepair = async () => {
  const registry = new RepositoryRegistry();
  await registry.init();
  const ledger = new RepairLedger(path.resolve(process.cwd(), 'state', 'repair-ledger.json'));
  
  const repos = registry.listRepositories();
  for (const repo of repos) {
    const client = new SonarClient();
    const issues = await client.getUnresolvedIssues();
    
    for (const issue of issues) {
      const triage = IssuePolicy.triage(issue);
      if (!triage.isSafe) continue;
      
      // Assume we get baseCommit somehow, for demo let's use a dummy
      const baseCommit = 'HEAD'; 
      
      if (await ledger.has(issue.key, baseCommit)) continue;
      
      // Proceed with integrated workflow...
      logger.info(`Starting repair for ${issue.key} in ${repo.name}`);
      
      // 1. Create worktree
      const manager = new WorktreeManager();
      const worktreePath = manager.createWorktree(repo.localPath, `fix-${issue.key}`);
      
      // 2. Invoke Tirion
      // ... assume tirion result ...
      const approvedFiles = ['src/some-file.ts']; // mock for workflow logic

      // 3. Verify
      const verifier = new VerificationService();
      const verification = await verifier.verify(repo.localPath, worktreePath, issue);
      await ledger.record({
        issueKey: issue.key,
        baseCommitSha: baseCommit,
        status: verification.verified ? 'local_checks_passed' : 'failed',
        repositoryPath: repo.localPath,
        worktreePath,
        branchName: `fix-${issue.key}`,
        changedFiles: verification.changedFiles,
        reason: verification.reason
      });

      if (verification.verified) {
        // 4. Publish
        const publisher = new GitHubPublisher();
        const publication = await publisher.publish(worktreePath, `fix-${issue.key}`, approvedFiles);
        await ledger.record({
          issueKey: issue.key,
          baseCommitSha: baseCommit,
          status: publication.published ? 'local_checks_passed' : 'failed',
          repositoryPath: repo.localPath,
          worktreePath,
          branchName: `fix-${issue.key}`,
          changedFiles: approvedFiles,
          reason: publication.reason || 'Published'
        });
      }
    }
  }
};

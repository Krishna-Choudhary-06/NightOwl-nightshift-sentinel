import { AgentWorkflowRunner } from '@future-agi/omega-core/workflow';
import { AutonomousRepairOptions, runAutonomousRepairForRepository } from '../services/repair-runner.js';
import { RepositoryRegistry } from '../services/repository-registry.js';

export { runAutonomousRepairForRepository };
export type { AutonomousRepairOptions };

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
  const repos = registry.listRepositories();
  for (const repo of repos) {
    if (!repo.sonarProjectKey) continue;
    await runAutonomousRepairForRepository(repo, { mode: 'REAL' });
  }
};

import { requireToolJournal } from '@future-agi/omega-core';
import { parseRunModeArgs } from './config/cli.js';
import { config, validateConfig } from './config/env.js';
import { TirionRunner } from './integrations/tirion.runner.js';
import { logger } from './logging/run-logger.js';
import { assertLiveSmokeTarget } from './safety/live-smoke.js';
import { runNightlyWorkflow } from './workflows/nightly.workflow.js';

async function main(): Promise<void> {
  const mode = parseRunModeArgs(process.argv.slice(2));
  validateConfig();
  requireToolJournal();
  if (mode.kind === 'live-smoke') {
    assertLiveSmokeTarget(config.targetRepoPath, process.cwd(), config.defaultBranch);
    new TirionRunner().assertReady();
    logger.info('Live smoke preflight passed.', { approvedIssueKey: mode.approvedIssueKey });
  }
  const result = await runNightlyWorkflow(config.targetRepoPath, {
    ...(mode.kind === 'live-smoke' ? { approvedIssueKey: mode.approvedIssueKey } : {}),
  });
  if (result.status !== 'succeeded') {
    throw new Error(`NightOwl workflow finished with status: ${result.status}.`);
  }
  logger.info('NightOwl workflow completed.', { workflowRunId: result.id });
}

main().catch((error: unknown) => {
  logger.error('NightOwl failed.', error);
  process.exitCode = 1;
});

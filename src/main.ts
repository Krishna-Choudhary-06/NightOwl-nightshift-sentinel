import { requireToolJournal } from '@future-agi/omega-core';
import { validateConfig } from './config/env.js';
import { logger } from './logging/run-logger.js';
import { runNightlyWorkflow } from './workflows/nightly.workflow.js';

async function main(): Promise<void> {
  validateConfig();
  requireToolJournal();
  const result = await runNightlyWorkflow();
  if (result.status !== 'succeeded') {
    throw new Error(`NightOwl workflow finished with status: ${result.status}.`);
  }
  logger.info('NightOwl workflow completed.', { workflowRunId: result.id });
}

main().catch((error: unknown) => {
  logger.error('NightOwl failed.', error);
  process.exitCode = 1;
});

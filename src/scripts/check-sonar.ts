import { SonarClient } from '../integrations/sonar.client.js';
import { logger } from '../logging/run-logger.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function main(): Promise<void> {
  const client = new SonarClient();
  logger.info('Fetching SonarQube issues...');
  const issues = await client.getUnresolvedIssues();
  logger.info(`Found ${issues.length} unresolved issues.`);
  console.table(issues.slice(0, 5));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    logger.error('Failed to fetch SonarQube issues.', error);
    process.exitCode = 1;
  });
}

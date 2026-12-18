import { SonarClient } from './src/integrations/sonar.client';
import { logger } from './src/logging/run-logger';

async function main() {
  try {
    const client = new SonarClient();
    logger.info('Fetching SonarQube issues...');
    const issues = await client.getUnresolvedIssues();
    logger.info(`Found ${issues.length} issues.`);
    console.table(issues.slice(0, 5));
  } catch (err) {
    logger.error('Failed to fetch issues', err);
  }
}

// Only run if called directly
if (require.main === module) {
  main();
}

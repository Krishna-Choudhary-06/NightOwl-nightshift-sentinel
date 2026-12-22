import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export const config = {
  omegaModel: process.env.OMEGA_MODEL,
  sonarHostUrl: process.env.SONAR_HOST_URL || 'https://sonarcloud.io',
  sonarToken: process.env.SONAR_TOKEN,
  sonarOrganization: process.env.SONAR_ORGANIZATION,
  sonarProjectKey: process.env.SONAR_PROJECT_KEY,
  targetRepoPath: process.env.TARGET_REPO_PATH || path.resolve(process.cwd(), '../nightowl-target-repo'),
  defaultBranch: process.env.DEFAULT_BRANCH || 'main',
  maxRepairsPerRun: parseInt(process.env.MAX_REPAIRS_PER_RUN || '3', 10),
  maxTirionSeconds: parseInt(process.env.MAX_TIRION_SECONDS || '900', 10),
  pollIntervalMinutes: parseInt(process.env.POLL_INTERVAL_MINUTES || '15', 10),
};

export const validateConfig = () => {
  const required = ['SONAR_TOKEN', 'SONAR_ORGANIZATION', 'SONAR_PROJECT_KEY'];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
};

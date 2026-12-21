import dotenv from 'dotenv';

dotenv.config();

function positiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive whole number.`);
  }
  return value;
}

export const config = {
  omegaModel: process.env.OMEGA_MODEL,
  sonarHostUrl: process.env.SONAR_HOST_URL || 'https://sonarcloud.io',
  sonarToken: process.env.SONAR_TOKEN,
  sonarOrganization: process.env.SONAR_ORGANIZATION,
  sonarProjectKey: process.env.SONAR_PROJECT_KEY,
  targetRepoPath: process.env.TARGET_REPO_PATH || '.',
  defaultBranch: process.env.DEFAULT_BRANCH || 'main',
  maxRepairsPerRun: positiveIntegerEnv('MAX_REPAIRS_PER_RUN', 3),
  maxTirionSeconds: positiveIntegerEnv('MAX_TIRION_SECONDS', 900),
  pollIntervalMinutes: positiveIntegerEnv('POLL_INTERVAL_MINUTES', 15),
};

export const validateConfig = () => {
  const required = [
    ['SONAR_TOKEN', config.sonarToken],
    ['SONAR_ORGANIZATION', config.sonarOrganization],
    ['SONAR_PROJECT_KEY', config.sonarProjectKey],
  ] as const;
  const missing = required.filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
};

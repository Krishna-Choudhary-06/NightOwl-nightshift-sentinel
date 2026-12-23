import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'path';

dotenv.config();

function getDefaultAllowedRoots(): string[] {
  const workspaceParent = path.resolve(process.cwd(), '..');
  if (process.platform === 'win32') {
    const roots: string[] = [workspaceParent];
    for (let code = 67; code <= 90; code++) {
      const drive = `${String.fromCharCode(code)}:\\`;
      try {
        if (fs.existsSync(drive) && !roots.some(r => r.toLowerCase() === drive.toLowerCase())) {
          roots.push(drive);
        }
      } catch {
        // ignore inaccessible drive
      }
    }
    return roots;
  }
  return [workspaceParent, '/'];
}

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

const parsedAllowedRoots = process.env.ALLOWED_ROOTS
  ? process.env.ALLOWED_ROOTS.split(',').map(s => path.resolve(s.trim())).filter(Boolean)
  : getDefaultAllowedRoots();

const managedCloneRoot = path.resolve(
  process.env.MANAGED_CLONE_ROOT || path.join(path.resolve(process.cwd(), '..'), 'nightowl-clones')
);

export const config = {
  omegaModel: process.env.OMEGA_MODEL,
  sonarHostUrl: process.env.SONAR_HOST_URL || 'https://sonarcloud.io',
  sonarToken: process.env.SONAR_TOKEN,
  sonarOrganization: process.env.SONAR_ORGANIZATION,
  sonarProjectKey: process.env.SONAR_PROJECT_KEY,
  targetRepoPath: process.env.TARGET_REPO_PATH || path.resolve(process.cwd(), '../nightowl-target-repo'),
  defaultBranch: process.env.DEFAULT_BRANCH || 'main',
  maxRepairsPerRun: positiveIntegerEnv('MAX_REPAIRS_PER_RUN', 3),
  maxTirionSeconds: positiveIntegerEnv('MAX_TIRION_SECONDS', 900),
  pollIntervalMinutes: positiveIntegerEnv('POLL_INTERVAL_MINUTES', 15),
  allowedRoots: parsedAllowedRoots,
  managedCloneRoot,
};

export function validateConfig(values: Pick<
  typeof config,
  'sonarToken' | 'sonarOrganization' | 'sonarProjectKey' | 'sonarHostUrl' | 'targetRepoPath' | 'defaultBranch'
> = config): void {
  const required = [
    ['SONAR_TOKEN', values.sonarToken],
    ['SONAR_ORGANIZATION', values.sonarOrganization],
    ['SONAR_PROJECT_KEY', values.sonarProjectKey],
  ] as const;
  const missing = required.filter(([, value]) => !value?.trim()).map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  if (!values.targetRepoPath.trim()) {
    throw new Error('TARGET_REPO_PATH must not be empty.');
  }
  if (!values.defaultBranch.trim()) {
    throw new Error('DEFAULT_BRANCH must not be empty.');
  }

  let hostUrl: URL;
  try {
    hostUrl = new URL(values.sonarHostUrl);
  } catch {
    throw new Error('SONAR_HOST_URL must be a valid HTTP or HTTPS URL.');
  }
  if (!['http:', 'https:'].includes(hostUrl.protocol) || hostUrl.username || hostUrl.password ||
      hostUrl.search || hostUrl.hash) {
    throw new Error('SONAR_HOST_URL must be an HTTP or HTTPS base URL without credentials, query, or fragment.');
  }
}

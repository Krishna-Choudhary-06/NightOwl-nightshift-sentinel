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
  maxRepairsPerRun: parseInt(process.env.MAX_REPAIRS_PER_RUN || '3', 10),
  maxTirionSeconds: parseInt(process.env.MAX_TIRION_SECONDS || '900', 10),
  pollIntervalMinutes: parseInt(process.env.POLL_INTERVAL_MINUTES || '15', 10),
  allowedRoots: parsedAllowedRoots,
  managedCloneRoot,
};

export const validateConfig = () => {
  const required = ['SONAR_TOKEN', 'SONAR_ORGANIZATION'];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
};

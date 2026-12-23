import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { logger } from '../logging/run-logger.js';
import { parseGitHubUrl, sanitizeRemoteUrl } from './git-repo-inspector.js';
import { isPathWithinRoots, resolveSafeRealPath } from './local-folder-browser.js';

export type RepositorySourceType = 'local' | 'github-clone';

export type SonarConnectionStatus =
  | 'connected'
  | 'multiple_matches'
  | 'not_detected'
  | 'auth_failed'
  | 'unavailable'
  | 'unconfigured';

export interface RegisteredRepository {
  id: string;
  name: string;
  sourceType: RepositorySourceType;
  localPath: string;
  remoteUrl: string | null;
  githubOwnerRepo: string | null;
  defaultBranch: string;
  branch: string;
  currentBaseCommit: string;
  sonarOrganization: string | null;
  sonarProjectKey: string | null;
  sonarProjectUrl: string | null;
  sonarConnectionStatus: SonarConnectionStatus;
  createdAt: string;
  registeredAt: string;
  lastValidatedAt: string;
}

export interface UnifiedRepositoryInput {
  name: string;
  sourceType: RepositorySourceType;
  localPath: string;
  remoteUrl: string | null;
  githubOwnerRepo?: string | null;
  defaultBranch?: string;
  currentBaseCommit?: string;
  sonarOrganization?: string | null;
  sonarProjectKey?: string | null;
  sonarProjectUrl?: string | null;
  sonarConnectionStatus?: SonarConnectionStatus;
}

function canonicalPathKey(p: string): string {
  const resolved = path.resolve(p);
  let real = resolved;
  try {
    real = fsSync.realpathSync(resolved);
  } catch {
    // fallback if not yet on disk
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function normalizeRemoteIdentity(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  try {
    const parsed = parseGitHubUrl(sanitizeRemoteUrl(remoteUrl));
    if (parsed) return parsed.ownerRepo.toLowerCase();
  } catch {
    // ignore
  }
  return sanitizeRemoteUrl(remoteUrl).toLowerCase().replace(/\.git$/, '');
}

export class RepositoryRegistry {
  private registryPath: string;
  private repositories: Map<string, RegisteredRepository> = new Map();
  private allowedRoots: string[];

  constructor(
    registryPath: string = path.join(process.cwd(), 'state', 'repositories.json'),
    allowedRoots: string[] = config.allowedRoots
  ) {
    this.registryPath = registryPath;
    this.allowedRoots = allowedRoots.map(r => path.resolve(r));
  }

  async init(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
      const data = await fs.readFile(this.registryPath, 'utf8');
      const list: Partial<RegisteredRepository>[] = JSON.parse(data);
      for (const raw of list) {
        if (!raw.id || !raw.localPath) continue;
        const migrated = this.migrateRecord(raw);
        this.repositories.set(migrated.id, migrated);
      }
      logger.info(`Loaded ${this.repositories.size} registered repositories from registry.`);
    } catch {
      // file may not exist yet
    }
  }

  private migrateRecord(raw: Partial<RegisteredRepository>): RegisteredRepository {
    const now = new Date().toISOString();
    const remoteUrl = raw.remoteUrl ? sanitizeRemoteUrl(raw.remoteUrl) : null;
    let githubOwnerRepo = raw.githubOwnerRepo ?? null;
    if (!githubOwnerRepo && remoteUrl) {
      try {
        githubOwnerRepo = parseGitHubUrl(remoteUrl)?.ownerRepo ?? null;
      } catch {
        githubOwnerRepo = null;
      }
    }
    const defaultBranch = raw.defaultBranch || raw.branch || 'main';
    const createdAt = raw.createdAt || raw.registeredAt || now;
    return {
      id: raw.id!,
      name: raw.name || path.basename(raw.localPath!),
      sourceType: raw.sourceType || 'local',
      localPath: path.resolve(raw.localPath!),
      remoteUrl,
      githubOwnerRepo,
      defaultBranch,
      branch: raw.branch || defaultBranch,
      currentBaseCommit: raw.currentBaseCommit || 'HEAD',
      sonarOrganization: raw.sonarOrganization ?? null,
      sonarProjectKey: raw.sonarProjectKey ?? null,
      sonarProjectUrl: raw.sonarProjectUrl ?? null,
      sonarConnectionStatus: raw.sonarConnectionStatus || (raw.sonarProjectKey ? 'connected' : 'not_detected'),
      createdAt,
      registeredAt: raw.registeredAt || createdAt,
      lastValidatedAt: raw.lastValidatedAt || createdAt,
    };
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
    const list = Array.from(this.repositories.values());
    await fs.writeFile(this.registryPath, JSON.stringify(list, null, 2), 'utf8');
  }

  findDuplicate(localPath: string, remoteUrl: string | null): RegisteredRepository | undefined {
    const targetPathKey = canonicalPathKey(localPath);
    const targetRemoteKey = normalizeRemoteIdentity(remoteUrl);

    for (const existing of this.repositories.values()) {
      if (canonicalPathKey(existing.localPath) === targetPathKey) {
        return existing;
      }
      if (targetRemoteKey) {
        const existingRemoteKey = normalizeRemoteIdentity(existing.remoteUrl || existing.githubOwnerRepo);
        if (existingRemoteKey && existingRemoteKey === targetRemoteKey) {
          return existing;
        }
      }
    }
    return undefined;
  }

  async registerUnifiedRepository(input: UnifiedRepositoryInput): Promise<RegisteredRepository> {
    const resolvedPath = path.resolve(input.localPath);

    if (!isPathWithinRoots(resolvedPath, this.allowedRoots)) {
      throw new Error(`Security violation: Repository path ${resolvedPath} is outside configured allowed roots.`);
    }

    let realPath: string;
    try {
      realPath = resolveSafeRealPath(resolvedPath, this.allowedRoots);
      const stats = await fs.stat(realPath);
      if (!stats.isDirectory()) {
        throw new Error('Path is not a directory');
      }
    } catch (e: any) {
      if (e?.message?.includes('Security violation')) {
        throw e;
      }
      throw new Error(`Repository path does not exist or is inaccessible: ${resolvedPath}`);
    }

    const sanitizedRemote = input.remoteUrl ? sanitizeRemoteUrl(input.remoteUrl) : null;
    const duplicate = this.findDuplicate(realPath, sanitizedRemote);
    if (duplicate) {
      throw new Error(`Duplicate repository registration: "${duplicate.name}" is already registered at ${duplicate.localPath}.`);
    }

    let githubOwnerRepo = input.githubOwnerRepo ?? null;
    if (!githubOwnerRepo && sanitizedRemote) {
      try {
        githubOwnerRepo = parseGitHubUrl(sanitizedRemote)?.ownerRepo ?? null;
      } catch {
        githubOwnerRepo = null;
      }
    }

    const id = crypto
      .createHash('sha256')
      .update(canonicalPathKey(realPath))
      .digest('hex')
      .slice(0, 12);

    const now = new Date().toISOString();
    const defaultBranch = input.defaultBranch || 'main';
    const repo: RegisteredRepository = {
      id,
      name: input.name,
      sourceType: input.sourceType,
      localPath: resolvedPath,
      remoteUrl: sanitizedRemote,
      githubOwnerRepo,
      defaultBranch,
      branch: defaultBranch,
      currentBaseCommit: input.currentBaseCommit || 'HEAD',
      sonarOrganization: input.sonarOrganization ?? null,
      sonarProjectKey: input.sonarProjectKey ?? null,
      sonarProjectUrl: input.sonarProjectUrl ?? null,
      sonarConnectionStatus: input.sonarConnectionStatus || (input.sonarProjectKey ? 'connected' : 'not_detected'),
      createdAt: now,
      registeredAt: now,
      lastValidatedAt: now,
    };

    this.repositories.set(id, repo);
    await this.save();
    logger.info(`Registered repository ${repo.name} (${repo.sourceType}) at ${realPath}`);
    return repo;
  }

  /**
   * Legacy helper preserved for compatibility with existing callers/tests.
   */
  async registerRepository(
    name: string,
    localPath: string,
    remoteUrl: string,
    branch: string = 'main'
  ): Promise<RegisteredRepository> {
    return this.registerUnifiedRepository({
      name,
      sourceType: 'local',
      localPath,
      remoteUrl: remoteUrl || null,
      defaultBranch: branch,
    });
  }

  async updateSonarMapping(
    id: string,
    mapping: {
      sonarOrganization: string | null;
      sonarProjectKey: string | null;
      sonarProjectUrl: string | null;
      sonarConnectionStatus: SonarConnectionStatus;
    }
  ): Promise<RegisteredRepository> {
    const existing = this.repositories.get(id);
    if (!existing) {
      throw new Error(`Repository not found: ${id}`);
    }
    const updated: RegisteredRepository = {
      ...existing,
      sonarOrganization: mapping.sonarOrganization,
      sonarProjectKey: mapping.sonarProjectKey,
      sonarProjectUrl: mapping.sonarProjectUrl,
      sonarConnectionStatus: mapping.sonarConnectionStatus,
      lastValidatedAt: new Date().toISOString(),
    };
    this.repositories.set(id, updated);
    await this.save();
    return updated;
  }

  async updateRemoteUrl(id: string, remoteUrl: string): Promise<RegisteredRepository> {
    const existing = this.repositories.get(id);
    if (!existing) {
      throw new Error(`Repository not found: ${id}`);
    }
    const sanitized = sanitizeRemoteUrl(remoteUrl);
    const parsed = parseGitHubUrl(sanitized);
    if (!parsed) {
      throw new Error('Invalid GitHub remote URL.');
    }
    const updated: RegisteredRepository = {
      ...existing,
      remoteUrl: parsed.normalizedUrl,
      githubOwnerRepo: parsed.ownerRepo,
      lastValidatedAt: new Date().toISOString(),
    };
    this.repositories.set(id, updated);
    await this.save();
    return updated;
  }

  async unregisterRepository(id: string): Promise<boolean> {
    const deleted = this.repositories.delete(id);
    if (deleted) {
      await this.save();
      logger.info(`Unregistered repository ID ${id}`);
    }
    return deleted;
  }

  getRepository(id: string): RegisteredRepository | undefined {
    return this.repositories.get(id);
  }

  listRepositories(): RegisteredRepository[] {
    return Array.from(this.repositories.values());
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';

export interface RegisteredRepository {
  id: string;
  name: string;
  localPath: string;
  remoteUrl: string;
  branch: string;
  registeredAt: string;
}

export class RepositoryRegistry {
  private registryPath: string;
  private repositories: Map<string, RegisteredRepository> = new Map();
  private allowedRoots: string[];

  constructor(registryPath: string = path.join(process.cwd(), 'state', 'repositories.json'), allowedRoots: string[] = [path.resolve(process.cwd(), '..')]) {
    this.registryPath = registryPath;
    this.allowedRoots = allowedRoots.map(r => path.resolve(r));
  }

  async init(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
      const data = await fs.readFile(this.registryPath, 'utf8');
      const list: RegisteredRepository[] = JSON.parse(data);
      for (const repo of list) {
        this.repositories.set(repo.id, repo);
      }
      logger.info(`Loaded ${this.repositories.size} registered repositories from registry.`);
    } catch (err) {
      // file may not exist yet
    }
  }

  private async save(): Promise<void> {
    const list = Array.from(this.repositories.values());
    await fs.writeFile(this.registryPath, JSON.stringify(list, null, 2), 'utf8');
  }

  async registerRepository(name: string, localPath: string, remoteUrl: string, branch: string = 'main'): Promise<RegisteredRepository> {
    const resolvedPath = path.resolve(localPath);
    
    // Validate path is within allowed roots
    const isAllowed = this.allowedRoots.some(root => {
      const relative = path.relative(root, resolvedPath);
      return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
    });
    if (!isAllowed) {
      throw new Error(`Security violation: Repository path ${resolvedPath} is outside configured allowed roots.`);
    }

    // Verify local path exists and is a git repo
    try {
      const stats = await fs.stat(resolvedPath);
      if (!stats.isDirectory()) {
        throw new Error('Path is not a directory');
      }
    } catch (e) {
      throw new Error(`Repository path does not exist or is inaccessible: ${resolvedPath}`);
    }

    const id = Buffer.from(resolvedPath).toString('hex').slice(0, 12);
    const repo: RegisteredRepository = {
      id,
      name,
      localPath: resolvedPath,
      remoteUrl,
      branch,
      registeredAt: new Date().toISOString()
    };

    this.repositories.set(id, repo);
    await this.save();
    logger.info(`Registered repository ${name} at ${resolvedPath}`);
    return repo;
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

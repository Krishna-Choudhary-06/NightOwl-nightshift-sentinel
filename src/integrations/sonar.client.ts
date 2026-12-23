import { config } from '../config/env.js';
import { parseGitHubUrl } from '../services/git-repo-inspector.js';
import { SonarConnectionStatus } from '../services/repository-registry.js';
import type { SonarIssue } from './sonar.types.js';

interface SonarIssuePayload {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  message: string;
  effort?: string;
  debt?: string;
}

interface SonarSearchResponse {
  issues: SonarIssuePayload[];
  paging?: { total: number };
  total?: number;
}

export interface SonarClientOptions {
  hostUrl?: string;
  token?: string;
  organization?: string;
  projectKey?: string;
  fetcher?: typeof fetch;
}

export interface SonarProjectCandidate {
  key: string;
  name: string;
  organization: string;
  githubRepo: string | null;
  projectUrl: string;
}

export interface SonarDiscoveryResult {
  status: SonarConnectionStatus;
  organization: string | null;
  matchedProject?: SonarProjectCandidate;
  candidates: SonarProjectCandidate[];
  allProjects: SonarProjectCandidate[];
  message: string;
}

export class SonarApiError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number,
    public readonly code: 'AUTH_FAILED' | 'FORBIDDEN' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'BAD_RESPONSE'
  ) {
    super(message);
    this.name = 'SonarApiError';
  }
}

export class SonarClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly organization: string;
  private readonly projectKey?: string;
  private readonly fetcher: typeof fetch;

  constructor(options: SonarClientOptions = {}) {
    const token = options.token ?? config.sonarToken;
    const organization = options.organization ?? config.sonarOrganization;

    if (!token || !organization) {
      throw new Error('SonarQube configuration missing: SONAR_TOKEN and SONAR_ORGANIZATION are required.');
    }

    this.baseUrl = (options.hostUrl ?? config.sonarHostUrl).replace(/\/+$/, '');
    this.token = token;
    this.organization = organization;
    this.projectKey = options.projectKey ?? config.sonarProjectKey;
    this.fetcher = options.fetcher ?? fetch;
  }

  private get authHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
    };
  }

  private async fetchJson(url: string): Promise<any> {
    let response: Response;
    try {
      response = await this.fetcher(url, { headers: this.authHeaders });
    } catch (err: any) {
      throw new SonarApiError(`SonarCloud connection unavailable: ${err?.message || 'Network error'}`, 0, 'UNAVAILABLE');
    }

    if (response.status === 401) {
      throw new SonarApiError('SonarCloud authentication failed (401 Unauthorized). Check SONAR_TOKEN.', 401, 'AUTH_FAILED');
    }
    if (response.status === 403) {
      throw new SonarApiError('SonarCloud access denied (403 Forbidden). Check token permissions.', 403, 'FORBIDDEN');
    }
    if (response.status === 429) {
      throw new SonarApiError('SonarCloud rate limit exceeded (429 Too Many Requests). Try again later.', 429, 'RATE_LIMITED');
    }
    if (!response.ok) {
      throw new SonarApiError(`Sonar API error: ${response.statusText || response.status}`, response.status, 'BAD_RESPONSE');
    }

    return response.json();
  }

  async getUnresolvedIssues(projectKeyOverride?: string): Promise<SonarIssue[]> {
    const targetProjectKey = projectKeyOverride ?? this.projectKey;
    if (!targetProjectKey) {
      throw new Error('SonarQube projectKey is required to fetch issues.');
    }

    const issues: SonarIssue[] = [];
    let page = 1;
    let total = Number.POSITIVE_INFINITY;

    while (issues.length < total) {
      const response = (await this.fetchIssuePage(targetProjectKey, page)) as SonarSearchResponse;
      total = response.paging?.total ?? response.total ?? 0;
      const pageIssues = Array.isArray(response.issues) ? response.issues : [];
      issues.push(...pageIssues.map((raw) => this.normalize(raw)));
      if (pageIssues.length === 0) break;
      page++;
    }

    return issues;
  }

  private async fetchIssuePage(projectKey: string, page: number) {
    const url = `${this.baseUrl}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=500&p=${page}`;
    return this.fetchJson(url);
  }

  async listAccessibleProjects(): Promise<SonarProjectCandidate[]> {
    const url = `${this.baseUrl}/api/projects/search?organization=${encodeURIComponent(this.organization)}&ps=500`;
    const data = await this.fetchJson(url);
    const components = Array.isArray(data.components) ? data.components : [];

    return components.map((c: any) => ({
      key: c.key,
      name: c.name || c.key,
      organization: c.organization || this.organization,
      githubRepo: null,
      projectUrl: `${this.baseUrl}/project/overview?id=${encodeURIComponent(c.key)}`,
    }));
  }

  async getProjectGitHubRepo(projectKey: string): Promise<string | null> {
    try {
      const bindingUrl = `${this.baseUrl}/api/alm_settings/get_binding?project=${encodeURIComponent(projectKey)}`;
      const binding = await this.fetchJson(bindingUrl);
      if (binding && typeof binding === 'object') {
        const repoField = binding.repository || binding.slug;
        if (typeof repoField === 'string' && repoField.includes('/')) {
          return repoField.trim();
        }
        if (typeof binding.url === 'string') {
          const parsed = parseGitHubUrl(binding.url);
          if (parsed) return parsed.ownerRepo;
        }
      }
    } catch (err: any) {
      if (err instanceof SonarApiError && (err.code === 'AUTH_FAILED' || err.code === 'RATE_LIMITED' || err.code === 'UNAVAILABLE')) {
        throw err;
      }
    }

    try {
      const linksUrl = `${this.baseUrl}/api/project_links/search?projectKey=${encodeURIComponent(projectKey)}`;
      const linksData = await this.fetchJson(linksUrl);
      const links = Array.isArray(linksData.links) ? linksData.links : [];
      for (const link of links) {
        if (typeof link.url === 'string') {
          try {
            const parsed = parseGitHubUrl(link.url);
            if (parsed) return parsed.ownerRepo;
          } catch {
            // ignore non-GitHub or credentialed URLs
          }
        }
      }
    } catch (err: any) {
      if (err instanceof SonarApiError && (err.code === 'AUTH_FAILED' || err.code === 'RATE_LIMITED' || err.code === 'UNAVAILABLE')) {
        throw err;
      }
    }

    return null;
  }

  async discoverProjectsForGitHubRepo(ownerRepo: string | null): Promise<SonarDiscoveryResult> {
    try {
      const projects = await this.listAccessibleProjects();

      for (const proj of projects) {
        proj.githubRepo = await this.getProjectGitHubRepo(proj.key);
      }

      if (!ownerRepo) {
        return {
          status: 'not_detected',
          organization: this.organization,
          candidates: [],
          allProjects: projects,
          message: 'No GitHub repository identity available for automatic SonarCloud matching.',
        };
      }

      const normalizedTarget = ownerRepo.toLowerCase();
      const candidates = projects.filter(
        p => p.githubRepo && p.githubRepo.toLowerCase() === normalizedTarget
      );

      if (candidates.length === 1) {
        return {
          status: 'connected',
          organization: this.organization,
          matchedProject: candidates[0],
          candidates,
          allProjects: projects,
          message: 'SonarCloud project connected.',
        };
      }

      if (candidates.length > 1) {
        return {
          status: 'multiple_matches',
          organization: this.organization,
          candidates,
          allProjects: projects,
          message: 'Multiple matching SonarCloud projects found. Please select one.',
        };
      }

      return {
        status: 'not_detected',
        organization: this.organization,
        candidates: [],
        allProjects: projects,
        message: 'No automatically matching SonarCloud project was found.',
      };
    } catch (err: any) {
      if (err instanceof SonarApiError) {
        if (err.code === 'AUTH_FAILED' || err.code === 'FORBIDDEN') {
          return {
            status: 'auth_failed',
            organization: this.organization,
            candidates: [],
            allProjects: [],
            message: err.message,
          };
        }
        return {
          status: 'unavailable',
          organization: this.organization,
          candidates: [],
          allProjects: [],
          message: err.message,
        };
      }
      return {
        status: 'unavailable',
        organization: this.organization,
        candidates: [],
        allProjects: [],
        message: err?.message || 'SonarCloud discovery failed.',
      };
    }
  }

  private normalize(raw: SonarIssuePayload): SonarIssue {
    return {
      key: raw.key,
      rule: raw.rule,
      severity: raw.severity,
      type: raw.type,
      file: raw.component.split(':').pop() || '',
      line: raw.line || 0,
      message: raw.message,
      effort: raw.effort || raw.debt || '0min',
    };
  }
}

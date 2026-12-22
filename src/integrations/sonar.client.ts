import { config } from '../config/env.js';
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

export class SonarClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly organization: string;
  private readonly projectKey: string;
  private readonly fetcher: typeof fetch;

  constructor(options: SonarClientOptions = {}) {
    const token = options.token ?? config.sonarToken;
    const organization = options.organization ?? config.sonarOrganization;
    const projectKey = options.projectKey ?? config.sonarProjectKey;

    if (!token || !organization || !projectKey) {
      throw new Error('SonarQube configuration missing: SONAR_TOKEN, SONAR_ORGANIZATION, and SONAR_PROJECT_KEY are required.');
    }

    this.baseUrl = (options.hostUrl ?? config.sonarHostUrl).replace(/\/+$/, '');
    this.token = token;
    this.organization = organization;
    this.projectKey = projectKey;
    this.fetcher = options.fetcher ?? fetch;
  }

  async getUnresolvedIssues(): Promise<SonarIssue[]> {
    const issues: SonarIssue[] = [];
    let page = 1;
    let total = Number.POSITIVE_INFINITY;

    while (issues.length < total) {
      const response = await this.fetchPage(page);
      if (!Array.isArray(response.issues)) {
        throw new Error('Sonar API returned an invalid issues response.');
      }

      total = response.paging?.total ?? response.total ?? issues.length + response.issues.length;
      if (!Number.isSafeInteger(total) || total < 0) {
        throw new Error('Sonar API returned an invalid issue count.');
      }

      if (response.issues.length === 0) {
        break;
      }

      issues.push(...response.issues.map((issue) => this.normalize(issue)));
      page += 1;
    }

    return issues;
  }

  private async fetchPage(page: number): Promise<SonarSearchResponse> {
    const url = new URL(`${this.baseUrl}/api/issues/search`);
    url.search = new URLSearchParams({
      componentKeys: this.projectKey,
      organization: this.organization,
      resolved: 'false',
      ps: '500',
      p: String(page),
    }).toString();

    const response = await this.fetcher(url, {
      headers: { Authorization: `Bearer ${this.token}` },
    });

    if (!response.ok) {
      throw new Error(`Sonar API request failed with HTTP ${response.status} ${response.statusText}.`);
    }

    return await response.json() as SonarSearchResponse;
  }

  private normalize(raw: SonarIssuePayload): SonarIssue {
    if (!raw || typeof raw.key !== 'string' || typeof raw.component !== 'string' ||
        typeof raw.rule !== 'string' || typeof raw.severity !== 'string' ||
        typeof raw.type !== 'string' || typeof raw.message !== 'string') {
      throw new Error('Sonar API returned a malformed issue.');
    }

    return {
      key: raw.key,
      rule: raw.rule,
      severity: raw.severity,
      type: raw.type,
      file: raw.component.split(':').pop() ?? '',
      line: Number.isSafeInteger(raw.line) ? raw.line as number : 0,
      message: raw.message,
      effort: raw.effort ?? raw.debt ?? '0min',
    };
  }
}

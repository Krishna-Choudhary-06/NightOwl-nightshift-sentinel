import { config } from '../config/env';
import { logger } from '../logging/run-logger';
import { SonarIssue, TriageResult } from './sonar.types';

export class SonarClient {
  private baseUrl: string;
  private token: string;
  private projectKey: string;

  constructor() {
    if (!config.sonarToken || !config.sonarProjectKey || !config.sonarOrganization) {
      throw new Error('SonarQube configuration missing');
    }
    this.baseUrl = config.sonarHostUrl;
    this.token = config.sonarToken;
    this.projectKey = config.sonarProjectKey;
  }

  async getUnresolvedIssues(): Promise<SonarIssue[]> {
    const issues: SonarIssue[] = [];
    let page = 1;
    let total = 1;

    while (issues.length < total) {
      const response = await this.fetchPage(page);
      total = response.total;
      issues.push(...response.issues.map(this.normalize));
      page++;
    }

    return issues;
  }

  private async fetchPage(page: number) {
    const url = `${this.baseUrl}/api/issues/search?componentKeys=${this.projectKey}&resolved=false&ps=500&p=${page}`;
    const response = await fetch(url, {
      headers: { Authorization: `Basic ${Buffer.from(`${this.token}:`).toString('base64')}` }
    });

    if (!response.ok) {
      throw new Error(`Sonar API error: ${response.statusText}`);
    }

    return response.json();
  }

  private normalize(raw: any): SonarIssue {
    return {
      key: raw.key,
      rule: raw.rule,
      severity: raw.severity,
      type: raw.type,
      file: raw.component.split(':').pop() || '',
      line: raw.line || 0,
      message: raw.message,
      effort: raw.debt || '0min'
    };
  }
}

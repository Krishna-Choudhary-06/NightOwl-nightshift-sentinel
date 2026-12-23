import { tool } from '@future-agi/omega-core/framework';
import type { JsonObject } from '@future-agi/omega-core';
import { SonarClient } from '../integrations/sonar.client.js';
import type { SonarIssue } from '../integrations/sonar.types.js';
import { logger } from '../logging/run-logger.js';
import { IssuePolicy } from '../safety/issue-policy.js';
import { RepairLedger } from '../state/repair-ledger.js';

export interface ScoutInput extends JsonObject {
  repositoryPath: string;
  approvedIssueKey?: string;
  sonarProjectKey?: string;
  sonarOrganization?: string;
  [key: string]: any;
}

export interface ScoutOutput extends JsonObject {
  repositoryPath: string;
  selectedIssue: SonarIssue | null;
  reason: string;
  findingsDiscovered: number;
  baseCommitSha: string | null;
  ledgerPath: string | null;
  skippedAlreadyProcessed: number;
}

export async function scoutIssues(
  input: ScoutInput,
  client: SonarClient = new SonarClient(),
  ledger?: RepairLedger,
): Promise<ScoutOutput> {
  logger.info('Scout started.', {
    repositoryPath: input.repositoryPath,
    approvedIssueKey: input.approvedIssueKey ?? null,
  });
  const issues = await client.getUnresolvedIssues();
  const activeLedger = ledger ?? (input.ledgerPath ? new RepairLedger(input.ledgerPath) : undefined);
  const triageResults = issues.map((issue) => IssuePolicy.triage(issue));
  const safeResults = triageResults.filter((result) => result.isSafe);

  let selected = undefined;
  let skippedAlreadyProcessed = 0;

  if (input.approvedIssueKey !== undefined) {
    if (typeof input.approvedIssueKey !== 'string') {
      throw new Error('An approved SonarQube issue key must be a string.');
    }
    const approvedIssueKey = input.approvedIssueKey.trim();
    if (!approvedIssueKey) {
      throw new Error('An approved SonarQube issue key must not be empty.');
    }

    const matches = triageResults.filter((result) => result.issue.key === approvedIssueKey);
    if (matches.length !== 1) {
      throw new Error(
        matches.length === 0
          ? `Approved SonarQube issue ${approvedIssueKey} is not unresolved in the configured project.`
          : `Approved SonarQube issue ${approvedIssueKey} appeared more than once in the SonarQube response.`,
      );
    }

    selected = matches[0];
    if (!selected.isSafe) {
      throw new Error(`Approved SonarQube issue ${approvedIssueKey} is not eligible: ${selected.reason}.`);
    }
    if (activeLedger && input.baseCommitSha) {
      const existing = await activeLedger.get(approvedIssueKey, input.baseCommitSha);
      if (existing) {
        throw new Error(
          `Approved SonarQube issue ${approvedIssueKey} already has repair-ledger status '${existing.status}' for this base commit.`,
        );
      }
    }
  } else {
    for (const result of safeResults) {
      if (activeLedger && input.baseCommitSha) {
        const existing = await activeLedger.get(result.issue.key, input.baseCommitSha);
        if (existing) {
          skippedAlreadyProcessed += 1;
          continue;
        }
      }
      selected = result;
      break;
    }
  }

  let reason: string;
  if (selected) {
    reason = selected.reason;
  } else if (issues.length === 0) {
    reason = 'No unresolved findings were found.';
  } else if (safeResults.length === 0) {
    reason = 'No findings met the safety policy.';
  } else {
    reason = 'All eligible findings have already been processed or attempted for this base commit.';
  }

  const output: ScoutOutput = {
    repositoryPath: input.repositoryPath,
    selectedIssue: selected?.issue ?? null,
    reason,
    findingsDiscovered: issues.length,
    baseCommitSha: input.baseCommitSha ?? null,
    ledgerPath: input.ledgerPath ?? null,
    skippedAlreadyProcessed,
  };
  logger.info('Scout completed.', {
    findingsDiscovered: issues.length,
    selectedIssueKey: output.selectedIssue?.key ?? null,
    skippedAlreadyProcessed,
  });
  return output;
}

export const ScoutTool = tool({
  name: 'nightowl_scout',
  description: 'Fetch unresolved SonarQube issues and select the first issue allowed by NightOwl safety policy.',
  inputSchema: {
    type: 'object',
    properties: {
      repositoryPath: { type: 'string' },
      baseCommitSha: { type: 'string' },
      ledgerPath: { type: 'string' },
      approvedIssueKey: { type: 'string' },
      sonarProjectKey: { type: 'string' },
      sonarOrganization: { type: 'string' },
    },
    required: ['repositoryPath'],
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  execute: async (input: ScoutInput) => {
    const client = input.sonarProjectKey
      ? new SonarClient({
          projectKey: input.sonarProjectKey,
          organization: input.sonarOrganization,
        })
      : new SonarClient();
    return await scoutIssues(input, client);
  },
});

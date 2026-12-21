import { tool } from '@future-agi/omega-core/framework';
import type { JsonObject } from '@future-agi/omega-core';
import { SonarClient } from '../integrations/sonar.client.js';
import type { SonarIssue } from '../integrations/sonar.types.js';
import { IssuePolicy } from '../safety/issue-policy.js';
import { RepairLedger } from '../state/repair-ledger.js';

export interface ScoutInput extends JsonObject {
  repositoryPath: string;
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
  const issues = await client.getUnresolvedIssues();
  const activeLedger = ledger ?? (input.ledgerPath ? new RepairLedger(input.ledgerPath) : undefined);
  const safeResults = issues.map((issue) => IssuePolicy.triage(issue)).filter((result) => result.isSafe);

  let selected = undefined;
  let skippedAlreadyProcessed = 0;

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

  return {
    repositoryPath: input.repositoryPath,
    selectedIssue: selected?.issue ?? null,
    reason,
    findingsDiscovered: issues.length,
    baseCommitSha: input.baseCommitSha ?? null,
    ledgerPath: input.ledgerPath ?? null,
    skippedAlreadyProcessed,
  };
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
    },
    required: ['repositoryPath'],
    additionalProperties: false,
  },
  annotations: { readOnly: true },
  execute: async (input: ScoutInput) => await scoutIssues(input),
});

import { createWorkflowCheckpointer, FileWorkflowRunStore } from '@future-agi/omega-core';
import { createWorkflowToolJournal } from './journal-setup.js';

import { createOmega, defineWorkflow, toolStep } from '@future-agi/omega-core/framework';
import type { ToolDefinition } from '@future-agi/omega-core';
import { createHash } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { FixerTool } from '../agents/fixer.agent.js';
import { ScoutTool } from '../agents/scout.agent.js';
import { VerifierTool } from '../agents/verifier.agent.js';
import { GitRunner } from '../integrations/git.runner.js';
import { logger } from '../logging/run-logger.js';

export type NightlyWorkflowEventHandler = NonNullable<
  NonNullable<Parameters<ReturnType<typeof createOmega>['runWorkflow']>[2]>['onEvent']
>;

export interface RunNightlyWorkflowOptions {
  stateDirectory?: string;
  workflow?: ReturnType<typeof createNightlyWorkflow>;
  threadId?: string;
  baseCommitSha?: string;
  ledgerPath?: string;
  approvedIssueKey?: string;
  sonarProjectKey?: string;
  sonarOrganization?: string;
  maxCheckpoints?: number;
  onEvent?: NightlyWorkflowEventHandler;
}

export function createNightlyWorkflow(
  scoutTool: ToolDefinition = ScoutTool,
  fixerTool: ToolDefinition = FixerTool,
  verifierTool: ToolDefinition = VerifierTool,
) {
  return defineWorkflow({
    id: 'nightowl-nightly-maintenance',
    name: 'NightOwl Nightly Maintenance',
    version: '1.0.0',
    description: 'Scout safe SonarQube issues, ask Tirion for an isolated repair, then run local verification.',
    steps: [
      toolStep('scout', scoutTool, { label: 'Scout', description: 'Fetch and triage unresolved SonarQube findings.' }),
      toolStep('fixer', fixerTool, {
        inputFrom: 'nodes.scout.content',
        label: 'Fixer',
        description: 'Make one bounded repair on an isolated branch.',
      }),
      toolStep('verifier', verifierTool, {
        inputFrom: 'nodes.fixer.content',
        label: 'Verifier',
        description: 'Run build and tests without merging the repair.',
      }),
    ],
  });
}

export const NightlyWorkflow = createNightlyWorkflow();

export async function runNightlyWorkflow(
  repositoryPath: string = config.targetRepoPath,
  options: RunNightlyWorkflowOptions = {},
) {
  const resolvedRepositoryPath = path.resolve(repositoryPath);
  const stateDirectory = path.resolve(options.stateDirectory ?? path.join(process.cwd(), 'state'));
  await mkdir(stateDirectory, { recursive: true });

  const storePath = path.join(stateDirectory, 'nightowl-workflows.json');
  await initializeStoreFile(storePath);
  await initializeStoreFile(`${storePath}.checkpoints.jsonl`, '');

  const repositoryId = createHash('sha256').update(resolvedRepositoryPath.toLowerCase()).digest('hex');
  const approvedIssueKey = options.approvedIssueKey?.trim();
  const issueId = approvedIssueKey
    ? createHash('sha256').update(approvedIssueKey).digest('hex').slice(0, 16)
    : undefined;
  const threadId = options.threadId ?? (issueId
    ? `nightowl-smoke-${repositoryId}-${issueId}`
    : `nightowl-${repositoryId}`);
  const ledgerPath = path.resolve(options.ledgerPath ?? path.join(stateDirectory, 'repair-ledger.json'));
  const baseCommitSha = options.baseCommitSha ?? new GitRunner(resolvedRepositoryPath).getCommitSha(config.defaultBranch);
  if (options.approvedIssueKey !== undefined && !approvedIssueKey) {
    throw new Error('approvedIssueKey must not be empty.');
  }

  const store = new FileWorkflowRunStore(storePath);
  const journal = createWorkflowToolJournal(threadId, stateDirectory);
  const checkpointer = createWorkflowCheckpointer({
    store,
    durability: 'sync',
    maxCheckpoints: options.maxCheckpoints ?? 100,
  });
  const app = createOmega({ journal });
  const workflow = options.workflow ?? NightlyWorkflow;

  const workflowInput = {
    repositoryPath: resolvedRepositoryPath,
    baseCommitSha,
    ledgerPath,
    ...(approvedIssueKey ? { approvedIssueKey } : {}),
    ...(options.sonarProjectKey ? { sonarProjectKey: options.sonarProjectKey } : {}),
    ...(options.sonarOrganization ? { sonarOrganization: options.sonarOrganization } : {}),
  };
  logger.info('Omega workflow starting.', {
    threadId,
    baseCommitSha,
    approvedIssueKey: approvedIssueKey ?? null,
  });
  const result = await app.runWorkflow(
    workflow,
    workflowInput,
    {
      threadId,
      checkpointer,
      onEvent: async (event) => {
        if (event.kind === 'workflow.started' || event.kind === 'workflow.step.finished' ||
            event.kind === 'workflow.step.failed' || event.kind === 'workflow.finished') {
          logger.info(`Omega workflow event: ${event.kind}${event.nodeId ? ` (${event.nodeId})` : ''}`);
        }
        await options.onEvent?.(event);
      },
    },
  );
  logger.info('Omega workflow returned.', { workflowRunId: result.id, status: result.status });
  return result;
}

async function initializeStoreFile(filePath: string, initialValue: string = '[]'): Promise<void> {
  try {
    const file = await open(filePath, 'wx', 0o600);
    try {
      await file.writeFile(initialValue, 'utf8');
    } finally {
      await file.close();
    }
  } catch (error) {
    if (!isFileExistsError(error)) {
      throw error;
    }
  }
}

function isFileExistsError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST';
}

import { createWorkflowCheckpointer, FileWorkflowRunStore } from '@future-agi/omega-core';
import { createOmega } from '@future-agi/omega-core/framework';
import type { JsonObject, ToolDefinition } from '@future-agi/omega-core';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkflowToolJournal } from '../../src/workflows/journal-setup.js';
import { createNightlyWorkflow } from '../../src/workflows/nightly.workflow.js';

test('Omega runs NightOwl stages in order, journals tool calls, and persists workflow checkpoints', async () => {
  const tempDirectory = mkdtempSync(path.join(os.tmpdir(), 'nightowl-workflow-test-'));
  const calls: string[] = [];

  const scout: ToolDefinition = {
    name: 'test_scout',
    description: 'Test scout tool.',
    inputSchema: { type: 'object', properties: { repositoryPath: { type: 'string' } }, required: ['repositoryPath'] },
    annotations: { readOnly: true },
    execute: async (input: JsonObject) => {
      calls.push('scout');
      return {
        repositoryPath: String(input.repositoryPath),
        selectedIssue: null,
        reason: 'No eligible findings.',
        findingsDiscovered: 0,
        baseCommitSha: null,
        ledgerPath: null,
        skippedAlreadyProcessed: 0,
      };
    },
  };
  const fixer: ToolDefinition = {
    name: 'test_fixer',
    description: 'Test fixer tool.',
    inputSchema: { type: 'object', additionalProperties: true },
    mutating: true,
    execute: async () => {
      calls.push('fixer');
      return {
        success: false,
        status: 'skipped',
        issue: null,
        repositoryPath: 'test-repository',
        worktreePath: null,
        branchName: null,
        changedFiles: [],
        reason: 'No selected issue.',
        baseCommitSha: null,
        ledgerPath: null,
        idempotencyKey: null,
        reusedExistingResult: false,
      };
    },
  };
  const verifier: ToolDefinition = {
    name: 'test_verifier',
    description: 'Test verifier tool.',
    inputSchema: { type: 'object', additionalProperties: true },
    mutating: true,
    execute: async () => {
      calls.push('verifier');
      return { localChecksPassed: false, buildExitCode: null, testExitCode: null, sonarCheck: 'not-run', humanReviewRequired: true, reason: 'Skipped.' };
    },
  };

  try {
    const storePath = path.join(tempDirectory, 'runs.json');
    const threadId = 'nightowl-test-thread';
    writeFileSync(storePath, '[]');
    writeFileSync(`${storePath}.checkpoints.jsonl`, '');
    const store = new FileWorkflowRunStore(storePath);
    const journal = createWorkflowToolJournal(threadId, tempDirectory);
    const checkpointer = createWorkflowCheckpointer({ store, durability: 'sync' });
    const app = createOmega({ journal });
    const workflow = createNightlyWorkflow(scout, fixer, verifier);
    const result = await app.runWorkflow(
      workflow,
      { repositoryPath: 'test-repository' },
      { threadId, checkpointer },
    );

    expect(result).toMatchObject({ status: 'succeeded' });
    expect(calls).toEqual(['scout', 'fixer', 'verifier']);
    writeFileSync(`${storePath}.checkpoints.jsonl`, '', { flag: 'a' });
    expect(await store.get(result.id)).toBeDefined();
    expect((await journal.store.list()).length).toBeGreaterThanOrEqual(2);
  } finally {
    rmSync(tempDirectory, { recursive: true, force: true });
  }
});

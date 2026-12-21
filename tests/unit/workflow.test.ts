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
  const selectedIssue = {
    key: 'issue-workflow-test',
    rule: 'typescript:S123',
    severity: 'MINOR',
    type: 'CODE_SMELL',
    file: 'src/example.ts',
    line: 5,
    message: 'Minor smell',
    effort: '5min',
  };

  const scout: ToolDefinition = {
    name: 'test_scout',
    description: 'Test scout tool.',
    inputSchema: { type: 'object', properties: { repositoryPath: { type: 'string' } }, required: ['repositoryPath'] },
    annotations: { readOnly: true },
    execute: async (input: JsonObject) => {
      calls.push('scout');
      expect(input.approvedIssueKey).toBe(selectedIssue.key);
      return {
        repositoryPath: String(input.repositoryPath),
        selectedIssue,
        reason: 'Low-risk maintainability issue.',
        findingsDiscovered: 1,
        baseCommitSha: 'abc123',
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
    execute: async (input: JsonObject) => {
      calls.push('fixer');
      expect(input.repositoryPath).toBe('test-repository');
      expect(input.selectedIssue).toMatchObject({ key: selectedIssue.key });
      return {
        success: true,
        status: 'changed',
        issue: selectedIssue,
        repositoryPath: String(input.repositoryPath),
        worktreePath: 'test-worktree',
        branchName: 'test-branch',
        changedFiles: ['src/example.ts'],
        reason: 'Produced change.',
        baseCommitSha: 'abc123',
        ledgerPath: null,
        idempotencyKey: 'issue-workflow-test@abc123',
        reusedExistingResult: false,
      };
    },
  };
  const verifier: ToolDefinition = {
    name: 'test_verifier',
    description: 'Test verifier tool.',
    inputSchema: { type: 'object', additionalProperties: true },
    mutating: true,
    execute: async (input: JsonObject) => {
      calls.push('verifier');
      expect(input.status).toBe('changed');
      expect(input.branchName).toBe('test-branch');
      return { localChecksPassed: true, buildExitCode: 0, testExitCode: 0, sonarCheck: 'not-run', humanReviewRequired: true, reason: 'Local checks passed.' };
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
      { repositoryPath: 'test-repository', approvedIssueKey: selectedIssue.key },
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

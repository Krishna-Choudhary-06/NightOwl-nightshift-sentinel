import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createWorkflowCheckpointer,
  FileWorkflowRunStore,
  requireToolJournal,
  toolJournalSource,
  type JsonObject,
  type ToolDefinition,
} from '@future-agi/omega-core';
import { createOmega } from '@future-agi/omega-core/framework';
import { resetToolJournalDefaultsForTests } from '@future-agi/omega-core/testing';
import { fixSelectedIssue, type FixerOutput } from '../../src/agents/fixer.agent.js';
import { scoutIssues, type ScoutOutput } from '../../src/agents/scout.agent.js';
import { VerifierTool, verifyRepair } from '../../src/agents/verifier.agent.js';
import { GitRunner } from '../../src/integrations/git.runner.js';
import type { SonarClient } from '../../src/integrations/sonar.client.js';
import type { SonarIssue } from '../../src/integrations/sonar.types.js';
import type { TirionResult, TirionRunner } from '../../src/integrations/tirion.runner.js';
import { RepairLedger } from '../../src/state/repair-ledger.js';
import { createWorkflowToolJournal } from '../../src/workflows/journal-setup.js';
import { createNightlyWorkflow, runNightlyWorkflow } from '../../src/workflows/nightly.workflow.js';

function createTempRepo(): { tempRoot: string; repoPath: string; stateDir: string; mainSha: string } {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'nightowl-recovery-test-'));
  const repoPath = path.join(tempRoot, 'repo');
  const stateDir = path.join(tempRoot, 'state');
  mkdirSync(stateDir, { recursive: true });
  const storePath = path.join(stateDir, 'nightowl-workflows.json');
  writeFileSync(storePath, '[]');
  writeFileSync(`${storePath}.checkpoints.jsonl`, '');

  execFileSync('git', ['init', '-b', 'main', repoPath], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoPath, 'config', 'user.name', 'NightOwl Recovery Tests']);
  execFileSync('git', ['-C', repoPath, 'config', 'user.email', 'nightowl-tests@example.invalid']);
  writeFileSync(path.join(repoPath, 'README.md'), 'fixture\n');
  writeFileSync(path.join(repoPath, 'src.txt'), 'original\n');
  execFileSync('git', ['-C', repoPath, 'add', '.']);
  execFileSync('git', ['-C', repoPath, 'commit', '-m', 'initial commit'], { stdio: 'ignore' });

  const mainSha = new GitRunner(repoPath).getCommitSha('main');
  return { tempRoot, repoPath, stateDir, mainSha };
}

function makeIssue(key: string, file: string = 'src/example.ts', line: number = 10): SonarIssue {
  return {
    key,
    rule: 'typescript:S123',
    severity: 'MINOR',
    type: 'CODE_SMELL',
    file,
    line,
    message: `Refactor ${key}`,
    effort: '5min',
  };
}

function mockSonarClient(issues: SonarIssue[]): SonarClient {
  return {
    getUnresolvedIssues: async () => issues,
  } as unknown as SonarClient;
}

function mockTirionRunner(onRun: (workDir: string) => void): TirionRunner {
  return {
    run: async (_prompt: string, workDir: string): Promise<TirionResult> => {
      onRun(workDir);
      return {
        exitCode: 0,
        stdout: '{"status":"ok"}',
        stderr: '',
        timedOut: false,
        resultJson: { status: 'ok' },
      };
    },
  } as unknown as TirionRunner;
}

function getMainBranchAndSha(repoPath: string): { branch: string; sha: string; status: string } {
  const branch = execFileSync('git', ['-C', repoPath, 'branch', '--show-current'], { encoding: 'utf8' }).trim();
  const sha = new GitRunner(repoPath).getCommitSha('main');
  const status = execFileSync('git', ['-C', repoPath, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
  return { branch, sha, status };
}

afterEach(() => {
  resetToolJournalDefaultsForTests();
});

describe('Omega tool journal configuration', () => {
  test('uses public FileOmegaDurableTaskJournalStore with no absent-journal warning', async () => {
    const { tempRoot, repoPath, stateDir } = createTempRepo();
    const warnings: Array<string | Error> = [];
    const onWarning = (warning: Error) => warnings.push(warning);
    process.on('warning', onWarning);

    try {
      requireToolJournal();
      const scout: ToolDefinition = {
        name: 'journal_scout',
        description: 'Read-only scout.',
        inputSchema: { type: 'object', additionalProperties: true },
        annotations: { readOnly: true },
        execute: async () => {
          return {
            repositoryPath: repoPath,
            selectedIssue: null,
            reason: 'None.',
            findingsDiscovered: 0,
            baseCommitSha: null,
            ledgerPath: null,
            skippedAlreadyProcessed: 0,
          };
        },
      };
      const fixer: ToolDefinition = {
        name: 'journal_fixer',
        description: 'Mutating fixer.',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async () => ({
          success: false,
          status: 'skipped',
          issue: null,
          repositoryPath: repoPath,
          worktreePath: null,
          branchName: null,
          changedFiles: [],
          reason: 'None.',
          baseCommitSha: null,
          ledgerPath: null,
          idempotencyKey: null,
          reusedExistingResult: false,
        }),
      };
      const verifier: ToolDefinition = {
        name: 'journal_verifier',
        description: 'Verifier.',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async () => ({
          localChecksPassed: false,
          buildExitCode: null,
          testExitCode: null,
          sonarCheck: 'not-run',
          humanReviewRequired: true,
          reason: 'None.',
        }),
      };

      const workflow = createNightlyWorkflow(scout, fixer, verifier);
      const result = await runNightlyWorkflow(repoPath, { stateDirectory: stateDir, workflow });

      expect(result.status).toBe('succeeded');
      const journalWarnings = warnings.filter((warning) => {
        const message = warning instanceof Error ? `${warning.name} ${warning.message}` : String(warning);
        return message.includes('no durable tool journal') || message.includes('OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT');
      });
      expect(journalWarnings).toEqual([]);
      expect(toolJournalSource(createOmega({
        journal: createWorkflowToolJournal('probe', stateDir),
      }))).toBe('explicit');
    } finally {
      process.off('warning', onWarning);
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('requireToolJournal refuses workflow with tool nodes when no journal is configured', async () => {
    requireToolJournal();
    const app = createOmega();
    const workflow = createNightlyWorkflow();
    await expect(app.runWorkflow(workflow, { repositoryPath: 'unused' }))
      .rejects.toThrow('a tool journal is required for workflows with tool nodes on this host');
  });
});

describe('Crash recovery and replay guarantees', () => {
  test('recovers across real child processes after scout checkpoint without repeating scout or touching main', async () => {
    const { tempRoot, repoPath, stateDir, mainSha } = createTempRepo();
    const logPath = path.join(tempRoot, 'events.jsonl');
    const distWorkflowUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/workflows/nightly.workflow.js')).href;
    const distFixerUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/agents/fixer.agent.js')).href;
    const distScoutUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/agents/scout.agent.js')).href;
    const distVerifierUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/agents/verifier.agent.js')).href;

    const childScript = `
      import { appendFileSync, writeFileSync } from 'node:fs';
      import path from 'node:path';
      import { createNightlyWorkflow, runNightlyWorkflow } from ${JSON.stringify(distWorkflowUrl)};
      import { scoutIssues } from ${JSON.stringify(distScoutUrl)};
      import { fixSelectedIssue } from ${JSON.stringify(distFixerUrl)};
      import { verifyRepair } from ${JSON.stringify(distVerifierUrl)};

      const mode = process.argv[1];
      const repoPath = process.argv[2];
      const stateDir = process.argv[3];
      const logPath = process.argv[4];
      const record = (entry) => appendFileSync(logPath, JSON.stringify(entry) + '\\n');

      const issue = {
        key: 'issue-crash-1',
        rule: 'typescript:S123',
        severity: 'MINOR',
        type: 'CODE_SMELL',
        file: 'src/example.ts',
        line: 5,
        message: 'Minor smell',
        effort: '5min',
      };

      const scout = {
        name: 'child_scout',
        description: 'Mocked scout',
        inputSchema: { type: 'object', additionalProperties: true },
        annotations: { readOnly: true },
        execute: async (input) => {
          record({ mode, step: 'scout' });
          return await scoutIssues(input, { getUnresolvedIssues: async () => [issue] });
        },
      };

      const fixer = {
        name: 'child_fixer',
        description: 'Mocked fixer',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async (input) => {
          record({ mode, step: 'fixer' });
          return await fixSelectedIssue(input, undefined, {
            run: async (_prompt, workDir) => {
              writeFileSync(path.join(workDir, 'src.txt'), 'fixed by child\\n');
              return { exitCode: 0, stdout: '{}', stderr: '', timedOut: false, resultJson: {} };
            },
          });
        },
      };

      const verifier = {
        name: 'child_verifier',
        description: 'Mocked verifier',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async (input) => {
          record({ mode, step: 'verifier' });
          return await verifyRepair(input);
        },
      };

      const workflow = createNightlyWorkflow(scout, fixer, verifier);
      const result = await runNightlyWorkflow(repoPath, {
        stateDirectory: stateDir,
        workflow,
        threadId: 'child-crash-thread',
        onEvent: async (event) => {
          if (mode === 'crash-after-scout' && event.kind === 'workflow.step.finished' && event.nodeId === 'scout') {
            // Wait a macrotask so the sync after_superstep checkpoint flush finishes before hard exit.
            setImmediate(() => process.exit(137));
          }
        },
      });
      record({ mode, step: 'done', status: result.status });
    `;

    try {
      expect(existsSync(path.resolve(process.cwd(), 'dist/workflows/nightly.workflow.js'))).toBe(true);

      const first = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', childScript, 'crash-after-scout', repoPath, stateDir, logPath],
        { encoding: 'utf8', timeout: 30_000 },
      );
      expect(first.status).toBe(137);

      const second = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', childScript, 'resume', repoPath, stateDir, logPath],
        { encoding: 'utf8', timeout: 30_000 },
      );
      expect(second.stderr).toBe('');
      expect(second.status).toBe(0);

      const events = readFileSync(logPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as { mode: string; step: string; status?: string });

      expect(events.filter((e) => e.step === 'scout')).toEqual([{ mode: 'crash-after-scout', step: 'scout' }]);
      expect(events.filter((e) => e.step === 'fixer')).toEqual([{ mode: 'resume', step: 'fixer' }]);
      expect(events.filter((e) => e.step === 'verifier')).toEqual([{ mode: 'resume', step: 'verifier' }]);
      expect(events.at(-1)).toEqual({ mode: 'resume', step: 'done', status: 'succeeded' });

      const mainAfter = getMainBranchAndSha(repoPath);
      expect(mainAfter.branch).toBe('main');
      expect(mainAfter.sha).toBe(mainSha);
      expect(mainAfter.status).toBe('');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('fails closed without repeating fixer after a child process crashes during Tirion', async () => {
    const { tempRoot, repoPath, stateDir, mainSha } = createTempRepo();
    const logPath = path.join(tempRoot, 'events.jsonl');
    const distWorkflowUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/workflows/nightly.workflow.js')).href;
    const distFixerUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/agents/fixer.agent.js')).href;
    const distScoutUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/agents/scout.agent.js')).href;
    const distVerifierUrl = pathToFileURL(path.resolve(process.cwd(), 'dist/agents/verifier.agent.js')).href;
    const childScript = `
      import { appendFileSync } from 'node:fs';
      import { createNightlyWorkflow, runNightlyWorkflow } from ${JSON.stringify(distWorkflowUrl)};
      import { fixSelectedIssue } from ${JSON.stringify(distFixerUrl)};
      import { scoutIssues } from ${JSON.stringify(distScoutUrl)};
      import { verifyRepair } from ${JSON.stringify(distVerifierUrl)};

      const mode = process.argv[1];
      const repoPath = process.argv[2];
      const stateDir = process.argv[3];
      const logPath = process.argv[4];
      const record = (entry) => appendFileSync(logPath, JSON.stringify(entry) + '\\n');
      const issue = {
        key: 'issue-crash-mid-fixer',
        rule: 'typescript:S123',
        severity: 'MINOR',
        type: 'CODE_SMELL',
        file: 'src/example.ts',
        line: 5,
        message: 'Minor smell',
        effort: '5min',
      };
      const scout = {
        name: 'mid_crash_scout',
        description: 'Mocked scout',
        inputSchema: { type: 'object', additionalProperties: true },
        annotations: { readOnly: true },
        execute: async (input) => {
          record({ mode, step: 'scout' });
          const output = await scoutIssues(input, { getUnresolvedIssues: async () => [issue] });
          record({ mode, step: 'scout-result', selectedIssue: output.selectedIssue?.key ?? null, reason: output.reason });
          return output;
        },
      };
      const fixer = {
        name: 'mid_crash_fixer',
        description: 'Mocked fixer',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async (input) => {
          record({
            mode,
            step: 'fixer',
            selectedIssue: input.selectedIssue?.key ?? null,
            inputKeys: Object.keys(input),
          });
          return await fixSelectedIssue(input, undefined, {
            run: async () => {
              record({ mode, step: 'tirion-started' });
              if (mode === 'crash-during-fixer') {
                setImmediate(() => process.exit(137));
              }
              return await new Promise(() => {});
            },
          });
        },
      };
      const verifier = {
        name: 'mid_crash_verifier',
        description: 'Mocked verifier',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async (input) => await verifyRepair(input),
      };
      const workflow = createNightlyWorkflow(scout, fixer, verifier);
      try {
        const result = await runNightlyWorkflow(repoPath, {
          stateDirectory: stateDir,
          workflow,
          threadId: 'crash-mid-fixer-thread',
        });
        record({ mode, step: 'done', status: result.status });
      } catch (error) {
        record({ mode, step: 'resume-error', message: error instanceof Error ? error.message : String(error) });
      }
    `;

    try {
      const first = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', childScript, 'crash-during-fixer', repoPath, stateDir, logPath],
        { encoding: 'utf8', timeout: 30_000 },
      );
      if (first.status !== 137) {
        const events = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
        throw new Error(`Expected crash exit 137, received ${String(first.status)}.\n${first.stdout}\n${first.stderr}\n${events}`);
      }

      const second = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', childScript, 'resume', repoPath, stateDir, logPath],
        { encoding: 'utf8', timeout: 30_000 },
      );
      expect(second.status).toBe(0);

      const events = readFileSync(logPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as { mode: string; step: string; status?: string; message?: string });
      expect(events.filter((event) => event.step === 'scout')).toEqual([
        { mode: 'crash-during-fixer', step: 'scout' },
      ]);
      expect(events.filter((event) => event.step === 'fixer')).toEqual([
        expect.objectContaining({
          mode: 'crash-during-fixer',
          step: 'fixer',
          selectedIssue: 'issue-crash-mid-fixer',
        }),
      ]);
      expect(events.filter((event) => event.step === 'tirion-started')).toEqual([
        { mode: 'crash-during-fixer', step: 'tirion-started' },
      ]);
      expect(events.filter((event) => event.mode === 'resume' && event.step === 'fixer')).toEqual([]);
      expect(events.at(-1)).toMatchObject({ mode: 'resume', step: 'done', status: 'failed' });
      expect(events.filter((event) =>
        event.mode === 'resume' && (event.step === 'fixer' || event.step === 'tirion-started'),
      )).toEqual([]);

      const ledgerEntry = await new RepairLedger(path.join(stateDir, 'repair-ledger.json'))
        .get('issue-crash-mid-fixer', mainSha);
      expect(ledgerEntry?.status).toBe('started');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }, 30_000);

  test('replays a journaled fixer result without re-executing fixer when checkpoint lags behind journal', async () => {
    const { tempRoot, repoPath, stateDir, mainSha } = createTempRepo();
    const storePath = path.join(stateDir, 'nightowl-workflows.json');
    const threadId = 'journal-replay-thread';
    let scoutRuns = 0;
    let fixerRuns = 0;
    let verifierRuns = 0;

    const makeTools = () => {
      const scout: ToolDefinition = {
        name: 'replay_scout',
        description: 'Scout',
        inputSchema: { type: 'object', additionalProperties: true },
        annotations: { readOnly: true },
        execute: async () => {
          scoutRuns += 1;
          return {
            repositoryPath: repoPath,
            selectedIssue: makeIssue('issue-replay-1'),
            reason: 'Low-risk maintainability issue',
            findingsDiscovered: 1,
            baseCommitSha: mainSha,
            ledgerPath: null,
            skippedAlreadyProcessed: 0,
          };
        },
      };
      const fixer: ToolDefinition = {
        name: 'replay_fixer',
        description: 'Fixer',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async () => {
          fixerRuns += 1;
          return {
            success: true,
            status: 'changed',
            issue: makeIssue('issue-replay-1'),
            repositoryPath: repoPath,
            worktreePath: path.join(repoPath, '.nightowl', 'worktrees', 'replay-branch'),
            branchName: 'replay-branch',
            changedFiles: ['src.txt'],
            reason: 'Produced change.',
            baseCommitSha: mainSha,
            ledgerPath: null,
            idempotencyKey: null,
            reusedExistingResult: false,
          };
        },
      };
      const verifier: ToolDefinition = {
        name: 'replay_verifier',
        description: 'Verifier',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async (input: JsonObject, context) => {
          verifierRuns += 1;
          expect(input).toMatchObject({ branchName: 'replay-branch' });
          return await VerifierTool.execute(input, context);
        },
      };
      return createNightlyWorkflow(scout, fixer, verifier);
    };

    try {
      const store1 = new FileWorkflowRunStore(storePath);
      const journal1 = createWorkflowToolJournal(threadId, stateDir);
      const app1 = createOmega({ journal: journal1 });
      const workflow1 = makeTools();

      // Rewind the completed run to its after-scout checkpoint to simulate a crash after
      // tool results were journaled but before the matching checkpoint was persisted.
      const crashStore = new FileWorkflowRunStore(storePath);
      const checkpointer1 = createWorkflowCheckpointer({ store: crashStore, durability: 'sync', maxCheckpoints: 100 });
      const firstRun = await app1.runWorkflow(
        workflow1,
        { repositoryPath: repoPath },
        { threadId, checkpointer: checkpointer1 },
      );
      expect(firstRun.status).toBe('succeeded');
      expect(scoutRuns).toBe(1);
      expect(fixerRuns).toBe(1);
      expect(verifierRuns).toBe(1);

      // Rewind the stored run record to the after_superstep checkpoint right after scout
      // (still marked running, nextNodeIds: ['fixer']), simulating a crash right after fixer
      // journaled `succeeded` and before the post-fixer checkpoint flushed to disk.
      writeFileSync(`${storePath}.checkpoints.jsonl`, '', { flag: 'a' });
      const stored = await crashStore.get(firstRun.id);
      expect(stored).toBeDefined();
      const afterScoutCheckpoint = stored!.run.checkpoints.find(
        (cp) => cp.phase === 'after_superstep' && cp.completedNodeIds.includes('scout') && cp.nextNodeIds.includes('fixer'),
      );
      expect(afterScoutCheckpoint).toBeDefined();

      await crashStore.save({
        workflow: stored!.workflow,
        input: stored!.input,
        createdAt: stored!.createdAt,
        metadata: {
          threadId,
          workflowCheckpointRunning: 'simulated-crash-token',
        },
        run: {
          ...stored!.run,
          status: 'failed',
          checkpoints: [afterScoutCheckpoint!],
        },
      });

      // Restart with completely fresh store, journal, and OmegaApp instances.
      const journal2 = createWorkflowToolJournal(threadId, stateDir);
      const app2 = createOmega({ journal: journal2 });
      const resumed = await app2.resumeWorkflow(
        makeTools(),
        { repositoryPath: repoPath },
        { checkpoint: afterScoutCheckpoint! },
      );

      expect(resumed.status).toBe('succeeded');
      expect(scoutRuns).toBe(1); // Not repeated (checkpointed)
      expect(fixerRuns).toBe(1); // Not repeated (replayed from tool journal!)
      expect(verifierRuns).toBe(1); // The verifier result was replayed from the journal too.
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('fails closed when resuming before a failed mutating fixer journal record', async () => {
    const { tempRoot, repoPath, stateDir } = createTempRepo();
    const storePath = path.join(stateDir, 'nightowl-workflows.json');
    const threadId = 'indeterminate-started-thread';
    let fixerAttempts = 0;

    const makeWorkflow = (failFixer: boolean) => createNightlyWorkflow(
      {
        name: 'ind_scout',
        description: 'Scout',
        inputSchema: { type: 'object', additionalProperties: true },
        annotations: { readOnly: true },
        execute: async () => ({
          repositoryPath: repoPath,
          selectedIssue: makeIssue('issue-ind-1'),
          reason: 'Low-risk maintainability issue',
          findingsDiscovered: 1,
          baseCommitSha: null,
          ledgerPath: null,
          skippedAlreadyProcessed: 0,
        }),
      },
      {
        name: 'ind_fixer',
        description: 'Fixer',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async () => {
          fixerAttempts += 1;
          if (failFixer) {
            throw new Error('simulated hard crash mid-repair');
          }
          return {
            success: true,
            status: 'changed',
            issue: makeIssue('issue-ind-1'),
            repositoryPath: repoPath,
            worktreePath: null,
            branchName: null,
            changedFiles: [],
            reason: 'should never run',
            baseCommitSha: null,
            ledgerPath: null,
            idempotencyKey: null,
            reusedExistingResult: false,
          };
        },
      },
      {
        name: 'ind_verifier',
        description: 'Verifier',
        inputSchema: { type: 'object', additionalProperties: true },
        mutating: true,
        execute: async () => ({
          localChecksPassed: false,
          buildExitCode: null,
          testExitCode: null,
          sonarCheck: 'not-run',
          humanReviewRequired: true,
          reason: 'unused',
        }),
      },
    );

    try {
      const store1 = new FileWorkflowRunStore(storePath);
      const journal1 = createWorkflowToolJournal(threadId, stateDir);
      const checkpointer1 = createWorkflowCheckpointer({ store: store1, durability: 'sync', maxCheckpoints: 100 });
      const app1 = createOmega({ journal: journal1 });

      const first = await app1.runWorkflow(
        makeWorkflow(true),
        { repositoryPath: repoPath },
        { threadId, checkpointer: checkpointer1 },
      );
      expect(first.status).toBe('failed');
      expect(fixerAttempts).toBe(1);

      // Re-open on the failed checkpoint directly through Omega's resumeWorkflow.
      writeFileSync(`${storePath}.checkpoints.jsonl`, '', { flag: 'a' });
      const stored = await store1.get(first.id);
      const afterScoutCheckpoint = stored!.run.checkpoints.find(
        (cp) => cp.phase === 'after_superstep' && cp.completedNodeIds.includes('scout') && cp.nextNodeIds.includes('fixer'),
      );
      expect(afterScoutCheckpoint).toBeDefined();

      const store2 = new FileWorkflowRunStore(storePath);
      const journal2 = createWorkflowToolJournal(threadId, stateDir);
      const app2 = createOmega({ journal: journal2 });
      const resumed = await app2.resumeWorkflow(
        makeWorkflow(false),
        { repositoryPath: repoPath },
        { checkpoint: afterScoutCheckpoint! },
      );

      expect(resumed.status).toBe('failed');
      expect(fixerAttempts).toBe(1); // Omega refused to re-execute!
      expect(JSON.stringify(resumed)).toContain('indeterminate');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('RepairLedger idempotency across runs', () => {
  test('never repeats a completed repair for the same issueKey and baseCommitSha', async () => {
    const { tempRoot, repoPath, stateDir, mainSha } = createTempRepo();
    const ledgerPath = path.join(stateDir, 'repair-ledger.json');
    const ledger = new RepairLedger(ledgerPath);
    const issue1 = makeIssue('issue-1');
    const issue2 = makeIssue('issue-2', 'src/other.ts', 20);
    let tirionCalls = 0;

    try {
      // Run 1: scout -> fixer -> verifier on issue-1
      const scout1: ScoutOutput = await scoutIssues(
        { repositoryPath: repoPath, baseCommitSha: mainSha, ledgerPath },
        mockSonarClient([issue1, issue2]),
        ledger,
      );
      expect(scout1.selectedIssue?.key).toBe('issue-1');

      const tirion = mockTirionRunner((workDir) => {
        tirionCalls += 1;
        writeFileSync(path.join(workDir, 'src.txt'), 'repaired\n');
      });
      const fixer1: FixerOutput = await fixSelectedIssue(scout1, undefined, tirion, ledger);
      expect(fixer1.success).toBe(true);
      expect(tirionCalls).toBe(1);
      expect(fixer1.idempotencyKey).toBe(`issue-1@${mainSha.toLowerCase()}`);

      const verifier1 = await verifyRepair(fixer1, ledger);
      expect(verifier1.sonarCheck).toBe('not-run');
      expect(verifier1.humanReviewRequired).toBe(true);

      const recorded1 = await ledger.get('issue-1', mainSha);
      expect(recorded1?.status).toBe('rejected'); // temp repo has no package.json

      // Verify main branch was never modified
      const mainState = getMainBranchAndSha(repoPath);
      expect(mainState.branch).toBe('main');
      expect(mainState.sha).toBe(mainSha);

      // Run 2: scout skips issue-1 and selects issue-2
      const scout2 = await scoutIssues(
        { repositoryPath: repoPath, baseCommitSha: mainSha, ledgerPath },
        mockSonarClient([issue1, issue2]),
        ledger,
      );
      expect(scout2.skippedAlreadyProcessed).toBe(1);
      expect(scout2.selectedIssue?.key).toBe('issue-2');

      // Direct defense-in-depth call to fixer for issue-1 MUST skip without calling Tirion
      const duplicateFix = await fixSelectedIssue(scout1, undefined, tirion, ledger);
      expect(duplicateFix.status).toBe('skipped');
      expect(duplicateFix.reusedExistingResult).toBe(true);
      expect(tirionCalls).toBe(1);

      // Repair ledger enforces safe transitions and fails closed on corrupt JSON
      await expect(
        ledger.record({
          issueKey: 'issue-1',
          baseCommitSha: mainSha,
          status: 'started',
          repositoryPath: repoPath,
          worktreePath: null,
          branchName: null,
          changedFiles: [],
          reason: 'Should be refused.',
        }),
      ).rejects.toThrow(/Invalid repair ledger transition/);

      await ledger.record({
        issueKey: 'issue-started-only',
        baseCommitSha: mainSha,
        status: 'started',
        repositoryPath: repoPath,
        worktreePath: null,
        branchName: null,
        changedFiles: [],
        reason: 'In flight.',
      });
      await expect(
        ledger.record({
          issueKey: 'issue-started-only',
          baseCommitSha: mainSha,
          status: 'started',
          repositoryPath: repoPath,
          worktreePath: null,
          branchName: null,
          changedFiles: [],
          reason: 'Duplicate claim.',
        }),
      ).rejects.toThrow(/already marked started/);

      // Corrupted ledger fails closed
      const corruptPath = path.join(stateDir, 'corrupt-ledger.json');
      writeFileSync(corruptPath, '{not valid json');
      await expect(new RepairLedger(corruptPath).get('issue-1', mainSha)).rejects.toThrow();
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

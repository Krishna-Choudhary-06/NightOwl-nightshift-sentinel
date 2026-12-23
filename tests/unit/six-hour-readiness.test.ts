import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TirionResult, TirionRunner } from '../../src/integrations/tirion.runner.js';
import { RunFileLogger } from '../../src/logging/run-file-logger.js';
import { NightOwlServer } from '../../src/server/nightowl-server.js';
import { runContinuousRepairWorker } from '../../src/services/continuous-worker.js';
import { recoverInterruptedRuns } from '../../src/services/crash-recovery.js';
import { RegisteredRepository, RepositoryRegistry } from '../../src/services/repository-registry.js';
import { RepairLedger } from '../../src/state/repair-ledger.js';

class JournaledMockTirion extends TirionRunner {
  public spawnCount = 0;
  protected override async spawnTirion(): Promise<TirionResult> {
    this.spawnCount++;
    return { exitCode: 0, stdout: '{}', stderr: '', timedOut: false };
  }
}

describe('Six-Hour Readiness: Continuous Worker, Persistent Logs, Tirion Journal & Crash Recovery', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-6h-'));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('1. Continuous worker runs multiple poll cycles, caps at maxRepairsPerRun, and writes persistent JSONL logs', async () => {
    const runsDir = path.join(tempRoot, 'runs');
    const repo: RegisteredRepository = {
      id: 'repo-1',
      name: 'demo',
      sourceType: 'local',
      localPath: tempRoot,
      remoteUrl: 'https://github.com/acme/demo.git',
      githubOwnerRepo: 'acme/demo',
      defaultBranch: 'main',
      branch: 'main',
      currentBaseCommit: 'abc1234',
      sonarOrganization: 'acme',
      sonarProjectKey: 'acme_demo',
      sonarProjectUrl: null,
      sonarConnectionStatus: 'connected',
      createdAt: new Date().toISOString(),
      registeredAt: new Date().toISOString(),
      lastValidatedAt: new Date().toISOString(),
    };

    let passCalls = 0;
    const result = await runContinuousRepairWorker({
      runId: 'run-6h-test',
      repository: repo,
      mode: 'REAL',
      maxRepairsPerRun: 3,
      pollIntervalMinutes: 0.001,
      durationHours: 6,
      runsDir,
      shouldStop: () => false,
      shouldPause: () => false,
      sleepFn: async () => {},
      runPassFn: async (_r, opts) => {
        passCalls++;
        opts.onLog?.('[TIRION_STARTED] test', 'INFO', {
          event: 'TIRION_STARTED',
          agent: 'fixer',
          issueKey: `ISSUE-${passCalls}`,
          result: 'started',
        });
        return {
          runId: opts.runId || 'run-6h-test',
          repositoryId: repo.id,
          mode: 'REAL',
          totalRetrieved: 5,
          eligibleCount: 5,
          rejectedCount: 0,
          ledgerSkippedCount: 0,
          tirionInvokedCount: 2,
          verifiedCount: 2,
          publishedCount: 2,
          zeroEligibleIssues: false,
        };
      },
    });

    expect(passCalls).toBe(2); // 2 + 2 = 4 >= maxRepairsPerRun (3), stops after pass 2
    expect(result.stopReason).toBe('max_repairs_reached');

    // Verify persistent logs survive across RunFileLogger instances
    const persisted = RunFileLogger.readRunLog('run-6h-test', runsDir);
    expect(persisted.some(e => e.event === 'WORKER_STARTED')).toBe(true);
    expect(persisted.some(e => e.event === 'TIRION_STARTED' && e.agent === 'fixer' && e.issueKey === 'ISSUE-1')).toBe(true);
    expect(persisted.some(e => e.event === 'WORKER_COMPLETED' && e.result === 'max_repairs_reached')).toBe(true);
  });

  test('2. Continuous worker honors Pause/Resume and Stop', async () => {
    const runsDir = path.join(tempRoot, 'runs');
    let paused = true;
    let stopped = false;

    const repo: RegisteredRepository = {
      id: 'repo-2',
      name: 'demo2',
      sourceType: 'local',
      localPath: tempRoot,
      remoteUrl: 'https://github.com/acme/demo2.git',
      githubOwnerRepo: 'acme/demo2',
      defaultBranch: 'main',
      branch: 'main',
      currentBaseCommit: 'abc1234',
      sonarOrganization: 'acme',
      sonarProjectKey: 'acme_demo2',
      sonarProjectUrl: null,
      sonarConnectionStatus: 'connected',
      createdAt: new Date().toISOString(),
      registeredAt: new Date().toISOString(),
      lastValidatedAt: new Date().toISOString(),
    };

    const stages: string[] = [];
    const workerPromise = runContinuousRepairWorker({
      runId: 'run-pause-stop',
      repository: repo,
      mode: 'SIMULATION',
      maxRepairsPerRun: 3,
      pollIntervalMinutes: 15,
      durationHours: 6,
      runsDir,
      onStage: s => stages.push(s),
      shouldPause: () => paused,
      shouldStop: () => stopped,
      sleepFn: async () => {
        await new Promise(r => setTimeout(r, 10));
      },
      runPassFn: async (_r, opts) => {
        stopped = true;
        return {
          runId: opts.runId || 'run-pause-stop',
          repositoryId: repo.id,
          mode: 'SIMULATION',
          totalRetrieved: 0,
          eligibleCount: 0,
          rejectedCount: 0,
          ledgerSkippedCount: 0,
          tirionInvokedCount: 0,
          verifiedCount: 0,
          publishedCount: 0,
          zeroEligibleIssues: true,
        };
      },
    });

    await new Promise(r => setTimeout(r, 30));
    expect(stages).toContain('PAUSED');
    paused = false;
    const res = await workerPromise;
    expect(res.stopReason).toBe('stopped_by_user');
  });

  test('3. NightOwlServer rejects overlapping runs with 409 Conflict', async () => {
    const repoDir = path.join(tempRoot, 'repo-overlap');
    fs.mkdirSync(repoDir);
    const registryPath = path.join(tempRoot, 'repositories.json');
    const ledgerPath = path.join(tempRoot, 'repair-ledger.json');

    const reg = new RepositoryRegistry(registryPath, [tempRoot]);
    await reg.init();
    const repo = await reg.registerUnifiedRepository({
      name: 'overlap',
      sourceType: 'local',
      localPath: repoDir,
      remoteUrl: 'https://github.com/acme/overlap.git',
      sonarOrganization: 'acme',
      sonarProjectKey: 'acme_overlap',
      sonarConnectionStatus: 'connected',
    });

    const server = new NightOwlServer({ registryPath, ledgerPath, allowedRoots: [tempRoot] });

    const callControl = async (body: any) => {
      let statusCode = 200;
      let jsonBody: any = null;
      const res: any = {
        status(c: number) { statusCode = c; return res; },
        json(d: any) { jsonBody = d; },
        setHeader() { return res; },
        end() {},
      };
      await server.handleRequest({ url: '/api/control', method: 'POST', body }, res);
      return { statusCode, jsonBody };
    };

    const first = await callControl({ action: 'start', repositoryId: repo.id, mode: 'SIMULATION' });
    expect(first.statusCode).toBe(200);

    const second = await callControl({ action: 'start', repositoryId: repo.id, mode: 'SIMULATION' });
    expect(second.statusCode).toBe(409);

    await callControl({ action: 'stop' });
    await server.waitForActiveRun();
  });

  test('4. TirionRunner persists completed operations in journal and skips replay', async () => {
    const journalPath = path.join(tempRoot, 'tirion-journal.json');
    const r1 = new JournaledMockTirion({ journalPath });
    const res1 = await r1.run('Fix issue', tempRoot, 60, 'issue-99@sha1');
    expect(res1.exitCode).toBe(0);
    expect(r1.spawnCount).toBe(1);

    const r2 = new JournaledMockTirion({ journalPath });
    const res2 = await r2.run('Fix issue', tempRoot, 60, 'issue-99@sha1');
    expect(res2.stdout).toContain('Skipped: Already completed');
    expect(r2.spawnCount).toBe(0);
  });

  test('5. Startup crash recovery transitions interrupted started entries and cleans orphaned worktrees', async () => {
    const ledgerPath = path.join(tempRoot, 'repair-ledger.json');
    const managedRoot = path.join(tempRoot, 'managed-worktrees');
    const orphanWorktree = path.join(managedRoot, 'orphan-wt-1');
    fs.mkdirSync(orphanWorktree, { recursive: true });

    const ledger = new RepairLedger(ledgerPath);
    await ledger.record({
      issueKey: 'issue-crash',
      baseCommitSha: 'deadbeef',
      status: 'started',
      repositoryPath: tempRoot,
      worktreePath: orphanWorktree,
      branchName: 'fix-issue-crash',
      changedFiles: [],
      reason: 'Started before crash',
    });

    const report = await recoverInterruptedRuns({ ledger, managedWorktreeRoot: managedRoot });
    expect(report.interruptedEntriesRecovered).toBe(1);
    expect(report.orphanedWorktreesCleaned).toBe(1);
    expect(fs.existsSync(orphanWorktree)).toBe(false);

    const updated = await ledger.get('issue-crash', 'deadbeef');
    expect(updated?.status).toBe('failed');
    expect(updated?.reason).toContain('Interrupted by unexpected shutdown');
  });
});

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tool } from '@future-agi/omega-core/framework';
import { FixerTool, fixSelectedIssue } from '../../src/agents/fixer.agent.js';
import { scoutIssues, ScoutTool, type ScoutInput, type ScoutOutput } from '../../src/agents/scout.agent.js';
import { VerifierTool, type VerifierOutput } from '../../src/agents/verifier.agent.js';
import { GitRunner } from '../../src/integrations/git.runner.js';
import type { SonarClient } from '../../src/integrations/sonar.client.js';
import type { SonarIssue } from '../../src/integrations/sonar.types.js';
import type { TirionRunner } from '../../src/integrations/tirion.runner.js';
import { runContinuousRepairWorker } from '../../src/services/continuous-worker.js';
import { resolveGitExecutable } from '../../src/services/exec-resolver.js';
import { GitHubPublisher } from '../../src/services/github-publisher.js';
import type { RegisteredRepository } from '../../src/services/repository-registry.js';
import { RepairLedger } from '../../src/state/repair-ledger.js';
import { createNightlyWorkflow } from '../../src/workflows/nightly.workflow.js';

function createTempGitRepoWithBareRemote(): {
  rootDir: string;
  repoDir: string;
  remoteDir: string;
  baseCommit: string;
} {
  const gitBin = resolveGitExecutable();
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightowl-omega-worker-'));
  const remoteDir = path.join(rootDir, 'remote.git');
  const repoDir = path.join(rootDir, 'repo');

  execFileSync(gitBin, ['init', '--bare', remoteDir]);
  execFileSync(gitBin, ['init', '-b', 'main', repoDir]);
  execFileSync(gitBin, ['config', 'user.name', 'NightOwl Test'], { cwd: repoDir });
  execFileSync(gitBin, ['config', 'user.email', 'nightowl@example.com'], { cwd: repoDir });

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'src', 'utils.ts'), 'export const value = 1;\n', 'utf8');
  execFileSync(gitBin, ['add', '.'], { cwd: repoDir });
  execFileSync(gitBin, ['commit', '-m', 'Initial commit'], { cwd: repoDir });
  execFileSync(gitBin, ['remote', 'add', 'origin', remoteDir], { cwd: repoDir });
  execFileSync(gitBin, ['push', '-u', 'origin', 'main'], { cwd: repoDir });

  const baseCommit = execFileSync(gitBin, ['rev-parse', 'HEAD'], {
    cwd: repoDir,
    encoding: 'utf8',
  }).trim();

  return { rootDir, repoDir, remoteDir, baseCommit };
}

function buildControlledWorkflow(params: {
  issues: SonarIssue[];
  onTirionRun: (worktreePath: string) => Promise<{ exitCode: number; timedOut: boolean }>;
  verifierResult: VerifierOutput;
}) {
  const fakeSonarClient = {
    getUnresolvedIssues: async () => params.issues,
  } as unknown as SonarClient;

  const fakeTirionRunner = {
    run: async (_prompt: string, worktreePath: string) => {
      const res = await params.onTirionRun(worktreePath);
      return {
        exitCode: res.exitCode,
        stdout: 'tirion ok',
        stderr: '',
        timedOut: res.timedOut,
        attempts: 1,
        modelUsed: 'controlled-test-model',
      };
    },
  } as unknown as TirionRunner;

  const scoutTool = tool({
    name: 'nightowl_scout',
    description: 'Controlled Scout tool',
    inputSchema: ScoutTool.inputSchema,
    annotations: { readOnly: true },
    execute: async (input: ScoutInput) => await scoutIssues(input, fakeSonarClient),
  });

  const fixerTool = tool({
    name: 'nightowl_fixer',
    description: 'Controlled Fixer tool invoking controlled TirionRunner',
    inputSchema: FixerTool.inputSchema,
    mutating: true,
    execute: async (input: ScoutOutput) =>
      await fixSelectedIssue(input, (repoPath) => new GitRunner(repoPath), fakeTirionRunner),
  });

  const verifierTool = tool({
    name: 'nightowl_verifier',
    description: 'Controlled Verifier tool',
    inputSchema: VerifierTool.inputSchema,
    execute: async (input: any) => {
      if (input.ledgerPath && input.baseCommitSha && input.issue) {
        const ledger = new RepairLedger(input.ledgerPath);
        await ledger.record({
          issueKey: input.issue.key,
          baseCommitSha: input.baseCommitSha,
          status: params.verifierResult.localChecksPassed ? 'local_checks_passed' : 'rejected',
          repositoryPath: input.repositoryPath,
          worktreePath: input.worktreePath,
          branchName: input.branchName,
          changedFiles: input.changedFiles,
          buildExitCode: params.verifierResult.buildExitCode,
          testExitCode: params.verifierResult.testExitCode,
          reason: params.verifierResult.reason,
        });
      }
      return params.verifierResult;
    },
  });

  return {
    fakeSonarClient,
    workflow: createNightlyWorkflow(scoutTool, fixerTool, verifierTool),
  };
}

describe('ContinuousRepairWorker -> Omega workflow integration', () => {
  it('invokes Omega workflow, runs Tirion in isolated worktree, verifies, and publishes only on pass', async () => {
    const { rootDir, repoDir, remoteDir, baseCommit } = createTempGitRepoWithBareRemote();
    const stateDir = path.join(rootDir, 'state');
    const runsDir = path.join(rootDir, 'runs');
    const ledgerPath = path.join(stateDir, 'repair-ledger.json');

    const issue: SonarIssue = {
      key: 'OMEGA-ISSUE-1',
      rule: 'typescript:S1234',
      severity: 'MINOR',
      type: 'CODE_SMELL',
      file: 'src/utils.ts',
      line: 1,
      message: 'Use explicit number annotation',
      effort: '5min',
    };

    let tirionWorktreeSeen: string | null = null;
    const { fakeSonarClient, workflow } = buildControlledWorkflow({
      issues: [issue],
      onTirionRun: async (worktreePath) => {
        tirionWorktreeSeen = worktreePath;
        fs.writeFileSync(path.join(worktreePath, 'src', 'utils.ts'), 'export const value: number = 1;\n', 'utf8');
        return { exitCode: 0, timedOut: false };
      },
      verifierResult: {
        localChecksPassed: true,
        buildExitCode: 0,
        testExitCode: 0,
        sonarCheck: 'not-run',
        humanReviewRequired: true,
        reason: 'Controlled verification passed.',
      },
    });

    const repo: RegisteredRepository = {
      id: 'repo-omega-test',
      name: 'omega-test-repo',
      sourceType: 'local',
      localPath: repoDir,
      remoteUrl: remoteDir,
      defaultBranch: 'main',
      currentBaseCommit: baseCommit,
      sonarOrganization: 'test-org',
      sonarProjectKey: 'test-org_omega-test-repo',
      sonarProjectUrl: null,
      sonarConnectionStatus: 'connected',
      createdAt: new Date().toISOString(),
      lastValidatedAt: new Date().toISOString(),
    };

    const runId = 'omega-worker-success';
    try {
      const result = await runContinuousRepairWorker({
        runId,
        repository: repo,
        mode: 'REAL',
        maxRepairsPerRun: 1,
        pollIntervalMinutes: 1,
        durationHours: 0.0002,
        runsDir,
        repairOptions: {
          stateDirectory: stateDir,
          ledgerPath,
          sonarClient: fakeSonarClient,
          workflow,
          publisher: new GitHubPublisher(),
        },
        shouldStop: () => false,
        shouldPause: () => false,
        sleepFn: async () => {},
      });

      expect(result.stopReason).toBe('max_repairs_reached');
      expect(result.totalRepairsAttempted).toBe(1);
      expect(result.totalVerified).toBe(1);
      expect(result.totalPublished).toBe(1);
      expect(tirionWorktreeSeen).toBeTruthy();
      expect(path.resolve(tirionWorktreeSeen!)).not.toBe(path.resolve(repoDir));

      const gitBin = resolveGitExecutable();
      const remoteHeads = execFileSync(gitBin, ['ls-remote', '--heads', remoteDir], { encoding: 'utf8' });
      expect(remoteHeads).toMatch(/refs\/heads\/nightowl-omega-issue-1-/);

      const logLines = fs
        .readFileSync(path.join(runsDir, `${runId}.jsonl`), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line));
      const events = logLines.map((l) => l.event);
      expect(events).toContain('OMEGA_WORKFLOW_STARTED');
      expect(events).toContain('TIRION_STARTED');
      expect(events).toContain('TIRION_COMPLETED');
      expect(events).toContain('VERIFICATION_PASSED');
      expect(events).toContain('PUBLISH_COMPLETED');
      expect(events).toContain('OMEGA_WORKFLOW_FINISHED');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('skips GitHub publication when Omega verifier fails', async () => {
    const { rootDir, repoDir, remoteDir, baseCommit } = createTempGitRepoWithBareRemote();
    const stateDir = path.join(rootDir, 'state');
    const runsDir = path.join(rootDir, 'runs');
    const ledgerPath = path.join(stateDir, 'repair-ledger.json');

    const issue: SonarIssue = {
      key: 'OMEGA-ISSUE-FAIL',
      rule: 'typescript:S1234',
      severity: 'MINOR',
      type: 'CODE_SMELL',
      file: 'src/utils.ts',
      line: 1,
      message: 'Use explicit number annotation',
      effort: '5min',
    };

    const { fakeSonarClient, workflow } = buildControlledWorkflow({
      issues: [issue],
      onTirionRun: async (worktreePath) => {
        fs.writeFileSync(path.join(worktreePath, 'src', 'utils.ts'), 'export const value: number = 2;\n', 'utf8');
        return { exitCode: 0, timedOut: false };
      },
      verifierResult: {
        localChecksPassed: false,
        buildExitCode: 0,
        testExitCode: 1,
        sonarCheck: 'not-run',
        humanReviewRequired: true,
        reason: 'Tests failed in controlled verifier.',
      },
    });

    let publishCalled = false;
    const spyPublisher = {
      publish: async () => {
        publishCalled = true;
        return { published: true, branchName: 'fix-OMEGA-ISSUE-FAIL', reason: 'should not happen' };
      },
    } as unknown as GitHubPublisher;

    const repo: RegisteredRepository = {
      id: 'repo-omega-fail-test',
      name: 'omega-fail-repo',
      sourceType: 'local',
      localPath: repoDir,
      remoteUrl: remoteDir,
      defaultBranch: 'main',
      currentBaseCommit: baseCommit,
      sonarOrganization: 'test-org',
      sonarProjectKey: 'test-org_omega-fail-repo',
      sonarProjectUrl: null,
      sonarConnectionStatus: 'connected',
      createdAt: new Date().toISOString(),
      lastValidatedAt: new Date().toISOString(),
    };

    const runId = 'omega-worker-fail';
    try {
      const result = await runContinuousRepairWorker({
        runId,
        repository: repo,
        mode: 'REAL',
        maxRepairsPerRun: 1,
        pollIntervalMinutes: 1,
        durationHours: 0.0002,
        runsDir,
        repairOptions: {
          stateDirectory: stateDir,
          ledgerPath,
          sonarClient: fakeSonarClient,
          workflow,
          publisher: spyPublisher,
        },
        shouldStop: () => false,
        shouldPause: () => false,
        sleepFn: async () => {},
      });

      expect(result.totalRepairsAttempted).toBe(1);
      expect(result.totalVerified).toBe(0);
      expect(result.totalPublished).toBe(0);
      expect(publishCalled).toBe(false);

      const gitBin = resolveGitExecutable();
      const remoteHeads = execFileSync(gitBin, ['ls-remote', '--heads', remoteDir], { encoding: 'utf8' });
      expect(remoteHeads).not.toContain('fix-OMEGA-ISSUE-FAIL');

      const logLines = fs
        .readFileSync(path.join(runsDir, `${runId}.jsonl`), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line));
      const events = logLines.map((l) => l.event);
      expect(events).toContain('VERIFICATION_FAILED');
      expect(events).toContain('PUBLISH_SKIPPED');
      expect(events).not.toContain('PUBLISH_COMPLETED');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

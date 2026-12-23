import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SonarClient } from '../integrations/sonar.client.js';
import { TirionResult, TirionRunner } from '../integrations/tirion.runner.js';
import { logger } from '../logging/run-logger.js';
import { IssuePolicy } from '../safety/issue-policy.js';
import { RepairLedger } from '../state/repair-ledger.js';
import { resolveGitExecutable } from './exec-resolver.js';
import { GitHubPublisher } from './github-publisher.js';
import { RegisteredRepository } from './repository-registry.js';
import { VerificationResult, VerificationService } from './verification-service.js';
import { WorktreeManager } from './worktree-manager.js';

export interface AutonomousRepairOptions {
  runId?: string;
  mode?: 'SIMULATION' | 'REAL';
  maxRepairs?: number;
  onLog?: (message: string, level?: 'INFO' | 'WARN' | 'ERROR', meta?: { event?: string; agent?: string; issueKey?: string | null; result?: string | null }) => void;
  onStage?: (stage: string, currentIssue?: string | null) => void;
  shouldStop?: () => boolean;
  shouldPause?: () => boolean;
}

export interface RunSummary {
  runId: string;
  repositoryId: string;
  mode: 'SIMULATION' | 'REAL';
  totalRetrieved: number;
  eligibleCount: number;
  rejectedCount: number;
  ledgerSkippedCount: number;
  tirionInvokedCount: number;
  verifiedCount: number;
  publishedCount: number;
  zeroEligibleIssues: boolean;
}

function resolveCurrentHeadCommit(repoPath: string, fallback: string): string {
  try {
    return execFileSync(resolveGitExecutable(), ['rev-parse', 'HEAD'], {
      cwd: repoPath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return fallback;
  }
}

function saveFailureEvidence(params: {
  runId: string;
  repositoryId: string;
  issueKey: string;
  baseCommit: string;
  branchName: string;
  worktreePath: string;
  reason: string;
  tirionResult?: TirionResult;
  verification?: VerificationResult;
}): string | null {
  try {
    const safeRun = params.runId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeIssue = params.issueKey.replace(/[^a-zA-Z0-9_-]/g, '_');
    const evidenceDir = path.resolve(process.cwd(), 'runs', 'failures', `${safeRun}-${safeIssue}`);
    fs.mkdirSync(evidenceDir, { recursive: true });

    let gitDiff = '';
    let gitStatus = '';
    try {
      const gitBin = resolveGitExecutable();
      gitStatus = execFileSync(gitBin, ['status', '--porcelain'], {
        cwd: params.worktreePath,
        encoding: 'utf8',
      });
      gitDiff = execFileSync(gitBin, ['diff'], {
        cwd: params.worktreePath,
        encoding: 'utf8',
      });
    } catch {
      // ignore if worktree is already unreadable
    }

    fs.writeFileSync(
      path.join(evidenceDir, 'metadata.json'),
      JSON.stringify(
        {
          runId: params.runId,
          repositoryId: params.repositoryId,
          issueKey: params.issueKey,
          baseCommit: params.baseCommit,
          branchName: params.branchName,
          reason: params.reason,
          savedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );

    if (params.tirionResult) {
      fs.writeFileSync(
        path.join(evidenceDir, 'tirion-output.json'),
        JSON.stringify(params.tirionResult, null, 2),
        'utf8'
      );
    }

    if (params.verification) {
      fs.writeFileSync(
        path.join(evidenceDir, 'verification-output.json'),
        JSON.stringify(params.verification, null, 2),
        'utf8'
      );
    }

    fs.writeFileSync(
      path.join(evidenceDir, 'patch.diff'),
      `# git status --porcelain\n${gitStatus}\n# git diff\n${gitDiff}`,
      'utf8'
    );

    return evidenceDir;
  } catch {
    return null;
  }
}

export async function runAutonomousRepairForRepository(
  repo: RegisteredRepository,
  options: AutonomousRepairOptions = {}
): Promise<RunSummary> {
  const runId = options.runId || `run-${Date.now()}`;
  const mode = options.mode ?? 'SIMULATION';

  const emitEvent = (
    event: string,
    issueKey: string | null,
    details: string,
    level: 'INFO' | 'WARN' | 'ERROR' = 'INFO',
    agent: string = 'orchestrator',
    result: string | null = null
  ) => {
    const issuePart = issueKey ? ` issueKey=${issueKey}` : ' issueKey=none';
    const msg = `[${event}] runId=${runId} repoId=${repo.id}${issuePart} ${details}`;
    if (level === 'ERROR') logger.error(msg);
    else if (level === 'WARN') logger.warn(msg);
    else logger.info(msg);
    options.onLog?.(msg, level, { event, agent, issueKey, result });
  };

  if (!repo.sonarProjectKey) {
    throw new Error(`Repository "${repo.name}" has no SonarCloud project key mapped.`);
  }

  if (mode === 'REAL' && !repo.remoteUrl) {
    throw new Error(`Repository "${repo.name}" has no GitHub remote configured for Real Repair publishing.`);
  }

  const ledger = new RepairLedger(path.resolve(process.cwd(), 'state', 'repair-ledger.json'));
  const client = new SonarClient({
    projectKey: repo.sonarProjectKey,
    organization: repo.sonarOrganization || undefined,
  });

  options.onStage?.('DISCOVERY', null);
  const issues = await client.getUnresolvedIssues(repo.sonarProjectKey);
  emitEvent('ISSUES_RETRIEVED', null, `count=${issues.length} projectKey=${repo.sonarProjectKey}`);

  const baseCommit = resolveCurrentHeadCommit(repo.localPath, repo.currentBaseCommit || 'HEAD');
  let eligibleCount = 0;
  let rejectedCount = 0;
  let ledgerSkippedCount = 0;
  let tirionInvokedCount = 0;
  let verifiedCount = 0;
  let publishedCount = 0;

  const maxRepairs = options.maxRepairs ?? Number.POSITIVE_INFINITY;
  let repairsAttemptedInPass = 0;

  for (const issue of issues) {
    if (repairsAttemptedInPass >= maxRepairs) {
      emitEvent('MAX_REPAIRS_REACHED', null, `limit=${maxRepairs}`, 'INFO', 'orchestrator', 'capped');
      break;
    }
    if (options.shouldStop?.()) {
      emitEvent('RUN_STOPPED', issue.key, 'Stopped by user.', 'WARN');
      break;
    }

    while (options.shouldPause?.()) {
      if (options.shouldStop?.()) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    const triage = IssuePolicy.triage(issue);
    if (!triage.isSafe) {
      rejectedCount++;
      emitEvent(
        'ISSUE_REJECTED',
        issue.key,
        `type=${issue.type} severity=${issue.severity} file=${issue.file}:${issue.line} reason="${triage.reason}"`,
        'WARN'
      );
      continue;
    }

    eligibleCount++;
    emitEvent(
      'ISSUE_ELIGIBLE',
      issue.key,
      `rule=${issue.rule} type=${issue.type} severity=${issue.severity} file=${issue.file}:${issue.line}`
    );

    if (await ledger.has(issue.key, baseCommit)) {
      ledgerSkippedCount++;
      emitEvent('LEDGER_SKIPPED', issue.key, `baseCommit=${baseCommit.slice(0, 7)} reason="Already recorded in RepairLedger"`);
      continue;
    }

    options.onStage?.(mode === 'SIMULATION' ? 'SIMULATING' : 'REPAIRING', issue.key);

    if (mode === 'SIMULATION') {
      emitEvent('SIMULATION_DRY_RUN', issue.key, `Would create worktree and invoke Tirion in ${repo.localPath}`);
      emitEvent('PUBLISH_SKIPPED', issue.key, 'reason="Simulation mode"');
      continue;
    }

    const branchName = `fix-${issue.key}`;
    const manager = new WorktreeManager();
    const worktreePath = manager.createWorktree(repo.localPath, branchName, {
      baseCommitSha: baseCommit !== 'HEAD' && baseCommit !== 'UNBORN' ? baseCommit : undefined,
    });
    emitEvent('WORKTREE_CREATED', issue.key, `branch=${branchName} worktreePath="${worktreePath}"`);

    let tirionResult: TirionResult | undefined;
    let verification: VerificationResult | undefined;

    await ledger.record({
      issueKey: issue.key,
      baseCommitSha: baseCommit,
      status: 'started',
      repositoryPath: repo.localPath,
      worktreePath,
      branchName,
      changedFiles: [],
      reason: 'Repair started.',
    });

    try {
      repairsAttemptedInPass++;
      emitEvent('TIRION_STARTED', issue.key, `worktreePath="${worktreePath}"`, 'INFO', 'fixer', 'started');
      tirionInvokedCount++;
      const tirion = new TirionRunner({
        fallbackModel: 'gemini-3.5-flash-lite',
        maxRetries: 2,
        initialBackoffMs: 2000,
        maxBackoffMs: 15000,
        perAttemptTimeoutSeconds: 120,
      });
      tirionResult = await tirion.run(
        `Fix sonar issue ${issue.key} (${issue.rule}) in ${issue.file}:${issue.line}: ${issue.message}. Leave your edits in the working tree; do not run git commit or git push.`,
        worktreePath,
        300,
        `${issue.key}@${baseCommit}`
      );
      emitEvent(
        'TIRION_COMPLETED',
        issue.key,
        `exitCode=${tirionResult.exitCode} attempts=${tirionResult.attempts ?? 1} model=${tirionResult.modelUsed ?? '<default>'}`
      );

      // Remove ephemeral tirion-result.json before verification/publishing so it doesn't pollute git status
      const tirionResultFile = path.join(worktreePath, 'tirion-result.json');
      if (fs.existsSync(tirionResultFile)) {
        fs.rmSync(tirionResultFile, { force: true });
      }

      if (tirionResult.exitCode !== 0) {
        const failReason = `Tirion exited with code ${tirionResult.exitCode}`;
        saveFailureEvidence({
          runId,
          repositoryId: repo.id,
          issueKey: issue.key,
          baseCommit,
          branchName,
          worktreePath,
          reason: failReason,
          tirionResult,
        });
        emitEvent('PUBLISH_SKIPPED', issue.key, `reason="${failReason}"`, 'WARN');
        await ledger.record({
          issueKey: issue.key,
          baseCommitSha: baseCommit,
          status: 'failed',
          repositoryPath: repo.localPath,
          worktreePath: null,
          branchName,
          changedFiles: [],
          reason: failReason,
        });
        continue;
      }

      options.onStage?.('VERIFYING', issue.key);
      emitEvent('VERIFICATION_STARTED', issue.key, `worktreePath="${worktreePath}"`);
      const verifier = new VerificationService();
      verification = await verifier.verify(repo.localPath, worktreePath, issue, {
        onTestStart: () => emitEvent('TEST_COMMAND_STARTED', issue.key, 'command="npm test"'),
        onTestComplete: r =>
          emitEvent(
            'TEST_COMMAND_COMPLETED',
            issue.key,
            `started=${r.commandStarted} exitCode=${r.exitCode}`
          ),
        onBuildStart: () => emitEvent('BUILD_COMMAND_STARTED', issue.key, 'command="npm run build"'),
        onBuildComplete: r =>
          emitEvent(
            'BUILD_COMMAND_COMPLETED',
            issue.key,
            `started=${r.commandStarted} exitCode=${r.exitCode}`
          ),
      });

      let committedFiles: string[] = [];
      try {
        const committedRaw = execFileSync(resolveGitExecutable(), ['diff', '--name-only', `${baseCommit}..HEAD`], {
          cwd: worktreePath,
          encoding: 'utf8',
        });
        committedFiles = committedRaw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      } catch {
        committedFiles = [];
      }

      const approvedFiles = Array.from(
        new Set([...verification.changedFiles, ...committedFiles].filter(f => f !== 'tirion-result.json'))
      );

      if (!verification.verified || approvedFiles.length === 0) {
        const failReason = !verification.verified
          ? verification.reason
          : 'No code changes produced by Tirion';
        emitEvent('VERIFICATION_FAILED', issue.key, `reason="${failReason}"`, 'WARN');
        const evidenceDir = saveFailureEvidence({
          runId,
          repositoryId: repo.id,
          issueKey: issue.key,
          baseCommit,
          branchName,
          worktreePath,
          reason: failReason,
          tirionResult,
          verification,
        });
        if (evidenceDir) {
          emitEvent('FAILURE_EVIDENCE_SAVED', issue.key, `path="${evidenceDir}"`, 'WARN');
        }
        emitEvent('PUBLISH_SKIPPED', issue.key, `reason="${failReason}"`, 'WARN');
        await ledger.record({
          issueKey: issue.key,
          baseCommitSha: baseCommit,
          status: 'failed',
          repositoryPath: repo.localPath,
          worktreePath: null,
          branchName,
          changedFiles: approvedFiles,
          buildExitCode: verification.buildExitCode ?? null,
          testExitCode: verification.testExitCode ?? null,
          reason: failReason,
        });
        continue;
      }

      verifiedCount++;
      emitEvent('VERIFICATION_PASSED', issue.key, `changedFiles=${approvedFiles.length}`);

      await ledger.record({
        issueKey: issue.key,
        baseCommitSha: baseCommit,
        status: 'changed',
        repositoryPath: repo.localPath,
        worktreePath,
        branchName,
        changedFiles: approvedFiles,
        buildExitCode: verification.buildExitCode ?? null,
        testExitCode: verification.testExitCode ?? null,
        reason: verification.reason,
      });

      options.onStage?.('PUBLISHING', issue.key);
      emitEvent('PUBLISH_STARTED', issue.key, `branch=${branchName}`);
      const publisher = new GitHubPublisher();
      const publication = await publisher.publish(worktreePath, branchName, approvedFiles);

      if (publication.published) {
        publishedCount++;
        emitEvent('PUBLISH_COMPLETED', issue.key, `branch=${branchName}`);
        await ledger.record({
          issueKey: issue.key,
          baseCommitSha: baseCommit,
          status: 'local_checks_passed',
          repositoryPath: repo.localPath,
          worktreePath: null,
          branchName,
          changedFiles: approvedFiles,
          buildExitCode: verification.buildExitCode ?? null,
          testExitCode: verification.testExitCode ?? null,
          reason: publication.reason || 'Published',
        });
      } else {
        emitEvent('PUBLISH_FAILED', issue.key, `branch=${branchName} reason="${publication.reason || 'Unknown'}"`, 'ERROR');
        saveFailureEvidence({
          runId,
          repositoryId: repo.id,
          issueKey: issue.key,
          baseCommit,
          branchName,
          worktreePath,
          reason: publication.reason || 'Publish failed',
          tirionResult,
          verification,
        });
        await ledger.record({
          issueKey: issue.key,
          baseCommitSha: baseCommit,
          status: 'rejected',
          repositoryPath: repo.localPath,
          worktreePath: null,
          branchName,
          changedFiles: approvedFiles,
          buildExitCode: verification.buildExitCode ?? null,
          testExitCode: verification.testExitCode ?? null,
          reason: publication.reason || 'Publish failed',
        });
      }
    } finally {
      try {
        manager.cleanupWorktree(repo.localPath, worktreePath, branchName, true);
      } catch (cleanupErr: any) {
        emitEvent('WORKTREE_CLEANUP_WARN', issue.key, `error="${cleanupErr?.message}"`, 'WARN');
      }
    }
  }

  const zeroEligibleIssues = eligibleCount === 0;
  if (zeroEligibleIssues) {
    emitEvent(
      'ZERO_ELIGIBLE_ISSUES',
      null,
      `retrieved=${issues.length} eligible=0 rejected=${rejectedCount} (Tirion not invoked)`,
      'WARN'
    );
  }

  options.onStage?.('COMPLETED', null);
  emitEvent(
    'RUN_COMPLETED',
    null,
    `mode=${mode} retrieved=${issues.length} eligible=${eligibleCount} rejected=${rejectedCount} ledgerSkipped=${ledgerSkippedCount} tirionInvoked=${tirionInvokedCount} verified=${verifiedCount} published=${publishedCount}`
  );

  return {
    runId,
    repositoryId: repo.id,
    mode,
    totalRetrieved: issues.length,
    eligibleCount,
    rejectedCount,
    ledgerSkippedCount,
    tirionInvokedCount,
    verifiedCount,
    publishedCount,
    zeroEligibleIssues,
  };
}

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FixerOutput } from '../agents/fixer.agent.js';
import type { VerifierOutput } from '../agents/verifier.agent.js';
import { GitRunner } from '../integrations/git.runner.js';
import { SonarClient } from '../integrations/sonar.client.js';
import { logger } from '../logging/run-logger.js';
import { IssuePolicy } from '../safety/issue-policy.js';
import { RepairLedger } from '../state/repair-ledger.js';
import { createNightlyWorkflow, runNightlyWorkflow } from '../workflows/nightly.workflow.js';
import { resolveGitExecutable } from './exec-resolver.js';
import { GitHubPublisher } from './github-publisher.js';
import { RegisteredRepository } from './repository-registry.js';

export interface AutonomousRepairOptions {
  runId?: string;
  mode?: 'SIMULATION' | 'REAL';
  maxRepairs?: number;
  stateDirectory?: string;
  ledgerPath?: string;
  sonarClient?: SonarClient;
  workflow?: ReturnType<typeof createNightlyWorkflow>;
  publisher?: GitHubPublisher;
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
  fixerOutput?: FixerOutput;
  verifierOutput?: VerifierOutput;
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

    if (params.fixerOutput) {
      fs.writeFileSync(
        path.join(evidenceDir, 'tirion-output.json'),
        JSON.stringify(params.fixerOutput, null, 2),
        'utf8'
      );
    }

    if (params.verifierOutput) {
      fs.writeFileSync(
        path.join(evidenceDir, 'verification-output.json'),
        JSON.stringify(params.verifierOutput, null, 2),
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

function extractStepContent<T>(
  step: { output?: unknown; toolResult?: { content?: unknown } } | undefined
): T | undefined {
  if (!step) return undefined;
  if (step.toolResult && step.toolResult.content !== undefined) {
    return step.toolResult.content as T;
  }
  const out = step.output as { content?: unknown } | undefined;
  if (out && typeof out === 'object' && 'content' in out && out.content !== undefined) {
    return out.content as T;
  }
  return step.output as T | undefined;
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

  const stateDirectory = path.resolve(options.stateDirectory ?? path.join(process.cwd(), 'state'));
  const ledgerPath = path.resolve(options.ledgerPath ?? path.join(stateDirectory, 'repair-ledger.json'));
  const ledger = new RepairLedger(ledgerPath);
  const client =
    options.sonarClient ??
    new SonarClient({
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

    let fixerOutput: FixerOutput | undefined;
    let verifierOutput: VerifierOutput | undefined;

    try {
      repairsAttemptedInPass++;
      const safeThreadSuffix = `${runId}-${issue.key}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      const threadId = `nightowl-dashboard-${safeThreadSuffix}`;

      options.onStage?.('OMEGA_WORKFLOW', issue.key);
      emitEvent('OMEGA_WORKFLOW_STARTED', issue.key, `threadId=${threadId}`, 'INFO', 'omega', 'started');

      const workflowResult = await runNightlyWorkflow(repo.localPath, {
        stateDirectory,
        workflow: options.workflow,
        threadId,
        baseCommitSha: baseCommit,
        ledgerPath,
        approvedIssueKey: issue.key,
        sonarProjectKey: repo.sonarProjectKey,
        sonarOrganization: repo.sonarOrganization || undefined,
        onEvent: async (event) => {
          if (event.kind === 'workflow.step.started') {
            if (event.nodeId === 'scout') {
              emitEvent('OMEGA_STEP_STARTED', issue.key, 'step=scout', 'INFO', 'scout', 'started');
            } else if (event.nodeId === 'fixer') {
              options.onStage?.('REPAIRING', issue.key);
              emitEvent('TIRION_STARTED', issue.key, 'step=fixer', 'INFO', 'fixer', 'started');
            } else if (event.nodeId === 'verifier') {
              options.onStage?.('VERIFYING', issue.key);
              emitEvent('VERIFICATION_STARTED', issue.key, 'step=verifier', 'INFO', 'verifier', 'started');
            }
          } else if (event.kind === 'workflow.step.finished') {
            emitEvent(
              'OMEGA_STEP_FINISHED',
              issue.key,
              `step=${event.nodeId ?? 'unknown'}`,
              'INFO',
              event.nodeId ?? 'omega',
              'finished'
            );
          } else if (event.kind === 'workflow.step.failed') {
            const stepErr = (event as { error?: unknown }).error;
            const errText = stepErr instanceof Error ? stepErr.message : stepErr ? JSON.stringify(stepErr) : 'unknown';
            emitEvent(
              'OMEGA_STEP_FAILED',
              issue.key,
              `step=${event.nodeId ?? 'unknown'} error=${errText}`,
              'ERROR',
              event.nodeId ?? 'omega',
              'failed'
            );
          }
        },
      });

      emitEvent(
        'OMEGA_WORKFLOW_FINISHED',
        issue.key,
        `workflowRunId=${workflowResult.id} status=${workflowResult.status}`,
        workflowResult.status === 'succeeded' ? 'INFO' : 'WARN',
        'omega',
        workflowResult.status
      );

      fixerOutput = extractStepContent<FixerOutput>(workflowResult.steps.find(s => s.nodeId === 'fixer'));
      verifierOutput = extractStepContent<VerifierOutput>(workflowResult.steps.find(s => s.nodeId === 'verifier'));

      if (fixerOutput && fixerOutput.status !== 'skipped' && !fixerOutput.reusedExistingResult) {
        tirionInvokedCount++;
        const changedCount = Array.isArray(fixerOutput.changedFiles) ? fixerOutput.changedFiles.length : 0;
        emitEvent(
          'TIRION_COMPLETED',
          issue.key,
          `status=${fixerOutput.status} changedFiles=${changedCount}`,
          fixerOutput.success ? 'INFO' : 'WARN',
          'fixer',
          fixerOutput.status
        );
      }

      if (fixerOutput?.worktreePath) {
        const tirionResultFile = path.join(fixerOutput.worktreePath, 'tirion-result.json');
        if (fs.existsSync(tirionResultFile)) {
          fs.rmSync(tirionResultFile, { force: true });
        }
      }

      const approvedFiles = (fixerOutput?.changedFiles ?? []).filter(f => f !== 'tirion-result.json');
      const workflowVerified =
        workflowResult.status === 'succeeded' &&
        Boolean(fixerOutput?.success) &&
        Boolean(verifierOutput?.localChecksPassed) &&
        Boolean(fixerOutput?.worktreePath) &&
        Boolean(fixerOutput?.branchName) &&
        approvedFiles.length > 0;

      if (!workflowVerified) {
        const failReason =
          verifierOutput?.reason ||
          fixerOutput?.reason ||
          workflowResult.statusReason ||
          'Omega workflow did not produce a verified repair';
        emitEvent('VERIFICATION_FAILED', issue.key, `reason="${failReason}"`, 'WARN', 'verifier', 'failed');
        if (fixerOutput?.worktreePath) {
          const evidenceDir = saveFailureEvidence({
            runId,
            repositoryId: repo.id,
            issueKey: issue.key,
            baseCommit,
            branchName: fixerOutput.branchName ?? `fix-${issue.key}`,
            worktreePath: fixerOutput.worktreePath,
            reason: failReason,
            fixerOutput,
            verifierOutput,
          });
          if (evidenceDir) {
            emitEvent('FAILURE_EVIDENCE_SAVED', issue.key, `path="${evidenceDir}"`, 'WARN', 'verifier', 'saved');
          }
        }
        emitEvent('PUBLISH_SKIPPED', issue.key, `reason="${failReason}"`, 'WARN', 'publisher', 'skipped');
        continue;
      }

      verifiedCount++;
      emitEvent('VERIFICATION_PASSED', issue.key, `changedFiles=${approvedFiles.length}`, 'INFO', 'verifier', 'passed');

      const worktreePath = fixerOutput!.worktreePath!;
      const branchName = fixerOutput!.branchName!;

      options.onStage?.('PUBLISHING', issue.key);
      emitEvent('PUBLISH_STARTED', issue.key, `branch=${branchName}`, 'INFO', 'publisher', 'started');
      const publisher = options.publisher ?? new GitHubPublisher();
      const publication = await publisher.publish(worktreePath, branchName, approvedFiles);

      if (publication.published) {
        publishedCount++;
        emitEvent('PUBLISH_COMPLETED', issue.key, `branch=${branchName}`, 'INFO', 'publisher', 'published');
      } else {
        emitEvent(
          'PUBLISH_FAILED',
          issue.key,
          `branch=${branchName} reason="${publication.reason || 'Unknown'}"`,
          'ERROR',
          'publisher',
          'failed'
        );
        saveFailureEvidence({
          runId,
          repositoryId: repo.id,
          issueKey: issue.key,
          baseCommit,
          branchName,
          worktreePath,
          reason: publication.reason || 'Publish failed',
          fixerOutput,
          verifierOutput,
        });
        await ledger.record({
          issueKey: issue.key,
          baseCommitSha: baseCommit,
          status: 'rejected',
          repositoryPath: repo.localPath,
          worktreePath: null,
          branchName,
          changedFiles: approvedFiles,
          buildExitCode: verifierOutput?.buildExitCode ?? null,
          testExitCode: verifierOutput?.testExitCode ?? null,
          reason: publication.reason || 'Publish failed',
        });
      }
    } finally {
      if (fixerOutput?.worktreePath && fixerOutput?.branchName) {
        try {
          new GitRunner(repo.localPath).cleanupWorktree(
            fixerOutput.worktreePath,
            fixerOutput.branchName,
            true
          );
        } catch (cleanupErr: any) {
          emitEvent('WORKTREE_CLEANUP_WARN', issue.key, `error="${cleanupErr?.message}"`, 'WARN');
        }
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

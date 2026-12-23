import { spawn } from 'node:child_process';
import { existsSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import type { JsonObject } from '@future-agi/omega-core';
import { tool } from '@future-agi/omega-core/framework';
import { logger } from '../logging/run-logger.js';
import { resolveNpmInvocation } from '../services/exec-resolver.js';
import { RepairLedger } from '../state/repair-ledger.js';
import type { FixerOutput } from './fixer.agent.js';

export interface VerifierOutput extends JsonObject {
  localChecksPassed: boolean;
  buildExitCode: number | null;
  testExitCode: number | null;
  sonarCheck: 'not-run';
  humanReviewRequired: true;
  reason: string;
}

const fixerOutputProperties = {
  success: { type: 'boolean' },
  status: { type: 'string' },
  issue: { type: ['object', 'null'] },
  repositoryPath: { type: 'string' },
  worktreePath: { type: ['string', 'null'] },
  branchName: { type: ['string', 'null'] },
  changedFiles: { type: 'array', items: { type: 'string' } },
  reason: { type: 'string' },
  baseCommitSha: { type: ['string', 'null'] },
  ledgerPath: { type: ['string', 'null'] },
  idempotencyKey: { type: ['string', 'null'] },
  reusedExistingResult: { type: 'boolean' },
};

const fixerOutputRequired = [
  'success',
  'status',
  'issue',
  'repositoryPath',
  'worktreePath',
  'branchName',
  'changedFiles',
  'reason',
  'baseCommitSha',
  'ledgerPath',
  'idempotencyKey',
  'reusedExistingResult',
];

interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
}

const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getFixerOutput(input: JsonObject): FixerOutput {
  const content = input.ok === true ? input.content : undefined;
  const fixerOutput = isJsonObject(content) ? content : input;
  return fixerOutput as unknown as FixerOutput;
}

export async function verifyRepair(input: FixerOutput, ledger?: RepairLedger): Promise<VerifierOutput> {
  logger.info('Verifier started.', { issueKey: input.issue?.key ?? null, worktreePath: input.worktreePath });
  if (!input.success || !input.worktreePath) {
    logger.info('Verifier skipped: Fixer did not produce a repair to verify.');
    return {
      localChecksPassed: false,
      buildExitCode: null,
      testExitCode: null,
      sonarCheck: 'not-run',
      humanReviewRequired: true,
      reason: input.reason,
    };
  }

  const activeLedger = ledger ?? (input.ledgerPath ? new RepairLedger(input.ledgerPath) : undefined);

  const packagePath = path.join(input.worktreePath, 'package.json');
  if (!existsSync(packagePath)) {
    const output: VerifierOutput = {
      localChecksPassed: false,
      buildExitCode: null,
      testExitCode: null,
      sonarCheck: 'not-run',
      humanReviewRequired: true,
      reason: 'No package.json was found in the repair worktree; local checks were not run.',
    };
    await recordVerificationOutcome(activeLedger, input, output);
    logger.info('Verifier completed.', {
      issueKey: input.issue?.key ?? null,
      localChecksPassed: output.localChecksPassed,
      buildExitCode: output.buildExitCode,
      testExitCode: output.testExitCode,
    });
    return output;
  }

  let linkedNodeModules = false;
  const repoNodeModules = path.join(input.repositoryPath, 'node_modules');
  const worktreeNodeModules = path.join(input.worktreePath, 'node_modules');
  if (existsSync(repoNodeModules) && !existsSync(worktreeNodeModules)) {
    try {
      symlinkSync(repoNodeModules, worktreeNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
      linkedNodeModules = true;
    } catch {
      // Non-fatal: continue even if symlink/junction is not permitted
    }
  }

  let build: { exitCode: number | null; timedOut: boolean };
  let tests: { exitCode: number | null; timedOut: boolean };
  try {
    build = await runNpmScript(input.worktreePath, ['run', 'build']);
    tests = await runNpmScript(input.worktreePath, ['test']);
  } finally {
    if (linkedNodeModules && existsSync(worktreeNodeModules)) {
      try {
        rmSync(worktreeNodeModules, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure on temporary junction
      }
    }
  }
  const localChecksPassed = build.exitCode === 0 && !build.timedOut &&
    tests.exitCode === 0 && !tests.timedOut;

  const output: VerifierOutput = {
    localChecksPassed,
    buildExitCode: build.exitCode,
    testExitCode: tests.exitCode,
    sonarCheck: 'not-run',
    humanReviewRequired: true,
    reason: localChecksPassed
      ? 'Build and tests passed. SonarQube branch analysis and human review are still required.'
      : 'Build or tests failed or timed out; inspect the retained repair branch before review.',
  };
  await recordVerificationOutcome(activeLedger, input, output);
  return output;
}

async function recordVerificationOutcome(
  ledger: RepairLedger | undefined,
  input: FixerOutput,
  output: VerifierOutput,
): Promise<void> {
  if (!ledger || !input.issue || !input.baseCommitSha) {
    return;
  }

  const existing = await ledger.get(input.issue.key, input.baseCommitSha);
  if (existing && (existing.status === 'local_checks_passed' || existing.status === 'rejected')) {
    return;
  }

  await ledger.record({
    issueKey: input.issue.key,
    baseCommitSha: input.baseCommitSha,
    status: output.localChecksPassed ? 'local_checks_passed' : 'rejected',
    repositoryPath: input.repositoryPath,
    worktreePath: input.worktreePath,
    branchName: input.branchName,
    changedFiles: input.changedFiles,
    reason: output.reason,
    buildExitCode: output.buildExitCode,
    testExitCode: output.testExitCode,
    sonarCheck: output.sonarCheck,
    humanReviewRequired: output.humanReviewRequired,
  });
}

function runNpmScript(cwd: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const { executable, execArgs } = resolveNpmInvocation(args);
    const child = spawn(executable, execArgs, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });

    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, COMMAND_TIMEOUT_MS);

    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', (exitCode) => {
      clearTimeout(timeout);
      resolve({ exitCode, timedOut });
    });
  });
}

export const VerifierTool = tool({
  name: 'nightowl_verifier',
  description: 'Run the target repository build and tests on the isolated repair branch without merging it.',
  inputSchema: {
    type: 'object',
    oneOf: [
      { required: fixerOutputRequired },
      {
        properties: {
          ok: { const: true },
          content: {
            type: 'object',
            properties: fixerOutputProperties,
            required: fixerOutputRequired,
            additionalProperties: true,
          },
        },
        required: ['ok', 'content'],
      },
    ],
    properties: {
      ...fixerOutputProperties,
      ok: { type: 'boolean' },
      content: { type: 'object' },
    },
    additionalProperties: true,
  },
  mutating: true,
  execute: async (input: JsonObject) => await verifyRepair(getFixerOutput(input)),
});

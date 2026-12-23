import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';
import { resolveTirionExecutable } from './tirion.resolver.js';

export interface TirionResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  resultJson?: Record<string, unknown>;
  attempts?: number;
  modelUsed?: string;
}

export interface TirionOptions {
  providerProfile?: string;
  model?: string;
  fallbackProviderProfile?: string;
  fallbackModel?: string;
  maxRetries?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  perAttemptTimeoutSeconds?: number;
  journalPath?: string;
}

interface TirionJournalEntry {
  key: string;
  completedAt: string;
  exitCode: number | null;
  modelUsed?: string;
}

const MAX_CAPTURED_OUTPUT_CHARS = 1_000_000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class TirionRunner {
  private options: TirionOptions;

  constructor(options: TirionOptions = {}) {
    this.options = {
      fallbackModel: 'gemini-3.5-flash-lite',
      maxRetries: 2,
      initialBackoffMs: 2000,
      maxBackoffMs: 15000,
      ...options,
    };
  }

  assertReady(): void {
    let doctorJson: string;
    try {
      doctorJson = execFileSync(
        resolveTirionExecutable(),
        ['doctor', '--json', '--only', 'provider', '--no-repo-profile', '--no-update-check'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, windowsHide: true },
      );
    } catch (error) {
      throw new Error('Tirion provider readiness check failed; confirm Tirion is installed and authenticated.', {
        cause: error,
      });
    }

    assertTirionProviderReady(doctorJson);
    logger.info('Tirion provider readiness check passed.');
  }

  async run(
    prompt: string,
    workDir: string,
    timeoutSeconds: number = 900,
    idempotencyKey?: string
  ): Promise<TirionResult> {
    if (!prompt.trim()) {
      throw new Error('Tirion prompt must not be empty.');
    }
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1) {
      throw new RangeError('Tirion timeout must be a positive whole number of seconds.');
    }

    if (idempotencyKey && this.isOperationCompleted(idempotencyKey)) {
      logger.info(`Operation with key ${idempotencyKey} already completed. Skipping.`);
      return { exitCode: 0, stdout: 'Skipped: Already completed', stderr: '', timedOut: false, attempts: 0 };
    }

    const deadlineMs = Date.now() + timeoutSeconds * 1000;
    const result = await this.runWithRetry(prompt, workDir, deadlineMs, timeoutSeconds, 0);

    if (result.exitCode === 0 && idempotencyKey) {
      this.markOperationCompleted(idempotencyKey, result);
    }
    return result;
  }

  private getJournalPath(): string {
    return this.options.journalPath ?? path.resolve(process.cwd(), 'state', 'tirion-journal.json');
  }

  private readJournal(): Record<string, TirionJournalEntry> {
    const journalPath = this.getJournalPath();
    try {
      if (!fs.existsSync(journalPath)) return {};
      const parsed = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
      return isRecord(parsed) ? (parsed as Record<string, TirionJournalEntry>) : {};
    } catch {
      return {};
    }
  }

  isOperationCompleted(key: string): boolean {
    const journal = this.readJournal();
    return Object.hasOwn(journal, key);
  }

  markOperationCompleted(key: string, result?: TirionResult): void {
    const journalPath = this.getJournalPath();
    fs.mkdirSync(path.dirname(journalPath), { recursive: true });
    const journal = this.readJournal();
    journal[key] = {
      key,
      completedAt: new Date().toISOString(),
      exitCode: result?.exitCode ?? 0,
      modelUsed: result?.modelUsed,
    };
    const tempPath = `${journalPath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, `${JSON.stringify(journal, null, 2)}\n`, 'utf8');
    fs.renameSync(tempPath, journalPath);
  }

  private async runWithRetry(
    prompt: string,
    workDir: string,
    deadlineMs: number,
    totalTimeoutSeconds: number,
    attempt: number
  ): Promise<TirionResult> {
    const remainingSeconds = Math.floor((deadlineMs - Date.now()) / 1000);
    if (remainingSeconds <= 5 && attempt > 0) {
      throw new Error('Tirion overall deadline exceeded before retry.');
    }

    const perAttemptCap = this.options.perAttemptTimeoutSeconds ?? totalTimeoutSeconds;
    const attemptTimeoutSeconds = Math.max(10, Math.min(Math.max(10, remainingSeconds), perAttemptCap));

    const resultFile = path.join(workDir, 'tirion-result.json');
    const useFallback = attempt > 0;
    const providerToUse = useFallback
      ? (this.options.fallbackProviderProfile ?? this.options.providerProfile)
      : this.options.providerProfile;
    const modelToUse = useFallback
      ? (this.options.fallbackModel ?? this.options.model)
      : this.options.model;

    const args = [
      '--prompt', prompt,
      '--mode', 'build',
      '--prompt-permission-mode', 'auto-approve-ask',
      '--timeout', attemptTimeoutSeconds.toString(),
      '--result-file', resultFile,
      '--ephemeral',
    ];

    if (providerToUse) {
      args.push('--build-provider-profile', providerToUse);
    }
    if (modelToUse && modelToUse !== 'gemini') {
      args.push('--build-base-model', modelToUse);
    }

    logger.info(
      `Invoking Tirion (Attempt ${attempt + 1}) in ${workDir}` +
        `${providerToUse ? ` provider=${providerToUse}` : ''}` +
        `${modelToUse && modelToUse !== 'gemini' ? ` model=${modelToUse}` : ' model=<default>'}` +
        ` timeout=${attemptTimeoutSeconds}s`
    );

    const maxRetries = this.options.maxRetries ?? 2;

    try {
      const result = await this.spawnTirion(args, workDir, attemptTimeoutSeconds);
      result.attempts = attempt + 1;
      result.modelUsed = modelToUse || '<default>';

      if (this.isRetryable(result) && attempt < maxRetries) {
        const baseBackoff = this.options.initialBackoffMs ?? 2000;
        const maxBackoff = this.options.maxBackoffMs ?? 15000;
        const rawBackoff = Math.min(maxBackoff, baseBackoff * Math.pow(2, attempt));
        const timeLeftMs = deadlineMs - Date.now() - 5000;

        if (timeLeftMs > 1000) {
          const backoffMs = Math.min(rawBackoff, timeLeftMs);
          logger.warn(
            `Tirion transient/capacity error (exitCode=${result.exitCode}); retrying in ${backoffMs}ms (attempt ${attempt + 2}/${maxRetries + 1})`
          );
          await sleep(backoffMs);
          return this.runWithRetry(prompt, workDir, deadlineMs, totalTimeoutSeconds, attempt + 1);
        }
        logger.warn('Tirion overall deadline nearly reached; skipping further retries.');
      }

      return result;
    } catch (err) {
      if (attempt < maxRetries && deadlineMs - Date.now() > 6000) {
        const baseBackoff = this.options.initialBackoffMs ?? 2000;
        const maxBackoff = this.options.maxBackoffMs ?? 15000;
        const backoffMs = Math.min(maxBackoff, baseBackoff * Math.pow(2, attempt), deadlineMs - Date.now() - 5000);
        if (backoffMs > 0) {
          await sleep(backoffMs);
        }
        return this.runWithRetry(prompt, workDir, deadlineMs, totalTimeoutSeconds, attempt + 1);
      }
      throw err;
    }
  }

  protected spawnTirion(args: string[], workDir: string, timeoutSeconds: number = 900): Promise<TirionResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(resolveTirionExecutable(), args, {
        cwd: workDir,
        shell: false,
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, (timeoutSeconds + 15) * 1000);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (data: string) => {
        stdout = appendBounded(stdout, data);
      });
      child.stderr.on('data', (data: string) => {
        stderr = appendBounded(stderr, data);
      });

      child.once('error', error => {
        clearTimeout(timeout);
        logger.error('Failed to start Tirion process', error);
        reject(error);
      });

      child.once('close', exitCode => {
        clearTimeout(timeout);
        let resultJson: Record<string, unknown> | undefined;
        try {
          const resultPath = path.join(workDir, 'tirion-result.json');
          if (fs.existsSync(resultPath)) {
            const parsed = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
            if (isRecord(parsed)) resultJson = parsed;
          }
        } catch (e) {
          logger.error('Failed to parse Tirion result JSON', e);
        }

        resolve({ exitCode, stdout, stderr, timedOut, ...(resultJson ? { resultJson } : {}) });
      });
    });
  }

  isRetryable(result: TirionResult): boolean {
    if (result.exitCode === 0) return false;
    if (result.exitCode === 75 || result.exitCode === 143) return true;

    const combined = `${result.stderr}\n${result.stdout}`.toLowerCase();
    return (
      combined.includes('rate_limit') ||
      combined.includes('capacity') ||
      combined.includes('high demand') ||
      combined.includes('overloaded') ||
      combined.includes('server error') ||
      combined.includes('429') ||
      combined.includes('503') ||
      combined.includes('context_overflow')
    );
  }
}

export function assertTirionProviderReady(doctorJson: string): void {
  let document: unknown;
  try {
    document = JSON.parse(doctorJson);
  } catch (error) {
    throw new Error('Tirion provider readiness check returned invalid JSON.', { cause: error });
  }

  if (!isRecord(document) || !isRecord(document.data) || !Array.isArray(document.data.checks) ||
      document.data.checks.length === 0) {
    throw new Error('Tirion provider readiness check returned an invalid response.');
  }

  const statuses = document.data.checks.map((check) => isRecord(check) ? check.status : undefined);
  if (statuses.some((status) => status !== 'ok')) {
    throw new Error('Tirion provider configuration is not ready; run `tirion doctor` before starting NightOwl.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function appendBounded(current: string, next: string): string {
  const remaining = MAX_CAPTURED_OUTPUT_CHARS - current.length;
  return remaining > 0 ? current + next.slice(0, remaining) : current;
}

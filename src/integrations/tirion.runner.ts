import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';

export interface TirionResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  resultJson?: any;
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
}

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

  async run(
    prompt: string,
    workDir: string,
    timeoutSeconds: number = 900,
    idempotencyKey?: string
  ): Promise<TirionResult> {
    if (idempotencyKey && this.isOperationCompleted(idempotencyKey)) {
      logger.info(`Operation with key ${idempotencyKey} already completed. Skipping.`);
      return { exitCode: 0, stdout: 'Skipped: Already completed', stderr: '', attempts: 0 };
    }

    const deadlineMs = Date.now() + timeoutSeconds * 1000;
    const result = await this.runWithRetry(prompt, workDir, deadlineMs, timeoutSeconds, 0);

    if (result.exitCode === 0 && idempotencyKey) {
      this.markOperationCompleted(idempotencyKey);
    }
    return result;
  }

  private isOperationCompleted(_key: string): boolean {
    return false;
  }

  private markOperationCompleted(_key: string): void {
    // Handled at the RepairLedger layer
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
      const result = await this.spawnTirion(args, workDir);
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

  protected spawnTirion(args: string[], workDir: string): Promise<TirionResult> {
    return new Promise((resolve, reject) => {
      const child = spawn('tirion', args, {
        cwd: workDir,
        shell: false,
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', data => {
        stdout += data;
      });
      child.stderr.on('data', data => {
        stderr += data;
      });

      child.on('close', code => {
        let resultJson: any;
        try {
          const resultPath = path.join(workDir, 'tirion-result.json');
          if (fs.existsSync(resultPath)) {
            resultJson = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
          }
        } catch (e) {
          logger.error('Failed to parse Tirion result JSON', e);
        }

        resolve({ exitCode: code, stdout, stderr, resultJson });
      });

      child.on('error', err => {
        logger.error('Failed to start Tirion process', err);
        reject(err);
      });
    });
  }

  isRetryable(result: TirionResult): boolean {
    if (result.exitCode === 0) return false;
    if (result.exitCode === 75 || result.exitCode === 143) return true; // Transient connection-lost (75) or timeout/capacity hang (143)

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

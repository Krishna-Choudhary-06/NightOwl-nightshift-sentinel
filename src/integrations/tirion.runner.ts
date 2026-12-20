import { spawn } from 'child_process';
import { logger } from '../logging/run-logger.js';
import path from 'path';
import fs from 'fs';

export interface TirionResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  resultJson?: any;
}

export interface TirionOptions {
  model?: string;
  fallbackModel?: string;
  maxRetries?: number;
}

export class TirionRunner {
  private options: TirionOptions;

  constructor(options: TirionOptions = { model: 'gemini', maxRetries: 2 }) {
    this.options = options;
  }

  async run(prompt: string, workDir: string, timeoutSeconds: number = 900, idempotencyKey?: string): Promise<TirionResult> {
    if (idempotencyKey && this.isOperationCompleted(idempotencyKey)) {
      logger.info(`Operation with key ${idempotencyKey} already completed. Skipping.`);
      return { exitCode: 0, stdout: 'Skipped: Already completed', stderr: '' };
    }
    const result = await this.runWithRetry(prompt, workDir, timeoutSeconds, 0);
    if (result.exitCode === 0 && idempotencyKey) {
      this.markOperationCompleted(idempotencyKey);
    }
    return result;
  }

  private isOperationCompleted(key: string): boolean {
    // Placeholder for persistent check (e.g., in a JSON journal or database)
    return false;
  }

  private markOperationCompleted(key: string): void {
    // Placeholder for marking completion
  }

  private async runWithRetry(prompt: string, workDir: string, timeoutSeconds: number, attempt: number): Promise<TirionResult> {
    const resultFile = path.join(workDir, 'tirion-result.json');
    const modelToUse = attempt > 0 && this.options.fallbackModel ? this.options.fallbackModel : (this.options.model || 'gemini');
    
    const args = [
      '--prompt', prompt,
      '--model', modelToUse,
      '--timeout', timeoutSeconds.toString(),
      '--result-file', resultFile,
      '--ephemeral'
    ];

    logger.info(`Invoking Tirion (Attempt ${attempt + 1}) in ${workDir} using model: ${modelToUse}`);

    try {
      const result = await this.spawnTirion(args, workDir);
      
      // Check for transient or capacity errors (assuming Tirion signals these in exitCode or resultJson)
      if (this.isRetryable(result) && attempt < (this.options.maxRetries || 2)) {
        logger.warn(`Tirion transient/capacity error detected, retrying...`);
        return this.runWithRetry(prompt, workDir, timeoutSeconds, attempt + 1);
      }

      return result;
    } catch (err) {
      if (attempt < (this.options.maxRetries || 2)) {
        return this.runWithRetry(prompt, workDir, timeoutSeconds, attempt + 1);
      }
      throw err;
    }
  }

  private spawnTirion(args: string[], workDir: string): Promise<TirionResult> {
    return new Promise((resolve, reject) => {
      const child = spawn('tirion', args, {
        cwd: workDir,
        shell: false, 
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => { stdout += data; });
      child.stderr.on('data', (data) => { stderr += data; });

      child.on('close', (code) => {
        let resultJson: any;
        try {
          if (fs.existsSync(path.join(workDir, 'tirion-result.json'))) {
            resultJson = JSON.parse(fs.readFileSync(path.join(workDir, 'tirion-result.json'), 'utf8'));
          }
        } catch (e) {
          logger.error('Failed to parse Tirion result JSON', e);
        }

        resolve({ exitCode: code, stdout, stderr, resultJson });
      });

      child.on('error', (err) => {
        logger.error('Failed to start Tirion process', err);
        reject(err);
      });
    });
  }

  private isRetryable(result: TirionResult): boolean {
    // Implement based on Tirion's error reporting (e.g., specific stderr strings or JSON fields)
    if (result.exitCode !== 0) {
      // Check for rate-limit/capacity keywords
      if (result.stderr.includes('RATE_LIMIT') || result.stderr.includes('CAPACITY')) {
        return true;
      }
      // Check for context overflow (compacting logic placeholder)
      if (result.stderr.includes('CONTEXT_OVERFLOW')) {
        logger.warn('Context overflow detected. Attempting compaction.');
        // Placeholder for compaction logic: trigger a re-run with summarized context
        return true; 
      }
    }
    return false;
  }
}

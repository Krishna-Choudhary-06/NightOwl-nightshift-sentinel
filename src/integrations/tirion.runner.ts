import { spawn } from 'node:child_process';
import { logger } from '../logging/run-logger.js';

export interface TirionResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  resultJson?: Record<string, unknown>;
}

const MAX_CAPTURED_OUTPUT_CHARS = 1_000_000;

export class TirionRunner {
  async run(prompt: string, workDir: string, timeoutSeconds: number = 900): Promise<TirionResult> {
    if (!prompt.trim()) {
      throw new Error('Tirion prompt must not be empty.');
    }
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1) {
      throw new RangeError('Tirion timeout must be a positive whole number of seconds.');
    }

    const args = [
      '--prompt', prompt,
      '--format', 'result-json',
      '--timeout', String(timeoutSeconds),
      '--prompt-permission-mode', 'fail-on-ask',
    ];

    logger.info(`Starting bounded Tirion run in ${workDir}.`);

    return await new Promise<TirionResult>((resolve, reject) => {
      const child = spawn('tirion', args, {
        cwd: workDir,
        shell: false,
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutSeconds * 1000 + 5000);

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (data: string) => {
        stdout = appendBounded(stdout, data);
      });
      child.stderr.on('data', (data: string) => {
        stderr = appendBounded(stderr, data);
      });

      child.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });

      child.once('close', (exitCode) => {
        clearTimeout(timeout);
        const resultJson = parseResult(stdout, exitCode);
        resolve({ exitCode, stdout, stderr, timedOut, ...(resultJson ? { resultJson } : {}) });
      });
    });
  }
}

function appendBounded(current: string, next: string): string {
  const remaining = MAX_CAPTURED_OUTPUT_CHARS - current.length;
  return remaining > 0 ? current + next.slice(0, remaining) : current;
}

function parseResult(stdout: string, exitCode: number | null): Record<string, unknown> | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) {
    if (exitCode === 0) {
      throw new Error('Tirion exited successfully without producing result JSON.');
    }
    return undefined;
  }

  try {
    const value: unknown = JSON.parse(trimmed);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('Tirion result must be a JSON object.');
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (exitCode === 0) {
      throw new Error('Tirion exited successfully but returned invalid result JSON.', { cause: error });
    }
    return undefined;
  }
}

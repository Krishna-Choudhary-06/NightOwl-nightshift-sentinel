import { spawn } from 'child_process';
import { logger } from '../logging/run-logger';
import path from 'path';
import fs from 'fs';

export interface TirionResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  resultJson?: any;
}

export class TirionRunner {
  async run(prompt: string, workDir: string, timeoutSeconds: number = 900): Promise<TirionResult> {
    const resultFile = path.join(workDir, 'tirion-result.json');
    const args = [
      '--prompt', prompt,
      '--timeout', timeoutSeconds.toString(),
      '--result-file', resultFile,
      '--ephemeral'
    ];

    logger.info(`Invoking Tirion in ${workDir} with prompt: ${prompt}`);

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
          if (fs.existsSync(resultFile)) {
            resultJson = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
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
}

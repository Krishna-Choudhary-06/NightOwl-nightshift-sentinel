import { execFileSync } from 'child_process';
import { logger } from '../logging/run-logger.js';
import path from 'path';
import fs from 'fs';
import { SonarIssue } from '../integrations/sonar.types.js';

export interface VerificationResult {
  verified: boolean;
  reason: string;
  exitCode?: number;
  stdout: string;
  stderr: string;
  changedFiles: string[];
}

export class VerificationService {
  async verify(repoPath: string, worktreePath: string, issue: SonarIssue): Promise<VerificationResult> {
    logger.info(`Starting verification for issue ${issue.key} in ${worktreePath}`);

    try {
      // 1. Check for unrelated changes
      const statusOutput = execFileSync('git', ['status', '--porcelain'], { cwd: worktreePath }).toString();
      const changedFiles = statusOutput.split('\n').filter(l => l.trim() !== '').map(l => l.substring(3));

      // 2. Run Tests/Build (placeholder for configurable commands)
      // For Milestone 4, assume standard npm test/build exists
      const testResult = this.runCommand('npm', ['test'], worktreePath);
      if (testResult.exitCode !== 0) {
        return { verified: false, reason: 'Tests failed', ...testResult, changedFiles };
      }

      const buildResult = this.runCommand('npm', ['run', 'build'], worktreePath);
      if (buildResult.exitCode !== 0) {
        return { verified: false, reason: 'Build failed', ...buildResult, changedFiles };
      }

      return {
        verified: true,
        reason: 'Verification successful',
        stdout: testResult.stdout + buildResult.stdout,
        stderr: testResult.stderr + buildResult.stderr,
        changedFiles
      };
    } catch (e: any) {
      return { verified: false, reason: `Verification error: ${e.message}`, stdout: '', stderr: e.toString(), changedFiles: [] };
    }
  }

  private runCommand(cmd: string, args: string[], cwd: string) {
    try {
      const output = execFileSync(cmd, args, { cwd, shell: false, encoding: 'utf8', timeout: 300000 });
      return { exitCode: 0, stdout: output, stderr: '' };
    } catch (e: any) {
      return { exitCode: e.status || 1, stdout: e.stdout?.toString() || '', stderr: e.stderr?.toString() || e.toString() };
    }
  }
}

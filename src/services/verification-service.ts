import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SonarIssue } from '../integrations/sonar.types.js';
import { logger } from '../logging/run-logger.js';
import { resolveGitExecutable } from './exec-resolver.js';

export interface CommandRunResult {
  command: string;
  args: string[];
  commandStarted: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  launchError?: string;
}

export interface VerificationResult {
  verified: boolean;
  reason: string;
  exitCode?: number | null;
  testExitCode?: number | null;
  buildExitCode?: number | null;
  testResult?: CommandRunResult;
  buildResult?: CommandRunResult;
  stdout: string;
  stderr: string;
  changedFiles: string[];
}

export interface VerificationHooks {
  onTestStart?: () => void;
  onTestComplete?: (result: CommandRunResult) => void;
  onBuildStart?: () => void;
  onBuildComplete?: (result: CommandRunResult) => void;
}

function resolveNpmCliJs(): string | null {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (candidate.endsWith('.js') && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export class VerificationService {
  async verify(
    repoPath: string,
    worktreePath: string,
    issue: SonarIssue,
    hooks: VerificationHooks = {}
  ): Promise<VerificationResult> {
    logger.info(`Starting verification for issue ${issue.key} in ${worktreePath}`);

    let linkedNodeModules = false;
    const repoNodeModules = path.join(repoPath, 'node_modules');
    const worktreeNodeModules = path.join(worktreePath, 'node_modules');

    try {
      // 1. Capture changed files before linking node_modules
      const statusOutput = execFileSync(resolveGitExecutable(), ['status', '--porcelain'], {
        cwd: worktreePath,
        encoding: 'utf8',
      });
      const changedFiles = statusOutput
        .split(/\r?\n/)
        .filter(l => l.trim() !== '')
        .map(l => l.substring(3).trim());

      // Ensure worktree can resolve installed dependencies from repoPath when isolated in temp dir
      if (
        repoPath !== worktreePath &&
        fs.existsSync(repoNodeModules) &&
        !fs.existsSync(worktreeNodeModules)
      ) {
        try {
          fs.symlinkSync(repoNodeModules, worktreeNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
          linkedNodeModules = true;
        } catch {
          // Non-fatal: continue even if symlink/junction is not permitted
        }
      }

      // 2. Run npm test
      hooks.onTestStart?.();
      const testResult = this.runNpmCommand(['test'], worktreePath);
      hooks.onTestComplete?.(testResult);

      if (!testResult.commandStarted) {
        return {
          verified: false,
          reason: `Test command failed to start: ${testResult.launchError || 'Unknown launch error'}`,
          exitCode: testResult.exitCode,
          testExitCode: testResult.exitCode,
          testResult,
          stdout: testResult.stdout,
          stderr: testResult.stderr,
          changedFiles,
        };
      }

      if (testResult.exitCode !== 0) {
        return {
          verified: false,
          reason: `Tests failed (exit code ${testResult.exitCode})`,
          exitCode: testResult.exitCode,
          testExitCode: testResult.exitCode,
          testResult,
          stdout: testResult.stdout,
          stderr: testResult.stderr,
          changedFiles,
        };
      }

      // 3. Run npm run build
      hooks.onBuildStart?.();
      const buildResult = this.runNpmCommand(['run', 'build'], worktreePath);
      hooks.onBuildComplete?.(buildResult);

      if (!buildResult.commandStarted) {
        return {
          verified: false,
          reason: `Build command failed to start: ${buildResult.launchError || 'Unknown launch error'}`,
          exitCode: buildResult.exitCode,
          testExitCode: testResult.exitCode,
          buildExitCode: buildResult.exitCode,
          testResult,
          buildResult,
          stdout: testResult.stdout + buildResult.stdout,
          stderr: testResult.stderr + buildResult.stderr,
          changedFiles,
        };
      }

      if (buildResult.exitCode !== 0) {
        return {
          verified: false,
          reason: `Build failed (exit code ${buildResult.exitCode})`,
          exitCode: buildResult.exitCode,
          testExitCode: testResult.exitCode,
          buildExitCode: buildResult.exitCode,
          testResult,
          buildResult,
          stdout: testResult.stdout + buildResult.stdout,
          stderr: testResult.stderr + buildResult.stderr,
          changedFiles,
        };
      }

      return {
        verified: true,
        reason: 'Verification successful',
        exitCode: 0,
        testExitCode: 0,
        buildExitCode: 0,
        testResult,
        buildResult,
        stdout: testResult.stdout + buildResult.stdout,
        stderr: testResult.stderr + buildResult.stderr,
        changedFiles,
      };
    } catch (e: any) {
      return {
        verified: false,
        reason: `Verification error: ${e.message}`,
        exitCode: 1,
        stdout: '',
        stderr: e.toString(),
        changedFiles: [],
      };
    } finally {
      if (linkedNodeModules && fs.existsSync(worktreeNodeModules)) {
        try {
          fs.rmSync(worktreeNodeModules, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure on temporary junction
        }
      }
    }
  }

  runNpmCommand(args: string[], cwd: string): CommandRunResult {
    const npmCliJs = resolveNpmCliJs();
    let executable: string;
    let execArgs: string[];

    if (npmCliJs) {
      executable = process.execPath;
      execArgs = [npmCliJs, ...args];
    } else if (process.platform === 'win32') {
      executable = process.env.ComSpec || 'cmd.exe';
      execArgs = ['/d', '/s', '/c', 'npm.cmd', ...args];
    } else {
      executable = 'npm';
      execArgs = args;
    }

    try {
      const output = execFileSync(executable, execArgs, {
        cwd,
        shell: false,
        encoding: 'utf8',
        timeout: 300000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return {
        command: `npm ${args.join(' ')}`,
        args,
        commandStarted: true,
        exitCode: 0,
        stdout: output || '',
        stderr: '',
      };
    } catch (e: any) {
      const launchErrCode = e?.code;
      const isLaunchFailure =
        launchErrCode === 'ENOENT' ||
        launchErrCode === 'EACCES' ||
        launchErrCode === 'EINVAL' ||
        (e?.status === undefined && e?.status !== 0 && !e?.stdout && !e?.stderr);

      return {
        command: `npm ${args.join(' ')}`,
        args,
        commandStarted: !isLaunchFailure,
        exitCode: typeof e?.status === 'number' ? e.status : null,
        stdout: e?.stdout?.toString() || '',
        stderr: e?.stderr?.toString() || e?.message || e?.toString() || '',
        launchError: isLaunchFailure ? (e?.message || String(launchErrCode || 'Launch failed')) : undefined,
      };
    }
  }
}

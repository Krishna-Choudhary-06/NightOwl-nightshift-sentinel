import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RepairLedger } from '../state/repair-ledger.js';
import { resolveGitExecutable } from './exec-resolver.js';

export interface CrashRecoveryReport {
  interruptedEntriesRecovered: number;
  orphanedWorktreesCleaned: number;
  recoveredKeys: string[];
  cleanedPaths: string[];
}

export async function recoverInterruptedRuns(options: {
  ledger: RepairLedger;
  managedWorktreeRoot?: string;
  onLog?: (message: string, level?: 'INFO' | 'WARN' | 'ERROR') => void;
}): Promise<CrashRecoveryReport> {
  const managedRoot = path.resolve(
    options.managedWorktreeRoot ?? path.join(os.tmpdir(), 'nightowl-managed-worktrees')
  );
  const report: CrashRecoveryReport = {
    interruptedEntriesRecovered: 0,
    orphanedWorktreesCleaned: 0,
    recoveredKeys: [],
    cleanedPaths: [],
  };

  let entries;
  try {
    entries = await options.ledger.list();
  } catch (err: any) {
    options.onLog?.(`Crash recovery skipped: failed to read RepairLedger (${err?.message})`, 'WARN');
    return report;
  }

  const gitBin = resolveGitExecutable();

  for (const entry of entries) {
    if (entry.status !== 'started') continue;

    if (entry.worktreePath && fs.existsSync(entry.worktreePath)) {
      try {
        if (entry.repositoryPath && fs.existsSync(entry.repositoryPath)) {
          execFileSync(gitBin, ['worktree', 'remove', '--force', entry.worktreePath], {
            cwd: entry.repositoryPath,
            stdio: 'ignore',
          });
        } else {
          fs.rmSync(entry.worktreePath, { recursive: true, force: true });
        }
        report.orphanedWorktreesCleaned++;
        report.cleanedPaths.push(entry.worktreePath);
      } catch {
        try {
          fs.rmSync(entry.worktreePath, { recursive: true, force: true });
          report.orphanedWorktreesCleaned++;
          report.cleanedPaths.push(entry.worktreePath);
        } catch {
          // best effort
        }
      }
    }

    await options.ledger.record({
      issueKey: entry.issueKey,
      baseCommitSha: entry.baseCommitSha,
      status: 'failed',
      repositoryPath: entry.repositoryPath,
      worktreePath: null,
      branchName: entry.branchName,
      changedFiles: entry.changedFiles,
      reason: 'Interrupted by unexpected shutdown; recovered on startup.',
    });
    report.interruptedEntriesRecovered++;
    report.recoveredKeys.push(entry.idempotencyKey);
    options.onLog?.(
      `[CRASH_RECOVERY] Recovered interrupted repair ${entry.idempotencyKey} -> failed`,
      'WARN'
    );
  }

  // Prune any remaining orphaned directories under managedRoot
  if (fs.existsSync(managedRoot)) {
    const activeWorktreePaths = new Set(
      (await options.ledger.list())
        .map(e => e.worktreePath)
        .filter((p): p is string => Boolean(p))
        .map(p => path.resolve(p).toLowerCase())
    );

    try {
      const dirs = fs.readdirSync(managedRoot, { withFileTypes: true });
      for (const dir of dirs) {
        if (!dir.isDirectory()) continue;
        const fullDir = path.resolve(managedRoot, dir.name);
        if (!activeWorktreePaths.has(fullDir.toLowerCase())) {
          try {
            fs.rmSync(fullDir, { recursive: true, force: true });
            report.orphanedWorktreesCleaned++;
            report.cleanedPaths.push(fullDir);
          } catch {
            // ignore locked dir
          }
        }
      }
    } catch {
      // ignore unreadable managedRoot
    }
  }

  return report;
}

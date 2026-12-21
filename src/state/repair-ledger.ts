import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../logging/run-logger.js';

export type RepairRecordStatus = 'started' | 'changed' | 'failed' | 'local_checks_passed' | 'rejected';

export interface RepairLedgerEntry {
  idempotencyKey: string;
  issueKey: string;
  baseCommitSha: string;
  status: RepairRecordStatus;
  repositoryPath: string;
  worktreePath: string | null;
  branchName: string | null;
  changedFiles: string[];
  reason: string;
  buildExitCode?: number | null;
  testExitCode?: number | null;
  sonarCheck?: 'not-run';
  humanReviewRequired?: boolean;
  updatedAt: string;
}

interface RepairLedgerDocument {
  version: 1;
  entries: Record<string, RepairLedgerEntry>;
}

export function makeRepairIdempotencyKey(issueKey: string, baseCommitSha: string): string {
  const normalizedIssueKey = issueKey.trim();
  const normalizedSha = baseCommitSha.trim().toLowerCase();
  if (!normalizedIssueKey) {
    throw new Error('Repair idempotency key requires a non-empty issueKey.');
  }
  if (!normalizedSha) {
    throw new Error('Repair idempotency key requires a non-empty baseCommitSha.');
  }
  return `${normalizedIssueKey}@${normalizedSha}`;
}

export class RepairLedger {
  constructor(public readonly filePath: string) {}

  async get(issueKey: string, baseCommitSha: string): Promise<RepairLedgerEntry | undefined> {
    const key = makeRepairIdempotencyKey(issueKey, baseCommitSha);
    const document = await this.readDocument();
    return Object.hasOwn(document.entries, key) ? document.entries[key] : undefined;
  }

  async has(issueKey: string, baseCommitSha: string): Promise<boolean> {
    return (await this.get(issueKey, baseCommitSha)) !== undefined;
  }

  async list(): Promise<RepairLedgerEntry[]> {
    const document = await this.readDocument();
    return Object.values(document.entries);
  }

  async record(entry: Omit<RepairLedgerEntry, 'idempotencyKey' | 'updatedAt'>): Promise<RepairLedgerEntry> {
    const idempotencyKey = makeRepairIdempotencyKey(entry.issueKey, entry.baseCommitSha);
    const document = await this.readDocument();
    const existing = Object.hasOwn(document.entries, idempotencyKey) ? document.entries[idempotencyKey] : undefined;

    if (existing) {
      if (existing.status === 'started' && entry.status === 'started') {
        throw new Error(`Repair for ${idempotencyKey} is already marked started and its effect is indeterminate.`);
      }
      if (!isAllowedTransition(existing.status, entry.status)) {
        throw new Error(
          `Invalid repair ledger transition for ${idempotencyKey}: ${existing.status} -> ${entry.status}.`,
        );
      }
      if (existing.status === entry.status && existing.status !== 'changed') {
        return existing;
      }
    }

    const next: RepairLedgerEntry = {
      ...entry,
      idempotencyKey,
      updatedAt: new Date().toISOString(),
    };
    document.entries[idempotencyKey] = next;
    await this.writeDocument(document);
    logger.info('RepairLedger recorded repair state.', {
      issueKey: entry.issueKey,
      baseCommitSha: entry.baseCommitSha,
      status: entry.status,
    });
    return next;
  }

  private async readDocument(): Promise<RepairLedgerDocument> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRepairLedgerDocument(parsed)) {
        throw new Error(`Repair ledger at ${this.filePath} has an invalid schema.`);
      }
      return parsed;
    } catch (error) {
      if (isMissingFileError(error)) {
        return { version: 1, entries: {} };
      }
      throw error;
    }
  }

  private async writeDocument(document: RepairLedgerDocument): Promise<void> {
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const serialized = `${JSON.stringify(document, null, 2)}\n`;
    try {
      await writeFile(tempPath, serialized, { encoding: 'utf8', mode: 0o600 });
      await rename(tempPath, this.filePath);
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }
}

const ALLOWED_TRANSITIONS: Record<RepairRecordStatus, ReadonlySet<RepairRecordStatus>> = {
  started: new Set(['changed', 'failed']),
  changed: new Set(['changed', 'local_checks_passed', 'rejected']),
  failed: new Set(['failed']),
  local_checks_passed: new Set(['local_checks_passed']),
  rejected: new Set(['rejected']),
};

function isAllowedTransition(from: RepairRecordStatus, to: RepairRecordStatus): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

function isRepairLedgerDocument(value: unknown): value is RepairLedgerDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1) {
    return false;
  }
  if (typeof candidate.entries !== 'object' || candidate.entries === null || Array.isArray(candidate.entries)) {
    return false;
  }
  return true;
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RepairLedger } from '../../src/state/repair-ledger.js';

describe('RepairLedger recovery', () => {
  let tempDirectory: string;
  let ledgerPath: string;

  beforeEach(() => {
    tempDirectory = mkdtempSync(path.join(os.tmpdir(), 'nightowl-repair-ledger-'));
    ledgerPath = path.join(tempDirectory, 'repair-ledger.json');
  });

  afterEach(() => {
    rmSync(tempDirectory, { recursive: true, force: true });
  });

  test('persists repair progress and rejects replay of an indeterminate start', async () => {
    const ledger = new RepairLedger(ledgerPath);
    const initial = {
      issueKey: 'issue-1',
      baseCommitSha: 'ABC123',
      repositoryPath: tempDirectory,
      worktreePath: null,
      branchName: null,
      changedFiles: [],
      reason: 'Repair started.',
    };

    await ledger.record({ ...initial, status: 'started' });
    await expect(ledger.record({ ...initial, status: 'started' }))
      .rejects.toThrow(/already marked started/);

    await ledger.record({ ...initial, status: 'changed', changedFiles: ['src/example.ts'] });

    const recovered = await new RepairLedger(ledgerPath).get('issue-1', 'abc123');
    expect(recovered?.status).toBe('changed');
    expect(recovered?.changedFiles).toEqual(['src/example.ts']);
    expect(JSON.parse(readFileSync(ledgerPath, 'utf8')).entries['issue-1@abc123'].status).toBe('changed');
  });

  test('fails closed when the persisted ledger is corrupt', async () => {
    writeFileSync(ledgerPath, '{invalid json');

    await expect(new RepairLedger(ledgerPath).list()).rejects.toThrow();
  });
});

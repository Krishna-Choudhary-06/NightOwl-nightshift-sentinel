import { mkdirSync, writeFileSync } from 'node:fs';
import { FileOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import type { RuntimeJournalOptions } from '@future-agi/omega-core';
import path from 'node:path';

export function createWorkflowToolJournal(
  runId: string,
  fallbackStateDirectory: string,
): RuntimeJournalOptions {
  return createFileToolJournal(path.join(fallbackStateDirectory, 'nightowl-tool-journal.jsonl'), runId);
}

export function createFileToolJournal(journalPath: string, runId: string): RuntimeJournalOptions {
  mkdirSync(path.dirname(journalPath), { recursive: true, mode: 0o700 });
  writeFileSync(journalPath, '', { flag: 'a', mode: 0o600 });
  return {
    store: new FileOmegaDurableTaskJournalStore(journalPath),
    runId,
  };
}

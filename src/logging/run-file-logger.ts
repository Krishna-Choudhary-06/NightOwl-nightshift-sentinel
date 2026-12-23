import fs from 'node:fs';
import path from 'node:path';

export interface RunLogRecord {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  event: string;
  runId: string;
  agent: string;
  repositoryId: string | null;
  issueKey: string | null;
  result: string | null;
  message: string;
}

export class RunFileLogger {
  public readonly filePath: string;

  constructor(
    public readonly runId: string,
    runsDir: string = path.resolve(process.cwd(), 'runs')
  ) {
    const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, '_');
    fs.mkdirSync(runsDir, { recursive: true });
    this.filePath = path.join(runsDir, `${safeRunId}.jsonl`);
  }

  log(entry: Omit<RunLogRecord, 'timestamp' | 'runId'> & { timestamp?: string }): RunLogRecord {
    const record: RunLogRecord = {
      timestamp: entry.timestamp ?? new Date().toISOString(),
      runId: this.runId,
      level: entry.level,
      event: entry.event,
      agent: entry.agent,
      repositoryId: entry.repositoryId,
      issueKey: entry.issueKey,
      result: entry.result,
      message: entry.message,
    };
    fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    return record;
  }

  static readRunLog(runId: string, runsDir: string = path.resolve(process.cwd(), 'runs')): RunLogRecord[] {
    const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filePath = path.join(runsDir, `${safeRunId}.jsonl`);
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    const records: RunLogRecord[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line) as RunLogRecord);
      } catch {
        // skip malformed line
      }
    }
    return records;
  }
}

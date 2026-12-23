import { RunFileLogger } from '../logging/run-file-logger.js';
import { RegisteredRepository } from './repository-registry.js';
import { AutonomousRepairOptions, runAutonomousRepairForRepository, RunSummary } from './repair-runner.js';

export interface ContinuousWorkerOptions {
  runId: string;
  repository: RegisteredRepository;
  mode: 'SIMULATION' | 'REAL';
  maxRepairsPerRun: number;
  pollIntervalMinutes: number;
  durationHours: number;
  runsDir?: string;
  repairOptions?: Partial<AutonomousRepairOptions>;
  onLog?: (message: string, level?: 'INFO' | 'WARN' | 'ERROR') => void;
  onStage?: (stage: string, currentIssue?: string | null) => void;
  shouldStop: () => boolean;
  shouldPause: () => boolean;
  sleepFn?: (ms: number) => Promise<void>;
  runPassFn?: typeof runAutonomousRepairForRepository;
}

export interface ContinuousRunResult {
  runId: string;
  cyclesCompleted: number;
  totalRepairsAttempted: number;
  totalVerified: number;
  totalPublished: number;
  stoppedEarly: boolean;
  stopReason: 'duration_elapsed' | 'max_repairs_reached' | 'stopped_by_user';
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function runContinuousRepairWorker(options: ContinuousWorkerOptions): Promise<ContinuousRunResult> {
  const sleepFn = options.sleepFn ?? defaultSleep;
  const runPass = options.runPassFn ?? runAutonomousRepairForRepository;
  const fileLogger = new RunFileLogger(options.runId, options.runsDir);

  const emit = (
    event: string,
    message: string,
    level: 'INFO' | 'WARN' | 'ERROR' = 'INFO',
    meta: { agent?: string; issueKey?: string | null; result?: string | null } = {}
  ) => {
    fileLogger.log({
      level,
      event,
      agent: meta.agent ?? 'worker',
      repositoryId: options.repository.id,
      issueKey: meta.issueKey ?? null,
      result: meta.result ?? null,
      message,
    });
    options.onLog?.(message, level);
  };

  const deadlineMs = Date.now() + options.durationHours * 3600 * 1000;
  const pollIntervalMs = Math.max(100, options.pollIntervalMinutes * 60 * 1000);

  let cyclesCompleted = 0;
  let totalRepairsAttempted = 0;
  let totalVerified = 0;
  let totalPublished = 0;
  let stopReason: ContinuousRunResult['stopReason'] = 'duration_elapsed';

  emit(
    'WORKER_STARTED',
    `[WORKER_STARTED] runId=${options.runId} repoId=${options.repository.id} mode=${options.mode} durationHours=${options.durationHours} pollIntervalMinutes=${options.pollIntervalMinutes} maxRepairsPerRun=${options.maxRepairsPerRun}`,
    'INFO',
    { result: 'started' }
  );

  while (Date.now() < deadlineMs) {
    if (options.shouldStop()) {
      stopReason = 'stopped_by_user';
      break;
    }

    while (options.shouldPause()) {
      if (options.shouldStop()) {
        stopReason = 'stopped_by_user';
        break;
      }
      options.onStage?.('PAUSED');
      await sleepFn(250);
    }

    if (options.shouldStop()) {
      stopReason = 'stopped_by_user';
      break;
    }

    const remainingRepairs = Math.max(0, options.maxRepairsPerRun - totalRepairsAttempted);
    if (options.mode === 'REAL' && remainingRepairs === 0) {
      stopReason = 'max_repairs_reached';
      break;
    }

    const summary: RunSummary = await runPass(options.repository, {
      ...options.repairOptions,
      runId: options.runId,
      mode: options.mode,
      maxRepairs: options.mode === 'REAL' ? remainingRepairs : undefined,
      onStage: options.onStage,
      shouldStop: options.shouldStop,
      shouldPause: options.shouldPause,
      onLog: (msg, lvl = 'INFO', meta) => {
        emit(meta?.event ?? 'PIPELINE_EVENT', msg, lvl, {
          agent: meta?.agent ?? 'orchestrator',
          issueKey: meta?.issueKey ?? null,
          result: meta?.result ?? null,
        });
      },
    });

    cyclesCompleted++;
    totalRepairsAttempted += summary.tirionInvokedCount;
    totalVerified += summary.verifiedCount;
    totalPublished += summary.publishedCount;

    if (options.shouldStop()) {
      stopReason = 'stopped_by_user';
      break;
    }

    if (options.mode === 'REAL' && totalRepairsAttempted >= options.maxRepairsPerRun) {
      stopReason = 'max_repairs_reached';
      break;
    }

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      stopReason = 'duration_elapsed';
      break;
    }

    const waitMs = Math.min(pollIntervalMs, remainingMs);
    options.onStage?.('SLEEPING', null);
    emit(
      'POLL_WAIT_STARTED',
      `[POLL_WAIT_STARTED] runId=${options.runId} cycle=${cyclesCompleted} nextPollMs=${waitMs}`,
      'INFO',
      { result: 'sleeping' }
    );

    // Sleep in responsive chunks so Pause/Stop react immediately
    let slept = 0;
    const chunkMs = Math.min(1000, waitMs);
    while (slept < waitMs) {
      if (options.shouldStop()) {
        stopReason = 'stopped_by_user';
        break;
      }
      while (options.shouldPause()) {
        if (options.shouldStop()) {
          stopReason = 'stopped_by_user';
          break;
        }
        options.onStage?.('PAUSED');
        await sleepFn(250);
      }
      if (options.shouldStop()) {
        stopReason = 'stopped_by_user';
        break;
      }
      const step = Math.min(chunkMs, waitMs - slept);
      await sleepFn(step);
      slept += step;
    }

    if (stopReason === 'stopped_by_user') break;
  }

  emit(
    'WORKER_COMPLETED',
    `[WORKER_COMPLETED] runId=${options.runId} reason=${stopReason} cycles=${cyclesCompleted} repairs=${totalRepairsAttempted} verified=${totalVerified} published=${totalPublished}`,
    'INFO',
    { result: stopReason }
  );

  return {
    runId: options.runId,
    cyclesCompleted,
    totalRepairsAttempted,
    totalVerified,
    totalPublished,
    stoppedEarly: stopReason !== 'duration_elapsed',
    stopReason,
  };
}

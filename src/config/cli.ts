export type RunMode =
  | { kind: 'nightly' }
  | { kind: 'live-smoke'; approvedIssueKey: string };

export function parseRunModeArgs(args: readonly string[]): RunMode {
  let liveSmoke = false;
  let approvedIssueKey: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--live-smoke') {
      if (liveSmoke) {
        throw new Error('--live-smoke may be specified only once.');
      }
      liveSmoke = true;
      continue;
    }

    if (argument === '--approved-issue-key') {
      if (approvedIssueKey !== undefined) {
        throw new Error('--approved-issue-key may be specified only once.');
      }
      const value = args[index + 1];
      if (!value || value.startsWith('--') || !value.trim()) {
        throw new Error('--approved-issue-key requires a non-empty SonarQube issue key.');
      }
      approvedIssueKey = value.trim();
      index += 1;
      continue;
    }

    throw new Error(`Unknown NightOwl option: ${argument}`);
  }

  if (liveSmoke) {
    if (!approvedIssueKey) {
      throw new Error('--live-smoke requires --approved-issue-key <key>.');
    }
    return { kind: 'live-smoke', approvedIssueKey };
  }

  if (approvedIssueKey) {
    throw new Error('--approved-issue-key can only be used with --live-smoke.');
  }

  return { kind: 'nightly' };
}

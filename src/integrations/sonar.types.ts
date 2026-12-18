export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  file: string;
  line: number;
  message: string;
  effort: string;
}

export interface TriageResult {
  issue: SonarIssue;
  isSafe: boolean;
  reason: string;
}

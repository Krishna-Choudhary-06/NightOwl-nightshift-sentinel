import type { JsonObject } from '@future-agi/omega-core';

export interface SonarIssue extends JsonObject {
  key: string;
  rule: string;
  severity: string;
  type: string;
  file: string;
  line: number;
  message: string;
  effort: string;
}

export interface TriageResult extends JsonObject {
  issue: SonarIssue;
  isSafe: boolean;
  reason: string;
}

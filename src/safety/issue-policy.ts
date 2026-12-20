import { SonarIssue, TriageResult } from '../integrations/sonar.types.js';

export class IssuePolicy {
  static triage(issue: SonarIssue): TriageResult {
    // Basic safety check: only CODE_SMELL, low/medium severity
    const isSafe = 
      issue.type === 'CODE_SMELL' && 
      ['INFO', 'MINOR'].includes(issue.severity);

    return {
      issue,
      isSafe,
      reason: isSafe ? 'Low-risk maintainability issue' : 'High risk or unsupported type'
    };
  }
}

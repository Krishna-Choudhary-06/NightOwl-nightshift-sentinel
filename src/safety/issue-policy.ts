import { SonarIssue, TriageResult } from '../integrations/sonar.types.js';

export class IssuePolicy {
  static triage(issue: SonarIssue): TriageResult {
    const file = issue.file.replace(/\\/g, '/');
    const excludedPath = /(?:^|\/)(?:node_modules|dist|build|coverage|generated|vendor|migrations?)(?:\/|$)/i;
    const excludedFile = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|.*\.min\.[^/]+)$/i;
    const sensitivePath = /(?:^|\/)(?:auth|security|crypto|cryptography)(?:\/|$)/i;
    let reason = 'Issue is outside the low-risk maintainability scope';

    if (issue.type !== 'CODE_SMELL') {
      reason = 'Only maintainability code smells are eligible';
    } else if (!['INFO', 'MINOR'].includes(issue.severity)) {
      reason = 'Only INFO and MINOR severity issues are eligible';
    } else if (!Number.isSafeInteger(issue.line) || issue.line < 1) {
      reason = 'Issue does not have a precise source line';
    } else if (!file || excludedPath.test(file) || excludedFile.test(file)) {
      reason = 'Issue is in generated, dependency, build, or lockfile content';
    } else if (sensitivePath.test(file)) {
      reason = 'Security-sensitive paths require human review';
    } else {
      reason = 'Low-risk maintainability issue';
    }

    const isSafe = reason === 'Low-risk maintainability issue';

    return {
      issue,
      isSafe,
      reason,
    };
  }
}

import { AgentContract } from '@future-agi/omega-core/agent-contract';
import { SonarIssue } from '../integrations/sonar.types';

export interface FixerInput {
  issue: SonarIssue;
  baseCommit: string;
}

export interface FixerOutput {
  success: boolean;
  branchName: string;
  changedFiles: string[];
  errorMessage?: string;
}

export const FixerContract: AgentContract<FixerInput, FixerOutput> = {
  name: 'FixerAgent',
  version: '1.0.0',
};
